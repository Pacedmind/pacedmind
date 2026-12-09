import { useEffect, useState } from "react";
import { AccessibilityInfo, Animated, Easing, LayoutAnimation, Platform, View } from "react-native";
import * as Haptics from "expo-haptics";
import Svg, { Circle, Path } from "react-native-svg";

/**
 * The planner's dark palette (src/app/globals.css). As there: color means identity (areas and projects), state is
 * grayscale, the accent is only for now and selection, and muted red only for overdue.
 */
export const COLOR = {
  bg: "#010101", raised: "#08080a", sel: "#101012", line: "#121214", line2: "#1a1a1d", ctl: "#1b1b1e",
  strong: "#ededef", fg: "#e4e4e7", fg2: "#d4d4d8", mut: "#a1a1a8", mut2: "#8a8a91", dim: "#78787e", faint: "#4a4a4f",
  accent: "#95abd9", accentStrong: "#2e4b91", accentFg: "#bbcbeb", danger: "#d9776e", lineStrong: "#3a3a3f", ink: "#ffffff",
};

/** The tab bar's height above the system's bottom inset: screens leave this much room under their last row. */
export const TAB_H = 72;

/**
 * Motion: springs that settle without a wobble, as the system's own sheets and pages do. `SPRING` for pages and
 * sheets coming in, `SNAP` for small things (a tab, a row) answering a tap.
 */
export const SPRING = { stiffness: 300, damping: 33, mass: 1, useNativeDriver: true };
export const SNAP = { stiffness: 420, damping: 36, mass: 0.8, useNativeDriver: true };

/** Type sizes, the planner's on a phone: one clear size for rows, smaller grey for what's around them. */
export const TYPE = { title: 26, heading: 17, body: 16, row: 16, meta: 13, section: 13, small: 12.5 };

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

/** Fades its children in once, `delay` ms after it first shows. */
export function FadeIn({ delay = 0, distance = 0, style, children }) {
  const reduced = useReducedMotion();
  const [shown] = useState(() => new Animated.Value(0));
  useEffect(() => {
    Animated.timing(shown, {
      toValue: 1, duration: reduced ? 1 : 160, delay: reduced ? 0 : delay, easing: Easing.out(Easing.quad), useNativeDriver: true,
    }).start();
  }, [shown, delay, reduced]);
  return <Animated.View style={[style, {
    opacity: shown,
    transform: [{ translateY: shown.interpolate({ inputRange: [0, 1], outputRange: [reduced ? 0 : distance, 0] }) }],
  }]}>{children}</Animated.View>;
}

/** A quiet placeholder bar where something is loading. */
export function Skeleton({ width = "100%", height = 14, radius = 7, style }) {
  return <View style={[{ width, height, borderRadius: radius, backgroundColor: COLOR.sel }, style]} />;
}

/** Rows of placeholders, for a list that's on its way. */
export function SkeletonRows({ rows = 5 }) {
  return Array.from({ length: rows }, (_, i) => (
    <View key={i} style={{ flexDirection: "row", alignItems: "center", gap: 14, paddingVertical: 12 }}>
      <Skeleton width={22} height={22} radius={11} />
      <View style={{ flex: 1, gap: 7 }}>
        <Skeleton width={`${78 - ((i * 17) % 35)}%`} height={14} />
        <Skeleton width={`${34 + ((i * 11) % 20)}%`} height={10} />
      </View>
    </View>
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

const A = Haptics.AndroidHaptics;
const { ImpactFeedbackStyle: IMPACT, NotificationFeedbackType: NOTICE } = Haptics;

/**
 * One feel: on Android the system's own touch feedback (`type`, which follows the phone's setting; `older` on a phone
 * too old for it), on iOS the Taptic Engine's (`play`). A phone that can't does nothing.
 */
const feel = (type, older, play) => () => {
  const played = Platform.OS === "android"
    ? Haptics.performAndroidHapticsAsync(type).catch(() => older && Haptics.performAndroidHapticsAsync(older))
    : play();
  played.catch(() => {});
};

/** What you feel under the finger, named by what happened. */
export const haptic = {
  /** A choice changed: a tab, a chip, a day, cards or list. */
  select: feel(A.Segment_Tick, A.Clock_Tick, () => Haptics.selectionAsync()),
  /** A card dragged far enough that letting go acts. */
  edge: feel(A.Clock_Tick, null, () => Haptics.impactAsync(IMPACT.Light)),
  /** A card flung away: to tomorrow, or to its agent. */
  firm: feel(A.Context_Click, null, () => Haptics.impactAsync(IMPACT.Medium)),
  /** A long press that opens something. */
  hold: feel(A.Long_Press, null, () => Haptics.impactAsync(IMPACT.Medium)),
  /** Something you did took: done, added, sent, started, paired, unlocked. */
  success: feel(A.Confirm, A.Virtual_Key, () => Haptics.notificationAsync(NOTICE.Success)),
  /** Something you did failed and was put back. */
  warning: feel(A.Reject, A.Long_Press, () => Haptics.notificationAsync(NOTICE.Warning)),
};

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
  external: "M15 3h6v6 M10 14L21 3 M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6",
  down: "M6 9l6 6 6-6",
  diamond: "M12 2.5l9.5 9.5-9.5 9.5L2.5 12z",
  spark: "M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z",
  repeat: "M17 2l4 4-4 4 M3 11v-1a4 4 0 0 1 4-4h14 M7 22l-4-4 4-4 M21 13v1a4 4 0 0 1-4 4H3",
  play: "M7 4.5v15l12.5-7.5z",
  list: "M9 6h11 M9 12h11 M9 18h11 M4.5 6h.01 M4.5 12h.01 M4.5 18h.01",
  cards: "M6 3.5h12a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-10a2 2 0 0 1 2-2z M7 21h10",
  later: "M4 12h13 M13 7l5 5-5 5 M21 5v14",
  pin: "M12 17v5 M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1z",
  lock: "M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z M7 11V7a5 5 0 0 1 10 0v4",
};

export function Icon({ d, size = 22, color = COLOR.mut2, width = 1.8, dotted }) {
  // Dotted: the same drawing as a line of dots, as the app draws what's at rest (round caps on near-empty dashes).
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={dotted ? width + 0.5 : width} strokeLinecap="round"
      strokeLinejoin="round" strokeDasharray={dotted ? "0.01 3.1" : undefined}>
      <Path d={d} />
    </Svg>
  );
}

/** Who does a task or ran a session, as the planner names them. */
export const AGENT = { claude: "Claude Code", codex: "Codex", human: "You" };

/** The agents' own colours (the planner's --color-claude and --color-codex), only where an agent is at work. */
export const AGENT_COLOR = { claude: "#d97757", codex: "#7b8cff" };

/**
 * The one grid every screen keeps. Content starts EDGE from the screen's side; inside a surface, INSET from its
 * edge. Today's dot display is the one thing that runs edge to edge.
 */
/** How far a card goes before letting go of it acts (the deck), and what the display and buttons fill by. */
export const SWIPE_FAR = 96;

export const EDGE = 20;
export const INSET = 20;
/** A raised surface (a card, a group of rows): one fill, one hairline, one radius everywhere. */
export const SURFACE = { backgroundColor: "#0c0c0e", borderWidth: 1, borderColor: "#1c1c1f", borderRadius: 24 };
/** A page's name, light and large as Today's. */
export const TITLE = { color: COLOR.strong, fontSize: 34, lineHeight: 40, fontWeight: "300", letterSpacing: -0.8 };
/** What a page's title says under it (a date, a count). */
export const SUBTITLE = { color: COLOR.dim, fontSize: 14, marginTop: 2 };
/** A section's name over its rows: small, grey, sentence case. */
export const LABEL = { color: COLOR.dim, fontSize: 13, fontWeight: "500", marginBottom: 10, marginLeft: 2 };

/**
 * Icons drawn in dots, as the dot display draws: rows of a small grid, "1" lit. For the few controls that sit with
 * the display (the cards' buttons, the list switch), so they read as part of it.
 */
export const DOT_ICON = {
  play: ["0100000", "0110000", "0111000", "0111100", "0111000", "0110000", "0100000"],
  check: ["0000000", "0000001", "0000010", "1000100", "0101000", "0010000", "0000000"],
  later: ["0000000", "0001000", "0000100", "1111110", "0000100", "0001000", "0000000"],
  list: ["11011111", "00000000", "11011111", "00000000", "11011111"],
  cards: ["01111110", "00000000", "11111111", "10000001", "10000001", "11111111"],
  back: ["00010", "00100", "01000", "10000", "01000", "00100", "00010"],
  out: ["0011111", "0000011", "0000101", "0001001", "0010000", "0100000", "1000000"],
  plus: ["0001000", "0001000", "0001000", "1111111", "0001000", "0001000", "0001000"],
};

/** A dot icon `pitch` points per dot, its lit dots in `color` (and, given `off`, its dark ones too). */
export function DotIcon({ rows, pitch = 3.4, radius = 1.15, color = COLOR.fg, off }) {
  return (
    <Svg width={rows[0].length * pitch} height={rows.length * pitch}>
      {rows.flatMap((row, r) => [...row].map((bit, c) => (bit === "1" || off
        ? <Circle key={`${r}.${c}`} cx={c * pitch + pitch / 2} cy={r * pitch + pitch / 2} r={radius} fill={bit === "1" ? color : off} />
        : null)))}
    </Svg>
  );
}
