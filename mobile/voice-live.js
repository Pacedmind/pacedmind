import { Platform } from "react-native";
import { RATE, base64, bytesOf, pauses, transcript } from "./voice-pcm.cjs";

/**
 * A voice note written down while you speak: the microphone's sound goes to OpenAI's live transcription as it comes
 * (one connection from this phone to api.openai.com, with your own key), and the text comes back in pieces. Nothing
 * else is on that connection, and nothing of it is kept on the phone.
 *
 * OpenAI writes a stretch down for good when it's told the stretch is over, so each pause ends one (voice-pcm.cjs).
 * The take's whole text is the stretches in order. Should the connection not open, break, or leave a stretch without
 * its final wording, `finish()` answers null and the take is written down from its recording instead (voice.jsx).
 */
const LIVE = "wss://api.openai.com/v1/realtime?intent=transcription";
const MODEL = "gpt-live-transcribe";
/** How much sound may wait for the connection (moments of a tenth of a second) before the take goes on without it. */
const WAITING_MAX = 150;
/** How long the last stretch's final wording may take once you're done. */
const SETTLE_MS = 10000;

/**
 * Opens the connection for one take. `onText` gets everything heard so far, each time it grows; `language` is the one
 * you speak (two letters), or "auto" to have OpenAI guess it.
 */
export function liveSession(key, onText, language) {
  // "connecting" until OpenAI took the settings, then "open"; "broken" once anything was lost, "closed" at the end.
  let state = "connecting";
  let socket = null;
  const waiting = [];
  const words = transcript();
  const pause = pauses();
  // Sound sent since the last stretch ended (ms), stretches ended that OpenAI hasn't confirmed, and who waits for the end.
  let unsent = 0;
  let commits = 0;
  let settle = null;

  const check = () => {
    if (!settle || (state === "open" && (commits > 0 || !words.settled()))) return;
    const done = settle;
    settle = null;
    done();
  };
  const broke = (why) => {
    if (state === "closed" || state === "broken") return;
    // Why, for the phone's log: never the key or what was said.
    console.warn("[voice] live text stopped:", typeof why === "string" ? why : "the connection failed");
    state = "broken";
    waiting.length = 0;
    check();
  };
  const send = (event) => {
    try {
      socket.send(JSON.stringify(event));
      return true;
    } catch {
      broke("sending failed");
      return false;
    }
  };
  const endStretch = () => {
    // OpenAI refuses a stretch with next to nothing in it.
    if (unsent < 150) return;
    unsent = 0;
    commits += 1;
    send({ type: "input_audio_buffer.commit" });
  };
  const pass = (samples, parts) => {
    if (!send({ type: "input_audio_buffer.append", audio: base64(bytesOf(samples)) })) return;
    const ms = (samples.length / RATE) * 1000;
    unsent += ms;
    let over = false;
    for (const level of parts) over = pause.heard(level, ms / parts.length) || over;
    if (over) endStretch();
  };

  try {
    // The browser can't send the key's header; the phone can.
    socket = Platform.OS === "web" ? new WebSocket(LIVE) : new WebSocket(LIVE, null, { headers: { Authorization: `Bearer ${key}` } });
    socket.onopen = () => send({
      type: "session.update",
      session: {
        type: "transcription",
        audio: {
          input: {
            format: { type: "audio/pcm", rate: RATE },
            transcription: language && language !== "auto" ? { model: MODEL, language } : { model: MODEL },
            turn_detection: null,
          },
        },
      },
    });
    socket.onmessage = (message) => {
      let event = null;
      try {
        event = JSON.parse(message.data);
      } catch {
        return;
      }
      if (state === "closed" || !event) return;
      if (event.type === "session.updated" && state === "connecting") {
        state = "open";
        for (const [samples, parts] of waiting.splice(0)) pass(samples, parts);
      } else if (event.type === "input_audio_buffer.committed") {
        commits = Math.max(0, commits - 1);
        if (typeof event.item_id === "string") words.began(event.item_id);
      } else if (event.type === "conversation.item.input_audio_transcription.delta" && typeof event.item_id === "string") {
        words.delta(event.item_id, typeof event.delta === "string" ? event.delta : "");
        onText(words.text());
      } else if (event.type === "conversation.item.input_audio_transcription.completed" && typeof event.item_id === "string") {
        words.completed(event.item_id, typeof event.transcript === "string" ? event.transcript : "");
        onText(words.text());
      } else if (event.type === "conversation.item.input_audio_transcription.failed" && typeof event.item_id === "string") {
        words.failed(event.item_id);
      } else if (event.type === "error") {
        // A stretch with nothing in it is no loss; after anything else the text can't be trusted to be whole.
        if (/empty|too_small/.test(String(event.error?.code ?? ""))) commits = Math.max(0, commits - 1);
        else broke(`OpenAI said ${String(event.error?.code ?? event.error?.type ?? "error").slice(0, 60)}`);
      }
      check();
    };
    socket.onerror = () => broke("the connection failed");
    socket.onclose = (event) => broke(`closed (${Number(event?.code) || 0})`);
  } catch {
    state = "broken";
  }

  return {
    /** A moment of sound from the microphone: samples at RATE, and how loud its parts were. */
    push(samples, parts) {
      if (state === "connecting") {
        // The microphone's own buffer isn't ours to keep.
        waiting.push([samples.slice(), parts]);
        if (waiting.length > WAITING_MAX) broke("it never opened");
      } else if (state === "open") pass(samples, parts);
    },
    /** Whether text is coming in as you speak. */
    live: () => state === "open",
    /**
     * You're done: the rest is written down, and all of it comes back once every stretch has its final wording. Null
     * when it isn't whole (the connection never opened, broke, or took too long).
     */
    finish() {
      if (state !== "open") return Promise.resolve(null);
      endStretch();
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          settle = null;
          resolve(null);
        }, SETTLE_MS);
        settle = () => {
          clearTimeout(timer);
          resolve(state === "open" && !words.broken() ? words.text() : null);
        };
        check();
      });
    },
    close() {
      state = "closed";
      waiting.length = 0;
      try {
        socket?.close();
      } catch { /* It was never open. */ }
    },
  };
}
