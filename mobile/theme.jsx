import { useEffect, useState } from "react";
import { AccessibilityInfo, Animated, Easing, LayoutAnimation, Vibration } from "react-native";
import Svg, { Path } from "react-native-svg";

/**
 * The planner's dark palette (src/app/globals.css), a step lighter where a phone needs it: cards and lines you can see
 * in daylight, and secondary text that stays readable at arm's length. As there: color means identity (areas and
 * projects), state is grayscale, the accent is only for now and selection, and muted red only for overdue.
 */
export const COLOR = {
  bg: "#050506", raised: "#111114", sel: "#18181c", line: "#1c1c20", line2: "#24242a", ctl: "#222227",
  strong: "#f4f4f5", fg: "#ececee", fg2: "#dcdce0", mut: "#b4b4bb", mut2: "#9d9da5", dim: "#8a8a92", faint: "#5d5d65",
  accent: "#9fb5e3", accentStrong: "#2e4b91", accentFg: "#c3d1ee", danger: "#e08378", lineStrong: "#3d3d44", ink: "#ffffff",
};

/** Type sizes: a phone is read at arm's length, often on the move. */
export const TYPE = { title: 30, heading: 19, body: 17, row: 17, meta: 14.5, section: 15, small: 13.5 };

/** Whether the system asks for less motion: then things appear without moving. */
export function useReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    let live = true;
    AccessibilityInfo.isReduceMotionEnabled().then((value) => { if (live) setReduced(value); }).catch(() => {});
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduced);
    return () => { live = false; subscription.remove(); };
  }, []);
  return reduced;
}

/** Fades and lifts its children in once, `delay` ms after it first shows. */
export function FadeIn({ delay = 0, distance = 10, style, children }) {
  const reduced = useReducedMotion();
  const [shown] = useState(() => new Animated.Value(0));
  useEffect(() => {
    Animated.timing(shown, {
      toValue: 1, duration: reduced ? 1 : 260, delay: reduced ? 0 : delay, easing: Easing.out(Easing.cubic), useNativeDriver: true,
    }).start();
  }, [shown, delay, reduced]);
  return <Animated.View style={[style, {
    opacity: shown,
    transform: [{ translateY: shown.interpolate({ inputRange: [0, 1], outputRange: [reduced ? 0 : distance, 0] }) }],
  }]}>{children}</Animated.View>;
}

/** A placeholder bar that breathes while what goes there loads. */
export function Skeleton({ width = "100%", height = 14, radius = 7, style }) {
  const reduced = useReducedMotion();
  const [pulse] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (reduced) return;
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 1, duration: 700, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
      Animated.timing(pulse, { toValue: 0, duration: 700, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [pulse, reduced]);
  return <Animated.View style={[{
    width, height, borderRadius: radius, backgroundColor: COLOR.ctl, opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.5, 1] }),
  }, style]} />;
}

/** Rows of placeholders, for a list that's on its way. */
export function SkeletonRows({ rows = 5 }) {
  return Array.from({ length: rows }, (_, i) => (
    <Animated.View key={i} style={{ flexDirection: "row", alignItems: "center", gap: 14, paddingVertical: 14 }}>
      <Skeleton width={24} height={24} radius={12} />
      <Animated.View style={{ flex: 1, gap: 8 }}>
        <Skeleton width={`${78 - ((i * 17) % 35)}%`} height={15} />
        <Skeleton width={`${34 + ((i * 11) % 20)}%`} height={11} />
      </Animated.View>
    </Animated.View>
  ));
}

/** The next change of a list's layout slides into place instead of jumping (rows added, removed, moved). */
export function animateLayout() {
  LayoutAnimation.configureNext({
    duration: 220,
    create: { type: "easeOut", property: "opacity" },
    update: { type: "easeInEaseOut" },
    delete: { type: "easeIn", property: "opacity" },
  });
}

/** A short tick under the finger for a change you made (checking a task off, sending). */
export const tick = () => Vibration.vibrate(12);

/** Springs back from small: something you tapped took. `pop()` plays it. */
export function usePop() {
  const [scale] = useState(() => new Animated.Value(1));
  const reduced = useReducedMotion();
  const pop = () => {
    if (reduced) return;
    scale.setValue(0.78);
    Animated.spring(scale, { toValue: 1, friction: 4, tension: 240, useNativeDriver: true }).start();
  };
  return [scale, pop];
}

/** The planner's icons (src/components/icons.tsx, Lucide shapes). */
export const ICON = {
  home: "M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8 M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  grid: "M3 3h7v7H3z M14 3h7v7h-7z M14 14h7v7h-7z M3 14h7v7H3z",
  terminal: "M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z M7 10l3 2-3 2 M12 15h5",
  sun: "M8 12a4 4 0 1 0 8 0a4 4 0 1 0 -8 0 M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4",
  inbox: "M22 12h-6l-2 3h-4l-2-3H2 M5.5 5.1L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.5-6.9A2 2 0 0 0 16.8 4H7.2a2 2 0 0 0-1.7 1.1z",
  settings: "M9.7 3.1l.5-1.1h3.6l.5 1.1.4 1.8 1.6.9 1.8-.5 1.2.2 1.8 3.1-.7 1-1.4 1.3v1.8l1.4 1.3.7 1-1.8 3.1-1.2.2-1.8-.5-1.6.9-.4 1.8-.5 1.1h-3.6l-.5-1.1-.4-1.8-1.6-.9-1.8.5-1.2-.2-1.8-3.1.7-1 1.4-1.3v-1.8L3.1 9.6l-.7-1 1.8-3.1 1.2-.2 1.8.5 1.6-.9z M9 12a3 3 0 1 0 6 0a3 3 0 1 0 -6 0",
  clock: "M3 12a9 9 0 1 0 18 0a9 9 0 1 0 -18 0 M12 7v5l3 2",
  calendar: "M5 4h14a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z M3 9h18M8 2v4M16 2v4",
  timeline: "M4 6h9M9 12h11M6 18h8",
  box: "M21 8l-9-5-9 5v8l9 5 9-5z M3 8l9 5 9-5 M12 13v8",
  user: "M8 8a4 4 0 1 0 8 0a4 4 0 1 0 -8 0 M4.5 20a7.5 7.5 0 0 1 15 0",
  back: "M15 18l-6-6 6-6",
  chevron: "M9 6l6 6-6 6",
  check: "M5 12l5 5 9-10",
  up: "M12 19V5 M5 12l7-7 7 7",
  more: "M5 12h.01 M12 12h.01 M19 12h.01",
  computer: "M3 5a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z M8 20h8 M12 16v4",
  question: "M3 12a9 9 0 1 0 18 0a9 9 0 1 0 -18 0 M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3 M12 17h.01",
  shield: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z",
  plus: "M12 5v14 M5 12h14",
  key: "M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z M16.5 7.5h.01",
  pin: "M12 17v5 M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1z",
};

export function Icon({ d, size = 22, color = COLOR.mut2, width = 1.8 }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round">
      <Path d={d} />
    </Svg>
  );
}

/** Who does a task or ran a session, as the planner names them. */
export const AGENT = { claude: "Claude Code", codex: "Codex", human: "You" };
