import { useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { PanResponder, Pressable, StyleSheet, View } from "react-native";
import { Canvas, Picture, Skia, createPicture } from "@shopify/react-native-skia";
import { useDerivedValue, useFrameCallback, useSharedValue } from "react-native-reanimated";
import { AGENT, AGENT_COLOR, COLOR, SWIPE_FAR, animateLayout, haptic, useReducedMotion } from "./theme";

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
// The shimmer needs about 30 updates per second, even on a high-refresh display.
const SHIMMER_FRAME_MS = 1000 / 30 - 1;

/** Every colour a dot can take, by index (the canvas looks them up by number). */
const PALETTE = [COLOR.strong, COLOR.fg, COLOR.dim, COLOR.faint, DARK, COLOR.lineStrong, BASE, COLOR.accent, AGENT_COLOR.claude, AGENT_COLOR.codex, WAVE, COLOR.danger];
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

// Where a screen draws: from column A to right(cols), both included, so its text starts and ends on the page's edges.
const A = 2;
const right = (cols) => cols - 3;
const room = (cols) => cols - 4;

/** `text` cut letter by letter until it fits `width` columns at `scale`. */
function fit(text, width, scale = 1) {
  let s = text;
  while (s && textWidth(s, scale) > width) s = s.slice(0, -1).trimEnd();
  return s;
}

/**
 * A number, big, with two short lines beside it (the first brighter), at the biggest size where both fit side by
 * side; else the number big on its own and the words on one line under it. `tx` is where the words start beside it
 * (null when they went under), so a screen can draw more there.
 */
function figure(cols, big, first, second, color) {
  const W = room(cols);
  const words = Math.max(textWidth(first), second ? textWidth(second) : 0);
  for (const scale of [3, 2]) {
    const bw = textWidth(big, scale);
    if (bw + 4 + words > W) continue;
    const tx = A + bw + 4;
    return {
      tx,
      cells: [
        ...textCells(big, scale, A, scale === 3 ? 0 : 3, color),
        ...textCells(first, 1, tx, 3, COLOR.fg),
        ...(second ? textCells(second, 1, tx, 12, COLOR.dim) : []),
      ],
    };
  }
  const scale = textWidth(big, 2) <= W ? 2 : 1;
  const line = fit(`${first}${second ? ` ${second}` : ""}`, W);
  return { tx: null, cells: [...textCells(big, scale, A, 0, color), ...textCells(line, 1, A, 15, COLOR.fg)] };
}

/**
 * Screen: what's left today, big, with how much of the day's list is done as a row of dots. `bar` is the stretch of
 * that row the next card fills: it lights as you drag a card toward done (DotDisplay's `drag`).
 */
function leftScreen(cols, left, total) {
  const { tx, cells } = figure(cols, String(left), "LEFT", left === total ? "TODAY" : `OF ${total}`, COLOR.strong);
  if (tx === null) return { cells, pulse: null, bar: null };
  const n = right(cols) - tx + 1;
  const done = total - left;
  const lit = total ? Math.round((n * done) / total) : n;
  const next = total ? Math.round((n * Math.min(total, done + 1)) / total) : n;
  for (let i = 0; i < n; i++) cells.push({ c: tx + i, r: 20, color: i < lit ? COLOR.fg : DARK });
  return {
    cells,
    pulse: left > 0 && lit < n ? { c: tx + lit, r: 20 } : null,
    bar: left > 0 && lit < n ? { from: tx + lit, to: tx + Math.max(lit, next - 1), r: 20 } : null,
  };
}

/** Screen: the day, a column per slice of time; the calendar's blocks, what's past dimmer, now in navy. */
function dayScreen(cols, events, now) {
  const a = A;
  const b = right(cols);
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
  const clock = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
  const cells = textCells(clock, 1, a, 0, COLOR.accent);
  for (const e of timed) {
    const start = minutes(e.start);
    const end = e.end?.length > 10 ? minutes(e.end) : start + 30;
    const color = end <= at || e.done ? COLOR.faint : COLOR.fg;
    for (let c = col(start); c <= Math.max(col(start), col(end) - 1); c++) for (let r = 12; r <= 17; r++) cells.push({ c, r, color });
  }
  for (let h = Math.ceil(from / 60); h <= to / 60; h++) cells.push({ c: col(h * 60), r: 19, color: DARK });
  for (let c = a; c <= b; c++) cells.push({ c, r: 20, color: c <= nowCol ? COLOR.lineStrong : BASE });
  // Now's column over whatever is under it (one dot per place, so none flickers twice).
  const under = cells.filter((d) => !(d.c === nowCol && d.r >= 9));
  under.push(...Array.from({ length: 12 }, (_, i) => ({ c: nowCol, r: 9 + i, color: COLOR.accent })));
  cells.length = 0;
  cells.push(...under);
  const next = timed.find((e) => minutes(e.start) > at);
  if (next) {
    const text = next.start.slice(11, 16);
    // Only when it clears the clock on the left.
    if (textWidth(clock) + 6 + textWidth(text) <= span) cells.push(...textCells(text, 1, b - textWidth(text) + 1, 0, COLOR.dim));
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
  const more = count > 1 ? `+${count - 1}` : "";
  const cells = textCells(fit(name, room(cols) - (more ? textWidth(more) + 6 : 0)), 1, A, 0, color);
  if (agent.waiting) cells.push(...textCells("WAITS", 1, A, 9, COLOR.accent));
  else if (agent.since) cells.push(...textCells(elapsed(agent.since, now), 1, A, 9, COLOR.strong));
  else cells.push(...textCells("AT WORK", 1, A, 9, COLOR.strong));
  if (more) cells.push(...textCells(more, 1, right(cols) - textWidth(more) + 1, 0, COLOR.dim));
  return { cells, pulse: agent.waiting ? { c: right(cols), r: 20 } : null, activity: agent.waiting ? null : INK[color] ?? INK[COLOR.fg] };
}

/** Text the dot font can draw: accents dropped (ą → A, ł → L), anything else a space. */
function plain(text) {
  const s = String(text).normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[łŁ]/g, "L").replace(/ß/g, "SS").toUpperCase();
  return [...s].map((ch) => (GLYPHS[ch] ? ch : " ")).join("").replace(/ +/g, " ").trim();
}

/** A number, big, with two words beside it (the first brighter): what's overdue, what's in the Inbox. */
function countScreen(cols, n, first, second, color) {
  return { cells: figure(cols, String(n), first, second, color).cells, pulse: null };
}

/** Screen: the next thing in the calendar today: how long until it (or that it's on now), its time and its name. */
function nextScreen(cols, event, now) {
  const W = room(cols);
  const at = now.getHours() * 60 + now.getMinutes();
  const start = minutes(event.start);
  const on = start <= at;
  const wait = start - at;
  const big = on ? "NOW" : wait >= 60 ? `${Math.floor(wait / 60)}H${pad(wait % 60)}` : `${wait}M`;
  const scale = textWidth(big, 2) <= W ? 2 : 1;
  const cells = textCells(big, scale, A, 0, on ? COLOR.accent : COLOR.strong);
  const when = on ? (event.end?.length > 10 ? `TO ${event.end.slice(11, 16)}` : "") : event.start.slice(11, 16);
  const title = plain(event.title);
  // Its time at the top right when that clears the big text, else at the start of its name's line.
  if (when && textWidth(big, scale) + 6 + textWidth(when) <= W) {
    cells.push(...textCells(when, 1, right(cols) - textWidth(when) + 1, 0, COLOR.dim));
    cells.push(...textCells(fit(title, W), 1, A, 15, COLOR.fg));
  } else {
    const lead = when ? textWidth(when) + 4 : 0;
    if (when) cells.push(...textCells(when, 1, A, 15, COLOR.dim));
    cells.push(...textCells(fit(title, W - lead), 1, A + lead, 15, COLOR.fg));
  }
  return { cells, pulse: on ? { c: right(cols), r: 6 } : null };
}

/** Screen: the time, big, and the day under it. */
function clockScreen(cols, now) {
  const W = room(cols);
  const time = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
  const scale = textWidth(time, 2) <= W ? 2 : 1;
  const cells = textCells(time, scale, A, 0, COLOR.strong);
  const day = now.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }).replace(/,/g, "");
  cells.push(...textCells(fit(plain(day), W), 1, A, 15, COLOR.dim));
  return { cells, pulse: { c: A + textWidth(time.slice(0, 2), scale) + scale, r: scale === 2 ? 4 : 2 } };
}

/**
 * A screen as the canvas reads it: plain arrays of each dot's centre, colour and its own random number. Screens are
 * laid out two columns narrower than the display and drawn one column in, so their text starts on the page's edge.
 */
const X = (c) => (c + 1) * PITCH + PITCH / 2;
const Y = (r) => r * PITCH + PITCH / 2;
function pack({ cells, pulse, activity = null, bar = null }, seed) {
  const out = { x: [], y: [], k: [], s: [], pulse: null, activity, bar: null };
  for (const d of cells) {
    out.x.push(X(d.c));
    out.y.push(Y(d.r));
    out.k.push(INK[d.color] ?? INK[COLOR.fg]);
    out.s.push(hash(d.c, d.r, seed));
  }
  if (pulse) out.pulse = { x: X(pulse.c), y: Y(pulse.r) };
  if (bar) out.bar = { x: X(bar.from), n: bar.to - bar.from + 1, y: Y(bar.r) };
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
 * Today's dot display, across the whole width: what's left, the day, the next event, the agent at work, what's
 * overdue, the Inbox and the time, one screen at a time, each coming on dot by dot at random once the one before has
 * gone out. A tap sends a wave through the dots, a swipe sideways goes to the next screen or back. `right` sits at
 * the end of the page markers under it. `awake` is whether Home is in front: the canvas stops drawing when it isn't.
 *
 * It answers the cards under it: `drag` ({ x, y }, shared values the deck keeps at where its top card is) lights the
 * stretch of the done row the card would fill, toward done in white, tomorrow in grey, Execute in navy; and
 * `ref.current.show("left")` brings that screen up as a drag starts.
 */
export function DotDisplay({ ref, width, left, total, overdue = 0, inbox = 0, events, live, start, awake = true, right: end, drag }) {
  const reduced = useReducedMotion();
  const cols = Math.floor(width / PITCH);
  const w = cols * PITCH;
  const h = ROWS * PITCH;
  const [now, setNow] = useState(() => new Date());
  const [current, setCurrent] = useState(0);
  const agent = live?.find((s) => s.waiting) ?? live?.[0] ?? null;
  const nowStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
  const next = events?.find((e) => !e.done && e.start?.length > 10 && (e.end ?? e.start) > nowStr) ?? null;
  // The screens it has today, in order: only the ones with something to say.
  const screens = [
    "left", "day", ...(next ? ["next"] : []), ...(agent ? ["agent"] : []),
    ...(overdue > 0 ? ["overdue"] : []), ...(inbox > 0 ? ["inbox"] : []), "clock",
  ];
  const showing = screens[Math.min(current, screens.length - 1)];

  // The clock: each second while the agent's screen shows, else each 15 seconds (and as each screen comes on).
  useEffect(() => {
    if (!awake) return;
    const timer = setInterval(() => setNow(new Date()), showing === "agent" ? 1000 : 15000);
    return () => clearInterval(timer);
  }, [awake, showing]);

  function go(next) {
    setNow(new Date());
    setCurrent(next);
  }
  useImperativeHandle(ref, () => ({
    show: (name) => {
      const i = screens.indexOf(name);
      if (i >= 0 && screens[Math.min(current, screens.length - 1)] !== name) go(i);
    },
  }));

  // On to the next screen now and then (not when the system asks for less motion: then the markers do).
  useEffect(() => {
    if (!start || !awake || reduced || screens.length < 2) return undefined;
    const timer = setTimeout(() => go((current + 1) % screens.length), current === 0 ? DWELL + 1500 : DWELL);
    return () => clearTimeout(timer);
  }, [start, awake, reduced, current, screens.length]);

  const minute = `${now.getHours()}:${now.getMinutes()}`;
  const inner = cols - 2;
  const packed = useMemo(() => {
    if (showing === "left") return pack(leftScreen(inner, left, total), 1);
    if (showing === "day") return pack(dayScreen(inner, events, now), 2);
    if (showing === "next" && next) return pack(nextScreen(inner, next, now), 4);
    if (showing === "overdue") return pack(countScreen(inner, overdue, "OVERDUE", overdue === 1 ? "TASK" : "TASKS", COLOR.danger), 5);
    if (showing === "inbox") return pack(countScreen(inner, inbox, "INBOX", "TO SORT", COLOR.strong), 6);
    if (showing === "clock") return pack(clockScreen(inner, now), 7);
    return agent ? pack(agentScreen(inner, agent, live.length, now), 3) : null;
    // The day's screen changes by the minute, the agent's by the second.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showing, inner, left, total, overdue, inbox, events, next, agent, live, showing === "agent" ? now : minute]);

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
    const gen = scene.get().gen;
    const tapId = tap.get().n;
    const changedScreen = seenGen.get() !== gen;
    const tapped = seenTap.get() !== tapId;
    if (changedScreen) {
      seenGen.set(gen);
      shownAt.set(t);
    }
    if (tapped) {
      seenTap.set(tapId);
      tapAt.set(t);
    }
    if (changedScreen || tapped || t - time.get() >= SHIMMER_FRAME_MS) time.set(t);
  }, false);
  useEffect(() => {
    frames.setActive(!!start && awake && !reduced);
  }, [frames, start, awake, reduced]);

  // The dark dots, drawn once, fading toward the display's edges so it ends softly instead of being cut off.
  const grid = useMemo(() => createPicture((canvas) => {
    const paint = Skia.Paint();
    paint.setAntiAlias(true);
    paint.setColor(Skia.Color(OFF));
    for (let c = 0; c < cols; c++) {
      for (let r = 0; r < ROWS; r++) {
        const edge = Math.min(Math.min(c, cols - 1 - c) / 4, Math.min(r, ROWS - 1 - r) / 2.5);
        paint.setAlphaf(Math.min(1, 0.25 + 0.75 * edge));
        canvas.drawCircle(c * PITCH + PITCH / 2, r * PITCH + PITCH / 2, R, paint);
      }
    }
  }, { width: w, height: h }), [cols, w, h]);

  const dragX = drag?.x;
  const dragY = drag?.y;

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

    // The screen going out, then the one coming on once it has: the two never show at once.
    if (s.prev && !still && since < 400) dots(s.prev, (seed) => lightOut(since, seed));
    const after = s.prev && !still ? since - 330 : since;
    if (s.cur) {
      dots(s.cur, (seed) => (still ? 1 : lightIn(after, seed, t)));
      // A card being dragged: the stretch of the done row it would fill lights from the left as it goes.
      if (s.cur.bar && dragX && dragY) {
        const x = dragX.get();
        const y = dragY.get();
        const up = -y > Math.abs(x);
        const p = Math.min(1, Math.max(0, ((up ? -y : Math.abs(x)) - 16) / (SWIPE_FAR - 16)));
        if (p > 0) {
          const k = up ? ACCENT : x > 0 ? INK[COLOR.strong] : INK[COLOR.dim];
          const pp = paint(k);
          for (let i = 0; i < s.cur.bar.n; i++) {
            const a = Math.min(1, p * s.cur.bar.n - i);
            if (a <= 0) break;
            pp.setAlphaf(a);
            canvas.drawCircle(s.cur.bar.x + i * PITCH, s.cur.bar.y, R + 0.3 * a, pp);
          }
        }
      }
      // Its navy dot, beating.
      if (s.cur.pulse && after > 700) {
        const p = paint(ACCENT);
        p.setAlphaf(still ? 1 : 0.3 + 0.7 * (0.5 + 0.5 * Math.sin(t / 175)));
        canvas.drawCircle(s.cur.pulse.x, s.cur.pulse.y, R + 0.35, p);
      }
      // The agent at work: an equaliser along the bottom rows in its colour, its levels jumping at random.
      if (s.cur.activity !== null && s.cur.activity !== undefined && !still && after > 500) {
        const p = paint(s.cur.activity);
        const step = Math.floor(t / 150);
        for (let c = 3; c < cols - 3; c++) {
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

  /** Sends the wave from (x, y) on the display. */
  function wave(x, y) {
    tap.set({ n: tap.get().n + 1, c: Math.round(x / PITCH - 0.5), r: Math.round(y / PITCH - 0.5) });
  }

  // A tap sends a wave from the finger; a swipe sideways goes to the next screen or back, the wave running in from
  // the side it came from. Sideways is the display's; up and down stays the page's.
  const touch = useRef({ x: 0, y: 0 });
  const act = useRef(null);
  useEffect(() => {
    act.current = { count: screens.length, current: Math.min(current, screens.length - 1), w };
  }, [screens.length, current, w]);
  // The refs are read in the gesture's callbacks only, never while rendering.
  // eslint-disable-next-line react-hooks/refs
  const [responder] = useState(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponderCapture: (_, g) => Math.abs(g.dx) > 10 && Math.abs(g.dx) > Math.abs(g.dy) * 1.2,
    onPanResponderGrant: (e) => {
      touch.current = { x: e.nativeEvent.locationX, y: e.nativeEvent.locationY };
    },
    onPanResponderTerminationRequest: (_, g) => !(Math.abs(g.dx) > 10 && Math.abs(g.dx) > Math.abs(g.dy)),
    onPanResponderRelease: (_, g) => {
      const { x, y } = touch.current;
      const { count, current: at, w: wide } = act.current;
      if (Math.abs(g.dx) > 36 && Math.abs(g.dx) > Math.abs(g.dy)) {
        haptic.select();
        if (count > 1) go((at + (g.dx < 0 ? 1 : count - 1)) % count);
        wave(g.dx < 0 ? wide : 0, y);
      } else if (Math.abs(g.dx) < 8 && Math.abs(g.dy) < 8) {
        haptic.select();
        wave(x, y);
      }
    },
  }));

  function pick(i) {
    haptic.select();
    animateLayout();
    go(i);
  }

  const label = [`${left} left of ${total}`, agent && `${AGENT[agent.agent] ?? "An agent"} ${agent.waiting ? "waits for you" : "is working"}`].filter(Boolean).join(". ");
  return (
    <View>
      <View {...responder.panHandlers} accessible accessibilityRole="adjustable" accessibilityLabel={label}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={(e) => go((current + (e.nativeEvent.actionName === "increment" ? 1 : screens.length - 1)) % screens.length)}
        style={{ width, height: h, alignItems: "center" }}>
        <Canvas style={{ width: w, height: h }} pointerEvents="none">
          <Picture picture={grid} />
          <Picture picture={lit} />
        </Canvas>
      </View>
      <View style={styles.markers}>
        {screens.map((name, i) => (
          <Pressable key={name} onPress={() => pick(i)} hitSlop={10} accessibilityRole="button" accessibilityLabel={`Show ${SCREEN_NAME[name] ?? name}`}>
            <View style={[styles.marker, showing === name && styles.markerOn]} />
          </Pressable>
        ))}
        <View style={styles.markersEnd}>{end}</View>
      </View>
    </View>
  );
}

const SCREEN_NAME = {
  left: "what's left", day: "the day", next: "the next event", agent: "the agent at work",
  overdue: "what's overdue", inbox: "the Inbox", clock: "the time",
};

const styles = StyleSheet.create({
  markers: { flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 20, marginTop: 12, minHeight: 28 },
  marker: { width: 5, height: 5, borderRadius: 3, backgroundColor: DARK },
  markerOn: { width: 18, backgroundColor: COLOR.accent },
  markersEnd: { flex: 1, alignItems: "flex-end" },
});
