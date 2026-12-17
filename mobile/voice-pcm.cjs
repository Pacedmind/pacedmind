"use strict";

/**
 * The arithmetic of a live voice note, apart from the phone so it can be tested: the microphone's raw sound made into
 * what OpenAI's live transcription takes, how loud your voice was each moment (for what's drawn), when a pause is long enough to
 * have a stretch written down, the pieces of text put back in order, and the same sound as a WAV file for when the
 * live connection didn't hold.
 */

/** The one format live transcription takes: 16-bit mono at this rate. */
const RATE = 24000;
/**
 * The level's range in decibels for each way of measuring: under `quiet` nothing shows whatever the room, `loud` is
 * where a voice is at its fullest to begin with, and the room's own sound is never taken to be louder than `room`.
 * PEAKS is for the recorder's readings (the loudest sample since the last one), VOICE for the live sound (the
 * energy in the band speech is in).
 */
const PEAKS = { quiet: -50, loud: -8, room: -26 };
const VOICE = { quiet: -58, loud: -20, room: -34 };
/** A moment shows once it's this far over the room's own sound, and in full at least this far over that. */
const CLEAR_DB = 7;
const SPAN_DB = 22;
/** The room's level is followed down at once (this time constant) and up slowly: fast while the take is new, then this much a second. */
const ROOM_FALL_MS = 70;
const ROOM_NEW_MS = 400;
const ROOM_RISE = 3;
/** The top of the scale comes down this much a second when you speak more quietly than it expects. */
const TOP_FALL = 1.5;
/** The band speech is in, as two filters' factors at RATE: nothing under about 200 Hz (hum, rumble), little over 3.4 kHz (hiss). */
const HIGH_PASS = 1 / (1 + (2 * Math.PI * 200) / RATE);
const LOW_PASS = 1 - Math.exp((-2 * Math.PI * 3400) / RATE);

/** A buffer of 16-bit samples as mono at RATE: channels averaged, another rate halved or drawn between its samples. */
function toRate(data, rate, channels) {
  let samples = new Int16Array(data, 0, Math.floor(data.byteLength / 2));
  if (channels === 2) {
    const mono = new Int16Array(samples.length >> 1);
    for (let i = 0; i < mono.length; i++) mono[i] = (samples[2 * i] + samples[2 * i + 1]) >> 1;
    samples = mono;
  }
  if (rate === RATE || !rate) return samples;
  if (rate === 2 * RATE) return halved(samples);
  const out = new Int16Array(Math.floor((samples.length * RATE) / rate));
  const step = rate / RATE;
  for (let i = 0; i < out.length; i++) {
    const at = i * step;
    const a = Math.floor(at);
    const b = Math.min(samples.length - 1, a + 1);
    out[i] = samples[a] + (samples[b] - samples[a]) * (at - a);
  }
  return out;
}

/** Every two samples as their average: half the rate, which is plenty for speech to be written down from. */
function halved(samples) {
  const out = new Int16Array(samples.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = (samples[2 * i] + samples[2 * i + 1]) >> 1;
  return out;
}

/**
 * How loud your voice is, apart from the room, for one take. A microphone never hears silence: the room hums and
 * hisses. So the meter keeps the room's own level (the sound's lowest lately: speech always has gaps that show it),
 * and a moment is 0 until it stands clear of that, 1 at the top of the scale, on the ear's scale (decibels) between.
 * The top follows your voice too: up at once, down slowly.
 *
 * `of(db, ms)` takes one reading in decibels that lasted `ms`; `parts(samples, count)` measures `count` equal
 * stretches of sound at RATE, only in the band speech is in, so a fan or traffic counts for little.
 */
function meter(scale) {
  let room = null;
  let top = scale.loud;
  let age = 0;
  const band = { ax: 0, ay: 0, bx: 0, by: 0, c: 0, d: 0 };

  // Lower than this the room's level changes nothing: the scale's own bottom is above it.
  const least = scale.quiet - CLEAR_DB;
  const of = (db, ms) => {
    const heard = Math.max(least, Math.min(0, db));
    if (room === null) room = Math.min(heard, scale.room);
    else if (heard < room) room += (heard - room) * Math.min(1, ms / ROOM_FALL_MS);
    else room = Math.min(heard, scale.room, room + ((age < ROOM_NEW_MS ? 40 : ROOM_RISE) * ms) / 1000);
    // A microphone gives nothing at all for a moment as it starts: the take is new until it has heard the room.
    if (heard > least) age += ms;
    const gate = Math.max(scale.quiet, room + CLEAR_DB);
    top = Math.max(gate + SPAN_DB, heard, top - (TOP_FALL * ms) / 1000);
    return Math.max(0, Math.min(1, (heard - gate) / (top - gate)));
  };

  const parts = (samples, count) => {
    const out = [];
    const size = Math.floor(samples.length / count);
    if (size < 1) return out;
    const ms = (size / RATE) * 1000;
    for (let p = 0; p < count; p++) {
      let sum = 0;
      for (let i = p * size, end = i + size; i < end; i++) {
        const x = samples[i];
        const a = HIGH_PASS * (band.ay + x - band.ax);
        band.ax = x;
        band.ay = a;
        const b = HIGH_PASS * (band.by + a - band.bx);
        band.bx = a;
        band.by = b;
        band.c += LOW_PASS * (b - band.c);
        band.d += LOW_PASS * (band.c - band.d);
        sum += band.d * band.d;
      }
      const mean = sum / size;
      out.push(of(mean > 0 ? 10 * Math.log10(mean / (32768 * 32768)) : -160, ms));
    }
    return out;
  };

  return { of, parts };
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Bytes as base64, as the live connection takes sound. */
function base64(bytes) {
  const out = [];
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out.push(B64[n >> 18], B64[(n >> 12) & 63], B64[(n >> 6) & 63], B64[n & 63]);
  }
  if (i < bytes.length) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8);
    out.push(B64[n >> 18], B64[(n >> 12) & 63], i + 1 < bytes.length ? B64[(n >> 6) & 63] : "=", "=");
  }
  return out.join("");
}

/** Samples as the bytes that go on the wire (little-endian, whatever the phone's own order). */
function bytesOf(samples) {
  const out = new Uint8Array(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    out[2 * i] = samples[i] & 255;
    out[2 * i + 1] = (samples[i] >> 8) & 255;
  }
  return out;
}

/** Chunks of 16-bit mono samples as one WAV file's bytes. */
function wav(chunks, rate) {
  let count = 0;
  for (const chunk of chunks) count += chunk.length;
  const out = new Uint8Array(44 + count * 2);
  const view = new DataView(out.buffer);
  const word = (at, text) => { for (let i = 0; i < text.length; i++) out[at + i] = text.charCodeAt(i); };
  word(0, "RIFF");
  view.setUint32(4, 36 + count * 2, true);
  word(8, "WAVE");
  word(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  word(36, "data");
  view.setUint32(40, count * 2, true);
  let at = 44;
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i++, at += 2) view.setInt16(at, chunk[i], true);
  }
  return out;
}

/** Under this a moment counts as quiet. */
const SPEECH = 0.14;
/** A pause this long after speech ends a stretch, which is then written down for good. */
const PAUSE_MS = 650;
/** A stretch is ended at the next short pause once it's this long, and wherever it is at the second length. */
const LONG_MS = 28000;
const TOO_LONG_MS = 45000;

/**
 * Decides when a stretch of speech is over: `heard(level, ms)` for each moment (how loud, how long it lasted) answers
 * true when what was said since the last answer should be written down now. Nothing is sent for silence alone.
 */
function pauses() {
  let spoken = 0;
  let quiet = 0;
  let length = 0;
  return {
    heard(level, ms) {
      length += ms;
      if (level >= SPEECH) {
        spoken += ms;
        quiet = 0;
      } else quiet += ms;
      const over = spoken >= 250 && (quiet >= PAUSE_MS || (length >= LONG_MS && quiet >= 150) || length >= TOO_LONG_MS);
      if (over) {
        spoken = 0;
        quiet = 0;
        length = 0;
      }
      return over;
    },
    /** Whether anything was said since the last stretch ended. */
    open: () => spoken > 0,
  };
}

/**
 * The text as it comes in pieces: each stretch has an id, grows by `delta`, and is replaced by its final wording on
 * `completed`. `text()` is all of it in the order the stretches began; `settled()` says every stretch has its final
 * wording (or failed, which `broken()` tells).
 */
function transcript() {
  const order = [];
  const parts = new Map();
  let broken = false;
  const part = (id) => {
    if (!parts.has(id)) {
      parts.set(id, { text: "", done: false });
      order.push(id);
    }
    return parts.get(id);
  };
  return {
    began: (id) => { part(id); },
    delta: (id, text) => {
      const p = part(id);
      if (!p.done) p.text += text;
    },
    completed: (id, text) => {
      const p = part(id);
      p.text = text;
      p.done = true;
    },
    failed: (id) => {
      part(id).done = true;
      broken = true;
    },
    text: () => order.map((id) => parts.get(id).text.trim()).filter(Boolean).join(" "),
    settled: () => order.every((id) => parts.get(id).done),
    broken: () => broken,
  };
}

module.exports = { RATE, PEAKS, VOICE, toRate, halved, meter, base64, bytesOf, wav, pauses, transcript };
