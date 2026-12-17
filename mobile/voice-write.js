import { Platform } from "react-native";
import { File } from "expo-file-system";
import { base64 } from "./voice-pcm.cjs";
import { keyOf } from "./voice-keys.cjs";
import { SOUND_MAX, TRANSCRIBERS, problemOf, textOf, writeRequest } from "./voice-google.cjs";

/**
 * A recording written down by the service your key is from (voice-keys.cjs tells whose it is): OpenAI's transcription,
 * or Google's Gemini. The sound goes from this phone straight to that service, with your key and nothing else of
 * yours; PacedMind's server isn't part of it.
 */

/** What went wrong, in words for you; `kind` "key" means the service didn't take the key. */
export class VoiceError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind;
  }
}

const OPENAI = "https://api.openai.com/v1";
const GOOGLE = "https://generativelanguage.googleapis.com/v1beta";
/** OpenAI's models to ask, the first one an account has: its current one, then the one every account has. */
const MODELS = ["gpt-transcribe", "whisper-1"];

async function ask(url, options, ms) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), ms);
  try {
    // Never the account's cookies: this isn't PacedMind's server.
    return await fetch(url, { ...options, credentials: "omit", signal: stop.signal });
  } finally {
    clearTimeout(timer);
  }
}
const openai = (path, key, options, ms) => ask(`${OPENAI}${path}`, { ...options, headers: { Authorization: `Bearer ${key}` } }, ms);
/** A request to Google's Gemini with your key; `json` is what's sent, when something is. */
export const google = (path, key, json, ms) => ask(`${GOOGLE}${path}`, {
  method: json ? "POST" : "GET",
  headers: { "x-goog-api-key": key, "Api-Revision": "2026-05-20", ...(json ? { "Content-Type": "application/json" } : {}) },
  ...(json ? { body: JSON.stringify(json) } : {}),
}, ms);

/** Where the recording is, as the phone's files read it. */
const placeOf = (file) => (file.uri.startsWith("/") ? `file://${file.uri}` : file.uri);

/**
 * The recording as the form's file. On the phone it's read when the form is sent: Expo's fetch takes a part by its
 * bytes, not by a path as React Native's own did. In the browser it's the bytes the page holds.
 */
async function filePart(file) {
  if (Platform.OS === "web") return [await (await fetch(file.uri)).blob(), file.name];
  return [{ name: file.name, type: file.type, bytes: () => new File(placeOf(file)).bytes() }];
}

/** The recording's bytes. */
async function bytesOf(file) {
  if (Platform.OS === "web") return new Uint8Array(await (await fetch(file.uri)).arrayBuffer());
  return new File(placeOf(file)).bytes();
}

async function byOpenAI(file, key, language) {
  for (const model of MODELS) {
    const form = new FormData();
    form.append("file", ...(await filePart(file)));
    form.append("model", model);
    form.append("response_format", "json");
    if (language && language !== "auto") form.append("language", language);
    let answer;
    try {
      answer = await openai("/audio/transcriptions", key, { method: "POST", body: form }, 120000);
    } catch (e) {
      // Why, for the phone's log: never the key or what was said.
      console.warn("[voice] the recording didn't reach OpenAI:", String(e?.message ?? e).slice(0, 200));
      throw new VoiceError("offline", "Couldn't reach OpenAI. Your recording is kept: try again.");
    }
    const data = await answer.json().catch(() => null);
    if (answer.ok) {
      const text = typeof data?.text === "string" ? data.text.trim() : "";
      if (!text) throw new VoiceError("silent", "Nothing was said in the recording.");
      return text;
    }
    const code = `${typeof data?.error?.code === "string" ? data.error.code : ""} ${typeof data?.error?.type === "string" ? data.error.type : ""}`;
    if (answer.status === 401) throw new VoiceError("key", "OpenAI didn't accept your key.");
    // OpenAI has had several names for an account that has run out (insufficient_quota, credit_balance_exhausted and more).
    if (answer.status === 402 || (answer.status === 429 && /quota|credit|billing|balance/.test(code))) {
      throw new VoiceError("limit", "Your OpenAI account has no credit left. Add some at platform.openai.com, then try again.");
    }
    if (answer.status === 429) throw new VoiceError("limit", "OpenAI is busy. Try again in a moment.");
    // An account without this model: the next one.
    if (model !== MODELS.at(-1) && (answer.status === 404 || answer.status === 403 || code.includes("model_not_found"))) continue;
    console.warn("[voice] OpenAI refused the recording:", answer.status, code.trim().slice(0, 80));
    throw new VoiceError("refused", `OpenAI couldn't write the recording down (${answer.status}).`);
  }
  throw new VoiceError("refused", "OpenAI couldn't write the recording down.");
}

async function byGoogle(file, key, language) {
  const bytes = await bytesOf(file);
  if (bytes.length > SOUND_MAX) throw new VoiceError("refused", "That recording is too long for Gemini to take in one piece. Keep a voice note under nine minutes.");
  const data = base64(bytes);
  let status = 0;
  for (const model of TRANSCRIBERS) {
    let answer;
    try {
      answer = await google("/interactions", key, writeRequest(model, { data, type: file.type, language }), 120000);
    } catch (e) {
      console.warn("[voice] the recording didn't reach Google:", String(e?.message ?? e).slice(0, 200));
      throw new VoiceError("offline", "Couldn't reach Google. Your recording is kept: try again.");
    }
    const said = await answer.json().catch(() => null);
    if (answer.ok) {
      const text = textOf(said);
      if (!text) throw new VoiceError("silent", "Nothing was said in the recording.");
      return text;
    }
    status = answer.status;
    const why = problemOf(status, said);
    if (why === "key") throw new VoiceError("key", "Google didn't accept your key.");
    if (why === "limit") throw new VoiceError("limit", "Your Gemini key has used up what it may for now. Try again later, or look at it in aistudio.google.com.");
    console.warn("[voice] Google refused the recording:", model, status);
    // Not this model, or not this way: the next one.
    if (why !== "model") break;
  }
  throw new VoiceError("refused", `Gemini couldn't write the recording down (${status}).`);
}

/** What was said in the recording, as text; `language` is the one it's in (two letters), or "auto". */
export const transcribe = (file, key, language) => (keyOf(key)?.id === "google" ? byGoogle(file, key, language) : byOpenAI(file, key, language));

/**
 * Whether the key's service knows the key. Only a plain no counts: an OpenAI key that may only transcribe can't list
 * models, and a phone that's offline can't ask.
 */
export async function known(key) {
  try {
    if (keyOf(key)?.id === "google") {
      const answer = await google("/models?pageSize=1", key, null, 15000);
      return answer.ok || problemOf(answer.status, await answer.json().catch(() => null)) !== "key";
    }
    return (await openai("/models", key, {}, 15000)).status !== 401;
  } catch {
    return true;
  }
}
