import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Animated, BackHandler, PanResponder, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { SignedOut, cache, cached } from "./api";
import { COLOR, EDGE, FadeIn, SNAP, SURFACE, TAB_H, haptic, useReducedMotion } from "./theme";
import { EventRow, LoadingGroup, TaskRow } from "./tasks";
import { Button, Group, PageHead, Row } from "./ui";
import { useSheet } from "./sheet";

const pad = (n) => String(n).padStart(2, "0");
const toStr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parse = (s) => {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
};
const addDays = (s, n) => {
  const d = parse(s);
  d.setDate(d.getDate() + n);
  return toStr(d);
};
const mondayOf = (s) => addDays(s, -((parse(s).getDay() + 6) % 7));
const LETTERS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/**
 * A horizontal swipe on a view that also scrolls vertically: it claims the gesture only once the finger clearly moves
 * sideways, follows it, and springs to the next or previous item (or back) when let go.
 */
function useSwipe(onNext, onPrevious) {
  const { width } = useWindowDimensions();
  const [x] = useState(() => new Animated.Value(0));
  const handlers = useRef({ onNext, onPrevious });
  handlers.current = { onNext, onPrevious };
  const responder = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > 14 && Math.abs(g.dx) > Math.abs(g.dy) * 1.6,
    onPanResponderMove: (_, g) => x.setValue(g.dx * 0.9),
    onPanResponderRelease: (_, g) => {
      const go = Math.abs(g.dx) > width * 0.22 || Math.abs(g.vx) > 0.45;
      if (!go) {
        Animated.spring(x, { toValue: 0, ...SNAP }).start();
        return;
      }
      const sign = g.dx < 0 ? -1 : 1;
      haptic.select();
      Animated.timing(x, { toValue: sign * width * 0.35, duration: 90, useNativeDriver: true }).start(() => {
        (sign < 0 ? handlers.current.onNext : handlers.current.onPrevious)();
        x.setValue(-sign * width * 0.25);
        Animated.spring(x, { toValue: 0, ...SNAP }).start();
      });
    },
    onPanResponderTerminate: () => Animated.spring(x, { toValue: 0, ...SNAP }).start(),
  }), [x, width]);
  return [x, responder.panHandlers];
}

/**
 * Calendar as the phone's own screen: a week strip on top (swipe it for other weeks) and the chosen day's agenda
 * below (swipe it for the next or previous day): the calendar's events in time order, then the tasks planned or due
 * that day. Weeks come from the mobile API (mobileDays) and are kept on the phone.
 */
export function CalendarScreen({ origin, api, onClose, onOpen, onSignedOut, onMissing, active = true, reload = 0 }) {
  const today = toStr(new Date());
  const [day, setDay] = useState(today);
  const week = mondayOf(day);
  const [weeks, setWeeks] = useState(() => ({ [week]: cached(origin, `days-${week}`)?.data ?? null }));
  const [error, setError] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const reduced = useReducedMotion();
  const { note } = useSheet();

  const load = useCallback((monday) => api.days(monday, 7).then((next) => {
    setWeeks((all) => ({ ...all, [monday]: next }));
    cache(origin, `days-${monday}`, next);
    setError(null);
  }, (e) => {
    if (e instanceof SignedOut) onSignedOut?.();
    // A server from before the phone's Calendar: the planner's page takes its place (App's OrWeb).
    else if ((e.status === 404 || e.status === 405) && !cached(origin, `days-${monday}`) && onMissing) onMissing();
    else setError(e.message);
  }), [api, origin, onSignedOut, onMissing]);

  useEffect(() => {
    setWeeks((all) => (all[week] !== undefined ? all : { ...all, [week]: cached(origin, `days-${week}`)?.data ?? null }));
    load(week);
    // The weeks on either side, so a swipe finds them ready.
    const timer = setTimeout(() => { load(addDays(week, 7)); load(addDays(week, -7)); }, 400);
    return () => clearTimeout(timer);
  }, [week, load, origin, reload]);

  useEffect(() => {
    if (!active || !onClose) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => { onClose(); return true; });
    return () => subscription.remove();
  }, [active, onClose]);

  const [stripX, stripHandlers] = useSwipe(() => setDay((d) => addDays(d, 7)), () => setDay((d) => addDays(d, -7)));
  const [dayX, dayHandlers] = useSwipe(() => setDay((d) => addDays(d, 1)), () => setDay((d) => addDays(d, -1)));
  /** Shows another day, with a tick as it changes (a swipe ticks in useSwipe). */
  const pick = (d) => {
    if (d !== day) haptic.select();
    setDay(d);
  };

  const data = weeks[week];
  const shown = data?.days.find((d) => d.date === day);
  const busy = new Set((data?.days ?? []).filter((d) => d.tasks.length || d.events.length).map((d) => d.date));
  const date = parse(day);
  const heading = date.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
  const month = parse(week).toLocaleDateString("en-GB", { month: "long", year: "numeric" });

  async function pull() {
    setRefreshing(true);
    await load(week);
    setRefreshing(false);
  }

  async function toggle(task) {
    const flip = (done) => setWeeks((all) => {
      const w = all[week];
      if (!w) return all;
      const next = { ...w, days: w.days.map((d) => ({ ...d, tasks: d.tasks.map((t) => (t.id === task.id ? { ...t, done } : t)) })) };
      cache(origin, `days-${week}`, next);
      return { ...all, [week]: next };
    });
    flip(!task.done);
    try {
      await api.done(task.id, !task.done);
    } catch (e) {
      flip(task.done);
      if (e instanceof SignedOut) onSignedOut?.();
      else {
        haptic.warning();
        note(e.message);
      }
    }
  }

  const events = shown?.events ?? [];
  const tasks = shown?.tasks ?? [];

  return (
    <View style={styles.screen}>
      <View style={styles.top}>
        {/* The month is the page's title; opened from More, the way back is over it. */}
        <PageHead title={month} onBack={onClose}
          right={<Button small label="Today" disabled={day === today} onPress={() => pick(today)} />} />

        {/* The week on a surface; a swipe slides the days inside it. */}
        <View style={styles.week}>
          <Animated.View {...stripHandlers} style={[styles.strip, { transform: [{ translateX: reduced ? 0 : stripX }] }]}>
            {LETTERS.map((letter, i) => {
              const d = addDays(week, i);
              const selected = d === day;
              return (
                <Pressable key={d} accessibilityRole="button" accessibilityState={{ selected }}
                  accessibilityLabel={parse(d).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}
                  onPress={() => pick(d)} style={styles.cell}>
                  <Text style={[styles.letter, selected && styles.letterOn]}>{letter}</Text>
                  <View style={[styles.num, selected && styles.numOn, !selected && d === today && styles.numToday]}>
                    <Text style={[styles.numText, selected && styles.numTextOn, !selected && d === today && styles.numTextToday]}>{parse(d).getDate()}</Text>
                  </View>
                  <View style={[styles.mark, busy.has(d) && styles.markOn]} />
                </Pressable>
              );
            })}
          </Animated.View>
        </View>
      </View>

      <Animated.View {...dayHandlers} style={[styles.agenda, { transform: [{ translateX: reduced ? 0 : dayX }] }]}>
        <ScrollView contentContainerStyle={styles.scroll}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={pull} tintColor={COLOR.mut} colors={[COLOR.accent]} progressBackgroundColor={COLOR.ctl} />}>
          {!data && !error && <LoadingGroup label={heading} rows={4} />}
          {!data && error && <Group label={heading}><Row meta={error} last /></Group>}
          {/* The day's events in time order, then its tasks, as rows of one surface. */}
          {data && <FadeIn key={day}>
            <Group label={heading}>
              {events.map((e, i) => <EventRow key={e.id} event={e} last={!tasks.length && i === events.length - 1} />)}
              {tasks.map((t, i) => <TaskRow key={t.id} task={t} last={i === tasks.length - 1}
                onToggle={() => toggle(t)} onOpen={() => onOpen(t.href, t.key, t)} />)}
              {!events.length && !tasks.length && <Row meta="Nothing planned. Swipe for other days." last />}
            </Group>
          </FadeIn>}
        </ScrollView>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLOR.bg },
  top: { paddingHorizontal: EDGE, paddingTop: 18 },
  week: { ...SURFACE, overflow: "hidden" },
  strip: { flexDirection: "row", paddingHorizontal: 8, paddingTop: 14, paddingBottom: 10 },
  cell: { flex: 1, alignItems: "center", gap: 6 },
  letter: { color: COLOR.dim, fontSize: 12, fontWeight: "500" },
  letterOn: { color: COLOR.fg2 },
  num: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" },
  // The chosen day in navy, today ringed in it.
  numOn: { backgroundColor: COLOR.accentStrong },
  numToday: { borderWidth: 1, borderColor: COLOR.accent },
  numText: { color: COLOR.fg, fontSize: 16, fontWeight: "500", fontVariant: ["tabular-nums"] },
  numTextOn: { color: COLOR.ink, fontWeight: "600" },
  numTextToday: { color: COLOR.accent },
  mark: { width: 4, height: 4, borderRadius: 2 },
  markOn: { backgroundColor: COLOR.faint },
  agenda: { flex: 1 },
  scroll: { paddingHorizontal: EDGE, paddingTop: 28, paddingBottom: TAB_H + 40 },
});
