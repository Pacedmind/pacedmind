import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Animated, Easing, PanResponder, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import Svg, { Circle } from "react-native-svg";
import { AGENT, COLOR, ICON, Icon, SNAP, SPRING, TYPE, haptic, useReducedMotion } from "./theme";
import { shortDate, timeOf } from "./tasks";

/** How far a card goes before letting go of it acts, and how fast a flick may be instead. */
const FAR = 96;
const FLICK = 0.75;
/** How far up the card stays while the Execute sheet is open. */
const LIFT = 64;
const CARD_H = 216;
/** Where the cards behind the top one sit, by depth: higher (peeking over it), smaller, darker. */
const DEPTH = [0, 1, 2, 3];
const LOWER = [0, -18, -34, -46];
const SMALLER = [1, 0.95, 0.9, 0.86];
/** Room above the top card for the ones peeking over it. */
const PEEK = 40;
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
export function Deck({ tasks, progress, start, onDone, onTomorrow, onChoose, onRun, onOpen, onHold, onDrag }) {
  const { width, height } = useWindowDimensions();
  const reduced = useReducedMotion();
  const [pan] = useState(() => new Animated.ValueXY());
  const [shift] = useState(() => new Animated.Value(0));
  // The stack dealt in once Home shows, then the buttons popping up one after another.
  const [dealt] = useState(() => new Animated.Value(reduced ? 1 : 0));
  const [popped] = useState(() => [0, 1, 2].map(() => new Animated.Value(reduced ? 1 : 0)));
  // A button presses itself in when its swipe goes: Tomorrow, Execute, Done.
  const [kicks] = useState(() => ({ left: new Animated.Value(1), up: new Animated.Value(1), right: new Animated.Value(1) }));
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
    kick(direction);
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

  useEffect(() => {
    if (!start) return;
    if (reduced) {
      dealt.setValue(1);
      popped.forEach((v) => v.setValue(1));
      return;
    }
    Animated.parallel([
      Animated.spring(dealt, { toValue: 1, stiffness: 170, damping: 17, mass: 1, delay: 380, useNativeDriver: true }),
      Animated.stagger(90, [1, 0, 2].map((i) => Animated.spring(popped[i], { toValue: 1, stiffness: 260, damping: 13, mass: 0.7, delay: 620, useNativeDriver: true }))),
    ]).start();
  }, [start, reduced, dealt, popped]);

  function kick(direction) {
    if (reduced) return;
    const v = kicks[direction];
    v.setValue(0.84);
    Animated.spring(v, { toValue: 1, stiffness: 380, damping: 11, mass: 0.6, useNativeDriver: true }).start();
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
  const done = progress?.done ?? 0;
  const total = progress?.total ?? cards.length;

  return (
    <View>
      <Animated.View style={[styles.stack, { height: CARD_H + PEEK + 4 }, {
        opacity: dealt,
        transform: [
          { translateY: dealt.interpolate({ inputRange: [0, 1], outputRange: [80, 0] }) },
          { scale: dealt.interpolate({ inputRange: [0, 1], outputRange: [0.92, 1] }) },
        ],
      }]}>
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
                {first && <>
                  {/* Dragging lights the side it's going to, with the mark of what letting go does. */}
                  <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.wash, { opacity: showing("right", [0, 1]) }]}>
                    <View style={[styles.mark, styles.markRight]}><Icon d={ICON.check} size={20} color={COLOR.fg} width={2} /></View>
                  </Animated.View>
                  <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.wash, { opacity: showing("left", [1, 0]) }]}>
                    <View style={[styles.mark, styles.markLeft]}><Icon d={ICON.later} size={20} color={COLOR.fg} width={2} /></View>
                  </Animated.View>
                  <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.washUp, { opacity: showing("up", [1, 0]) }]}>
                    <View style={[styles.mark, styles.markUp]}><Icon d={ICON.play} size={18} color={COLOR.accentFg} width={2} /></View>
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
      </Animated.View>
      <View style={styles.buttons}>
        <Round icon={ICON.later} label="Tomorrow" kick={kicks.left} shown={popped[0]} onPress={() => fling("left")} />
        <Round icon={ICON.play} label="Execute" big kick={kicks.up} shown={popped[1]} onPress={() => fling("up")} />
        <Round icon={ICON.check} label="Done" kick={kicks.right} shown={popped[2]} onPress={() => fling("right")} />
      </View>
    </View>
  );
}

/** The one primary action: navy, breathing, with a light that runs round it. */
function Halo({ size }) {
  const reduced = useReducedMotion();
  const [turn] = useState(() => new Animated.Value(0));
  const [breath] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (reduced) return undefined;
    const loops = [
      Animated.loop(Animated.timing(turn, { toValue: 1, duration: 2800, easing: Easing.linear, useNativeDriver: true })),
      Animated.loop(Animated.sequence([
        Animated.timing(breath, { toValue: 1, duration: 1600, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
        Animated.timing(breath, { toValue: 0, duration: 1600, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
      ])),
    ];
    loops.forEach((l) => l.start());
    return () => loops.forEach((l) => l.stop());
  }, [turn, breath, reduced]);
  const ring = size + 12;
  const r = ring / 2 - 1.5;
  const length = 2 * Math.PI * r;
  return <>
    <Animated.View pointerEvents="none" style={[styles.glow, {
      width: size, height: size, borderRadius: size / 2,
      opacity: breath.interpolate({ inputRange: [0, 1], outputRange: [0.25, 0.6] }),
      transform: [{ scale: breath.interpolate({ inputRange: [0, 1], outputRange: [1.05, 1.32] }) }],
    }]} />
    {!reduced && <Animated.View pointerEvents="none" style={[styles.orbit, {
      width: ring, height: ring,
      transform: [{ rotate: turn.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] }) }],
    }]}>
      <Svg width={ring} height={ring}>
        <Circle cx={ring / 2} cy={ring / 2} r={r} fill="none" stroke={COLOR.accent} strokeWidth={1.6} strokeLinecap="round"
          strokeDasharray={`${length * 0.22} ${length}`} opacity={0.9} />
      </Svg>
    </Animated.View>}
  </>;
}

function Round({ icon, label, big, kick, shown, onPress }) {
  const size = big ? 74 : 58;
  return (
    <Animated.View style={{ opacity: shown, transform: [{ scale: Animated.multiply(kick, shown.interpolate({ inputRange: [0, 1], outputRange: [0.4, 1] })) }] }}>
      <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} hitSlop={8} style={styles.round}>
        {({ pressed }) => <>
          {big && <Halo size={size} />}
          <View style={[styles.roundIcon, { width: size, height: size, borderRadius: size / 2 }, big && styles.roundBig, pressed && styles.pressed]}>
            <Icon d={icon} size={big ? 24 : 21} color={big ? COLOR.accentFg : COLOR.fg} width={big ? 1.6 : 1.5} />
          </View>
        </>}
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  stack: { marginTop: 4 },
  place: { position: "absolute", left: 0, right: 0, top: PEEK, height: CARD_H, transformOrigin: "50% 0%" },
  card: {
    flex: 1, borderRadius: 30, backgroundColor: "#101012",
    borderWidth: 1, borderColor: "#232327", overflow: "hidden",
    shadowColor: "#000", shadowOpacity: 0.55, shadowRadius: 26, shadowOffset: { width: 0, height: 18 }, elevation: 10,
  },
  cardInside: { flex: 1, paddingHorizontal: 24, paddingTop: 22, paddingBottom: 20 },
  top: { flexDirection: "row", alignItems: "center", gap: 12 },
  why: { color: COLOR.mut2, fontSize: TYPE.meta, flex: 1 },
  count: { color: COLOR.dim, fontSize: TYPE.meta, fontVariant: ["tabular-nums"] },
  danger: { color: COLOR.danger },
  title: { color: COLOR.strong, fontSize: 27, lineHeight: 32, fontWeight: "300", letterSpacing: -0.5, marginTop: 14, flex: 1 },
  foot: { flexDirection: "row", alignItems: "center", gap: 12 },
  project: { flexDirection: "row", alignItems: "center", gap: 8, flex: 1 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  footText: { color: COLOR.dim, fontSize: TYPE.meta },
  wash: { backgroundColor: "rgba(228,228,231,0.06)", justifyContent: "center" },
  washUp: { backgroundColor: "rgba(46,75,145,0.16)", justifyContent: "flex-end", alignItems: "center" },
  mark: { position: "absolute", width: 42, height: 42, borderRadius: 21, backgroundColor: "rgba(228,228,231,0.1)", alignItems: "center", justifyContent: "center" },
  markRight: { right: 20 },
  markLeft: { left: 20 },
  markUp: { bottom: 18, alignSelf: "center", backgroundColor: COLOR.accentStrong },
  buttons: { flexDirection: "row", justifyContent: "center", alignItems: "center", gap: 22, marginTop: 26 },
  round: { alignItems: "center", justifyContent: "center", width: 88, height: 88 },
  roundIcon: { backgroundColor: "#0d0d0f", borderWidth: 1, borderColor: "#1e1e21", alignItems: "center", justifyContent: "center" },
  roundBig: { backgroundColor: COLOR.accentStrong, borderColor: "rgba(255,255,255,0.08)" },
  glow: { position: "absolute", backgroundColor: COLOR.accentStrong },
  orbit: { position: "absolute" },
  dark: { backgroundColor: "#000", borderRadius: 30 },
  pressed: { transform: [{ scale: 0.9 }], opacity: 0.9 },
});
