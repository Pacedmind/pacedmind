import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Animated, Easing, PanResponder, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { AGENT, AgentIcon, COLOR, ICON, Icon, SNAP, SWIPE_FAR, haptic, useReducedMotion } from "./theme";
import { ActionButton } from "./ui";
import { shortDate, timeOf } from "./tasks";

/** How far a card goes before letting go of it acts (theme's SWIPE_FAR), and how fast a flick may be instead. */
const FAR = SWIPE_FAR;
const FLICK = 0.75;
/** How far up the card stays while the Execute sheet is open. */
const LIFT = 64;
/** Where a drag would send the card if let go now, by distance alone (`right`, `left`, `up`), or null. */
function zoneOf(g) {
  const up = -g.dy > Math.abs(g.dx);
  if (up) return -g.dy > FAR ? "up" : null;
  return g.dx > FAR ? "right" : g.dx < -FAR ? "left" : null;
}

const PRIORITY = { 1: "Urgent", 2: "High priority" };

/** The line at a card's foot: why it's on today's list (`late`, in muted red, when it's overdue), and that it's pressing. */
function why(task) {
  const time = timeOf(task.due);
  const reason = task.overdue ? `due ${shortDate(task.due)}`
    : task.dueToday ? (time ? `Due today at ${time}` : "Due today")
      : task.plannedTime ? `Today at ${task.plannedTime}` : "Planned for today";
  return { late: task.overdue ? "Overdue" : null, text: [reason, PRIORITY[task.priority]].filter(Boolean).join(" · ") };
}

/** The focused task keeps Home's three swipes and feeds their progress to the buttons and dot display. */
export function FocusTask({ top, onDone, onTomorrow, onChoose, onRun, onOpen, onHold, onDrag, onSlide, drag }) {
  const { width, height } = useWindowDimensions();
  const reduced = useReducedMotion();
  const [pan] = useState(() => new Animated.ValueXY());
  const [leaving, setLeaving] = useState(null);
  const now = useRef({ top, busy: false });
  const flingRef = useRef(null);
  // What the gesture's callbacks read, kept current after each render (before paint, so a touch never sees an old one).
  useLayoutEffect(() => {
    now.current = { top, busy: leaving !== null };
  });
  // Where the drag is now (zoneOf), so crossing into a zone ticks once.
  const zone = useRef(null);

  // Where the top card is, for what fills by it on the UI thread (the buttons, Home's display).
  useEffect(() => {
    if (!drag) return undefined;
    const id = pan.addListener(({ x, y }) => {
      if (!now.current.busy) {
        drag.x.set(x);
        drag.y.set(y);
      }
    });
    return () => {
      pan.removeListener(id);
      drag.x.set(0);
      drag.y.set(0);
    };
  }, [pan, drag]);

  useLayoutEffect(() => {
    if (leaving === null) pan.setValue({ x: 0, y: 0 });
  }, [leaving, pan, top.id]);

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
    now.current.busy = true;
    setLeaving(card.id);
    drag.x.set(0);
    drag.y.set(0);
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
      pan.setValue({ x: 0, y: 0 });
      if (direction === "up") onRun(card, choice);
      else (direction === "right" ? onDone : onTomorrow)(card);
    };
    if (reduced) return finish();
    if (direction === "up") {
      Animated.timing(pan, { toValue: to, duration: 180, easing: Easing.in(Easing.quad), useNativeDriver: false }).start(finish);
      return;
    }
    Animated.spring(pan, {
      toValue: to, velocity: { x: velocity, y: 0 },
      stiffness: 260, damping: 30, mass: 0.9, overshootClamping: true, restDisplacementThreshold: 40, restSpeedThreshold: 40, useNativeDriver: false,
    }).start(finish);
  }

  useLayoutEffect(() => {
    flingRef.current = fling;
  });

  const [follow] = useState(() => Animated.event([null, { dx: pan.x, dy: pan.y }], { useNativeDriver: false }));
  // The refs are read in the gesture's callbacks only, never while rendering.
  // eslint-disable-next-line react-hooks/refs
  const [responder] = useState(() => PanResponder.create({
    // Sideways or upwards is the card's; downwards stays the page's (pull to refresh).
    onMoveShouldSetPanResponderCapture: (_, g) => !now.current.busy && !!now.current.top
      && ((Math.abs(g.dx) > 8 && Math.abs(g.dx) > Math.abs(g.dy)) || (g.dy < -8 && -g.dy > Math.abs(g.dx))),
    onPanResponderGrant: () => {
      zone.current = null;
      onDrag?.(true);
      onSlide?.();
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
      if (up && (-g.dy > FAR || -g.vy > FLICK)) return flingRef.current("up");
      if (!up && (g.dx > FAR || g.vx > FLICK)) return flingRef.current("right", g.vx);
      if (!up && (g.dx < -FAR || g.vx < -FLICK)) return flingRef.current("left", g.vx);
      Animated.spring(pan, { toValue: { x: 0, y: 0 }, ...SNAP, useNativeDriver: false }).start();
    },
    onPanResponderTerminate: () => {
      zone.current = null;
      onDrag?.(false);
      Animated.spring(pan, { toValue: { x: 0, y: 0 }, ...SNAP, useNativeDriver: false }).start();
    },
  }));

  const reason = why(top);
  return (
    <View style={styles.focus}>
      <Animated.View {...responder.panHandlers}
        style={{ transform: [{ translateX: pan.x }, { translateY: pan.y }] }}
        onTouchStart={() => onDrag(true)} onTouchEnd={() => onDrag(false)} onTouchCancel={() => onDrag(false)}>
        <Pressable disabled={leaving !== null} accessibilityRole="button"
          accessibilityHint="Swipe right when done, left for tomorrow, up to execute it on your computer"
          accessibilityActions={[{ name: "done", label: "Done" }, { name: "tomorrow", label: "Tomorrow" }, { name: "run", label: "Execute" }]}
          onAccessibilityAction={(e) => fling({ done: "right", tomorrow: "left", run: "up" }[e.nativeEvent.actionName])}
          onPress={() => onOpen(top)} onLongPress={() => onHold(top)} delayLongPress={380}
          style={({ pressed }) => pressed && { opacity: 0.65 }}>
          <View style={styles.meta}>
            <View style={[styles.dot, { backgroundColor: top.color ?? COLOR.dim }]} />
            <Text numberOfLines={1} style={[styles.muted, { flexShrink: 1 }]}>{top.project ?? "Inbox"}</Text>
            <Text style={styles.muted}>·</Text>
            <Doer task={top} />
            <Text style={styles.muted}>{AGENT[top.doer]}</Text>
          </View>
          <Text numberOfLines={2} adjustsFontSizeToFit minimumFontScale={0.72} style={styles.title}>{top.title}</Text>
          <Text style={styles.muted}>
            {reason.late && <Text style={{ color: COLOR.danger }}>{reason.late} · </Text>}{reason.text}
          </Text>
        </Pressable>
      </Animated.View>
      <View style={styles.buttons}>
        <ActionButton icon={ICON.later} label="Tomorrow" direction="left" drag={drag} onPress={() => fling("left")} />
        <ActionButton icon={ICON.play} label="Execute" main direction="up" drag={drag} onPress={() => fling("up")} />
        <ActionButton icon={ICON.check} label="Done" direction="right" drag={drag} onPress={() => fling("right")} />
      </View>
    </View>
  );
}

export function Doer({ task }) {
  return (
    <View style={styles.who}>
      {task.doer === "human" ? <Icon d={ICON.user} size={15} color={COLOR.mut} /> : <AgentIcon agent={task.doer} size={15} color={COLOR.mut} />}
    </View>
  );
}

const styles = StyleSheet.create({
  focus: { paddingVertical: 22 },
  meta: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  who: { width: 26, height: 26, borderRadius: 13, alignItems: "center", justifyContent: "center", backgroundColor: COLOR.line },
  muted: { color: COLOR.mut, fontSize: 14, textAlign: "center" },
  title: { color: COLOR.strong, fontSize: 30, letterSpacing: -0.8, fontWeight: "600", textAlign: "center", marginVertical: 12 },
  buttons: { marginTop: 22, flexDirection: "row", justifyContent: "center", gap: 24 },
});
