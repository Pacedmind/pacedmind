import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator, AppState, KeyboardAvoidingView, Linking, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import * as SecureStore from "expo-secure-store";
import { File, Paths } from "expo-file-system";
import {
  AudioQuality, IOSOutputFormat, getRecordingPermissionsAsync, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder, useAudioStream,
} from "expo-audio";
import Reanimated, { Easing, useAnimatedStyle, useSharedValue, withRepeat, withSequence, withTiming } from "react-native-reanimated";
import { COLOR, EDGE, GLASS, ICON, Icon, LABEL, haptic, useReducedMotion } from "./theme";
import { Button, Choice, DangerButton, Field, Row, SCRIM, SHEET, SheetHead } from "./ui";
import { useLock } from "./lock";
import { VoiceDots } from "./voice-dots";
import { VoiceRing } from "./voice-ring";
import { liveSession } from "./voice-live";
import { PEAKS, RATE, VOICE, halved, meter, toRate, wav } from "./voice-pcm.cjs";
import { hand, sort, voiceAgent, voiceId, voiceThreads } from "./voice-agent";
import { pairedComputer } from "./execute";

/**
 * Voice notes. You talk, OpenAI writes it down with your own API key, and the text is kept as a note (or goes into
 * the note you're writing). It's written down while you speak: the microphone's sound goes from this phone straight
 * to api.openai.com as it comes (voice-live.js) and the words appear under the clock. Where the phone gives no such
 * sound, or that connection doesn't hold, the take is a recording in the phone's cache folder instead, sent to OpenAI
 * once you're done and deleted once it's text or you discard it. The sound goes nowhere else; PacedMind's server sees
 * only the text. The key is kept in the phone's secure store, and only the voice files read it.
 *
 * With "Agent" switched on on the recording screen, the text is then sorted and handed on (voice-agent.js).
 *
 * Recording stops when the app leaves the screen (the phone gives the microphone to apps in front only), and what was
 * said until then is written down.
 */

/** Your OpenAI key in the phone's secure store. */
const KEY = "pacedmind.openaiKey";
export const voiceKey = {
  get: () => SecureStore.getItemAsync(KEY).then((value) => value || null, () => null),
  set: (value) => SecureStore.setItemAsync(KEY, value),
  clear: () => SecureStore.deleteItemAsync(KEY).catch(() => {}),
};
const KEY_SHAPE = /^sk-[A-Za-z0-9_-]{16,}$/;

/**
 * The language you speak in, which OpenAI is told: the phone's own until you choose another (More, Voice notes).
 * "auto" has OpenAI guess it, which goes wrong on short notes (Polish written down as Russian).
 */
const LANGUAGE = "pacedmind.voiceLanguage";
const LANGUAGES = {
  cs: "Czech", da: "Danish", de: "German", en: "English", es: "Spanish", fi: "Finnish", fr: "French", it: "Italian", ja: "Japanese", ko: "Korean",
  nl: "Dutch", no: "Norwegian", pl: "Polish", pt: "Portuguese", ro: "Romanian", sk: "Slovak", sv: "Swedish", tr: "Turkish", uk: "Ukrainian", zh: "Chinese",
};
const languageName = (code) => (code === "auto" ? "Detect" : LANGUAGES[code] ?? code.toUpperCase());
function phoneLanguage() {
  try {
    const code = Intl.DateTimeFormat().resolvedOptions().locale.split(/[-_]/)[0].toLowerCase();
    return /^[a-z]{2,3}$/.test(code) ? code : "en";
  } catch {
    return "en";
  }
}
export const voiceLanguage = {
  get: () => SecureStore.getItemAsync(LANGUAGE).then((value) => (value && /^(auto|[a-z]{2,3})$/.test(value) ? value : phoneLanguage()), () => phoneLanguage()),
  set: (value) => SecureStore.setItemAsync(LANGUAGE, value).catch(() => {}),
};

const OPENAI = "https://api.openai.com/v1";
/** The models to ask, the first one an account has: OpenAI's current one, then the one every account has. */
const MODELS = ["gpt-transcribe", "whisper-1"];
/** A note's longest text, as the server holds it. */
const BODY_MAX = 20000;
/** The longest recording: well under OpenAI's 25 MB a file, and its text fits a note. */
const MAX_MS = 10 * 60 * 1000;
/** Under this there's nothing to write down. */
const SHORT_MS = 700;
/** How often the microphone's level is read while it records: what's drawn follows your voice by this much. */
const LEVEL_MS = 40;
/** Live, the microphone's sound comes a tenth of a second at a time: what's drawn moves through this many parts of each. */
const PARTS = 4;
/** A microphone stream that gives nothing for this long is given up for the recorder. */
const SILENT_MS = 1500;
/** How much the level may fall per reading: up at once with the voice, down in about a sixth of a second. */
const FALL = 0.24;

/** Speech needs little: one channel at 16 kHz, in the m4a both phones record and OpenAI reads. */
const RECORDING = {
  extension: ".m4a", sampleRate: 16000, numberOfChannels: 1, bitRate: 48000, isMeteringEnabled: true,
  android: { outputFormat: "mpeg4", audioEncoder: "aac" },
  ios: { outputFormat: IOSOutputFormat.MPEG4AAC, audioQuality: AudioQuality.MEDIUM, linearPCMBitDepth: 16, linearPCMIsBigEndian: false, linearPCMIsFloat: false },
  web: { mimeType: "audio/webm", bitsPerSecond: 48000 },
};

/** What went wrong, in words for you; `kind` "key" means OpenAI didn't take the key. */
class VoiceError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind;
  }
}

async function ask(path, key, options, ms) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), ms);
  try {
    // Never the account's cookies: this isn't PacedMind's server.
    return await fetch(`${OPENAI}${path}`, { ...options, headers: { Authorization: `Bearer ${key}` }, credentials: "omit", signal: stop.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** The recorder's file as the take keeps it: where it is, and what it is for OpenAI. */
const recorded = (uri) => (Platform.OS === "web" ? { uri, name: "voice-note.webm", type: "audio/webm" } : { uri, name: "voice-note.m4a", type: "audio/mp4" });

/** A live take's sound (at half its rate, which is plenty for speech) as a WAV file, for when it's written down as a recording after all. */
async function soundFile(chunks) {
  const bytes = wav(chunks, RATE / 2);
  const kind = { name: "voice-note.wav", type: "audio/wav" };
  if (Platform.OS === "web") return { ...kind, uri: URL.createObjectURL(new Blob([bytes], { type: kind.type })) };
  const out = new File(Paths.cache, `voice-note-${Date.now()}.wav`);
  out.create();
  out.write(bytes);
  return { ...kind, uri: out.uri };
}

/**
 * The recording as the form's file. On the phone it's read when the form is sent: Expo's fetch takes a part by its
 * bytes, not by a path as React Native's own did. In the browser it's the bytes the page holds.
 */
async function filePart(file) {
  if (Platform.OS === "web") return [await (await fetch(file.uri)).blob(), file.name];
  const at = file.uri.startsWith("/") ? `file://${file.uri}` : file.uri;
  return [{ name: file.name, type: file.type, bytes: () => new File(at).bytes() }];
}

/** What was said in the recording, as text; `language` is the one it's in, or "auto". */
async function transcribe(file, key, language) {
  for (const model of MODELS) {
    const form = new FormData();
    form.append("file", ...(await filePart(file)));
    form.append("model", model);
    form.append("response_format", "json");
    if (language && language !== "auto") form.append("language", language);
    let answer;
    try {
      answer = await ask("/audio/transcriptions", key, { method: "POST", body: form }, 120000);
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

/** Whether OpenAI knows the key. A key that may only transcribe can't list models, so only a plain no counts. */
async function known(key) {
  try {
    return (await ask("/models", key, {}, 15000)).status !== 401;
  } catch {
    return true;
  }
}

function forget(uri) {
  try {
    new File(uri).delete();
  } catch { /* It's in the cache folder, which the phone clears by itself. */ }
}

const clock = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

/**
 * What stands between you and the microphone: your key, then the phone's permission. `pass()` goes through both and
 * answers where it ended: "key" (none saved), "denied" or "open".
 */
function useGate(first) {
  const [gate, setGate] = useState(first);
  const [key, setKey] = useState(null);
  const pass = useCallback(async () => {
    const saved = await voiceKey.get();
    if (!saved) {
      setGate("key");
      return "key";
    }
    setKey(saved);
    let allowed = await getRecordingPermissionsAsync().catch(() => null);
    if (!allowed?.granted && allowed?.canAskAgain !== false) allowed = await requestRecordingPermissionsAsync().catch(() => null);
    const next = allowed?.granted ? "open" : "denied";
    setGate(next);
    return next;
  }, []);
  return { gate, key, pass, setGate };
}

/**
 * One take, from the first word to its text. It records as it mounts (so it mounts only with the permission), and
 * `finish()` stops and has it written down; `onText` gets the text. `phase`: "starting", "recording", "working",
 * "heard" or "failed" (with `problem`, and `again()`: the same recording once more, or a new one when there's none).
 * `level` is how loud it is now, 0 to 1, for what's drawn; `heard` is what's written down so far, while that's live.
 */
function useTake(openaiKey, onText) {
  const recorder = useAudioRecorder(RECORDING);
  const reduced = useReducedMotion();
  const [phase, setPhase] = useState("starting");
  const [problem, setProblem] = useState(null);
  const [kept, setKept] = useState(false);
  // Where the sound comes from: "live" (the microphone's stream, written down as you speak) or "file" (the recorder).
  const [source, setSource] = useState(null);
  const [heard, setHeard] = useState("");
  // How long the take is, for the clock (by the second) and for `finish` (to the millisecond).
  const [ms, setMs] = useState(0);
  const length = useRef(0);
  const level = useSharedValue(0);
  const file = useRef(null);
  // The live take: its connection, its sound (kept for the recording it may become), how far it is.
  const live = useRef(null);
  const gone = useRef(false);
  // The language this take is in, read when it starts.
  const spoken = useRef("auto");
  const now = useRef({ phase, onText, reduced });
  useEffect(() => { now.current = { phase, onText, reduced }; });

  // The microphone's sound as it comes, a tenth of a second at a time: on to OpenAI, kept, and drawn. What's drawn
  // moves through each part of it in turn, so it's your voice a tenth of a second ago, not an average of it, and only
  // your voice: the room's own sound is left out (the meter in voice-pcm.cjs).
  const onBuffer = useCallback((buffer) => {
    const take = live.current;
    if (!take || take.over) return;
    const samples = toRate(buffer.data, buffer.sampleRate, buffer.channels);
    if (!samples.length) return;
    const parts = take.meter.parts(samples, PARTS);
    const span = (samples.length / RATE) * 1000;
    take.kept.push(halved(samples));
    take.session.push(samples, parts);
    take.ms += span;
    length.current = take.ms;
    if (Math.floor(take.ms / 1000) !== take.second) {
      take.second = Math.floor(take.ms / 1000);
      setMs(take.ms);
    }
    if (now.current.reduced || !parts.length) return;
    const each = span / parts.length;
    level.set(withSequence(...parts.map((loud) => {
      take.shown = loud > take.shown ? loud : Math.max(loud, take.shown - FALL * (each / LEVEL_MS));
      return withTiming(take.shown, { duration: each, easing: Easing.linear });
    })));
  }, [level]);
  const { stream } = useAudioStream({ sampleRate: RATE, channels: 1, encoding: "int16", onBuffer });
  const mic = useRef(stream);
  useEffect(() => { mic.current = stream; });

  const fail = useCallback((error) => {
    if (gone.current) return;
    haptic.warning();
    setProblem(error instanceof VoiceError ? error : new VoiceError("failed", "That didn't work. Try again."));
    setPhase("failed");
  }, []);

  const startFile = useCallback(async () => {
    await recorder.prepareToRecordAsync();
    if (gone.current) return;
    recorder.record();
    setSource("file");
  }, [recorder]);

  const record = useCallback(async () => {
    try {
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      spoken.current = await voiceLanguage.get();
      let streaming = false;
      if (stream) {
        const take = { session: null, meter: meter(VOICE), kept: [], ms: 0, second: 0, shown: 0, over: false, text: "", timer: null };
        // The words, a few times a second at most.
        take.session = liveSession(openaiKey, (text) => {
          take.text = text;
          take.timer ??= setTimeout(() => {
            take.timer = null;
            if (!gone.current && !take.over) setHeard(take.text);
          }, 120);
        }, spoken.current);
        live.current = take;
        try {
          await stream.start();
          streaming = true;
          setSource("live");
        } catch {
          take.session.close();
          live.current = null;
        }
      }
      if (!streaming) await startFile();
      if (gone.current) return;
      haptic.select();
      length.current = 0;
      setMs(0);
      setHeard("");
      setProblem(null);
      setPhase("recording");
    } catch {
      fail(new VoiceError("microphone", "The microphone didn't start. Another app may be using it."));
    }
  }, [stream, openaiKey, startFile, fail]);

  const send = useCallback(async () => {
    setPhase("working");
    setProblem(null);
    try {
      const text = await transcribe(file.current, openaiKey, spoken.current);
      forget(file.current.uri);
      file.current = null;
      if (gone.current) return;
      setKept(false);
      setPhase("heard");
      haptic.success();
      now.current.onText?.(text);
    } catch (e) {
      fail(e);
    }
  }, [openaiKey, fail]);

  const finish = useCallback(async () => {
    if (now.current.phase !== "recording") return;
    const taken = length.current;
    now.current.phase = "working";
    setPhase("working");
    const take = live.current;
    if (take) {
      try {
        mic.current?.stop();
      } catch { /* It had stopped by itself. */ }
      // What the microphone had already read still arrives.
      await new Promise((resolve) => setTimeout(resolve, 180));
      take.over = true;
      live.current = null;
      setAudioModeAsync({ allowsRecording: false }).catch(() => {});
      if (take.ms < SHORT_MS) {
        take.session.close();
        fail(new VoiceError("short", "That was too short to write down."));
        return;
      }
      const text = await take.session.finish();
      take.session.close();
      if (gone.current) return;
      if (text === null) {
        // The live text isn't whole: the same sound is written down as a recording.
        try {
          file.current = await soundFile(take.kept);
        } catch {
          fail(new VoiceError("failed", "That didn't work. Try again."));
          return;
        }
        setKept(true);
        await send();
        return;
      }
      if (!text.trim()) {
        fail(new VoiceError("silent", "Nothing was said in the recording."));
        return;
      }
      setHeard(text.trim());
      setPhase("heard");
      haptic.success();
      now.current.onText?.(text.trim());
      return;
    }
    try {
      await recorder.stop();
    } catch { /* It had stopped by itself. */ }
    setAudioModeAsync({ allowsRecording: false }).catch(() => {});
    let uri = null;
    try {
      uri = recorder.uri;
    } catch { /* The recorder is gone with the screen. */ }
    if (!uri || taken < SHORT_MS) {
      if (uri) forget(uri);
      fail(new VoiceError("short", "That was too short to write down."));
      return;
    }
    file.current = recorded(uri);
    setKept(true);
    await send();
  }, [recorder, send, fail]);

  /** Lets a live take go: its microphone and its connection. */
  const drop = useCallback(() => {
    const take = live.current;
    if (!take) return;
    take.over = true;
    live.current = null;
    clearTimeout(take.timer);
    take.session.close();
    try {
      mic.current?.stop();
    } catch { /* It wasn't running. */ }
  }, []);

  /** Stops and throws the take away. */
  const discard = useCallback(async () => {
    gone.current = true;
    drop();
    try {
      await recorder.stop();
      if (recorder.uri) forget(recorder.uri);
    } catch { /* Nothing was running. */ }
    if (file.current) forget(file.current.uri);
    file.current = null;
  }, [recorder, drop]);

  // It records as soon as it's on the screen, once.
  const begun = useRef(false);
  useEffect(() => {
    const start = setTimeout(() => {
      if (begun.current) return;
      begun.current = true;
      record();
    }, 0);
    return () => clearTimeout(start);
  }, [record]);
  useEffect(() => () => {
    gone.current = true;
    drop();
    setAudioModeAsync({ allowsRecording: false }).catch(() => {});
    if (file.current) forget(file.current.uri);
  }, [drop]);

  // A microphone stream that gives nothing (a phone where it doesn't work) hands over to the recorder.
  useEffect(() => {
    if (phase !== "recording" || source !== "live") return;
    const timer = setTimeout(async () => {
      if (!live.current || live.current.ms > 0 || gone.current) return;
      drop();
      try {
        await startFile();
      } catch {
        fail(new VoiceError("microphone", "The microphone didn't start. Another app may be using it."));
      }
    }, SILENT_MS);
    return () => clearTimeout(timer);
  }, [phase, source, drop, startFile, fail]);

  // A take ends by itself at its longest, and when the app leaves the screen.
  useEffect(() => {
    if (phase !== "recording") return;
    const timer = setTimeout(finish, MAX_MS);
    const subscription = AppState.addEventListener("change", (state) => { if (state === "background") finish(); });
    return () => {
      clearTimeout(timer);
      subscription.remove();
    };
  }, [phase, finish]);

  // The recorder's take: how loud your voice is right now, straight from the microphone: the recorder's peak since the
  // last reading, over the room's own sound (voice-pcm.cjs), so what's drawn moves with your voice and rests when you
  // do. It rises at once and falls a little slower, as a level meter does.
  // The one reader of the recorder while it records (a second one would take peaks away from this one): the level
  // each time, the clock when its second changes.
  useEffect(() => {
    if (phase !== "recording" || source !== "file") return;
    let shown = 0;
    let second = 0;
    const hears = meter(PEAKS);
    const timer = setInterval(() => {
      let db = -160;
      try {
        const status = recorder.getStatus();
        if (typeof status.metering === "number" && Number.isFinite(status.metering)) db = status.metering;
        length.current = status.durationMillis ?? length.current;
      } catch { /* The recorder is stopping. */ }
      if (Math.floor(length.current / 1000) !== second) {
        second = Math.floor(length.current / 1000);
        setMs(length.current);
      }
      if (reduced) return;
      const loud = hears.of(db, LEVEL_MS);
      shown = loud > shown ? loud : Math.max(loud, shown - FALL);
      level.set(withTiming(shown, { duration: LEVEL_MS, easing: Easing.linear }));
    }, LEVEL_MS);
    return () => clearInterval(timer);
  }, [phase, source, reduced, recorder, level]);

  // Not recording: a slow breath while it's written down, still otherwise.
  useEffect(() => {
    if (phase === "recording" && !reduced) return;
    if (reduced) level.set(0.2);
    else if (phase === "working") level.set(withRepeat(withTiming(0.34, { duration: 800 }), -1, true));
    else level.set(withTiming(0, { duration: 160 }));
  }, [phase, reduced, level]);

  return { phase, problem, ms, level, heard, finish, discard, again: kept ? send : record };
}

/** A screen of its own over the app, gone while the app is locked (what's in it keeps its state). */
function Frame({ onBack, children }) {
  const { locked } = useLock();
  return (
    <Modal visible={!locked} animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={onBack}>
      <View style={styles.screen}>{children}</View>
    </Modal>
  );
}

/**
 * Records a voice note: the whole screen, a shape that moves with your voice, the time, the words as they're written
 * down, and two buttons (throw it away, done). Done keeps it as a note, which `onSaved` gets. Without a key it asks
 * for one first. With `dots` (Home shows today in dots) the shape is a field of dots instead (voice-dots.jsx).
 *
 * With "Agent" on (the switch under the title, kept for the next note) the text is sorted first: plain to-dos become
 * tasks, a thought stays a note, and anything else goes to an agent on the computer this phone is paired with, as a
 * conversation of its own there. The screen then says what became of it; `onThread` opens that conversation, and
 * `onClose(true)` says something was added.
 */
export function VoiceNote({ api, dots, onClose, onSaved, onThread }) {
  const { gate, key, pass, setGate } = useGate("checking");
  useEffect(() => { pass(); }, [pass]);

  if (gate === "open") return <Take openaiKey={key} api={api} dots={dots} onClose={onClose} onSaved={onSaved} onThread={onThread} onKey={() => setGate("key")} />;
  return (
    <Frame onBack={() => onClose(false)}>
      {gate === "key" ? <KeyForm onSaved={pass} onCancel={() => onClose(false)} />
        : gate === "denied" ? <Denied onClose={() => onClose(false)} />
          : <View style={styles.middle}><ActivityIndicator color={COLOR.mut} /></View>}
    </Frame>
  );
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

function Take({ openaiKey, api, dots, onClose, onSaved, onThread, onKey }) {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const reduced = useReducedMotion();
  // What was said, once it's text; what became of it, when there's something to say about that.
  const [said, setSaid] = useState(null);
  const [outcome, setOutcome] = useState(null);
  // While the text is sorted ("sorting") and handed to an agent ("handing").
  const [stage, setStage] = useState(null);
  // Whether voice notes go to an agent, and the computer that would take them (null: this phone isn't paired).
  const [agent, setAgent] = useState({ on: false, computer: null });
  const [hint, setHint] = useState(null);
  const to = useRef(agent);
  useEffect(() => { to.current = agent; });
  const name = useRef(voiceId());
  useEffect(() => {
    let live = true;
    Promise.all([voiceAgent.get(), pairedComputer()]).then(([mode, computer]) => {
      if (live) setAgent({ on: mode === "on" && !!computer, computer });
    });
    return () => { live = false; };
  }, []);

  function toggleAgent() {
    haptic.select();
    if (!agent.computer) {
      setHint("Pair a computer in Agents first: its agent takes your voice notes.");
      return;
    }
    setHint(null);
    voiceAgent.set(agent.on ? "off" : "on");
    setAgent({ ...agent, on: !agent.on });
  }

  const keep = useCallback(async (text) => {
    setSaid(text);
    setOutcome(null);
    let note = null;
    let trouble = null;
    try {
      note = (await api.addNote(text.slice(0, BODY_MAX), true)).note;
    } catch (e) {
      trouble = e.status === 404 || e.status === 405 ? "Notes come with the next PacedMind update, so it isn't kept as a note."
        : e.status === 401 ? "Sign in again to keep it as a note." : e.message;
    }
    const { on, computer } = to.current;
    if (!on || !computer) {
      if (note) return onSaved(note);
      haptic.warning();
      return setOutcome({ lines: [trouble], note: null, link: null });
    }
    // Sorted: plain to-dos become tasks here; a thought stays the note it is; the rest is the agent's.
    setStage("sorting");
    const sorted = await sort(text, openaiKey);
    const lines = [];
    let made = 0;
    if (sorted?.kind === "tasks") {
      for (const task of sorted.tasks) {
        try {
          await api.add(task.title, { planned: task.day, ...(task.day && task.time ? { due: `${task.day}T${task.time}` } : {}), agent: "human" });
          made += 1;
          lines.push(`Task: ${task.title}${task.day ? ` · ${task.day}${task.time ? ` ${task.time}` : ""}` : ""}`);
        } catch { /* None made: the agent takes it instead. */ }
      }
    }
    let link = null;
    if (!sorted || sorted.kind === "agent" || (sorted.kind === "tasks" && !made)) {
      setStage("handing");
      try {
        const thread = await hand(computer, { id: name.current, text, note: note?.id ?? null });
        link = { ...thread, note: note?.id ?? null, origin: computer.origin, computer: computer.name, at: Date.now() };
        await voiceThreads.add(link);
        lines.push(`${thread.agent.split(" · ")[0] || "An agent"} on ${computer.name} has it.`);
      } catch (e) {
        haptic.warning();
        lines.push(e.message);
      }
    } else if (sorted.kind === "note" && note) {
      setStage(null);
      return onSaved(note);
    }
    setStage(null);
    if (trouble) lines.push(trouble);
    else if (note && !link) lines.push("Kept as a note too.");
    setOutcome({ lines, note, link, made });
  }, [api, openaiKey, onSaved]);

  const take = useTake(openaiKey, keep);
  const { level } = take;

  async function cancel() {
    await take.discard();
    onClose(false);
  }

  const recording = take.phase === "recording";
  const left = MAX_MS - take.ms;
  const ring = Math.min(width - 56, 320);
  const changed = !!(outcome?.note || outcome?.made || outcome?.link);
  return (
    <Frame onBack={outcome ? () => onClose(changed) : cancel}>
      <Text accessibilityRole="header" style={[LABEL, styles.name, { marginTop: insets.top + 22 }]}>Voice note</Text>
      {outcome ? (
        <View style={styles.kept}>
          {outcome.lines.map((line, i) => <Text key={i} style={[styles.problem, i > 0 && styles.nextLine]} accessibilityLiveRegion="polite">{line}</Text>)}
          <ScrollView style={styles.saidBox} contentContainerStyle={styles.saidPad}>
            <Text selectable style={styles.said}>{said}</Text>
          </ScrollView>
        </View>
      ) : (
        <View style={styles.middle}>
          {(recording || take.phase === "starting") && <Pressable accessibilityRole="switch" accessibilityState={{ checked: agent.on }}
            accessibilityLabel="Hand voice notes to an agent" onPress={toggleAgent} hitSlop={8}
            style={({ pressed }) => [styles.agent, agent.on && styles.agentOn, pressed && styles.pressed]}>
            <Icon d={ICON.spark} size={15} color={agent.on ? COLOR.onLight : COLOR.mut} />
            <Text style={[styles.agentText, agent.on && styles.agentTextOn]} numberOfLines={1}>
              {agent.on ? `Agent · ${agent.computer.name}` : "Note only"}
            </Text>
          </Pressable>}
          {hint && recording ? <Text style={styles.hint}>{hint}</Text> : null}
          {dots ? <View style={styles.field} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
            <VoiceDots level={level} phase={take.phase === "heard" ? "working" : take.phase} width={width} reduced={reduced} />
          </View> : <View style={styles.ring} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
            <VoiceRing level={level} phase={take.phase === "heard" ? "working" : take.phase} size={ring} reduced={reduced} />
          </View>}
          {take.phase === "failed" ? <Text style={styles.problem} accessibilityLiveRegion="polite">{take.problem?.message}</Text>
            : <>
              <Text style={styles.time} accessibilityLiveRegion="none">{recording ? clock(take.ms) : " "}</Text>
              <Text style={styles.line} accessibilityLiveRegion="polite">
                {recording ? (left < 60000 ? `${clock(left)} left` : "Listening") : take.phase === "starting" ? " "
                  : stage === "sorting" ? "Working out what it is…" : stage === "handing" ? `Handing it to ${agent.computer?.name ?? "your computer"}…`
                    : said ? "Keeping it as a note…" : "Writing it down…"}
              </Text>
              {/* The words so far: the latest lines, the earlier ones leaving at the top. */}
              <View style={styles.heard} accessibilityLiveRegion="none">
                <Text style={styles.heardText}>{take.heard}</Text>
              </View>
            </>}
        </View>
      )}
      <View style={[styles.foot, { paddingBottom: insets.bottom + 26 }]}>
        {outcome ? <>
          <Button label="Close" onPress={() => onClose(changed)} style={styles.footButton} />
          {outcome.link ? <Button kind="primary" label="Open chat" onPress={() => onThread(outcome.link)} style={styles.footButton} />
            : outcome.note ? <Button kind="primary" label="Open note" onPress={() => onSaved(outcome.note)} style={styles.footButton} />
              : outcome.made ? <View style={styles.footButton}><Text style={styles.madeText}>{plural(outcome.made, "task")} added</Text></View>
                : <Button kind="primary" label="Try again" onPress={() => keep(said)} style={styles.footButton} />}
        </> : take.phase === "failed" ? <>
          <Button label="Discard" onPress={cancel} style={styles.footButton} />
          {take.problem?.kind === "key" ? <Button kind="primary" label="Change the key" onPress={async () => { await take.discard(); onKey(); }} style={styles.footButton} />
            : <Button kind="primary" label="Try again" onPress={take.again} style={styles.footButton} />}
        </> : <>
          <Pressable accessibilityRole="button" accessibilityLabel="Discard the recording" onPress={cancel} hitSlop={8}
            style={({ pressed }) => [styles.side, pressed && styles.pressed]}>
            <Icon d={ICON.x} size={22} color={COLOR.fg2} />
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="Done: write it down" accessibilityState={{ disabled: !recording, busy: take.phase === "working" }}
            disabled={!recording} onPress={take.finish} hitSlop={8} style={({ pressed }) => [styles.done, !recording && styles.doneOff, pressed && styles.pressed]}>
            {recording ? <Icon d={ICON.check} size={30} width={2.4} color={COLOR.onLight} /> : <ActivityIndicator color={COLOR.onLight} />}
          </Pressable>
          <View style={styles.sideSpace} />
        </>}
      </View>
    </Frame>
  );
}

function Denied({ onClose }) {
  const insets = useSafeAreaInsets();
  return (
    <>
      <View style={styles.middle}>
        <Text style={styles.deniedTitle}>PacedMind can&apos;t hear you</Text>
        <Text style={styles.deniedText}>Allow the microphone for PacedMind in your phone&apos;s settings, then come back.</Text>
      </View>
      <View style={[styles.foot, { paddingBottom: insets.bottom + 26 }]}>
        <Button label="Close" onPress={onClose} style={styles.footButton} />
        <Button kind="primary" label="Open settings" onPress={() => Linking.openSettings().catch(() => {})} style={styles.footButton} />
      </View>
    </>
  );
}

/**
 * Where your OpenAI key goes: a panel at the foot of the screen. `saved` says one is there already (then it can be
 * removed too). The key is checked with OpenAI before it's kept, and never shown again.
 */
function KeyForm({ saved, onSaved, onCancel, onRemoved }) {
  const insets = useSafeAreaInsets();
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null);
  // The language you speak: the phone's own, English, or OpenAI's guess. Chosen with a tap, kept at once.
  const [language, setLanguage] = useState(null);
  useEffect(() => { voiceLanguage.get().then(setLanguage); }, []);
  const languages = [...new Set([phoneLanguage(), language, "en", "auto"].filter(Boolean))];
  function speak(code) {
    haptic.select();
    setLanguage(code);
    voiceLanguage.set(code);
  }

  async function save() {
    const key = value.trim();
    if (busy) return;
    if (!KEY_SHAPE.test(key)) {
      setProblem("That doesn't look like an OpenAI key: it starts with sk-.");
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      if (!(await known(key))) {
        setProblem("OpenAI doesn't know this key.");
        return;
      }
      await voiceKey.set(key);
      haptic.success();
      onSaved();
    } catch {
      setProblem("This phone couldn't keep the key.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <KeyboardAvoidingView behavior="padding" style={styles.sheetPlace}>
      <Pressable style={StyleSheet.absoluteFill} accessibilityRole="button" accessibilityLabel="Close" onPress={onCancel} />
      <View accessibilityViewIsModal style={[SHEET, { paddingBottom: insets.bottom + 18 }]}>
        <SheetHead title="Voice notes" message={"PacedMind has OpenAI write down what you record, with your own API key. The key stays on this phone, "
          + "and a recording is deleted once it's text."} />
        <Field value={value} onChangeText={(v) => { setValue(v); setProblem(null); }} placeholder={saved ? "A new key (sk-…)" : "Your OpenAI API key (sk-…)"}
          secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="off" textContentType="none" importantForAutofill="no" spellCheck={false}
          returnKeyType="done" onSubmitEditing={save} accessibilityLabel="Your OpenAI API key" style={styles.keyField} />
        <Text style={[styles.keyHint, problem && styles.keyProblem]} accessibilityLiveRegion="polite">
          {problem ?? "You make one at platform.openai.com, under API keys."}
        </Text>
        <Text style={styles.languageLabel}>You speak</Text>
        <View style={styles.languages} accessibilityRole="radiogroup" accessibilityLabel="The language you speak">
          {languages.map((code) => <Choice key={code} on={language === code} label={languageName(code)} onPress={() => speak(code)} />)}
        </View>
        <View style={styles.keyButtons}>
          <Button label={saved ? "Close" : "Cancel"} onPress={onCancel} style={styles.footButton} />
          <Button kind="primary" label="Save the key" busy={busy} disabled={!value.trim()} onPress={save} style={styles.footButton} />
        </View>
        {saved && <DangerButton label="Remove the key from this phone" onPress={async () => { await voiceKey.clear(); onRemoved?.(); }} style={styles.remove} />}
      </View>
    </KeyboardAvoidingView>
  );
}

/** More's row for the key: whether one is on this phone, and the panel to set, change or remove it. */
export function VoiceKeyRow({ last }) {
  const { locked } = useLock();
  const [saved, setSaved] = useState(null);
  const [open, setOpen] = useState(false);
  const read = useCallback(() => voiceKey.get().then((key) => setSaved(!!key)), []);
  useEffect(() => { read(); }, [read]);

  function close() {
    setOpen(false);
    read();
  }

  return (
    <>
      <Row last={last} title="Voice notes" start={<Icon d={ICON.mic} color={COLOR.fg2} />} chevron onPress={() => setOpen(true)}
        label={saved ? "Voice notes: your OpenAI key is on this phone" : "Voice notes: add your OpenAI key"}>
        <Text style={styles.rowMeta}>{saved ? "Your OpenAI key is on this phone." : "Add your OpenAI key to record notes."}</Text>
      </Row>
      <Modal visible={open && !locked} transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={close}>
        <View style={styles.scrim}><KeyForm saved={!!saved} onSaved={close} onCancel={close} onRemoved={close} /></View>
      </Modal>
    </>
  );
}

/**
 * The microphone in the box you write a note in: a tap records, the bar shows the time, and Done puts what you said
 * at the end of the note. `onActive` says while it has the bar; `onProblem` gets what went wrong, in words.
 */
export function Dictate({ onText, onProblem, onActive }) {
  const { gate, key, pass, setGate } = useGate("idle");
  const [busy, setBusy] = useState(false);

  async function start() {
    if (busy) return;
    setBusy(true);
    const next = await pass();
    setBusy(false);
    if (next === "open") onActive(true);
    else {
      setGate("idle");
      haptic.warning();
      onProblem(next === "key" ? "Add your OpenAI key first: More, then Voice notes." : "Allow the microphone for PacedMind in your phone's settings.");
    }
  }

  function end() {
    setGate("idle");
    onActive(false);
  }

  if (gate === "open") return <BarTake openaiKey={key} onText={onText} onProblem={onProblem} onEnd={end} />;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel="Say it instead" accessibilityState={{ busy }} disabled={busy} onPress={start} hitSlop={6}
      style={({ pressed }) => [styles.mic, pressed && styles.pressed]}>
      <Icon d={ICON.mic} size={21} color={COLOR.fg2} />
    </Pressable>
  );
}

function BarTake({ openaiKey, onText, onProblem, onEnd }) {
  const take = useTake(openaiKey, (text) => {
    onText(text);
    onEnd();
  });
  const { level, phase, problem, discard } = take;
  const bar = useAnimatedStyle(() => ({ transform: [{ scaleX: 0.08 + level.get() * 0.92 }] }));

  // A take that failed says why in the box, and gives the bar back.
  const failed = phase === "failed" ? problem?.message : null;
  useEffect(() => {
    if (!failed) return;
    onProblem(failed);
    discard().then(onEnd);
    // Only when it fails: the callbacks are the box's own, new on each of its renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [failed]);

  const recording = phase === "recording";
  return (
    <View style={styles.barTake}>
      <Pressable accessibilityRole="button" accessibilityLabel="Discard the recording" onPress={() => discard().then(onEnd)} hitSlop={6}
        style={({ pressed }) => [styles.mic, pressed && styles.pressed]}>
        <Icon d={ICON.x} size={20} color={COLOR.fg2} />
      </Pressable>
      <Text style={styles.barTime} accessibilityLiveRegion="polite">{recording ? clock(take.ms) : phase === "working" ? "Writing it down…" : " "}</Text>
      <View style={styles.barLevel} importantForAccessibility="no" accessibilityElementsHidden>
        {recording && <Reanimated.View style={[styles.barLevelOn, bar]} />}
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel="Done: add it to the note" accessibilityState={{ disabled: !recording, busy: phase === "working" }}
        disabled={!recording} onPress={take.finish} hitSlop={6} style={({ pressed }) => [styles.barDone, !recording && styles.doneOff, pressed && styles.pressed]}>
        {recording ? <Icon d={ICON.check} size={20} width={2.4} color={COLOR.onLight} /> : <ActivityIndicator color={COLOR.onLight} />}
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLOR.bg },
  name: { textAlign: "center", marginLeft: 0, marginBottom: 0 },
  middle: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 36 },
  // The shape: a ring of threads your voice pulls apart (voice-ring.jsx).
  ring: { alignItems: "center", justifyContent: "center", marginVertical: -14 },
  // Whether an agent takes the note: a pill under the title, white while it does.
  agent: { ...GLASS, flexDirection: "row", alignItems: "center", gap: 7, height: 36, paddingHorizontal: 14, borderRadius: 18, maxWidth: "100%" },
  agentOn: { backgroundColor: COLOR.ink, borderColor: COLOR.ink },
  agentText: { color: COLOR.mut, fontSize: 14, fontWeight: "500", flexShrink: 1 },
  agentTextOn: { color: COLOR.onLight },
  hint: { color: COLOR.mut2, fontSize: 13.5, lineHeight: 19, textAlign: "center", marginTop: 10 },
  // The words as they're written down: four lines, the newest at the bottom.
  heard: { height: 92, alignSelf: "stretch", justifyContent: "flex-end", overflow: "hidden", marginTop: 14 },
  heardText: { color: COLOR.fg2, fontSize: 16, lineHeight: 23, textAlign: "center" },
  nextLine: { marginTop: 6 },
  madeText: { color: COLOR.mut, fontSize: 15, textAlign: "center" },
  // The same in dots: across the whole screen, past the page's own margins.
  field: { alignSelf: "center", alignItems: "center", marginHorizontal: -36, marginBottom: 34 },
  time: { color: COLOR.strong, fontSize: 40, lineHeight: 48, fontWeight: "300", fontVariant: ["tabular-nums"], letterSpacing: -0.5 },
  line: { color: COLOR.mut2, fontSize: 15, marginTop: 4 },
  problem: { color: COLOR.fg2, fontSize: 16, lineHeight: 23, textAlign: "center" },
  kept: { flex: 1, paddingHorizontal: EDGE, paddingTop: 28 },
  saidBox: { flex: 1, marginTop: 18, borderRadius: 22, backgroundColor: "#1c1c1e" },
  saidPad: { padding: 18 },
  said: { color: COLOR.fg, fontSize: 16, lineHeight: 24 },
  foot: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 28, paddingHorizontal: EDGE, paddingTop: 12 },
  footButton: { flex: 1 },
  side: { ...GLASS, width: 56, height: 56, borderRadius: 28, alignItems: "center", justifyContent: "center" },
  sideSpace: { width: 56 },
  done: { width: 78, height: 78, borderRadius: 39, alignItems: "center", justifyContent: "center", backgroundColor: COLOR.ink },
  doneOff: { opacity: 0.55 },
  pressed: { opacity: 0.7, transform: [{ scale: 0.96 }] },
  deniedTitle: { color: COLOR.strong, fontSize: 20, fontWeight: "600", textAlign: "center" },
  deniedText: { color: COLOR.mut, fontSize: 15.5, lineHeight: 22, textAlign: "center", marginTop: 8 },
  scrim: { flex: 1, backgroundColor: SCRIM },
  sheetPlace: { flex: 1, justifyContent: "flex-end" },
  keyField: { marginTop: 20 },
  keyHint: { color: COLOR.dim, fontSize: 13.5, lineHeight: 19, marginTop: 10, marginHorizontal: 4 },
  keyProblem: { color: COLOR.fg2 },
  languageLabel: { ...LABEL, marginTop: 20, marginHorizontal: 4 },
  languages: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  keyButtons: { flexDirection: "row", gap: 10, marginTop: 20 },
  remove: { marginTop: 10 },
  rowMeta: { color: COLOR.dim, fontSize: 13, marginTop: 2 },
  // In the note's box: the bar's left end, and the bar itself while it records.
  mic: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
  barTake: { flex: 1, flexDirection: "row", alignItems: "center", gap: 8 },
  barTime: { color: COLOR.fg2, fontSize: 15, fontVariant: ["tabular-nums"] },
  barLevel: { flex: 1, height: 4, borderRadius: 2, backgroundColor: "rgba(255,255,255,0.08)", overflow: "hidden" },
  barLevelOn: { flex: 1, borderRadius: 2, backgroundColor: COLOR.fg2, transformOrigin: "left" },
  barDone: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center", backgroundColor: COLOR.ink },
});
