import { memo, useLayoutEffect, useRef, useState } from "react";
import { Animated, Easing, PanResponder, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import Svg, { Circle } from "react-native-svg";
import { AGENT, COLOR, DOT_ICON, DotIcon, INSET, SNAP, SURFACE, TYPE, haptic, useReducedMotion } from "./theme";
import { shortDate, timeOf } from "./tasks";

/** How far a card goes before letting go of it acts, and how fast a flick may be instead. */
const FAR = 96;
const FLICK = 0.75;
/** How far up the card stays while the Execute sheet is open. */
const LIFT = 64;
const CARD_H = 200;
/** Where the cards behind the top one sit, by depth: a little higher (their edge over it), narrower, darker. */
const DEPTH = [0, 1, 2, 3];
const LOWER = [0, -10, -19, -26];
const SMALLER = [1, 0.95, 0.9, 0.86];
/** Room above the top card for the edges of the ones behind it. */
const PEEK = 22;
/** Cards behind stay opaque (nothing shows through the one in front) and darken instead; the fourth fades out. */
const SHOWN = [1, 1, 1, 0];
const DARKER = [0, 0.4, 0.65, 0.8];

/** Where a drag would send the card if let go now, by distance alone (`right`, `left`, `up`), or null. */
function zoneOf(g) {
  const up = -g.dy > Math.abs(g.dx);
  if (up) return -g.dy > FAR ? "up" : null;
  return g.dx > FAR ? "right" : g.dx < -FAR ? "left" : null;
}

/** The line above a card's title: why it's on today's list. */
function why(task) {
  const time = timeOf(task.due);
  if (task.overdue) return { text: `Overdue · due ${shortDate(task.due)}`, danger: true };
  if (task.dueToday) return { text: time ? `Due today at ${time}` : "Due today" };
  return { text: task.plannedTime ? `Today at ${task.plannedTime}` : "Planned for today" };
}

/**
 * Today's open tasks as a stack of cards, one at a time: swipe right when it's done, left to put it off to tomorrow,
 * up to hand it to its agent on your computer. The buttons under the stack do the same; a tap opens the task, a hold
 * offers all of it. The deck only animates: `onDone`, `onTomorrow` and `onRun` change Home's copy at once (and put it
 * back when the server refuses), so a card that comes back simply shows again.
 */
export function Deck({ tasks, progress, onDone, onTomorrow, onChoose, onRun, onOpen, onHold, onDrag }) {
  const { width, height } = useWindowDimensions();
  const reduced = useReducedMotion();
  const [pan] = useState(() => new Animated.ValueXY());
  const [shift] = useState(() => new Animated.Value(0));
  const [leaving, setLeaving] = useState(null);
  // Counts the cards gone, so the next one moves up once the one that left is out of the picture.
  const [gone, setGone] = useState(0);
  const cards = tasks;
  const top = cards[0];
  const now = useRef({});
  now.current = { top, busy: leaving !== null };
  // Where the drag is now (zoneOf), so crossing into a zone ticks once.
  const zone = useRef(null);

  // After a card left: the one now in front takes its place from where it sat behind, and the drag starts over. Before
  // the frame is drawn, so the card that left never shows back in the middle.
  useLayoutEffect(() => {
    if (!gone) return;
    pan.setValue({ x: 0, y: 0 });
    shift.setValue(1);
    // The next card simply moves up into place: quick, no bounce.
    Animated.timing(shift, { toValue: 0, duration: 200, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [gone, pan, shift]);

  /**
   * Sends the top card away (`right` done, `left` tomorrow, `up` executed), then acts: Home takes it off its copy at
   * once, in the same update, and the next one comes up. One that comes back (the server refused) shows again. Up
   * first holds the card raised while the Execute sheet asks where and how it runs: it flies once you start, and
   * settles back when you cancel. The phone answers as the card goes (so `onDone` doesn't need to): done with success,
   * tomorrow and execute with a firm knock.
   */
  async function fling(direction, velocity = 0) {
    const { top: card, busy } = now.current;
    if (!card || busy) return;
    setLeaving(card.id);
    let choice = null;
    if (direction === "up") {
      if (!reduced) Animated.spring(pan, { toValue: { x: 0, y: -LIFT }, ...SNAP, useNativeDriver: false }).start();
      choice = await onChoose(card);
      if (!choice) {
        setLeaving(null);
        Animated.spring(pan, { toValue: { x: 0, y: 0 }, ...SNAP, useNativeDriver: false }).start();
        return;
      }
    }
    if (direction === "right") haptic.success();
    else haptic.firm();
    const to = direction === "up" ? { x: 0, y: -height } : { x: (direction === "right" ? 1 : -1) * width * 1.3, y: 0 };
    const finish = () => {
      setLeaving(null);
      setGone((n) => n + 1);
      if (direction === "up") onRun(card, choice);
      else (direction === "right" ? onDone : onTomorrow)(card);
    };
    if (reduced) return finish();
    Animated.spring(pan, {
      toValue: to, velocity: { x: direction === "up" ? 0 : velocity, y: direction === "up" ? velocity : 0 },
      stiffness: 260, damping: 30, mass: 0.9, overshootClamping: true, restDisplacementThreshold: 40, restSpeedThreshold: 40, useNativeDriver: false,
    }).start(finish);
  }

  const [follow] = useState(() => Animated.event([null, { dx: pan.x, dy: pan.y }], { useNativeDriver: false }));
  const [responder] = useState(() => PanResponder.create({
    // Sideways or upwards is the card's; downwards stays the page's (pull to refresh).
    onMoveShouldSetPanResponderCapture: (_, g) => !now.current.busy && !!now.current.top
      && ((Math.abs(g.dx) > 8 && Math.abs(g.dx) > Math.abs(g.dy)) || (g.dy < -8 && -g.dy > Math.abs(g.dx))),
    onPanResponderGrant: () => {
      zone.current = null;
      onDrag?.(true);
    },
    // The card follows the finger, and the phone ticks each time the drag crosses into a zone where letting go acts.
    onPanResponderMove: (e, g) => {
      follow(e, g);
      const next = zoneOf(g);
      if (next === zone.current) return;
      zone.current = next;
      if (next) haptic.edge();
    },
    onPanResponderTerminationRequest: () => false,
    onPanResponderRelease: (_, g) => {
      zone.current = null;
      onDrag?.(false);
      const up = -g.dy > Math.abs(g.dx);
      if (up && (-g.dy > FAR || -g.vy > FLICK)) return fling("up", g.vy);
      if (!up && (g.dx > FAR || g.vx > FLICK)) return fling("right", g.vx);
      if (!up && (g.dx < -FAR || g.vx < -FLICK)) return fling("left", g.vx);
      Animated.spring(pan, { toValue: { x: 0, y: 0 }, ...SNAP, useNativeDriver: false }).start();
    },
    onPanResponderTerminate: () => {
      zone.current = null;
      onDrag?.(false);
      Animated.spring(pan, { toValue: { x: 0, y: 0 }, ...SNAP, useNativeDriver: false }).start();
    },
  }));

  if (!top) return null;
  const showing = (range) => pan[range === "up" ? "y" : "x"].interpolate({
    inputRange: range === "left" || range === "up" ? [-FAR, -16] : [16, FAR], outputRange: range === "right" ? [0, 1] : [1, 0], extrapolate: "clamp",
  });
  const done = progress?.done ?? 0;
  const total = progress?.total ?? cards.length;

  return (
    <View>
      <View style={[styles.stack, { height: CARD_H + PEEK }]}>
        {cards.slice(0, 3).map((t, i) => {
          const depth = Animated.add(shift, i);
          const at = (output) => depth.interpolate({ inputRange: DEPTH, outputRange: output, extrapolate: "clamp" });
          const first = i === 0;
          const reason = why(t);
          return (
            // Two layers: the depth on the native driver, the finger's drag on the JS one.
            <Animated.View key={t.id} style={[styles.place, { zIndex: 10 - i, opacity: at(SHOWN), transform: [{ translateY: at(LOWER) }, { scale: at(SMALLER) }] }]}>
            <Animated.View {...(first ? responder.panHandlers : {})}
              style={[styles.card, first && { transform: [{ translateX: pan.x }, { translateY: pan.y }] }]}
              // A drag that starts on the top card is the card's, so the page under it stops scrolling until you let go.
              onTouchStart={first ? () => onDrag?.(true) : undefined} onTouchEnd={first ? () => onDrag?.(false) : undefined}
              onTouchCancel={first ? () => onDrag?.(false) : undefined}>
              <Pressable disabled={!first} accessibilityRole="button" accessibilityLabel={t.title}
                accessibilityHint="Swipe right when done, left for tomorrow, up to execute it on your computer"
                accessibilityActions={[{ name: "done", label: "Done" }, { name: "tomorrow", label: "Tomorrow" }, { name: "run", label: "Execute" }]}
                onAccessibilityAction={(e) => fling({ done: "right", tomorrow: "left", run: "up" }[e.nativeEvent.actionName])}
                onPress={() => onOpen(t)} onLongPress={() => onHold(t)} delayLongPress={380}
                android_ripple={{ color: COLOR.sel }} style={styles.cardInside}>
                {first && <>
                  {/* Dragging shows, in dots, what letting go does. */}
                  <Animated.View pointerEvents="none" style={[styles.mark, styles.markRight, { opacity: showing("right") }]}>
                    <DotIcon rows={DOT_ICON.check} color={COLOR.strong} />
                  </Animated.View>
                  <Animated.View pointerEvents="none" style={[styles.mark, styles.markLeft, { opacity: showing("left") }]}>
                    <DotIcon rows={DOT_ICON.later} color={COLOR.strong} />
                  </Animated.View>
                  <Animated.View pointerEvents="none" style={[styles.mark, styles.markUp, { opacity: showing("up") }]}>
                    <DotIcon rows={DOT_ICON.play} color={COLOR.accent} />
                  </Animated.View>
                </>}
                <View style={styles.top}>
                  <Text numberOfLines={1} style={[styles.why, reason.danger && styles.danger]}>{reason.text}</Text>
                  <Text style={styles.count}>{Math.min(total, done + 1 + i)} of {total}</Text>
                </View>
                <Text numberOfLines={3} style={styles.title}>{t.title}</Text>
                <View style={styles.foot}>
                  {t.project ? <View style={styles.project}>
                    <View style={[styles.dot, { backgroundColor: t.color ?? COLOR.faint }]} />
                    <Text numberOfLines={1} style={styles.footText}>{t.project}</Text>
                  </View> : <View style={styles.project} />}
                  <Text style={styles.footText}>{t.doer === "human" ? "Yours" : AGENT[t.doer]}</Text>
                </View>
              </Pressable>
              {!first && <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.dark, { opacity: at(DARKER) }]} />}
            </Animated.View>
            </Animated.View>
          );
        })}
      </View>
      <View style={styles.buttons}>
        <Round rows={DOT_ICON.later} label="Tomorrow" onPress={() => fling("left")} />
        <Round rows={DOT_ICON.play} label="Execute" primary onPress={() => fling("up")} />
        <Round rows={DOT_ICON.check} label="Done" onPress={() => fling("right")} />
      </View>
    </View>
  );
}

/** Where the dots of a button's ring sit: `n` round a circle `size` across. */
function ring(size, n) {
  const r = size / 2 - 2;
  return Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2 - Math.PI / 2;
    return { x: size / 2 + r * Math.cos(a), y: size / 2 + r * Math.sin(a) };
  });
}

/**
 * A button drawn as the dot display draws: a ring of dots with its icon in dots. Execute, the one primary action,
 * in navy and a little larger. Still: only a press dims it.
 */
const Round = memo(function Round({ rows, label, primary, onPress }) {
  const size = primary ? 70 : 56;
  const dots = ring(size, primary ? 28 : 22);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} hitSlop={10}
      style={({ pressed }) => [styles.round, { width: size, height: size }, pressed && styles.pressed]}>
      <Svg width={size} height={size} style={StyleSheet.absoluteFill}>
        {dots.map((d, i) => <Circle key={i} cx={d.x} cy={d.y} r={primary ? 1.6 : 1.4} fill={primary ? COLOR.accent : "#3a3a3f"} />)}
      </Svg>
      <DotIcon rows={rows} pitch={primary ? 3.6 : 3.2} radius={primary ? 1.25 : 1.1} color={primary ? COLOR.accentFg : COLOR.fg} />
    </Pressable>
  );
});

const styles = StyleSheet.create({
  stack: { marginTop: 4 },
  place: { position: "absolute", left: 0, right: 0, top: PEEK, height: CARD_H, transformOrigin: "50% 0%" },
  card: { ...SURFACE, flex: 1, overflow: "hidden" },
  cardInside: { flex: 1, paddingHorizontal: INSET, paddingTop: 18, paddingBottom: 18 },
  top: { flexDirection: "row", alignItems: "center", gap: 12 },
  why: { color: COLOR.mut2, fontSize: TYPE.meta, flex: 1 },
  count: { color: COLOR.dim, fontSize: TYPE.meta, fontVariant: ["tabular-nums"] },
  danger: { color: COLOR.danger },
  title: { color: COLOR.strong, fontSize: 24, lineHeight: 30, fontWeight: "300", letterSpacing: -0.4, marginTop: 12, flex: 1 },
  foot: { flexDirection: "row", alignItems: "center", gap: 12 },
  project: { flexDirection: "row", alignItems: "center", gap: 8, flex: 1 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  footText: { color: COLOR.dim, fontSize: TYPE.meta },
  mark: { position: "absolute", top: 0, bottom: 0, justifyContent: "center" },
  markRight: { right: INSET },
  markLeft: { left: INSET },
  markUp: { left: 0, right: 0, top: undefined, bottom: 14, alignItems: "center" },
  buttons: { flexDirection: "row", justifyContent: "center", alignItems: "center", gap: 40, marginTop: 26 },
  round: { alignItems: "center", justifyContent: "center" },
  dark: { backgroundColor: "#000", borderRadius: SURFACE.borderRadius },
  pressed: { opacity: 0.55 },
});
