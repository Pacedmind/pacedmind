import { useEffect, useState } from "react";
import { Animated, Easing, Pressable, StyleSheet, Text, View } from "react-native";
import { AGENT, AGENT_COLOR, COLOR, SPRING, SURFACE, TITLE, useReducedMotion } from "./theme";
import { SELECTED } from "./ui";

/** The day's name, its letters rising in one after another once Home shows (`start`): once, settling without a wobble. */
export function DayTitle({ text, start }) {
  const reduced = useReducedMotion();
  const [values] = useState(() => [...text].map(() => new Animated.Value(reduced ? 1 : 0)));
  useEffect(() => {
    if (!start) return;
    if (reduced) return values.forEach((v) => v.setValue(1));
    Animated.stagger(40, values.map((v) => Animated.spring(v, { toValue: 1, ...SPRING }))).start();
  }, [start, reduced, values]);
  return (
    <View accessible accessibilityRole="header" accessibilityLabel={text} style={styles.title}>
      {[...text].map((ch, i) => (
        <Animated.Text key={i} style={[TITLE, {
          opacity: values[i] ?? 1,
          transform: [{ translateY: (values[i] ?? new Animated.Value(1)).interpolate({ inputRange: [0, 1], outputRange: [14, 0] }) }],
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

/**
 * The agent at work: a small ring with a quarter of it in the agent's colour, turning slowly and evenly. One plain
 * view turned on the native driver (no SVG); still when the system asks for less motion.
 */
function Working({ color }) {
  const reduced = useReducedMotion();
  const [turn] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (reduced) return undefined;
    const loop = Animated.loop(Animated.timing(turn, { toValue: 1, duration: 1800, easing: Easing.linear, useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [turn, reduced]);
  return <Animated.View style={[styles.working, { borderTopColor: color,
    transform: [{ rotate: turn.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] }) }] }]} />;
}

const WIDE = { run: 152, ask: 152 };

/**
 * What the agents are doing, in a pill: the one at work and for how long, or the one that asks you (in navy: it waits
 * for you). With both, it takes turns, its width easing to fit each. A tap answers (`onAnswer`) or opens Execute
 * (`onExecute`).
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

  // It comes in once, fading up from a little smaller: no pop.
  useEffect(() => {
    if (!start || !states.length) return;
    Animated.timing(shown, { toValue: 1, duration: reduced ? 1 : 260, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [start, states.length, shown, reduced]);

  useEffect(() => {
    if (states.length < 2 || reduced) return undefined;
    const timer = setInterval(() => setTurn((t) => t + 1), 4500);
    return () => clearInterval(timer);
  }, [states.length, reduced]);

  useEffect(() => {
    if (!kind) return;
    Animated.timing(width, { toValue: WIDE[kind], duration: reduced ? 1 : 220, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start();
  }, [kind, width, reduced]);

  if (!state) return null;
  const name = AGENT[state.agent] ?? "An agent";
  const asking = state.kind === "ask";
  return (
    <Animated.View style={{ opacity: shown, transform: [{ scale: shown.interpolate({ inputRange: [0, 1], outputRange: [0.92, 1] }) }] }}>
      <Pressable accessibilityRole="button" onPress={() => (asking ? onAnswer(ask) : onExecute())}
        accessibilityLabel={asking ? `${name} asks you. Answer` : `${name} is working. Open Execute`}
        style={({ pressed }) => pressed && styles.pressed}>
        <Animated.View style={[styles.pill, asking && SELECTED, { width }]}>
          {asking ? <>
            <View style={styles.waits} />
            <Text numberOfLines={1} style={[styles.pillText, styles.pillTextAsk]}>{name.split(" ")[0]} asks you</Text>
          </> : <>
            <Working color={AGENT_COLOR[state.agent] ?? COLOR.fg} />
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
  // A small surface, round at both ends.
  pill: { ...SURFACE, borderRadius: 999, height: 34, overflow: "hidden", flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12 },
  pillText: { color: COLOR.fg, fontSize: 13.5, flex: 1 },
  pillTextAsk: { color: COLOR.strong },
  pressed: { opacity: 0.7 },
  clock: { color: COLOR.mut, fontSize: 12.5, fontVariant: ["tabular-nums"] },
  working: { width: 13, height: 13, borderRadius: 7, borderWidth: 1.5, borderColor: COLOR.lineStrong },
  // Something waits for you: a still navy dot.
  waits: { width: 7, height: 7, borderRadius: 4, backgroundColor: COLOR.accent },
});
