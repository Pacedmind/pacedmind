import { useLayoutEffect, useRef, useState } from "react";
import { Animated, PanResponder, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { AGENT, COLOR, ICON, Icon, SNAP, SPRING, TYPE, haptic, useReducedMotion } from "./theme";
import { shortDate, timeOf } from "./tasks";

/** How far a card goes before letting go of it acts, and how fast a flick may be instead. */
const FAR = 96;
const FLICK = 0.75;
/** How far up the card stays while the Execute sheet is open. */
const LIFT = 64;
const CARD_H = 212;
/** Where the cards behind the top one sit, by depth: lower, smaller, fainter. */
const DEPTH = [0, 1, 2, 3];
const LOWER = [0, 18, 33, 44];
const SMALLER = [1, 0.94, 0.88, 0.83];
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
export function Deck({ tasks, onDone, onTomorrow, onChoose, onRun, onOpen, onHold, onDrag }) {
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
    Animated.spring(shift, { toValue: 0, ...SPRING }).start();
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
  const tilt = pan.x.interpolate({ inputRange: [-width, 0, width], outputRange: ["-9deg", "0deg", "9deg"] });
  const showing = (range, output) => pan[range === "up" ? "y" : "x"].interpolate({
    inputRange: range === "left" || range === "up" ? [-FAR, -16] : [16, FAR], outputRange: output, extrapolate: "clamp",
  });

  return (
    <View>
      <View style={[styles.stack, { height: CARD_H + LOWER[2] + 4 }]}>
        {cards.slice(0, 3).map((t, i) => {
          const depth = Animated.add(shift, i);
          const at = (output) => depth.interpolate({ inputRange: DEPTH, outputRange: output, extrapolate: "clamp" });
          const first = i === 0;
          const reason = why(t);
          return (
            // Two layers: the depth springs on the native driver, the finger's drag on the JS one.
            <Animated.View key={t.id} style={[styles.place, { zIndex: 10 - i, opacity: at(SHOWN), transform: [{ translateY: at(LOWER) }, { scale: at(SMALLER) }] }]}>
            <Animated.View {...(first ? responder.panHandlers : {})}
              style={[styles.card, first && { transform: [{ translateX: pan.x }, { translateY: pan.y }, { rotate: tilt }] }]}
              // A drag that starts on the top card is the card's, so the page under it stops scrolling until you let go.
              onTouchStart={first ? () => onDrag?.(true) : undefined} onTouchEnd={first ? () => onDrag?.(false) : undefined}
              onTouchCancel={first ? () => onDrag?.(false) : undefined}>
              <Pressable disabled={!first} accessibilityRole="button" accessibilityLabel={t.title}
                accessibilityHint="Swipe right when done, left for tomorrow, up to execute it on your computer"
                accessibilityActions={[{ name: "done", label: "Done" }, { name: "tomorrow", label: "Tomorrow" }, { name: "run", label: "Execute" }]}
                onAccessibilityAction={(e) => fling({ done: "right", tomorrow: "left", run: "up" }[e.nativeEvent.actionName])}
                onPress={() => onOpen(t)} onLongPress={() => onHold(t)} delayLongPress={380}
                android_ripple={{ color: COLOR.sel }} style={styles.cardInside}>
                <Text numberOfLines={1} style={[styles.why, reason.danger && styles.danger]}>{reason.text}</Text>
                <Text numberOfLines={4} style={styles.title}>{t.title}</Text>
                <View style={styles.foot}>
                  {t.project ? <View style={styles.project}>
                    <View style={[styles.dot, { backgroundColor: t.color ?? COLOR.faint }]} />
                    <Text numberOfLines={1} style={styles.footText}>{t.project}</Text>
                  </View> : <View style={styles.project} />}
                  <Text style={styles.footText}>{t.doer === "human" ? "Yours" : AGENT[t.doer]}</Text>
                </View>
                {first && <>
                  <Animated.View pointerEvents="none" style={[styles.stamp, styles.stampRight, { opacity: showing("right", [0, 1]) }]}>
                    <Icon d={ICON.check} size={18} color={COLOR.bg} width={2.6} /><Text style={styles.stampText}>Done</Text>
                  </Animated.View>
                  <Animated.View pointerEvents="none" style={[styles.stamp, styles.stampLeft, { opacity: showing("left", [1, 0]) }]}>
                    <Text style={styles.stampText}>Tomorrow</Text>
                  </Animated.View>
                  <Animated.View pointerEvents="none" style={[styles.stamp, styles.stampUp, { opacity: showing("up", [1, 0]) }]}>
                    <Icon d={ICON.play} size={14} color={COLOR.bg} width={2.4} />
                    <Text style={styles.stampText}>Execute</Text>
                  </Animated.View>
                </>}
              </Pressable>
              {!first && <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.dark, { opacity: at(DARKER) }]} />}
            </Animated.View>
            </Animated.View>
          );
        })}
      </View>
      <View style={styles.buttons}>
        <Round icon={ICON.later} label="Tomorrow" onPress={() => fling("left")} />
        <Round icon={ICON.play} label="Execute" big onPress={() => fling("up")} />
        <Round icon={ICON.check} label="Done" onPress={() => fling("right")} />
      </View>
    </View>
  );
}

function Round({ icon, label, big, onPress }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} hitSlop={6} style={styles.round}>
      {({ pressed }) => <>
        <View style={[styles.roundIcon, big && styles.roundBig, pressed && styles.pressed]}>
          <Icon d={icon} size={big ? 22 : 20} color={big ? COLOR.bg : COLOR.fg} width={2.1} />
        </View>
        <Text numberOfLines={1} style={styles.roundLabel}>{label}</Text>
      </>}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  stack: { marginTop: 4 },
  place: { position: "absolute", left: 0, right: 0, top: 0, height: CARD_H },
  card: {
    flex: 1, borderRadius: 22, backgroundColor: COLOR.raised,
    borderWidth: StyleSheet.hairlineWidth, borderColor: COLOR.lineStrong, overflow: "hidden",
    shadowColor: "#000", shadowOpacity: 0.5, shadowRadius: 18, shadowOffset: { width: 0, height: 10 }, elevation: 6,
  },
  cardInside: { flex: 1, padding: 20, paddingTop: 18 },
  why: { color: COLOR.mut2, fontSize: TYPE.meta, fontWeight: "500" },
  danger: { color: COLOR.danger },
  title: { color: COLOR.strong, fontSize: 21, lineHeight: 27, fontWeight: "600", letterSpacing: -0.2, marginTop: 10, flex: 1 },
  foot: { flexDirection: "row", alignItems: "center", gap: 12 },
  project: { flexDirection: "row", alignItems: "center", gap: 7, flex: 1 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  footText: { color: COLOR.mut, fontSize: TYPE.meta },
  stamp: { position: "absolute", top: 16, flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 11, height: 28, borderRadius: 14, backgroundColor: COLOR.strong },
  stampRight: { left: 16 },
  stampLeft: { right: 16 },
  stampUp: { alignSelf: "center", top: undefined, bottom: 16 },
  stampText: { color: COLOR.bg, fontSize: 13, fontWeight: "700" },
  buttons: { flexDirection: "row", justifyContent: "center", alignItems: "flex-start", gap: 34, marginTop: 18 },
  round: { alignItems: "center", gap: 7, width: 78 },
  // The same height for each, so the three labels line up.
  roundIcon: { width: 50, height: 50, marginVertical: 4, borderRadius: 25, backgroundColor: COLOR.ctl, alignItems: "center", justifyContent: "center" },
  roundBig: { width: 58, height: 58, marginVertical: 0, borderRadius: 29, backgroundColor: COLOR.strong },
  dark: { backgroundColor: "#000", borderRadius: 22 },
  pressed: { transform: [{ scale: 0.92 }], opacity: 0.85 },
  roundLabel: { color: COLOR.mut, fontSize: 12.5 },
});
