import { useEffect, useState } from "react";
import { AccessibilityInfo, Animated, Easing, LayoutAnimation, Platform, View } from "react-native";
import * as Haptics from "expo-haptics";
import Svg, { Circle, Path } from "react-native-svg";

/**
 * The phone's palette: black and white, greys between. Color means identity (areas, projects, the agents' marks),
 * state is grayscale, and muted red is only for overdue. What is now, chosen or waits for you is white (`accent`):
 * the phone has no blue.
 */
export const COLOR = {
  bg: "#010101", raised: "#08080a", sel: "#101012", line: "#121214", line2: "#1a1a1d", ctl: "#1b1b1e",
  strong: "#ededef", fg: "#e4e4e7", fg2: "#d4d4d8", mut: "#a1a1a8", mut2: "#8a8a91", dim: "#78787e", faint: "#4a4a4f",
  accent: "#f4f4f5", accentStrong: "#ededef", accentFg: "#d4d4d8", danger: "#d9776e", lineStrong: "#3a3a3f", ink: "#ffffff",
  /** What's written on white (the one filled button, a lit action). */
  onLight: "#0a0a0b",
};

/** The row of tabs at the foot of the screen, above the system's bottom inset: screens leave this much room under their last row. */
export const TAB_H = 58;
/** The bar over the tabs where a screen has one (Home's "Add a task…"), with the gap under it. */
export const COMPOSER_H = 58;
/** Where a tab's own content starts, under the round buttons floating at the top (the menu's, a page's back). */
export const HEAD_H = 74;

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
  minus: "M5 12h14",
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
  menu: "M4 9h16 M4 15h11",
  edit: "M12 20h9 M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z",
  x: "M18 6L6 18 M6 6l12 12",
  note: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z M14 3v5h5 M9 13h6 M9 17h4",
  mic: "M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z M19 10v2a7 7 0 0 1-14 0v-2 M12 19v3",
  flag: "M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z M4 22v-7",
};

/** An icon as a line drawing; `filled` fills its shape too (the play triangle). */
export function Icon({ d, size = 22, color = COLOR.mut2, width = 1.8, filled }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill={filled ? color : "none"} stroke={color} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round">
      <Path d={d} />
    </Svg>
  );
}

/** Who does a task or ran a session, as the planner names them. */
export const AGENT = { claude: "Claude Code", codex: "Codex", human: "You" };

// The same agent marks as Execute (see THIRD_PARTY_NOTICES.md).
const AGENT_MARK = {
  claude:
    "m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z",
  codex:
    "M8.086.457a6.105 6.105 0 013.046-.415c1.333.153 2.521.72 3.564 1.7a.117.117 0 00.107.029c1.408-.346 2.762-.224 4.061.366l.063.03.154.076c1.357.703 2.33 1.77 2.918 3.198.278.679.418 1.388.421 2.126a5.655 5.655 0 01-.18 1.631.167.167 0 00.04.155 5.982 5.982 0 011.578 2.891c.385 1.901-.01 3.615-1.183 5.14l-.182.22a6.063 6.063 0 01-2.934 1.851.162.162 0 00-.108.102c-.255.736-.511 1.364-.987 1.992-1.199 1.582-2.962 2.462-4.948 2.451-1.583-.008-2.986-.587-4.21-1.736a.145.145 0 00-.14-.032c-.518.167-1.04.191-1.604.185a5.924 5.924 0 01-2.595-.622 6.058 6.058 0 01-2.146-1.781c-.203-.269-.404-.522-.551-.821a7.74 7.74 0 01-.495-1.283 6.11 6.11 0 01-.017-3.064.166.166 0 00.008-.074.115.115 0 00-.037-.064 5.958 5.958 0 01-1.38-2.202 5.196 5.196 0 01-.333-1.589 6.915 6.915 0 01.188-2.132c.45-1.484 1.309-2.648 2.577-3.493.282-.188.55-.334.802-.438.286-.12.573-.22.861-.304a.129.129 0 00.087-.087A6.016 6.016 0 015.635 2.31C6.315 1.464 7.132.846 8.086.457zm-.804 7.85a.848.848 0 00-1.473.842l1.694 2.965-1.688 2.848a.849.849 0 001.46.864l1.94-3.272a.849.849 0 00.007-.854l-1.94-3.393zm5.446 6.24a.849.849 0 000 1.695h4.848a.849.849 0 000-1.696h-4.848z",
};

export function AgentIcon({ agent, size = 16, color = COLOR.fg }) {
  const d = AGENT_MARK[agent];
  if (!d) return null;
  return (
    <Svg accessible={false} width={size} height={size} viewBox="0 0 24 24">
      <Path d={d} fill={color} fillRule="evenodd" />
    </Svg>
  );
}

/** The agents' own colours (the planner's --color-claude and --color-codex), only where an agent is at work. */
export const AGENT_COLOR = { claude: "#d97757", codex: "#7b8cff" };

/**
 * The one grid every screen keeps. Content starts EDGE from the screen's side; inside a surface, INSET from its
 * edge. Today's dot display is the one thing that runs edge to edge.
 */
/** How far a card goes before letting go of it acts (the deck), and what the display and buttons fill by. */
export const SWIPE_FAR = 96;

export const EDGE = 20;
export const INSET = 16;
/** The hairline round every surface: a little light on its edge. */
export const HAIRLINE = "rgba(255,255,255,0.075)";
/** A raised surface (a card, a group of rows): one grey on the black page, one hairline, one radius everywhere. */
export const SURFACE = { backgroundColor: "#1c1c1e", borderWidth: 1, borderColor: HAIRLINE, borderRadius: 22 };
/** The surface in front (Home's top card, a tile): a step lighter. */
export const FRONT = "#262628";
/** Glass: what floats over the page (the round buttons at the top, the bar at the foot). Frosted where a blur lies under it. */
export const GLASS = { backgroundColor: "rgba(42,42,45,0.86)", borderWidth: 1, borderColor: HAIRLINE };
/** A thing's own name at the top of its page (a project, a task): large and semibold. A page's name is in its bar (ui.jsx Page). */
export const TITLE = { color: COLOR.strong, fontSize: 26, lineHeight: 32, fontWeight: "600", letterSpacing: -0.4 };
/** What a page's title says under it (a date, a count). */
export const SUBTITLE = { color: COLOR.dim, fontSize: 14, marginTop: 2 };
/** A section's name over its card: small, grey, sentence case. */
export const LABEL = { color: COLOR.mut2, fontSize: 13, fontWeight: "500", marginBottom: 8, marginLeft: 6 };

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
