/* eslint-disable @typescript-eslint/no-require-imports */
const test = require("node:test");
const assert = require("node:assert/strict");
const { RATE, PEAKS, VOICE, toRate, halved, meter, base64, bytesOf, wav, pauses, transcript } = require("../voice-pcm.cjs");
const { sorted, sortPrompt, SCHEMA } = require("../voice-route.cjs");

const tone = (count, peak) => Int16Array.from({ length: count }, (_, i) => (i % 2 ? peak : -peak));

test("sound at the live rate passes as it is; twice the rate is halved; stereo becomes mono", () => {
  const same = tone(2400, 1000);
  assert.equal(toRate(same.buffer, RATE, 1).length, 2400);
  assert.equal(toRate(tone(4800, 1000).buffer, 2 * RATE, 1).length, 2400);
  const stereo = Int16Array.from([100, 300, -100, -300]);
  assert.deepEqual([...toRate(stereo.buffer, RATE, 2)], [200, -200]);
  // 16 kHz comes out at one and a half times as many samples.
  assert.equal(toRate(tone(1600, 500).buffer, 16000, 1).length, 2400);
  assert.deepEqual([...halved(Int16Array.from([10, 20, 30, 50]))], [15, 40]);
});

/** A tenth of a second of sound at RATE: a steady noise of the given size, and a voice-like tone on top when `voice` is set. */
function moment(noise, voice, seed) {
  let n = seed * 2654435761 % 4294967296;
  return Int16Array.from({ length: RATE / 10 }, (_, i) => {
    n = (n * 1664525 + 1013904223) % 4294967296;
    const hiss = (n / 4294967296 - 0.5) * 2 * noise;
    return Math.round(hiss + (voice ? voice * Math.sin((2 * Math.PI * 440 * i) / RATE) : 0));
  });
}

test("the room's own sound doesn't show, and a voice over it does", () => {
  const hears = meter(VOICE);
  // Two seconds of a noisy room: after the first moments, nothing shows.
  let room = [];
  for (let i = 0; i < 20; i++) room = hears.parts(moment(900, 0, i + 1), 4);
  assert.ok(room.every((level) => level < 0.05), `room shows ${room}`);
  // Then a voice: it shows clearly, and the room is quiet again once it stops.
  const spoken = hears.parts(moment(900, 9000, 99), 4);
  assert.ok(spoken.at(-1) > 0.6, `voice shows ${spoken}`);
  let after = [];
  for (let i = 0; i < 5; i++) after = hears.parts(moment(900, 0, 200 + i), 4);
  assert.ok(after.every((level) => level < 0.05), `after shows ${after}`);
  assert.deepEqual(hears.parts(new Int16Array(2), 4), []);
});

test("a hum under the band of speech counts for little", () => {
  const hum = Int16Array.from({ length: RATE / 10 }, (_, i) => Math.round(12000 * Math.sin((2 * Math.PI * 50 * i) / RATE)));
  const hears = meter(VOICE);
  let levels = [];
  for (let i = 0; i < 3; i++) levels = hears.parts(hum, 4);
  assert.ok(levels.every((level) => level < 0.05), `hum shows ${levels}`);
});

test("the recorder's readings: silence is zero, a steady room fades out, a voice fills the scale", () => {
  const hears = meter(PEAKS);
  assert.equal(hears.of(-160, 40), 0);
  let level = 1;
  for (let i = 0; i < 100; i++) level = hears.of(-38, 40);
  assert.equal(level, 0);
  assert.ok(hears.of(-12, 40) > 0.75);
  // Two seconds without a gap don't talk the room's level up to the voice's own.
  for (let i = 0; i < 50; i++) level = hears.of(-12, 40);
  assert.ok(level > 0.5, `a held voice shows ${level}`);
});

test("base64 matches Node's for every tail length", () => {
  for (const length of [0, 1, 2, 3, 4, 5, 4800]) {
    const bytes = Uint8Array.from({ length }, (_, i) => (i * 37) % 256);
    assert.equal(base64(bytes), Buffer.from(bytes).toString("base64"));
  }
  assert.deepEqual([...bytesOf(Int16Array.from([1, -2]))], [1, 0, 254, 255]);
});

test("a WAV file says what it holds", () => {
  const file = wav([Int16Array.from([1, 2]), Int16Array.from([-3])], 12000);
  const view = new DataView(file.buffer);
  assert.equal(file.length, 44 + 6);
  assert.equal(Buffer.from(file.subarray(0, 4)).toString(), "RIFF");
  assert.equal(view.getUint32(24, true), 12000);
  assert.equal(view.getUint32(40, true), 6);
  assert.equal(view.getInt16(48, true), -3);
});

test("a stretch ends at a pause after speech, never on silence alone", () => {
  const p = pauses();
  for (let i = 0; i < 40; i++) assert.equal(p.heard(0, 100), false);
  for (let i = 0; i < 5; i++) assert.equal(p.heard(0.6, 100), false);
  assert.equal(p.open(), true);
  const ends = [];
  for (let i = 0; i < 8; i++) ends.push(p.heard(0.02, 100));
  assert.equal(ends.indexOf(true), 6);
  assert.equal(p.open(), false);
  // Speaking on without a pause still ends a stretch in the end.
  let at = 0;
  while (!p.heard(0.7, 100)) at += 1;
  assert.ok(at >= 440 && at <= 450);
});

test("the text is the stretches in the order they began, each with its final wording", () => {
  const t = transcript();
  t.delta("a", "Buy ");
  t.delta("a", "mil");
  t.began("b");
  assert.equal(t.text(), "Buy mil");
  assert.equal(t.settled(), false);
  t.completed("a", "Buy milk.");
  t.delta("a", " ignored");
  t.delta("b", "Call Anna");
  assert.equal(t.text(), "Buy milk. Call Anna");
  t.completed("b", "Call Anna.");
  assert.equal(t.settled(), true);
  assert.equal(t.broken(), false);
  t.failed("c");
  assert.equal(t.broken(), true);
});

test("the sorter's answer is checked before anything is made of it", () => {
  const today = "2026-12-17";
  assert.deepEqual(sorted('{"kind":"note","tasks":[]}', today), { kind: "note", tasks: [] });
  assert.deepEqual(sorted({ kind: "agent", tasks: [{ title: "x", day: null, time: null }] }, today), { kind: "agent", tasks: [] });
  assert.deepEqual(sorted({ kind: "tasks", tasks: [
    { title: "  Buy   milk ", day: "2026-12-18", time: "09:30" },
    { title: "Old", day: "2026-12-01", time: "10:00" },
    { title: "Never", day: "2026-02-31", time: "25:00" },
    { title: "", day: null, time: null },
  ] }, today), { kind: "tasks", tasks: [
    { title: "Buy milk", day: "2026-12-18", time: "09:30" },
    { title: "Old", day: null, time: null },
    { title: "Never", day: null, time: null },
  ] });
  assert.deepEqual(sorted({ kind: "tasks", tasks: [] }, today), { kind: "agent", tasks: [] });
  assert.equal(sorted("not json", today), null);
  assert.equal(sorted({ kind: "delete everything" }, today), null);
  assert.equal(sorted(null, today), null);
});

test("the question names the day, and the answer's shape is closed", () => {
  assert.match(sortPrompt({ day: "2026-12-17", weekday: "Thursday", time: "16:40" }), /Thursday, 2026-12-17, 16:40/);
  assert.equal(SCHEMA.additionalProperties, false);
  assert.equal(SCHEMA.properties.tasks.items.additionalProperties, false);
});
