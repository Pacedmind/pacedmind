import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Canvas, Picture, Skia, createPicture } from "@shopify/react-native-skia";
import { useDerivedValue, useFrameCallback, useSharedValue } from "react-native-reanimated";
import { AGENT, AGENT_COLOR, COLOR, animateLayout, haptic, useReducedMotion } from "./theme";

/**
 * The dot display: a field of LEDs, one every PITCH points, ROWS high, as wide as the screen. It's one Skia canvas
 * drawn on the UI thread each frame (each dot's light worked out from the time), so nothing in it costs the page a
 * view, a bitmap or a render: scrolling and taps stay smooth.
 */
export const PITCH = 6;
export const ROWS = 22;
const R = 2.05;
const OFF = "#141416";
const DARK = "#2a2a2e";
const BASE = "#1e1e21";
const WAVE = "#c9d5f0";
/** How long each screen stays before the next. */
const DWELL = 11000;

/** Every colour a dot can take, by index (the canvas looks them up by number). */
const PALETTE = [COLOR.strong, COLOR.fg, COLOR.dim, COLOR.faint, DARK, COLOR.lineStrong, BASE, COLOR.accent, AGENT_COLOR.claude, AGENT_COLOR.codex, WAVE];
const INK = Object.fromEntries(PALETTE.map((c, i) => [c, i]));
const ACCENT = INK[COLOR.accent];
const LINE = INK[COLOR.lineStrong];
const WAVE_INK = INK[WAVE];

// A 5×7 dot font: each row of a glyph, left to right.
const GLYPHS = {
  A: "01110 10001 10001 11111 10001 10001 10001", B: "11110 10001 10001 11110 10001 10001 11110",
  C: "01110 10001 10000 10000 10000 10001 01110", D: "11110 10001 10001 10001 10001 10001 11110",
  E: "11111 10000 10000 11110 10000 10000 11111", F: "11111 10000 10000 11110 10000 10000 10000",
  G: "01110 10001 10000 10111 10001 10001 01111", H: "10001 10001 10001 11111 10001 10001 10001",
  I: "01110 00100 00100 00100 00100 00100 01110", J: "00111 00010 00010 00010 00010 10010 01100",
  K: "10001 10010 10100 11000 10100 10010 10001", L: "10000 10000 10000 10000 10000 10000 11111",
  M: "10001 11011 10101 10101 10001 10001 10001", N: "10001 11001 10101 10011 10001 10001 10001",
  O: "01110 10001 10001 10001 10001 10001 01110", P: "11110 10001 10001 11110 10000 10000 10000",
  Q: "01110 10001 10001 10001 10101 10010 01101", R: "11110 10001 10001 11110 10100 10010 10001",
  S: "01111 10000 10000 01110 00001 00001 11110", T: "11111 00100 00100 00100 00100 00100 00100",
  U: "10001 10001 10001 10001 10001 10001 01110", V: "10001 10001 10001 10001 10001 01010 00100",
  W: "10001 10001 10001 10101 10101 10101 01010", X: "10001 10001 01010 00100 01010 10001 10001",
  Y: "10001 10001 01010 00100 00100 00100 00100", Z: "11111 00001 00010 00100 01000 10000 11111",
  0: "01110 10001 10001 10001 10001 10001 01110", 1: "00100 01100 00100 00100 00100 00100 01110",
  2: "01110 10001 00001 00010 00100 01000 11111", 3: "11111 00010 00100 00010 00001 10001 01110",
  4: "00010 00110 01010 10010 11111 00010 00010", 5: "11111 10000 11110 00001 00001 10001 01110",
  6: "00110 01000 10000 11110 10001 10001 01110", 7: "11111 00001 00010 00100 01000 01000 01000",
  8: "01110 10001 10001 01110 10001 10001 01110", 9: "01110 10001 10001 01111 00001 00010 01100",
  ":": "000 000 010 000 010 000 000", "+": "00000 00100 00100 11111 00100 00100 00000",
  " ": "000 000 000 000 000 000 000",
};
const glyph = (ch) => (GLYPHS[ch] ?? GLYPHS[" "]).split(" ");

export function textWidth(text, scale = 1) {
  return [...text].reduce((w, ch) => w + (glyph(ch)[0].length + 1) * scale, 0) - scale;
}

/** The lit cells of `text` from (col0, row0), each font pixel scale×scale dots. */
export function textCells(text, scale, col0, row0, color) {
  const cells = [];
  let col = col0;
  for (const ch of String(text).toUpperCase()) {
    const rows = glyph(ch);
    rows.forEach((row, r) => [...row].forEach((bit, c) => {
      if (bit !== "1") return;
      for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) cells.push({ c: col + c * scale + dx, r: row0 + r * scale + dy, color });
    }));
    col += (rows[0].length + 1) * scale;
  }
  return cells;
}

/** A stable scatter: the same number for the same cell every time, 0 to 1. */
function hash(c, r, seed) {
  "worklet";
  let h = Math.imul(c + 1, 73856093) ^ Math.imul(r + 1, 19349663) ^ Math.imul(seed + 1, 83492791);
  h = Math.imul(h ^ (h >>> 13), 0x5bd1e995);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

const pad = (n) => String(n).padStart(2, "0");
const minutes = (s) => Number(s.slice(11, 13)) * 60 + Number(s.slice(14, 16));

/** Screen: what's left today, big, with how much of the day's list is done. */
function leftScreen(cols, left, total) {
  const big = String(left);
  const words = Math.max(textWidth("LEFT"), textWidth(`OF ${total}`));
  const scale = 2 + textWidth(big, 3) + 4 + words <= cols - 2 ? 3 : 2;
  const tx = 2 + textWidth(big, scale) + 4;
  const cells = [
    ...textCells(big, scale, 2, scale === 3 ? 0 : 3, COLOR.strong),
    ...textCells("LEFT", 1, tx, 3, COLOR.fg),
    ...textCells(`OF ${total}`, 1, tx, 12, COLOR.dim),
  ];
  const n = cols - 3 - tx + 1;
  const lit = total ? Math.round((n * (total - left)) / total) : n;
  for (let i = 0; i < n; i++) cells.push({ c: tx + i, r: 20, color: i < lit ? COLOR.fg : DARK });
  return { cells, pulse: left > 0 && lit < n ? { c: tx + lit, r: 20 } : null };
}

/** Screen: the day, a column per slice of time; the calendar's blocks, what's past dimmer, now in navy. */
function dayScreen(cols, events, now) {
  const a = 2;
  const b = cols - 3;
  const span = b - a + 1;
  const timed = (events ?? []).filter((e) => e.start?.length > 10);
  const at = now.getHours() * 60 + now.getMinutes();
  let from = Math.min(8 * 60, Math.floor(at / 60) * 60);
  let to = Math.max(20 * 60, Math.ceil((at + 1) / 60) * 60);
  for (const e of timed) {
    from = Math.min(from, Math.floor(minutes(e.start) / 60) * 60);
    to = Math.max(to, Math.ceil(minutes(e.end ?? e.start) / 60) * 60);
  }
  to = Math.min(to, 24 * 60);
  const col = (m) => a + Math.min(span - 1, Math.max(0, Math.floor(((m - from) / (to - from)) * span)));
  const nowCol = col(at);
  const cells = textCells(`${pad(now.getHours())}:${pad(now.getMinutes())}`, 1, 2, 0, COLOR.accent);
  for (const e of timed) {
    const start = minutes(e.start);
    const end = e.end?.length > 10 ? minutes(e.end) : start + 30;
    const color = end <= at || e.done ? COLOR.faint : COLOR.fg;
    for (let c = col(start); c <= Math.max(col(start), col(end) - 1); c++) for (let r = 12; r <= 17; r++) cells.push({ c, r, color });
  }
  for (let h = Math.ceil(from / 60); h <= to / 60; h++) cells.push({ c: col(h * 60), r: 19, color: DARK });
  for (let c = a; c <= b; c++) cells.push({ c, r: 20, color: c <= nowCol ? COLOR.lineStrong : BASE });
  for (let r = 9; r <= 20; r++) cells.push({ c: nowCol, r, color: COLOR.accent });
  const next = timed.find((e) => minutes(e.start) > at);
  if (next) {
    const text = next.start.slice(11, 16);
    cells.push(...textCells(text, 1, b - textWidth(text) + 1, 0, COLOR.dim));
  }
  return { cells, pulse: { c: nowCol, r: 9 } };
}

/** How long an agent has been at it: 04:12, then 1H04 past the hour. */
function elapsed(since, now) {
  const s = Math.max(0, Math.floor((now - since) / 1000));
  return s < 3600 ? `${pad(Math.floor(s / 60))}:${pad(s % 60)}` : `${Math.floor(s / 3600)}H${pad(Math.floor((s % 3600) / 60))}`;
}

/** Screen: the agent at work, its name in its colour, how long, and (below, live) its activity. */
function agentScreen(cols, agent, count, now) {
  const name = (AGENT[agent.agent] ?? "Agent").split(" ")[0];
  const color = AGENT_COLOR[agent.agent] ?? COLOR.fg;
  const cells = textCells(name, 1, 2, 0, color);
  if (agent.waiting) cells.push(...textCells("WAITS", 1, 2, 9, COLOR.accent));
  else if (agent.since) cells.push(...textCells(elapsed(agent.since, now), 1, 2, 9, COLOR.strong));
  else cells.push(...textCells("AT WORK", 1, 2, 9, COLOR.strong));
  if (count > 1) {
    const more = `+${count - 1}`;
    cells.push(...textCells(more, 1, cols - 3 - textWidth(more) + 1, 0, COLOR.dim));
  }
  return { cells, pulse: agent.waiting ? { c: cols - 3, r: 21 } : null, activity: agent.waiting ? null : INK[color] ?? INK[COLOR.fg] };
}

/** A screen as the canvas reads it: plain arrays of each dot's centre, colour and its own random number. */
function pack({ cells, pulse, activity = null }, seed) {
  const out = { x: [], y: [], k: [], s: [], pulse: null, activity };
  for (const d of cells) {
    out.x.push(d.c * PITCH + PITCH / 2);
    out.y.push(d.r * PITCH + PITCH / 2);
    out.k.push(INK[d.color] ?? INK[COLOR.fg]);
    out.s.push(hash(d.c, d.r, seed));
  }
  if (pulse) out.pulse = { x: pulse.c * PITCH + PITCH / 2, y: pulse.r * PITCH + PITCH / 2 };
  return out;
}

// What a dot does when it comes on, as LEDs do when they're fed: a stutter, then steady (one step each 45 ms).
const STUTTER = [1, 0.15, 0.95, 0.35, 1, 0.7, 1];

/** A dot of the screen coming on: dark until its moment, a stutter, then a slow breath of its own. */
function lightIn(since, s, t) {
  "worklet";
  const local = since - s * 650;
  if (local < 0) return 0;
  const step = Math.floor(local / 45);
  if (step < STUTTER.length) return STUTTER[(step + Math.floor(s * 13)) % STUTTER.length];
  return 0.88 + 0.12 * Math.sin(t / (700 + 900 * s) + s * 40);
}

/** A dot of the screen going out: each at its own moment in the first 300 ms. */
function lightOut(since, s) {
  "worklet";
  const local = since - s * 300;
  if (local < 0) return 1;
  if (local < 45) return 0.3;
  if (local < 90) return 0.6;
  if (local < 150) return 0.15;
  return 0;
}

/**
 * Today's dot display, across the whole width: what's left, the day, and the agent at work (when one is), one screen
 * at a time, each coming on dot by dot at random. A tap sends a wave through the dots. `right` sits at the end of the
 * page markers under it. `awake` is whether Home is in front: the canvas stops drawing when it isn't.
 */
export function DotDisplay({ width, left, total, events, live, start, awake = true, right }) {
  const reduced = useReducedMotion();
  const cols = Math.floor(width / PITCH);
  const w = cols * PITCH;
  const h = ROWS * PITCH;
  const [now, setNow] = useState(() => new Date());
  const [current, setCurrent] = useState(0);
  const agent = live?.find((s) => s.waiting) ?? live?.[0] ?? null;
  const screens = ["left", "day", ...(agent ? ["agent"] : [])];
  const showing = screens[Math.min(current, screens.length - 1)];

  // The clock: each second while the agent's screen shows, else each 15 seconds (and as each screen comes on).
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), showing === "agent" ? 1000 : 15000);
    return () => clearInterval(timer);
  }, [showing]);

  function go(next) {
    setNow(new Date());
    setCurrent(next);
  }

  // On to the next screen now and then (not when the system asks for less motion: then the markers do).
  useEffect(() => {
    if (!start || !awake || reduced || screens.length < 2) return undefined;
    const timer = setTimeout(() => go((current + 1) % screens.length), current === 0 ? DWELL + 1500 : DWELL);
    return () => clearTimeout(timer);
  }, [start, awake, reduced, current, screens.length]);

  const minute = `${now.getHours()}:${now.getMinutes()}`;
  const packed = useMemo(() => {
    if (showing === "left") return pack(leftScreen(cols, left, total), 1);
    if (showing === "day") return pack(dayScreen(cols, events, now), 2);
    return agent ? pack(agentScreen(cols, agent, live.length, now), 3) : null;
    // The day's screen changes by the minute, the agent's by the second.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showing, cols, left, total, events, agent, live, showing === "agent" ? now : minute]);

  // What the canvas draws, handed over whole: `gen` goes up as the screen changes (the canvas notes the moment).
  const scene = useSharedValue({ gen: 0, cur: null, prev: null });
  const tap = useSharedValue({ n: 0, c: 0, r: 0 });
  const shown = useRef({ gen: 0, name: null, cur: null });
  useEffect(() => {
    if (!start) return;
    const s = shown.current;
    if (s.name !== showing) {
      s.gen += 1;
      s.prev = s.cur;
      s.name = showing;
    }
    s.cur = packed;
    scene.set({ gen: s.gen, cur: packed, prev: s.prev });
  }, [start, showing, packed, scene]);

  // The clock the canvas draws by, and the moments it noted (when the screen changed, when you tapped).
  const time = useSharedValue(0);
  const seenGen = useSharedValue(0);
  const shownAt = useSharedValue(0);
  const seenTap = useSharedValue(0);
  const tapAt = useSharedValue(-1e9);
  const frames = useFrameCallback((frame) => {
    "worklet";
    const t = frame.timestamp;
    if (seenGen.get() !== scene.get().gen) {
      seenGen.set(scene.get().gen);
      shownAt.set(t);
    }
    if (seenTap.get() !== tap.get().n) {
      seenTap.set(tap.get().n);
      tapAt.set(t);
    }
    time.set(t);
  }, false);
  useEffect(() => {
    frames.setActive(!!start && awake && !reduced);
  }, [frames, start, awake, reduced]);

  // The dark dots, drawn once.
  const grid = useMemo(() => createPicture((canvas) => {
    const paint = Skia.Paint();
    paint.setAntiAlias(true);
    paint.setColor(Skia.Color(OFF));
    for (let c = 0; c < cols; c++) for (let r = 0; r < ROWS; r++) canvas.drawCircle(c * PITCH + PITCH / 2, r * PITCH + PITCH / 2, R, paint);
  }, { width: w, height: h }), [cols, w, h]);

  const still = reduced;
  const lit = useDerivedValue(() => createPicture((canvas) => {
    const t = time.get();
    const s = scene.get();
    const since = still ? 1e9 : t - shownAt.get();
    const paints = [];
    const paint = (k) => {
      if (!paints[k]) {
        const p = Skia.Paint();
        p.setAntiAlias(true);
        p.setColor(Skia.Color(PALETTE[k]));
        paints[k] = p;
      }
      return paints[k];
    };
    const dots = (screen, light) => {
      for (let i = 0; i < screen.x.length; i++) {
        const a = light(screen.s[i]);
        if (a <= 0.02) continue;
        const p = paint(screen.k[i]);
        p.setAlphaf(a);
        canvas.drawCircle(screen.x[i], screen.y[i], R, p);
      }
    };

    // The screen going out, then the one coming on.
    if (s.prev && !still && since < 400) dots(s.prev, (seed) => lightOut(since, seed));
    if (s.cur) {
      dots(s.cur, (seed) => (still ? 1 : lightIn(since, seed, t)));
      // Its navy dot, beating.
      if (s.cur.pulse && since > 700) {
        const p = paint(ACCENT);
        p.setAlphaf(still ? 1 : 0.3 + 0.7 * (0.5 + 0.5 * Math.sin(t / 175)));
        canvas.drawCircle(s.cur.pulse.x, s.cur.pulse.y, R + 0.35, p);
      }
      // The agent at work: an equaliser along the bottom rows in its colour, its levels jumping at random.
      if (s.cur.activity !== null && s.cur.activity !== undefined && !still && since > 500) {
        const p = paint(s.cur.activity);
        const step = Math.floor(t / 150);
        for (let c = 2; c < cols - 2; c++) {
          const level = 1 + Math.floor(hash(c, step, 7) * hash(c, step, 8) * 4.6);
          for (let k = 0; k < level; k++) {
            p.setAlphaf(1 - k * 0.2);
            canvas.drawCircle(c * PITCH + PITCH / 2, (21 - k) * PITCH + PITCH / 2, R, p);
          }
        }
      }
    }
    if (still) return;

    // Stray dots lighting for a moment here and there, so the dark field is never dead.
    for (let k = 0; k < 6; k++) {
      const period = 2300 + k * 830;
      const at = t + k * 977;
      const local = at % period;
      if (local > 520) continue;
      const n = Math.floor(at / period);
      const c = Math.floor(hash(k, n, 5) * cols);
      const r = Math.floor(hash(k, n, 6) * ROWS);
      const p = paint(k === 0 ? ACCENT : LINE);
      p.setAlphaf(local < 60 ? local / 60 : 1 - (local - 60) / 460);
      canvas.drawCircle(c * PITCH + PITCH / 2, r * PITCH + PITCH / 2, R, p);
    }

    // A tap: a ring of light running out from the finger through every dot, growing them as it passes, fading as it goes.
    const waved = t - tapAt.get();
    if (waved >= 0 && waved < 1500) {
      const front = waved * 0.075;
      const tc = tap.get().c;
      const tr = tap.get().r;
      const fade = 1 - waved / 1500;
      const p = paint(WAVE_INK);
      for (let c = 0; c < cols; c++) {
        for (let r = 0; r < ROWS; r++) {
          const d = Math.hypot(c - tc, r - tr);
          const x = d - front;
          if (x > 3 || x < -4) continue;
          const i = Math.exp(-(x * x) / 2.4) * fade * Math.max(0.25, 1 - d / 90);
          if (i < 0.04) continue;
          p.setAlphaf(i);
          canvas.drawCircle(c * PITCH + PITCH / 2, r * PITCH + PITCH / 2, R + 0.9 * i, p);
        }
      }
    }
  }, { width: w, height: h }));

  function onTap(e) {
    const { locationX, locationY } = e.nativeEvent;
    haptic.select();
    const n = tap.get().n + 1;
    tap.set({ n, c: Math.round(locationX / PITCH - 0.5), r: Math.round(locationY / PITCH - 0.5) });
  }

  function pick(i) {
    haptic.select();
    animateLayout();
    go(i);
  }

  const label = [`${left} left of ${total}`, agent && `${AGENT[agent.agent] ?? "An agent"} ${agent.waiting ? "waits for you" : "is working"}`].filter(Boolean).join(". ");
  return (
    <View>
      <Pressable onPress={onTap} accessibilityRole="image" accessibilityLabel={label} style={{ width, height: h, alignItems: "center" }}>
        <Canvas style={{ width: w, height: h }} pointerEvents="none">
          <Picture picture={grid} />
          <Picture picture={lit} />
        </Canvas>
      </Pressable>
      <View style={styles.markers}>
        {screens.map((name, i) => (
          <Pressable key={name} onPress={() => pick(i)} hitSlop={10} accessibilityRole="button" accessibilityLabel={`Show ${name === "left" ? "what's left" : name === "day" ? "the day" : "the agent"}`}>
            <View style={[styles.marker, showing === name && styles.markerOn]} />
          </Pressable>
        ))}
        <View style={styles.markersEnd}>{right}</View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  markers: { flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 20, marginTop: 12, minHeight: 28 },
  marker: { width: 5, height: 5, borderRadius: 3, backgroundColor: DARK },
  markerOn: { width: 18, backgroundColor: COLOR.accent },
  markersEnd: { flex: 1, alignItems: "flex-end" },
});
