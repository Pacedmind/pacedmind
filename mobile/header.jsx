import { useEffect, useState } from "react";
import { Animated, Easing, Pressable, StyleSheet, Text, View } from "react-native";
import Svg, { Circle, Path } from "react-native-svg";
import { AGENT, AGENT_COLOR, COLOR, useReducedMotion } from "./theme";

/** The day's name, its letters rising in one after another once Home shows (`start`). */
export function DayTitle({ text, start }) {
  const reduced = useReducedMotion();
  const [values] = useState(() => [...text].map(() => new Animated.Value(reduced ? 1 : 0)));
  useEffect(() => {
    if (!start) return;
    if (reduced) return values.forEach((v) => v.setValue(1));
    Animated.stagger(45, values.map((v) => Animated.spring(v, { toValue: 1, stiffness: 220, damping: 20, mass: 0.8, useNativeDriver: true }))).start();
  }, [start, reduced, values]);
  return (
    <View accessible accessibilityRole="header" accessibilityLabel={text} style={styles.title}>
      {[...text].map((ch, i) => (
        <Animated.Text key={i} style={[styles.titleText, {
          opacity: values[i] ?? 1,
          transform: [{ translateY: (values[i] ?? new Animated.Value(1)).interpolate({ inputRange: [0, 1], outputRange: [16, 0] }) }],
        }]}>{ch}</Animated.Text>
      ))}
    </View>
  );
}

const pad = (n) => String(n).padStart(2, "0");

/** 04:12 since `since`, ticking. */
function Clock({ since }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const s = Math.max(0, Math.floor((now - since) / 1000));
  const text = s < 3600 ? `${pad(Math.floor(s / 60))}:${pad(s % 60)}` : `${Math.floor(s / 3600)}:${pad(Math.floor((s % 3600) / 60))} h`;
  return <Text style={styles.clock}>{text}</Text>;
}

/** A small turning arc in the agent's colour: it's at work. */
function Spinner({ color }) {
  const reduced = useReducedMotion();
  const [turn] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (reduced) return undefined;
    const loop = Animated.loop(Animated.timing(turn, { toValue: 1, duration: 1300, easing: Easing.linear, useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [turn, reduced]);
  return (
    <Animated.View style={{ transform: [{ rotate: turn.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] }) }] }}>
      <Svg width={15} height={15} viewBox="0 0 16 16">
        <Circle cx={8} cy={8} r={6.5} fill="none" stroke="#2a2a2e" strokeWidth={1.6} />
        <Path d="M8 1.5a6.5 6.5 0 0 1 6.5 6.5" fill="none" stroke={color} strokeWidth={1.6} strokeLinecap="round" />
      </Svg>
    </Animated.View>
  );
}

/** A navy dot that breathes: something waits for you. */
function Beacon() {
  const reduced = useReducedMotion();
  const [beat] = useState(() => new Animated.Value(1));
  useEffect(() => {
    if (reduced) return undefined;
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(beat, { toValue: 0.35, duration: 700, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
      Animated.timing(beat, { toValue: 1, duration: 700, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [beat, reduced]);
  return <Animated.View style={[styles.beacon, { opacity: beat }]} />;
}

const WIDE = { run: 152, ask: 152 };

/**
 * What the agents are doing, in a pill: the one at work and for how long, or the one that asks you. With both, it
 * takes turns, stretching to fit each. A tap answers (`onAnswer`) or opens Execute (`onExecute`).
 */
export function LivePill({ live, asks, start, onAnswer, onExecute }) {
  const reduced = useReducedMotion();
  const ask = asks?.[0] ?? null;
  const waiting = ask ? null : live?.find((s) => s.waiting);
  const running = live?.find((s) => !s.waiting) ?? null;
  const states = [
    ...(ask || waiting ? [{ kind: "ask", agent: (ask ?? waiting).agent }] : []),
    ...(running ? [{ kind: "run", agent: running.agent, since: running.since }] : []),
  ];
  const [turn, setTurn] = useState(0);
  const [shown] = useState(() => new Animated.Value(reduced ? 1 : 0));
  const [width] = useState(() => new Animated.Value(WIDE[states[0]?.kind ?? "run"]));
  const state = states[turn % Math.max(1, states.length)];
  const kind = state?.kind;

  useEffect(() => {
    if (!start || !states.length) return;
    Animated.spring(shown, { toValue: 1, stiffness: 260, damping: 16, mass: 0.8, useNativeDriver: true }).start();
  }, [start, states.length, shown]);

  useEffect(() => {
    if (states.length < 2 || reduced) return undefined;
    const timer = setInterval(() => setTurn((t) => t + 1), 4500);
    return () => clearInterval(timer);
  }, [states.length, reduced]);

  useEffect(() => {
    if (!kind) return;
    Animated.spring(width, { toValue: WIDE[kind], stiffness: 240, damping: 18, mass: 0.9, useNativeDriver: false }).start();
  }, [kind, width]);

  if (!state) return null;
  const name = AGENT[state.agent] ?? "An agent";
  return (
    <Animated.View style={{ opacity: shown, transform: [{ scale: shown.interpolate({ inputRange: [0, 1], outputRange: [0.3, 1] }) }] }}>
      <Pressable accessibilityRole="button" onPress={() => (state.kind === "ask" ? onAnswer(ask) : onExecute())}
        accessibilityLabel={state.kind === "ask" ? `${name} asks you. Answer` : `${name} is working. Open Execute`}>
        <Animated.View style={[styles.pill, { width }]}>
          {state.kind === "ask" ? <>
            <Beacon />
            <Text numberOfLines={1} style={styles.pillText}>{name.split(" ")[0]} asks you</Text>
          </> : <>
            <Spinner color={AGENT_COLOR[state.agent] ?? COLOR.fg} />
            <Text numberOfLines={1} style={styles.pillText}>{name.split(" ")[0]}</Text>
            {state.since ? <Clock since={state.since} /> : null}
          </>}
        </Animated.View>
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  title: { flexDirection: "row" },
  titleText: { color: COLOR.strong, fontSize: 34, lineHeight: 40, fontWeight: "300", letterSpacing: -0.8 },
  pill: {
    height: 34, borderRadius: 17, backgroundColor: "#000", borderWidth: 1, borderColor: "#1e1e21", overflow: "hidden",
    flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12,
    shadowColor: "#000", shadowOpacity: 0.6, shadowRadius: 12, shadowOffset: { width: 0, height: 6 }, elevation: 6,
  },
  pillText: { color: COLOR.fg, fontSize: 13.5, flex: 1 },
  clock: { color: COLOR.mut, fontSize: 12.5, fontVariant: ["tabular-nums"] },
  beacon: { width: 7, height: 7, borderRadius: 4, backgroundColor: COLOR.accent, shadowColor: COLOR.accent, shadowOpacity: 0.9, shadowRadius: 6, shadowOffset: { width: 0, height: 0 } },
});
