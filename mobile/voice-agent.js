import * as SecureStore from "expo-secure-store";
import { SCHEMA, sortPrompt, sorted } from "./voice-route.cjs";
import { SUMMARY_PROMPT, SUMMARY_SCHEMA, summed, worthSumming } from "./voice-summary.cjs";
import { keyOf } from "./voice-keys.cjs";
import { jsonOf, sortRequest, textOf } from "./voice-google.cjs";
import { google } from "./voice-write";
import { askComputer, knownComputers, reachable, reaches, signInThere } from "./pair";

/**
 * What a model makes of a voice note. A note that stays a note gets its summary from a small model of the service
 * your key is from (OpenAI's, or Google's Gemini: summarize, voice-summary.cjs). And when you have an agent take your
 * voice notes (the switch on the recording screen), that model first says what the note is (voice-route.cjs), and a
 * request goes to an agent on the computer this phone is paired with for
 * Agents, as a conversation of its own in Execute there (its Mobile group). The words go to that computer over the
 * same private address the Agents tab opens, with the session that tab has; PacedMind's server isn't part of it.
 */

const OPENAI = "https://api.openai.com/v1";
/** OpenAI's models to ask, the first one an account has. */
const SORTERS = ["gpt-6-luna", "gpt-5.6-luna"];

/** Whether voice notes go to an agent: "on" or "off" (the start). */
const MODE_KEY = "pacedmind.voiceAgent";
export const voiceAgent = {
  get: () => SecureStore.getItemAsync(MODE_KEY).then((value) => (value === "on" ? "on" : "off"), () => "off"),
  set: (value) => SecureStore.setItemAsync(MODE_KEY, value === "on" ? "on" : "off").catch(() => {}),
};

const pad = (n) => String(n).padStart(2, "0");
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const dayOf = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

/**
 * Asks the small model of the service `key` is from one question about `text`, with the shape its answer must have:
 * the answer's JSON as text, or null when there is none (no connection, a key that may only transcribe, a refusal).
 */
async function ask(key, question, schema, name, text, ms = 12000) {
  if (keyOf(key)?.id === "google") {
    try {
      const answer = await google("/interactions", key, sortRequest(question, schema, text.slice(0, 6000)), ms);
      return answer.ok ? jsonOf(textOf(await answer.json().catch(() => null))) || null : null;
    } catch {
      return null;
    }
  }
  for (const model of SORTERS) {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), ms);
    try {
      // Never the account's cookies: this isn't PacedMind's server.
      const answer = await fetch(`${OPENAI}/chat/completions`, {
        method: "POST", credentials: "omit", signal: stop.signal,
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model, reasoning_effort: "none",
          messages: [{ role: "system", content: question }, { role: "user", content: text.slice(0, 6000) }],
          response_format: { type: "json_schema", json_schema: { name, strict: true, schema } },
        }),
      });
      const data = await answer.json().catch(() => null);
      if (answer.ok) return typeof data?.choices?.[0]?.message?.content === "string" ? data.choices[0].message.content : null;
      const code = typeof data?.error?.code === "string" ? data.error.code : "";
      // An account without this model: the next one.
      if (model !== SORTERS.at(-1) && (answer.status === 404 || code === "model_not_found")) continue;
      return null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

/**
 * What a voice note is: { kind: "note" | "tasks" | "agent", tasks }. Null when the model didn't say (no connection, a
 * key that may only transcribe, an answer that isn't one), which the caller takes as "agent".
 */
export async function sort(text, key, now = new Date()) {
  const today = dayOf(now);
  const question = sortPrompt({ day: today, weekday: WEEKDAYS[now.getDay()], time: `${pad(now.getHours())}:${pad(now.getMinutes())}` });
  return sorted(await ask(key, question, SCHEMA, "voice_note", text), today);
}

/**
 * A note's summary by the same model: { title, summary, todos } (voice-summary.cjs), or null when the note is its own
 * summary or the model didn't say. It never throws: a note without a summary is still the note.
 */
export async function summarize(text, key) {
  if (!key || !worthSumming(text)) return null;
  return summed(await ask(key, SUMMARY_PROMPT, SUMMARY_SCHEMA, "note_summary", text, 9000));
}

/** A name for one voice note, so sending it twice starts one conversation. */
export const voiceId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}${Math.random().toString(36).slice(2, 8)}`;

/**
 * Hands the words to an agent on `computer` ({ origin, name }): its answer is the conversation it started
 * ({ threadId, environmentId, title, agent }). The error's message says what to do; `pair` on it means the computer
 * doesn't know this phone anymore.
 */
export async function hand(computer, { id, text, note }) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 30000);
  let answer;
  try {
    answer = await fetch(`${computer.origin}/pacedmind/voice`, {
      method: "POST", credentials: "include", signal: stop.signal,
      headers: { "Content-Type": "application/json", "X-PacedMind-Voice": "1" },
      body: JSON.stringify({ id, text, note: note ?? null }),
    });
  } catch {
    throw new Error(`${computer.name} didn't answer. PacedMind has to be open there, and your phone on its network.`);
  } finally {
    clearTimeout(timer);
  }
  const data = await answer.json().catch(() => null);
  if (answer.status === 401) throw Object.assign(new Error(`${computer.name} doesn't know this phone anymore. Open Agents to pair again.`), { pair: true });
  if (answer.ok && typeof data?.threadId === "string" && typeof data?.environmentId === "string") {
    return { threadId: data.threadId, environmentId: data.environmentId, title: String(data.title ?? ""), agent: String(data.agent ?? "") };
  }
  // Its own sentence when it has one; a computer whose PacedMind is older passes this on to T3, which knows nothing of it.
  throw new Error(answer.status !== 404 && answer.status !== 405 && typeof data?.error === "string" && data.error
    ? data.error : `${computer.name} needs the next PacedMind update before it takes voice notes.`);
}

/**
 * Hands the words to an agent on any of your computers. `computer` is one from the account's list ({ id, name,
 * origins }, with `origin` when it's the one Agents is paired with) or the paired one alone ({ origin, name }, paired
 * with a code). Where the phone has no session with it, or the computer forgot the phone, the computer is asked
 * through your account first, as picking it in Agents would (pair.js): `api` is the phone's API, `askCode(problem)`
 * asks you for a two-factor code, and `onState(text)` says how far it is in a few words ("Allow it on …" while the
 * computer asks you there). Answers the conversation with where it
 * runs ({ ..., origin, computer, computerId }), or null when you gave no code.
 */
export async function handTo(computer, payload, { api, askCode, onState = () => {} } = {}) {
  const listed = Array.isArray(computer.origins) ? computer.origins : [];
  const known = computer.id ? (await knownComputers.all())[computer.id] : null;
  // Where the phone has a session, if it's still one of the computer's addresses and the phone gets through to it.
  let origin = computer.origin ?? (known && (!listed.length || listed.includes(known.origin)) ? known.origin : null);
  if (origin && listed.length > 1 && !(await reaches(origin))) origin = null;
  if (!origin && listed.length) origin = await reachable(listed);
  const there = (thread, at) => ({ ...thread, origin: at, computer: computer.name, computerId: computer.id ?? null });
  if (origin) {
    onState(`Handing it to ${computer.name}…`);
    try {
      return there(await hand({ origin, name: computer.name }, payload), origin);
    } catch (e) {
      if (!e.pair || !computer.id || !api) throw e;
    }
  }
  if (!computer.id || !api) throw new Error(`${computer.name} doesn't know this phone. Open Agents to pair with it.`);
  onState(`Asking ${computer.name}…`);
  const found = await askComputer(api, computer, {
    askCode,
    onState: (state, request) => onState(state === "opening" ? `Connecting to ${computer.name}…`
      : request?.asks ? `Allow it on ${computer.name}…` : `Asking ${computer.name}…`),
  });
  if (!found) return null;
  if (!(await signInThere(found.origin, found.code))) throw new Error(`${computer.name} didn't let this phone in. Try again, or pick it in Agents.`);
  await knownComputers.add(computer.id, found.origin, computer.name);
  onState(`Handing it to ${computer.name}…`);
  return there(await hand({ origin: found.origin, name: computer.name }, payload), found.origin);
}

/** The conversations voice notes started, the newest last: which note, where, when. Kept on the phone only. */
const THREADS_KEY = "pacedmind.voiceThreads";
const THREADS_MAX = 12;
const whole = (l) => l && typeof l === "object" && typeof l.threadId === "string" && typeof l.environmentId === "string" && typeof l.origin === "string";
export const voiceThreads = {
  async all() {
    try {
      const raw = JSON.parse((await SecureStore.getItemAsync(THREADS_KEY)) ?? "[]");
      return Array.isArray(raw) ? raw.filter(whole) : [];
    } catch {
      return [];
    }
  },
  async add(link) {
    const next = [...(await voiceThreads.all()).filter((l) => l.threadId !== link.threadId), link].slice(-THREADS_MAX);
    await SecureStore.setItemAsync(THREADS_KEY, JSON.stringify(next)).catch(() => {});
  },
  /** The latest conversation about a note, or null. */
  async of(note) {
    const all = await voiceThreads.all();
    for (let i = all.length - 1; i >= 0; i--) if (all[i].note === note) return all[i];
    return null;
  },
};

/** How far a conversation is on its computer: { state, title }, or null when the computer doesn't say. */
export async function threadNow(link) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 6000);
  try {
    const answer = await fetch(`${link.origin}/pacedmind/voice/${encodeURIComponent(link.threadId)}`, { credentials: "include", signal: stop.signal });
    const data = answer.ok ? await answer.json().catch(() => null) : null;
    return typeof data?.state === "string" ? { state: data.state, title: String(data.title ?? "") } : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** A conversation's state in a few words. */
export const THREAD_WORDS = {
  working: "At work", asks: "Waits for your answer", limit: "Paused at its usage limit", failed: "Stopped with an error",
  idle: "Done", gone: "Conversation removed",
};
