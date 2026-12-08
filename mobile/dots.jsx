import { memo, useEffect, useMemo, useState } from "react";
import { Animated, Easing, Pressable, StyleSheet, View } from "react-native";
import Svg, { Circle, Defs, Pattern, Rect } from "react-native-svg";
import { AGENT, AGENT_COLOR, COLOR, animateLayout, haptic, useReducedMotion } from "./theme";

/** The dot display: a field of LEDs, one every PITCH points, ROWS high, as wide as the screen. */
export const PITCH = 6;
export const ROWS = 22;
const R = 2.05;
const OFF = "#141416";
const DARK = "#2a2a2e";
/** A screen's dots light in this many scattered groups, each at its own moment, then shimmer on their own. */
const GROUPS = 12;
/** How long each screen stays before the next. */
const DWELL = 5200;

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
  0: "01110 10001 10011 10101 11001 10001 01110", 1: "00100 01100 00100 00100 00100 00100 01110",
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

/** A stable scatter: which group a dot lights with, the same for that dot every time. */
function hash(c, r, seed) {
  let h = Math.imul(c + 1, 73856093) ^ Math.imul(r + 1, 19349663) ^ Math.imul(seed + 1, 83492791);
  h = Math.imul(h ^ (h >>> 13), 0x5bd1e995);
  return (h ^ (h >>> 15)) >>> 0;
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
  for (let c = a; c <= b; c++) cells.push({ c, r: 20, color: c <= nowCol ? COLOR.lineStrong : "#1e1e21" });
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
  return { cells, pulse: agent.waiting ? { c: cols - 3, r: 21 } : null };
}

const Dots = memo(function Dots({ cells, width, height, r = R }) {
  return (
    <Svg width={width} height={height}>
      {cells.map((d) => <Circle key={`${d.c}.${d.r}`} cx={d.c * PITCH + PITCH / 2} cy={d.r * PITCH + PITCH / 2} r={r} fill={d.color} opacity={d.opacity ?? 1} />)}
    </Svg>
  );
});

const random = (lo, hi) => lo + Math.random() * (hi - lo);

/** Comes on as LEDs do when they're fed: a stutter, then steady. */
function flicker(v) {
  const t = (to, ms) => Animated.timing(v, { toValue: to, duration: ms, easing: Easing.linear, useNativeDriver: true });
  return Animated.sequence([t(1, random(30, 70)), t(random(0.05, 0.35), random(30, 60)), t(1, random(40, 80)), t(random(0.5, 0.8), 40), t(1, 70)]);
}

/** Never quite still: each group breathes a little brighter and dimmer, at its own pace. */
function shimmer(v) {
  const ms = random(700, 1600);
  const ease = Easing.inOut(Easing.sin);
  return Animated.loop(Animated.sequence([
    Animated.timing(v, { toValue: random(0.72, 0.88), duration: ms, easing: ease, useNativeDriver: true }),
    Animated.timing(v, { toValue: 1, duration: ms * random(0.7, 1.3), easing: ease, useNativeDriver: true }),
  ]));
}

/**
 * One screen of the display. Its dots fall into groups scattered across it; shown, each group comes on at a random
 * moment with a flicker and then shimmers by itself; hidden, they go out at random. The pulse is one navy dot.
 */
const Screen = memo(function Screen({ cells, pulse, shown, reduced, seed, width, height, children }) {
  const [values] = useState(() => Array.from({ length: GROUPS }, () => new Animated.Value(0)));
  const [beat] = useState(() => new Animated.Value(0));
  const groups = useMemo(() => {
    const out = Array.from({ length: GROUPS }, () => []);
    for (const d of cells) out[hash(d.c, d.r, seed) % GROUPS].push(d);
    return out;
  }, [cells, seed]);

  useEffect(() => {
    if (reduced) {
      values.forEach((v) => v.setValue(shown ? 1 : 0));
      beat.setValue(shown ? 1 : 0);
      return undefined;
    }
    const runs = values.map((v) => (shown
      ? Animated.sequence([Animated.delay(random(0, 620)), flicker(v), shimmer(v)])
      : Animated.timing(v, { toValue: 0, duration: random(60, 160), delay: random(0, 280), useNativeDriver: true })));
    const pulsing = shown
      ? Animated.sequence([Animated.delay(700), Animated.loop(Animated.sequence([
        Animated.timing(beat, { toValue: 1, duration: 420, easing: Easing.out(Easing.quad), useNativeDriver: true }),
        Animated.timing(beat, { toValue: 0.25, duration: 680, easing: Easing.in(Easing.quad), useNativeDriver: true }),
      ]))])
      : Animated.timing(beat, { toValue: 0, duration: 120, useNativeDriver: true });
    [...runs, pulsing].forEach((a) => a.start());
    return () => [...runs, pulsing].forEach((a) => a.stop());
  }, [shown, reduced, values, beat]);

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {groups.map((g, i) => (
        <Animated.View key={i} style={[StyleSheet.absoluteFill, { opacity: values[i] }]}>
          <Dots cells={g} width={width} height={height} />
        </Animated.View>
      ))}
      {pulse && <Animated.View style={[StyleSheet.absoluteFill, { opacity: beat }]}>
        <Dots cells={[{ ...pulse, color: COLOR.accent }]} width={width} height={height} r={R + 0.35} />
      </Animated.View>}
      {children}
    </View>
  );
});

/** Stray dots that light for a moment here and there, so the dark field is never dead. */
const Twinkle = memo(function Twinkle({ cols, width, height, reduced }) {
  const [sets] = useState(() => Array.from({ length: 7 }, (_, k) => ({
    value: new Animated.Value(0),
    cells: Array.from({ length: 4 + Math.floor(Math.random() * 5) }, () => ({
      c: Math.floor(Math.random() * cols), r: Math.floor(Math.random() * ROWS), color: k === 0 ? COLOR.accent : "#3a3a3f",
    })),
  })));
  useEffect(() => {
    if (reduced) return undefined;
    const runs = sets.map(({ value }) => Animated.loop(Animated.sequence([
      Animated.delay(random(900, 5200)),
      Animated.timing(value, { toValue: 1, duration: 70, useNativeDriver: true }),
      Animated.timing(value, { toValue: 0, duration: random(260, 700), easing: Easing.out(Easing.quad), useNativeDriver: true }),
    ])));
    runs.forEach((a) => a.start());
    return () => runs.forEach((a) => a.stop());
  }, [sets, reduced]);
  return sets.map(({ value, cells }, i) => (
    <Animated.View key={i} pointerEvents="none" style={[StyleSheet.absoluteFill, { opacity: value }]}>
      <Dots cells={cells} width={width} height={height} />
    </Animated.View>
  ));
});

/** The display powering up: a burst of random dots, twice, before the first screen. */
function Boot({ cols, width, height, reduced, start }) {
  const [value] = useState(() => new Animated.Value(0));
  const [cells] = useState(() => Array.from({ length: Math.round(cols * ROWS * 0.11) }, () => ({
    c: Math.floor(Math.random() * cols), r: Math.floor(Math.random() * ROWS), color: Math.random() < 0.08 ? COLOR.accent : COLOR.fg, opacity: random(0.3, 1),
  })));
  useEffect(() => {
    if (!start || reduced) return;
    const t = (to, ms) => Animated.timing(value, { toValue: to, duration: ms, easing: Easing.linear, useNativeDriver: true });
    Animated.sequence([t(1, 40), t(0.1, 70), t(0.8, 40), t(0, 90), t(0.5, 30), t(0, 260)]).start();
  }, [start, reduced, value]);
  return (
    <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { opacity: value }]}>
      <Dots cells={cells} width={width} height={height} />
    </Animated.View>
  );
}

/** A tap: a ring of light that runs out from the finger through every dot, fading as it goes. */
const Wave = memo(function Wave({ origin, cols, width, height }) {
  // Rings of dots by their distance from the finger, each with its own light.
  const { bands, values } = useMemo(() => {
    if (!origin) return { bands: [], values: [] };
    const out = [];
    for (let c = 0; c < cols; c++) for (let r = 0; r < ROWS; r++) {
      const i = Math.floor(Math.hypot(c - origin.c, r - origin.r) / 1.4);
      (out[i] ??= []).push({ c, r });
    }
    const rings = out.filter(Boolean).map((cells, i, all) => {
      const fade = Math.max(0.18, 1 - i / all.length);
      return cells.map((d) => ({ ...d, color: "#c9d5f0", opacity: fade }));
    });
    return { bands: rings, values: rings.map(() => new Animated.Value(0)) };
  }, [origin, cols]);
  useEffect(() => {
    if (!origin) return undefined;
    const runs = values.map((v, i) => {
      return Animated.sequence([
        Animated.delay(i * 17),
        Animated.timing(v, { toValue: 1, duration: 60, useNativeDriver: true }),
        Animated.timing(v, { toValue: 0, duration: 520, easing: Easing.out(Easing.cubic), useNativeDriver: true }),
      ]);
    });
    const all = Animated.parallel(runs);
    all.start();
    return () => all.stop();
  }, [origin, values]);
  return bands.map((cells, i) => (
    <Animated.View key={`${origin?.at}-${i}`} pointerEvents="none" style={[StyleSheet.absoluteFill, { opacity: values[i] }]}>
      <Dots cells={cells} width={width} height={height} r={R + 0.25} />
    </Animated.View>
  ));
});

/** The agent's activity along the bottom rows: an equaliser whose levels jump at random, in its colour. */
function Activity({ cols, width, height, color, shown, reduced }) {
  const [frames] = useState(() => Array.from({ length: 6 }, () => {
    const cells = [];
    for (let c = 2; c < cols - 2; c++) {
      const level = 1 + Math.floor(Math.random() * Math.random() * 4.6);
      for (let k = 0; k < level; k++) cells.push({ c, r: 21 - k, color, opacity: 1 - k * 0.2 });
    }
    return cells;
  }));
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    if (!shown || reduced) return undefined;
    const timer = setInterval(() => setFrame((f) => (f + 1 + Math.floor(Math.random() * 4)) % frames.length), 140);
    return () => clearInterval(timer);
  }, [shown, reduced, frames.length]);
  return frames.map((cells, i) => (
    <View key={i} pointerEvents="none" style={[StyleSheet.absoluteFill, { opacity: i === frame ? 1 : 0 }]}>
      <Dots cells={cells} width={width} height={height} />
    </View>
  ));
}

/**
 * Today's dot display, across the whole width: what's left, the day, and the agent at work (when one is), one screen
 * at a time, each coming on dot by dot at random. A tap sends a wave through the dots. `right` sits at the end of the
 * page markers under it.
 */
export function DotDisplay({ width, left, total, events, live, start, right }) {
  const reduced = useReducedMotion();
  const cols = Math.floor(width / PITCH);
  const w = cols * PITCH;
  const h = ROWS * PITCH;
  const [now, setNow] = useState(() => new Date());
  const [current, setCurrent] = useState(0);
  const [wave, setWave] = useState(null);
  const agent = live?.find((s) => s.waiting) ?? live?.[0] ?? null;
  const screens = ["left", "day", ...(agent ? ["agent"] : [])];
  const showing = screens[Math.min(current, screens.length - 1)];

  // The clock: each second while the agent's screen shows, each minute otherwise.
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), showing === "agent" ? 1000 : 30000);
    return () => clearInterval(timer);
  }, [showing]);

  // On to the next screen now and then (not when the system asks for less motion: then a tap on a marker does).
  useEffect(() => {
    if (!start || reduced || screens.length < 2) return undefined;
    const timer = setTimeout(() => setCurrent((i) => (i + 1) % screens.length), current === 0 ? DWELL + 900 : DWELL);
    return () => clearTimeout(timer);
  }, [start, reduced, current, screens.length]);

  const leftCells = useMemo(() => leftScreen(cols, left, total), [cols, left, total]);
  const minute = `${now.getHours()}:${now.getMinutes()}`;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const dayCells = useMemo(() => dayScreen(cols, events, now), [cols, events, minute]);
  const agentCells = useMemo(() => agent && agentScreen(cols, agent, live.length, now), [cols, agent, live, now]);

  function tap(e) {
    const { locationX, locationY } = e.nativeEvent;
    haptic.select();
    setWave({ c: Math.round(locationX / PITCH - 0.5), r: Math.round(locationY / PITCH - 0.5), at: Date.now() });
  }

  function pick(i) {
    haptic.select();
    animateLayout();
    setCurrent(i);
  }

  const on = (name) => start && showing === name;
  const label = [`${left} left of ${total}`, agent && `${AGENT[agent.agent] ?? "An agent"} ${agent.waiting ? "waits for you" : "is working"}`].filter(Boolean).join(". ");
  return (
    <View>
      <Pressable onPress={tap} accessibilityRole="image" accessibilityLabel={label} style={{ width, height: h, alignItems: "center" }}>
        <View style={{ width: w, height: h }}>
          <Svg width={w} height={h} style={StyleSheet.absoluteFill}>
            <Defs>
              <Pattern id="pmDotsOff" patternUnits="userSpaceOnUse" width={PITCH} height={PITCH}>
                <Circle cx={PITCH / 2} cy={PITCH / 2} r={R} fill={OFF} />
              </Pattern>
            </Defs>
            <Rect x={0} y={0} width={w} height={h} fill="url(#pmDotsOff)" />
          </Svg>
          <Twinkle cols={cols} width={w} height={h} reduced={reduced} />
          <Screen {...leftCells} shown={on("left")} reduced={reduced} seed={1} width={w} height={h} />
          <Screen {...dayCells} shown={on("day")} reduced={reduced} seed={2} width={w} height={h} />
          {agentCells && <Screen {...agentCells} shown={on("agent")} reduced={reduced} seed={3} width={w} height={h}>
            {!agent.waiting && <Activity cols={cols} width={w} height={h} color={AGENT_COLOR[agent.agent] ?? COLOR.fg} shown={on("agent")} reduced={reduced} />}
          </Screen>}
          <Boot cols={cols} width={w} height={h} reduced={reduced} start={start} />
          <Wave origin={wave} cols={cols} width={w} height={h} />
        </View>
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
