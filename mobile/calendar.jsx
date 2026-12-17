import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Animated, BackHandler, Dimensions, Easing, KeyboardAvoidingView, Modal, PanResponder, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View,
  useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Line } from "react-native-svg";
import { SignedOut, cache, cached, cachedHome } from "./api";
import { COLOR, EDGE, FadeIn, ICON, Icon, LABEL, SNAP, SURFACE, TAB_H, TYPE, animateLayout, haptic, useReducedMotion } from "./theme";
import { EventRow, LoadingGroup, TaskRow, shortDate, timeOf } from "./tasks";
import { Button, Choice, Fact, Field, Group, RoundButton, Row, SCRIM, SELECTED, SHEET, SheetHead, Track } from "./ui";
import { useSheet } from "./sheet";
import { useTaskChanges } from "./task-changes";
import { useLock } from "./lock";

const pad = (n) => String(n).padStart(2, "0");
const toStr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parse = (s) => {
  const [y, m, d] = s.slice(0, 10).split("-").map(Number);
  return new Date(y, m - 1, d);
};
const addDays = (s, n) => {
  const d = parse(s);
  d.setDate(d.getDate() + n);
  return toStr(d);
};
const mondayOf = (s) => addDays(s, -((parse(s).getDay() + 6) % 7));
/** The first of the month `s` is in. */
const monthOf = (s) => `${s.slice(0, 7)}-01`;
/** The first of the month `n` months from the one `s` is in. */
const addMonths = (s, n) => {
  const d = parse(s);
  return toStr(new Date(d.getFullYear(), d.getMonth() + n, 1));
};
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const LETTERS = ["M", "T", "W", "T", "F", "S", "S"];

const longDay = (s) => parse(s).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
const shortDay = (s) => parse(s).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
const monthTitle = (s) => parse(s).toLocaleDateString("en-GB", { month: "long", year: "numeric" });

/** "Today", "Tomorrow" or "Yesterday" for those days, else null. */
function relative(date, today) {
  if (date === today) return "Today";
  if (date === addDays(today, 1)) return "Tomorrow";
  if (date === addDays(today, -1)) return "Yesterday";
  return null;
}

/** A day in words: "Today, Wednesday 9 December", or the date alone. */
const dayWords = (date, today) => [relative(date, today), longDay(date)].filter(Boolean).join(", ");

/** "today", "tomorrow", or "on Fri 12 Dec", to go in a sentence. */
const when = (date, today) => relative(date, today)?.toLowerCase() ?? `on ${shortDay(date)}`;

/** The day's hour grid: how tall an hour is, the room above 00:00 and below 24:00, and the hours' labels on the left. */
const HOUR = 56;
const TOP = 10;
const GRID_H = TOP * 2 + 24 * HOUR;
const LABEL_W = 38;
const GUTTER = 46;
const DAY_MIN = 24 * 60;
/** The shortest block, and the minutes it stands for when blocks side by side are worked out. */
const MIN_H = 26;
const MIN_SPAN = Math.ceil((MIN_H / HOUR) * 60);

const minutesOf = (hhmm) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};
/** "HH:mm" for minutes since midnight; the day's end is "24:00". */
const clock = (min) => (min >= DAY_MIN ? "24:00" : `${pad(Math.floor(min / 60))}:${pad(min % 60)}`);
/** How long, in words: "45 min", "1 h", "1 h 30 min". */
const length = (min) => (min < 60 ? `${min} min` : min % 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min / 60} h`);

/** The times a task can be planned at from the phone: every half hour from 06:00 to 23:30. */
const TIMES = Array.from({ length: 36 }, (_, i) => clock(360 + i * 30));
const PILL = 78;
const PILL_GAP = 8;

/** The Today button's dot icon (a ring round a dot: now) and its line drawing; the month's way forward in dots. */
const TODAY_ICON = "M5 12a7 7 0 1 0 14 0a7 7 0 1 0 -14 0 M12 12h.01";

/** Where an event sits on its day, in minutes from midnight: one that runs past midnight ends at 24:00. */
function eventSpan(e, date) {
  const start = timeOf(e.start);
  const from = start && e.start.slice(0, 10) === date ? minutesOf(start) : 0;
  const end = timeOf(e.end);
  const to = !e.end || e.end.slice(0, 10) > date || !end || end === "23:59" ? DAY_MIN : minutesOf(end);
  return { from, to: to > from ? to : from + 30, allDay: !start || (from === 0 && to >= DAY_MIN) };
}

/**
 * Places a day's timed items side by side where they overlap: each gets its column (`col`) of the columns its cluster
 * of overlapping items needs (`cols`). Short ones count as tall as they're drawn.
 */
function columns(items) {
  const sorted = [...items].sort((a, b) => a.from - b.from || b.to - a.to);
  const out = [];
  let group = [];
  let ends = [];
  let groupEnd = -1;
  const flush = () => {
    for (const item of group) out.push({ ...item, cols: ends.length });
    group = [];
    ends = [];
    groupEnd = -1;
  };
  for (const item of sorted) {
    const end = Math.max(item.to, item.from + MIN_SPAN);
    if (group.length && item.from >= groupEnd) flush();
    let col = ends.findIndex((e) => e <= item.from);
    if (col < 0) {
      col = ends.length;
      ends.push(end);
    } else ends[col] = end;
    group.push({ ...item, col });
    groupEnd = Math.max(groupEnd, end);
  }
  if (group.length) flush();
  return out;
}

/**
 * A day sorted for its screen: the events with a time and the tasks planned at a time that day, as blocks for the hour
 * grid (a task runs to its due time that day, else half an hour), and what goes under "Any time" (all-day events, and
 * tasks without a time that day).
 */
function sortDay(d) {
  const timed = [];
  const anyEvents = [];
  const anyTasks = [];
  for (const e of d?.events ?? []) {
    const span = eventSpan(e, d.date);
    if (span.allDay) anyEvents.push({ ...e, start: e.start.slice(0, 10), end: null, event: e });
    else timed.push({ kind: "event", id: `e${e.id}`, event: e, title: e.title, from: span.from, to: span.to, done: e.done });
  }
  for (const t of d?.tasks ?? []) {
    if (t.planned === d.date && t.plannedTime) {
      const from = minutesOf(t.plannedTime);
      const due = t.due && t.due.slice(0, 10) === d.date ? timeOf(t.due) : null;
      const to = due && minutesOf(due) > from ? minutesOf(due) : from + 30;
      timed.push({ kind: "task", id: `t${t.id}`, task: t, title: t.title, from, to: Math.min(DAY_MIN, to), done: t.done });
    } else anyTasks.push(t);
  }
  return { timed: columns(timed), anyEvents, anyTasks };
}

/**
 * What a day holds, for the dots under its number: what's still to do (open tasks, events not over), what's done, and
 * whether a task due that day is still open after it (overdue). Undefined while the day isn't known, null when empty.
 */
function markOf(d, today, minute) {
  if (!d) return undefined;
  let open = 0;
  let done = 0;
  let late = false;
  for (const t of d.tasks) {
    if (t.done) done++;
    else {
      open++;
      if (d.date < today && t.due && t.due.slice(0, 10) === d.date) late = true;
    }
  }
  for (const e of d.events) {
    const over = e.done || d.date < today || (d.date === today && eventSpan(e, d.date).to <= minute);
    if (over) done++;
    else open++;
  }
  return open || done ? { open, done, late } : null;
}

/** A timed item's state: done (or over), happening now, or still ahead. An open task is never over: it's still to do. */
function stateOf(item, day, today, minute) {
  const now = day === today && item.from <= minute && minute < item.to;
  if (item.kind === "task") return item.done ? "done" : now ? "now" : "ahead";
  if (item.done || day < today || (day === today && item.to <= minute)) return "done";
  return now ? "now" : "ahead";
}

/** A day as it is once `task` is planned on `date` at `time`: on it when that's its day or it's due then, off it otherwise. */
function placed(d, task, date, time) {
  const moved = { ...task, planned: date, plannedTime: date ? time : null };
  const has = d.tasks.some((t) => t.id === task.id);
  const belongs = d.date === date || (!!task.due && task.due.slice(0, 10) === d.date);
  if (!belongs) return has ? { ...d, tasks: d.tasks.filter((t) => t.id !== task.id) } : d;
  return { ...d, tasks: has ? d.tasks.map((t) => (t.id === task.id ? moved : t)) : [...d.tasks, moved] };
}

/**
 * The days the phone has (`all`, what the server answered; `saved`, what it kept from before) with `change` made to
 * each: the ones it changed, with the rest of their weeks, so a week stays whole to be saved again.
 */
function edited(all, saved, change) {
  const known = { ...saved, ...all };
  let next = all;
  for (const [date, d] of Object.entries(known)) {
    const after = change(d);
    if (after === d) continue;
    if (next === all) next = { ...all };
    const monday = mondayOf(date);
    for (let i = 0; i < 7; i++) {
      const other = addDays(monday, i);
      if (!next[other] && known[other]) next[other] = known[other];
    }
    next[date] = after;
  }
  return next;
}

/** The days kept on the phone for these weeks (by their Mondays), by date. */
function readSaved(origin, mondays) {
  const out = {};
  for (const monday of mondays) for (const d of cached(origin, `days-${monday}`)?.data?.days ?? []) out[d.date] = d;
  return out;
}

/** The time now, again every half minute while `on` (the screen in sight): today's date and the minutes since midnight. */
function useClock(on) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!on) return undefined;
    const tick = () => setNow(new Date());
    const first = setTimeout(tick, 0);
    const timer = setInterval(tick, 30_000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [on]);
  return { today: toStr(now), minute: now.getHours() * 60 + now.getMinutes() };
}

/**
 * A sideways swipe on a view that also scrolls up and down: it takes the gesture once the finger clearly moves
 * sideways, follows it, and when let go far or fast enough slides out, calls `onStep(1)` (swiped left: the next) or
 * `onStep(-1)`, and slides the new one in. `onStep` is the first render's, so it may only use state setters.
 */
function useSwipe(onStep) {
  const [x] = useState(() => new Animated.Value(0));
  const [handlers] = useState(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > 14 && Math.abs(g.dx) > Math.abs(g.dy) * 1.6,
    onPanResponderMove: (_, g) => x.setValue(g.dx * 0.9),
    onPanResponderRelease: (_, g) => {
      const { width } = Dimensions.get("window");
      if (Math.abs(g.dx) < width * 0.22 && Math.abs(g.vx) < 0.45) {
        Animated.spring(x, { toValue: 0, ...SNAP }).start();
        return;
      }
      const sign = g.dx < 0 ? -1 : 1;
      haptic.select();
      Animated.timing(x, { toValue: sign * width * 0.35, duration: 90, useNativeDriver: true }).start(() => {
        onStep(-sign);
        x.setValue(-sign * width * 0.25);
        Animated.spring(x, { toValue: 0, ...SNAP }).start();
      });
    },
    onPanResponderTerminate: () => Animated.spring(x, { toValue: 0, ...SNAP }).start(),
  }).panHandlers);
  return [x, handlers];
}

/**
 * Calendar as the phone's own screen. The month is its title (tap it for the month's grid, swipe that for other
 * months), the week runs under it (swipe it for other weeks), and the chosen day below as hours from 00:00 to 24:00
 * (swipe it for the next or previous day), with what has no time above them. The rule of the whole app holds here:
 * dots are what's still ahead, solid lines what's done or happening now, white is now and what you chose.
 *
 * Tap an empty hour to plan one of the day's tasks there; hold a task to give it another time, any time that day, or
 * take it off the calendar. Days come from the mobile API (mobileDays), a week (or the month's six) at a time, and are
 * kept on the phone per week, so it opens on what it saw last.
 */
export function CalendarScreen({ origin, api, onClose, onOpen, onSignedOut, onMissing, active = true, reload = 0 }) {
  const { today, minute } = useClock(active);
  const [day, setDay] = useState(() => toStr(new Date()));
  // The first of the month the month's grid shows, or null while it's closed.
  const [month, setMonth] = useState(null);
  // What the server answered, by day; what the phone kept from before fills in until it does.
  const [days, setDays] = useState({});
  const [error, setError] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  // The sheet over the screen (a time for a task, a task for a time, an event's details); it keeps its content as it fades.
  const [sheet, setSheet] = useState(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [gridTop, setGridTop] = useState(null);
  const { width } = useWindowDimensions();
  const reduced = useReducedMotion();
  const { note } = useSheet();
  const { changes, stage } = useTaskChanges();
  const scroller = useRef(null);
  // The day the hours were last scrolled to its time for, and whether you've scrolled them since.
  const placedFor = useRef({ day: null, touched: false });
  // The weeks last saved on the phone, by Monday, so only a changed one is written again.
  const written = useRef(new Map());
  // The latest of App's callbacks, for answers that come back after a render.
  const callbacks = useRef({ onSignedOut, onMissing });
  useEffect(() => {
    callbacks.current = { onSignedOut, onMissing };
  });

  const week = mondayOf(day);
  const visible = useMemo(() => {
    const mondays = [week];
    if (month) for (let i = 0; i < 6; i++) mondays.push(addDays(mondayOf(month), 7 * i));
    return [...new Set(mondays)];
  }, [week, month]);
  const saved = useMemo(() => readSaved(origin, visible), [origin, visible]);
  const markFor = useCallback((date) => markOf(days[date] ?? saved[date], today, minute), [days, saved, today, minute]);

  const load = useCallback((monday, count = 7) => api.days(monday, count).then((fresh) => {
    setDays((all) => {
      const next = { ...all };
      for (const d of fresh.days) next[d.date] = d;
      return next;
    });
    setError(null);
  }, (e) => {
    const { onSignedOut: signedOut, onMissing: missing } = callbacks.current;
    if (e instanceof SignedOut) signedOut?.();
    // A server from before the phone's Calendar: the planner's page takes its place (App's OrWeb).
    else if ((e.status === 404 || e.status === 405) && missing && !cached(origin, `days-${monday}`)) missing();
    else setError(e.message);
  }), [api, origin]);

  useEffect(() => {
    load(week);
    // The weeks on either side, so a swipe finds them ready.
    const timer = setTimeout(() => {
      load(addDays(week, 7));
      load(addDays(week, -7));
    }, 400);
    return () => clearTimeout(timer);
  }, [week, load, reload]);

  // The month's six weeks in one go while its grid is open.
  useEffect(() => {
    if (month) load(mondayOf(month), 42);
  }, [month, load, reload]);

  // Each whole week the phone has, kept for next time once it changed (an answer, or something you did).
  useEffect(() => {
    const mondays = new Set(Object.keys(days).map(mondayOf));
    for (const monday of mondays) {
      const list = Array.from({ length: 7 }, (_, i) => days[addDays(monday, i)]);
      if (list.some((d) => !d)) continue;
      const before = written.current.get(monday);
      if (before && before.every((d, i) => d === list[i])) continue;
      written.current.set(monday, list);
      cache(origin, `days-${monday}`, { from: monday, today: toStr(new Date()), days: list });
    }
  }, [days, origin]);

  // Android's back closes the month's grid first, then the screen.
  useEffect(() => {
    if (!active) return undefined;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      if (month) {
        animateLayout();
        setMonth(null);
        return true;
      }
      if (!onClose) return false;
      onClose();
      return true;
    });
    return () => subscription.remove();
  }, [active, month, onClose]);

  const [stripX, stripSwipe] = useSwipe((step) => setDay((d) => addDays(d, 7 * step)));
  const [dayX, daySwipe] = useSwipe((step) => setDay((d) => addDays(d, step)));
  const [monthX, monthSwipe] = useSwipe((step) => setMonth((m) => (m ? addMonths(m, step) : m)));

  const loaded = days[day] ?? saved[day] ?? null;
  const shown = useMemo(() => loaded && changes.size ? {
    ...loaded, tasks: loaded.tasks.map((t) => changes.get(t.id)?.kind === "done" ? { ...t, done: true } : t),
  } : loaded, [loaded, changes]);
  const sorted = useMemo(() => sortDay(shown), [shown]);

  // On a new day the hours scroll to now (today), else to its first timed item or 08:00, until you scroll them yourself.
  const first = sorted.timed.length ? Math.min(...sorted.timed.map((i) => i.from)) : null;
  const target = day === today ? Math.max(0, minute - 90) : first != null ? Math.max(0, first - 30) : 8 * 60;
  const known = !!shown;
  useEffect(() => {
    if (placedFor.current.day !== day) placedFor.current = { day, touched: false };
    if (placedFor.current.touched || gridTop == null || (!known && day !== today)) return;
    scroller.current?.scrollTo({ y: Math.max(0, gridTop + TOP + (target / 60) * HOUR - 12), animated: false });
  }, [day, today, gridTop, known, target]);

  /** Shows another day, with a tick as it changes; from the month's grid, the grid closes. */
  function pick(d) {
    if (d !== day) haptic.select();
    if (month) animateLayout();
    setMonth(null);
    setDay(d);
  }

  function toggleMonth() {
    haptic.select();
    animateLayout();
    setMonth((m) => (m ? null : monthOf(day)));
  }

  function stepMonth(step) {
    haptic.select();
    setMonth((m) => (m ? addMonths(m, step) : m));
  }

  async function pull() {
    setRefreshing(true);
    await Promise.all([load(week), month ? load(mondayOf(month), 42) : null]);
    setRefreshing(false);
  }

  const showSheet = useCallback((next) => {
    setSheet(next);
    setSheetOpen(true);
  }, []);
  const closeSheet = useCallback(() => setSheetOpen(false), []);
  const openSlot = useCallback((time) => {
    haptic.select();
    showSheet({ kind: "slot", time });
  }, [showSheet]);
  const holdTask = useCallback((task) => {
    if (task.done) return;
    haptic.hold();
    showSheet({ kind: "time", task });
  }, [showSheet]);
  const showEvent = useCallback((item) => {
    haptic.select();
    showSheet({ kind: "event", item });
  }, [showSheet]);
  const openTask = useCallback((task) => onOpen(task.href, task.key, task), [onOpen]);

  /** Checks a task off (or back on) at once, and puts it back with a word when the server refuses. */
  async function toggle(task) {
    const flip = (done) => (d) => (d.tasks.some((t) => t.id === task.id)
      ? { ...d, tasks: d.tasks.map((t) => (t.id === task.id ? { ...t, done } : t)) } : d);
    if (changes.has(task.id)) return;
    if (!task.done) {
      stage(task.id, "done", () => setDays((all) => edited(all, saved, flip(true))), onSignedOut);
      return;
    }
    setDays((all) => edited(all, saved, flip(false)));
    try {
      await api.done(task.id, false);
    } catch (e) {
      setDays((all) => edited(all, saved, flip(task.done)));
      if (e instanceof SignedOut) onSignedOut?.();
      else {
        haptic.warning();
        note(e.message);
      }
    }
  }

  /**
   * Plans a task on `date` at `time` (null: any time that day; `date` null: off the calendar): it moves at once, and the
   * weeks it left and joined are asked again once the server took it. A server from before planning from the phone
   * answers 400: then it moves back and says so.
   */
  async function plan(task, date, time) {
    setSheetOpen(false);
    const at = date ? time : null;
    if ((task.planned ?? null) === date && (task.plannedTime ?? null) === at) return;
    haptic.select();
    setDays((all) => edited(all, saved, (d) => placed(d, task, date, at)));
    try {
      await api.plan(task.id, date, at);
      haptic.success();
      for (const monday of new Set([date, task.planned, day].filter(Boolean).map(mondayOf))) load(monday);
    } catch (e) {
      setDays((all) => edited(all, saved, (d) => placed(d, task, task.planned, task.plannedTime)));
      if (e instanceof SignedOut) onSignedOut?.();
      else {
        haptic.warning();
        note(e.status === 400 ? "Planning a time comes with the next PacedMind update." : `Couldn't plan it. ${e.message}`);
      }
    }
  }

  /**
   * Saves a change to an activity from the sheet (`{ title?, start?, end? }`), or deletes it (no change), then reads
   * the weeks it's in again. Answers what went wrong, for the sheet to say; nothing when it's done.
   */
  async function changeEvent(event, change) {
    // A PacedMind from before it named them: the id is "<event>-<start>".
    const id = event.eventId ?? Number(String(event.id).slice(0, String(event.id).indexOf("-")));
    const occurrence = event.occurrence ?? event.start;
    try {
      if (change) await api.changeEvent(id, { occurrence, ...change });
      else await api.deleteEvent(id, occurrence);
      haptic.success();
      setSheetOpen(false);
      for (const monday of new Set([day, change?.start?.slice(0, 10)].filter(Boolean).map(mondayOf))) load(monday);
      if (month) load(mondayOf(month), 42);
      return null;
    } catch (e) {
      if (e instanceof SignedOut) {
        onSignedOut?.();
        return null;
      }
      haptic.warning();
      return e.status === 404 || e.status === 405 ? "Changing activities comes with the next PacedMind update." : e.message;
    }
  }

  // What an empty hour offers: the day's open tasks without a time, and on today what Home has (overdue, due, planned).
  const candidates = useMemo(() => {
    if (sheet?.kind !== "slot") return [];
    const timedHere = (t) => t.planned === day && !!t.plannedTime;
    const here = (shown?.tasks ?? []).filter((t) => !t.done && !timedHere(t));
    const home = day === today ? (cachedHome(origin)?.home?.sections ?? []).flatMap((s) => s.tasks) : [];
    const seen = new Set(here.map((t) => t.id));
    const more = home.filter((t) => !t.done && !t.running && !timedHere(t) && !seen.has(t.id) && seen.add(t.id));
    return [...here, ...more];
  }, [sheet, shown, day, today, origin]);

  const title = monthTitle(month ?? day);
  const away = day !== today || (month && month !== monthOf(today));
  const tasks = shown?.tasks ?? [];
  const doneCount = tasks.filter((t) => t.done).length;
  const eventCount = (shown?.events ?? []).length;
  const summary = [
    eventCount ? `${eventCount} ${eventCount === 1 ? "event" : "events"}` : null,
    tasks.length ? `${doneCount} of ${tasks.length} ${tasks.length === 1 ? "task" : "tasks"} done` : null,
  ].filter(Boolean).join(" · ") || "Nothing planned";
  const openAny = sorted.anyTasks.filter((t) => !t.done).length;
  const anyCount = sorted.anyEvents.length + sorted.anyTasks.length;

  // Hours already gone today are brighter than those ahead.
  const solidUntil = day < today ? 24 : day > today ? -1 : Math.floor(minute / 60);
  const nearest = Math.round(minute / 60);
  const hide = day === today && Math.abs(minute - nearest * 60) < 14 ? nearest : -1;
  const gridWidth = width - 2 * EDGE;
  const area = gridWidth - GUTTER;

  return (
    <View style={styles.screen}>
      <View style={styles.top}>
        {/* The bar, as on every page: the way back (opened from the menu), the month in the middle, which opens its
            grid, and the way back to today when you're elsewhere. */}
        <View style={styles.bar}>
          {onClose ? <RoundButton icon={ICON.back} label="Back" size={46} onPress={onClose} /> : <View style={styles.barSide} />}
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: !!month }}
            accessibilityLabel={`${title}. ${month ? "Hide" : "Show"} the month`} onPress={toggleMonth} hitSlop={8} style={styles.titleButton}>
            <Text accessibilityRole="header" numberOfLines={1} style={styles.title}>{title}</Text>
            <View style={month ? styles.chevronOpen : null}><Icon d={ICON.down} size={16} width={1.8} color={COLOR.mut} /></View>
          </Pressable>
          {away ? <RoundButton icon={TODAY_ICON} label="Back to today" size={46} onPress={() => pick(today)} /> : <View style={styles.barSide} />}
        </View>
        <Text numberOfLines={1} style={[LABEL, styles.dayLine]}>{dayWords(day, today)}</Text>
        {error ? <Text style={styles.error} accessibilityLiveRegion="polite">{error}</Text> : null}

        {month ? <MonthGrid month={month} day={day} today={today} markFor={markFor} onPick={pick} onStep={stepMonth}
          x={reduced ? 0 : monthX} swipe={monthSwipe} /> : (
          // The week on a surface; a swipe slides the days inside it.
          <View style={styles.week}>
            <Animated.View {...stripSwipe} style={[styles.strip, { transform: [{ translateX: reduced ? 0 : stripX }] }]}>
              {WEEKDAYS.map((name, i) => {
                const d = addDays(week, i);
                const selected = d === day;
                return (
                  <Pressable key={d} accessibilityRole="button" accessibilityState={{ selected }} accessibilityLabel={longDay(d)}
                    onPress={() => pick(d)} style={styles.cell}>
                    <Text style={[styles.letter, d === today && styles.accentText]}>{name}</Text>
                    <View style={[styles.num, selected && styles.numOn]}>
                      <Text style={[styles.numText, d < today && styles.numPast, selected && styles.numTextOn, d === today && styles.numToday]}>
                        {parse(d).getDate()}
                      </Text>
                    </View>
                    <Mark mark={markFor(d)} />
                  </Pressable>
                );
              })}
            </Animated.View>
          </View>
        )}
      </View>

      <Animated.View {...daySwipe} style={[styles.flex, { transform: [{ translateX: reduced ? 0 : dayX }] }]}>
        <ScrollView ref={scroller} contentContainerStyle={styles.scroll} onScrollBeginDrag={() => { placedFor.current.touched = true; }}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={pull} tintColor={COLOR.mut} colors={[COLOR.accent]} progressBackgroundColor={COLOR.ctl} />}>
          {!shown && !error && <LoadingGroup label="Any time" rows={3} />}
          {shown && <FadeIn key={day}>
            {/* The day at a glance: how much is in it, and how far its tasks got. */}
            <View style={styles.summary}>
              <Text style={styles.summaryText}>{summary}</Text>
              {tasks.length > 0 && <Track done={doneCount} total={tasks.length} style={styles.summaryTrack} />}
            </View>
            {anyCount > 0 && <Group label="Any time" count={openAny || null}>
              {sorted.anyEvents.map((e, i) => <EventRow key={e.id} event={e} last={!sorted.anyTasks.length && i === sorted.anyEvents.length - 1}
                onPress={() => showEvent({ kind: "event", event: e.event, title: e.title, allDay: true, done: e.done })} />)}
              {sorted.anyTasks.map((t, i) => (
                <TaskRow key={t.id} task={t} overdue={!t.done && !!t.due && t.due.slice(0, 10) < today}
                  last={!openAny && i === sorted.anyTasks.length - 1}
                  onToggle={() => toggle(t)} onOpen={() => openTask(t)} onLongPress={t.done ? undefined : () => holdTask(t)} />
              ))}
              {openAny > 0 && <Row last meta="Hold one for its time, or tap an hour" />}
            </Group>}
          </FadeIn>}

          {/* The hours. Under the blocks, each half hour is a place to plan something. */}
          <View style={styles.grid} onLayout={(e) => setGridTop(e.nativeEvent.layout.y)}>
            <View style={StyleSheet.absoluteFill} pointerEvents="none">
              <HourLines width={gridWidth} solidUntil={solidUntil} />
              <HourLabels pastUntil={solidUntil} hide={hide} />
            </View>
            <Slots onSlot={openSlot} />
            <FadeIn key={day} style={styles.blocks}>
              {sorted.timed.map((item) => {
                const colWidth = area / item.cols;
                const height = Math.max(MIN_H, ((item.to - item.from) / 60) * HOUR - 2);
                // One that starts just before midnight still ends inside the day.
                const top = Math.min(TOP + (item.from / 60) * HOUR + 1, TOP + 24 * HOUR - height);
                return <Block key={item.id} item={item} state={stateOf(item, day, today, minute)}
                  top={top} left={GUTTER + item.col * colWidth} width={colWidth - 3} height={height}
                  onOpen={openTask} onHold={holdTask} onToggle={toggle} onEvent={showEvent} />;
              })}
            </FadeIn>
            {day === today && <NowLine minute={minute} />}
          </View>
        </ScrollView>
      </Animated.View>

      <PlanSheet sheet={sheet} open={sheetOpen} onClose={closeSheet} day={day} today={today} minute={minute}
        candidates={candidates} onPlan={plan} onEvent={changeEvent} />
    </View>
  );
}

/**
 * What a day holds, under its number: a dot for each thing still to do (up to three; muted red when a task due that
 * day is still open after it), a short solid line when all of it is done, nothing when it's empty.
 */
function Mark({ mark }) {
  return (
    <View style={styles.mark}>
      {mark?.open ? Array.from({ length: Math.min(3, mark.open) }, (_, i) => <View key={i} style={[styles.markDot, mark.late && styles.markLate]} />)
        : mark?.done ? <View style={styles.markLine} /> : null}
    </View>
  );
}

/**
 * The month as six weeks from the Monday on or before its first: today's number in white, the chosen day outlined in
 * white, the days gone dimmer, the other months' days faint, and under each number what it holds (Mark). Its head says
 * how many days have something; the round buttons, or a swipe, go to the month before or after.
 */
function MonthGrid({ month, day, today, markFor, onPick, onStep, x, swipe }) {
  const start = mondayOf(month);
  const cells = Array.from({ length: 42 }, (_, i) => addDays(start, i));
  const inMonth = (d) => d.slice(0, 7) === month.slice(0, 7);
  const marks = cells.filter(inMonth).map(markFor);
  const busy = marks.filter(Boolean).length;
  const late = marks.filter((m) => m?.late).length;
  const loading = marks.every((m) => m === undefined);
  return (
    <View style={styles.month}>
      <View style={styles.monthHead}>
        <RoundButton size={36} icon={ICON.back} label="The month before" onPress={() => onStep(-1)} />
        <Text numberOfLines={1} style={styles.monthNote}>
          {loading ? "" : busy ? `${busy} ${busy === 1 ? "day" : "days"} with plans` : "Nothing planned"}
          {!loading && late ? <Text style={styles.danger}>{` · ${late} overdue`}</Text> : null}
        </Text>
        <RoundButton size={36} icon={ICON.chevron} label="The month after" onPress={() => onStep(1)} />
      </View>
      <View style={styles.letters}>
        {LETTERS.map((letter, i) => <Text key={i} style={styles.letterCell}>{letter}</Text>)}
      </View>
      <Animated.View {...swipe} style={{ transform: [{ translateX: x }] }}>
        {Array.from({ length: 6 }, (_, row) => (
          <View key={row} style={styles.monthRow}>
            {cells.slice(row * 7, row * 7 + 7).map((d) => {
              const selected = d === day;
              const here = inMonth(d);
              return (
                <Pressable key={d} accessibilityRole="button" accessibilityState={{ selected }} accessibilityLabel={longDay(d)}
                  onPress={() => onPick(d)} style={styles.monthCell}>
                  <View style={[styles.monthNum, selected && styles.numOn]}>
                    <Text style={[styles.monthNumText, !here && styles.monthOut, here && d < today && styles.numPast,
                      selected && styles.numTextOn, d === today && styles.numToday]}>{parse(d).getDate()}</Text>
                  </View>
                  <Mark mark={here ? markFor(d) : null} />
                </Pressable>
              );
            })}
          </View>
        ))}
      </Animated.View>
    </View>
  );
}

/** The hour lines: hairlines, brighter for the hours gone (up to `solidUntil`). */
const HourLines = memo(function HourLines({ width, solidUntil }) {
  return (
    <Svg width={width} height={GRID_H}>
      {Array.from({ length: 25 }, (_, h) => {
        const y = TOP + h * HOUR;
        return h <= solidUntil
          ? <Line key={h} x1={GUTTER} x2={width} y1={y} y2={y} stroke={COLOR.lineStrong} strokeWidth={StyleSheet.hairlineWidth} />
          : <Line key={h} x1={GUTTER} x2={width} y1={y} y2={y} stroke={COLOR.line2} strokeWidth={1} />;
      })}
    </Svg>
  );
});

/** The hours' names on the left ("09", "10"), the ones gone dimmer; `hide` leaves out the one the time now stands on. */
const HourLabels = memo(function HourLabels({ pastUntil, hide }) {
  return Array.from({ length: 24 }, (_, h) => (h === hide ? null
    : <Text key={h} style={[styles.hour, { top: TOP + h * HOUR - 7 }, h <= pastUntil && styles.hourPast]}>{pad(h)}</Text>));
});

/** Every half hour as a place to tap: pressed, it shows its time in white; let go, it plans something there (`onSlot`). */
const Slots = memo(function Slots({ onSlot }) {
  return Array.from({ length: 48 }, (_, i) => {
    const time = clock(i * 30);
    return (
      <Pressable key={time} accessibilityRole="button" accessibilityLabel={`Plan a task at ${time}`} unstable_pressDelay={90}
        onPress={() => onSlot(time)} style={({ pressed }) => [styles.slot, { top: TOP + i * (HOUR / 2) }, pressed && styles.slotPressed]}>
        {({ pressed }) => (pressed ? <Text style={styles.slotText}>{time}</Text> : null)}
      </Pressable>
    );
  });
});

/** The white line across the hours at the time now, with the time in the hours' column. */
function NowLine({ minute }) {
  const y = TOP + (minute / 60) * HOUR;
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <View style={[styles.nowLine, { top: y - 0.75 }]} />
      <View style={[styles.nowDot, { top: y - 4 }]} />
      <Text style={[styles.nowText, { top: y - 7 }]}>{clock(minute)}</Text>
    </View>
  );
}

/** A block's rail on its left: white while it's on, grey ahead, dim once done. */
function Rail({ state }) {
  return <View style={[styles.railSolid, { backgroundColor: state === "now" ? COLOR.accent : state === "ahead" ? COLOR.mut2 : COLOR.faint }]} />;
}

/**
 * An event or a task in the hours, from its start to its end: its rail (Rail), its project's dot, its title (struck
 * through once done) and its time. A task opens on a tap and offers other times when held; its circle checks it off.
 * An event shows its details on a tap.
 */
function Block({ item, state, top, left, width, height, onOpen, onHold, onToggle, onEvent }) {
  const task = item.task;
  const compact = height < 46;
  const time = item.kind === "event" ? `${clock(item.from)}–${clock(item.to)}` : clock(item.from);
  const meta = task?.project ? `${time} · ${task.project}` : time;
  const tone = [styles.blockTitle, state === "now" && styles.blockTitleNow, state === "done" && (task ? styles.blockDone : styles.blockOver)];
  const dot = task?.color ? <View style={[styles.blockDot, { backgroundColor: task.color }]} /> : null;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${item.title}, ${time}`} delayLongPress={380}
      onPress={() => (task ? onOpen(task) : onEvent(item))} onLongPress={task && !task.done ? () => onHold(task) : undefined}
      style={({ pressed }) => [styles.block, { top, left, width, height }, compact && styles.blockCompact,
        state === "now" && styles.blockNow, pressed && styles.blockPressed]}>
      <Rail state={state} height={height} />
      <View style={styles.blockBody}>
        {compact
          ? <View style={styles.blockLine}>{dot}<Text numberOfLines={1} style={tone}><Text style={styles.blockTime}>{clock(item.from)}  </Text>{item.title}</Text></View>
          : <>
            <View style={styles.blockLine}>{dot}<Text numberOfLines={height >= 64 ? 2 : 1} style={tone}>{item.title}</Text></View>
            <Text numberOfLines={1} style={styles.blockMeta}>{meta}</Text>
          </>}
      </View>
      {task && width >= 96 ? <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: task.done }} accessibilityLabel={`Done: ${task.title}`}
        hitSlop={10} onPress={() => {
          if (!task.done) haptic.success();
          onToggle(task);
        }} style={[styles.check, !compact && styles.checkTop, task.done && styles.checkDone]}>
        {task.done && <Icon d={ICON.check} size={11} width={3} color={COLOR.bg} />}
      </Pressable> : null}
    </Pressable>
  );
}

/**
 * The calendar's sheet, as the app's own sheets look (SHEET, SheetHead, the scrim): a task for an empty hour (`slot`),
 * a time for a held task (`time`), or an event's details (`event`). It steps aside while the app is locked.
 */
function PlanSheet({ sheet, open, onClose, day, today, minute, candidates, onPlan, onEvent }) {
  const insets = useSafeAreaInsets();
  const { locked } = useLock();
  const reduced = useReducedMotion();
  const { width, height } = useWindowDimensions();
  const [rise] = useState(() => new Animated.Value(0));
  // The panel rises once, easing out: no bounce.
  useEffect(() => {
    if (!open) return;
    rise.setValue(reduced ? 1 : 0);
    if (!reduced) Animated.timing(rise, { toValue: 1, duration: 240, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [open, rise, reduced]);
  if (!sheet) return null;
  return (
    <Modal visible={open && !locked} transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      {/* Over the keyboard: an activity's title is typed in the sheet. */}
      <KeyboardAvoidingView behavior="padding" style={styles.modal}>
        <Pressable style={StyleSheet.absoluteFill} accessibilityRole="button" accessibilityLabel="Cancel" onPress={onClose} />
        <Animated.View accessibilityViewIsModal
          style={[SHEET, { paddingBottom: insets.bottom + 14, transform: [{ translateY: rise.interpolate({ inputRange: [0, 1], outputRange: [48, 0] }) }] }]}>
          {sheet.kind === "slot" ? <SlotChoice time={sheet.time} day={day} today={today} tasks={candidates} maxHeight={height * 0.46} onPlan={onPlan} onClose={onClose} />
            : sheet.kind === "time" ? <TimeChoice task={sheet.task} day={day} today={today} minute={minute} width={width} onPlan={onPlan} onClose={onClose} />
              : <EventDetails key={`${sheet.item.event.id}-${open}`} item={sheet.item} day={day} today={today} onClose={onClose} onChange={onEvent} />}
        </Animated.View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/** "Plan at 14:00": the tasks that could go there, each with its project and when it's due (muted red when overdue). */
function SlotChoice({ time, day, today, tasks, maxHeight, onPlan, onClose }) {
  return (
    <>
      <SheetHead kicker={dayWords(day, today)} title={`Plan at ${time}`}
        message={tasks.length ? "Pick what you'll do then." : "Nothing on this day waits for a time. Hold a task in the calendar to move it."} />
      {tasks.length > 0 && <ScrollView style={[styles.sheetList, { maxHeight }]}>
        {tasks.map((t, i) => {
          const late = !t.done && !!t.due && t.due.slice(0, 10) < today;
          const due = t.due ? `Due ${shortDate(t.due)}${timeOf(t.due) ? ` ${timeOf(t.due)}` : ""}` : null;
          const meta = [t.project, due].filter(Boolean).join(" · ");
          return (
            <Row key={t.id} last={i === tasks.length - 1} title={t.title} label={`Plan ${t.title} at ${time}`} onPress={() => onPlan(t, day, time)}
              start={<View style={[styles.dot, { backgroundColor: t.color ?? COLOR.faint }]} />}>
              {meta ? <Text numberOfLines={1} style={[styles.sheetMeta, late && styles.danger]}>{meta}</Text> : null}
            </Row>
          );
        })}
      </ScrollView>}
      <View style={styles.sheetActions}><Button kind="quiet" label="Cancel" onPress={onClose} /></View>
    </>
  );
}

/**
 * Another time for a task on the day shown: half hours as pills (its own time chosen, scrolled into sight), any time
 * that day, or off the calendar.
 */
function TimeChoice({ task, day, today, minute, width, onPlan, onClose }) {
  const current = task.planned === day ? task.plannedTime : null;
  const times = current && !TIMES.includes(current) ? [...TIMES, current].sort() : TIMES;
  const focus = current ?? (day === today ? clock(Math.min(23 * 60 + 30, Math.ceil(minute / 30) * 30)) : "09:00");
  const found = times.findIndex((t) => t >= focus);
  const at = found < 0 ? times.length - 1 : found;
  const offset = Math.max(0, EDGE + at * (PILL + PILL_GAP) + PILL / 2 - width / 2);
  const now = task.planned && task.plannedTime ? `Planned ${when(task.planned, today)} at ${task.plannedTime}`
    : task.planned ? `Planned ${when(task.planned, today)}, any time`
      : task.due ? `Due ${when(task.due.slice(0, 10), today)}, not planned yet` : "Not on the calendar yet";
  return (
    <>
      <SheetHead kicker={dayWords(day, today)} title={task.title} message={now} />
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.pills} contentContainerStyle={styles.pillsInside}
        contentOffset={{ x: offset, y: 0 }}>
        {times.map((t) => <View key={t} style={styles.pill}><Choice on={t === current} label={t} onPress={() => onPlan(task, day, t)} /></View>)}
      </ScrollView>
      <View style={styles.sheetActions}>
        <Button label="Any time" disabled={task.planned === day && !task.plannedTime} onPress={() => onPlan(task, day, null)} />
        {task.planned ? <Button label="Take off the calendar" onPress={() => onPlan(task, null, null)} /> : null}
        <Button kind="quiet" label="Cancel" onPress={onClose} />
      </View>
    </>
  );
}

/** The latest start a quarter-hour step gives an activity, and its shortest length: it starts and ends on one day. */
const STEP = 15;
const LAST = DAY_MIN - STEP;

/**
 * An event's details, as facts: its day, its time and how long it is, and whether you marked it done. **Edit** turns
 * them into its title and three steppers (day, start, length, in quarter hours); **Delete** asks once more. One whose
 * day and time the phone leaves to the planner (all day, another time zone: `fixed`) changes its title only.
 * `onChange(event, change)` saves (no change deletes) and answers what went wrong.
 */
function EventDetails({ item, day, today, onClose, onChange }) {
  const event = item.event;
  const fixed = !!event.fixed || !!item.allDay;
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(item.title);
  const [date, setDate] = useState(day);
  const [from, setFrom] = useState(item.from ?? 0);
  const [span, setSpan] = useState((item.to ?? 0) - (item.from ?? 0));
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(null);
  const [problem, setProblem] = useState(null);

  const moved = !fixed && (date !== day || from !== item.from || span !== item.to - item.from);
  const name = title.trim();
  const step = (set, by) => {
    haptic.select();
    setProblem(null);
    set(by);
  };
  // A start or a length off the quarter hours first goes to the nearest one that way.
  const snap = (m, by) => (by > 0 ? Math.floor(m / STEP) : Math.ceil(m / STEP)) * STEP + by;
  const startAt = (by) => step(setFrom, (m) => Math.max(0, Math.min(LAST - Math.min(span, LAST), snap(m, by))));
  const lasting = (by) => step(setSpan, (m) => Math.max(STEP, Math.min(LAST - from, snap(m, by))));

  async function send(kind, change) {
    setBusy(kind);
    const wrong = await onChange(event, change);
    setBusy(null);
    setProblem(wrong);
  }
  function save() {
    if (!name) return setProblem("Give it a title first.");
    if (name === item.title && !moved) return setEditing(false);
    return send("save", {
      ...(name !== item.title ? { title: name } : {}),
      ...(moved ? { start: `${date}T${clock(from)}`, end: `${date}T${clock(from + span)}` } : {}),
    });
  }

  if (!editing) {
    return (
      <>
        <SheetHead kicker="Calendar" title={item.title} />
        <Group style={styles.sheetGroup}>
          <Fact icon={ICON.calendar} label="Day" value={dayWords(day, today)} />
          {item.allDay ? <Fact icon={ICON.clock} label="Time" value="All day" last={!item.done && !event.repeats} />
            : <>
              <Fact icon={ICON.clock} label="Time" value={`${clock(item.from)} – ${clock(item.to)}`} />
              <Fact label="Length" value={length(item.to - item.from)} last={!item.done && !event.repeats} />
            </>}
          {event.repeats ? <Fact icon={ICON.repeat} label="Repeats" value="Yes" last={!item.done} /> : null}
          {item.done ? <Fact icon={ICON.check} label="Done" value="Marked done" last /> : null}
        </Group>
        <View style={styles.sheetRow}>
          <Button kind="quiet" label="Close" onPress={onClose} style={styles.sheetHalf} />
          <Button label="Edit" icon={ICON.edit} onPress={() => { haptic.select(); setEditing(true); }} style={styles.sheetHalf} />
        </View>
      </>
    );
  }
  return (
    <>
      <SheetHead kicker="Edit the activity" />
      <Field value={title} onChangeText={(v) => { setTitle(v); setProblem(null); }} placeholder="Title" maxLength={300} returnKeyType="done"
        accessibilityLabel="The activity's title" style={styles.eventTitle} />
      {fixed ? <Text style={styles.sheetHint}>Its day and time are changed in the planner.</Text> : <Group style={styles.sheetGroup}>
        <Stepper label="Day" value={shortDay(date)} less="The day before" more="The day after" lessIcon={ICON.back} moreIcon={ICON.chevron}
          onLess={() => step(setDate, (d) => addDays(d, -1))} onMore={() => step(setDate, (d) => addDays(d, 1))} />
        <Stepper label="Starts" value={clock(from)} less="A quarter of an hour earlier" more="A quarter of an hour later" onLess={() => startAt(-STEP)} onMore={() => startAt(STEP)} />
        <Stepper label="Length" value={length(span)} less="A quarter of an hour shorter" more="A quarter of an hour longer" onLess={() => lasting(-STEP)} onMore={() => lasting(STEP)} last />
      </Group>}
      {event.repeats ? <Text style={styles.sheetHint}>It repeats: a change or a delete is for every time it comes.</Text> : null}
      {problem ? <Text style={[styles.sheetHint, styles.danger]} accessibilityLiveRegion="polite">{problem}</Text> : null}
      {confirming ? <View style={styles.sheetRow}>
        <Button kind="quiet" label="Keep it" onPress={() => setConfirming(false)} style={styles.sheetHalf} />
        <Button label={event.repeats ? "Delete all of it" : "Delete"} busy={busy === "delete"} onPress={() => send("delete", null)} style={styles.sheetHalf} />
      </View> : <View style={styles.sheetRow}>
        <Button kind="quiet" label="Delete" disabled={!!busy} onPress={() => { haptic.select(); setConfirming(true); }} />
        <View style={styles.flex} />
        <Button kind="quiet" label="Cancel" disabled={!!busy} onPress={() => setEditing(false)} />
        <Button kind="primary" label="Save" busy={busy === "save"} onPress={save} />
      </View>}
    </>
  );
}

/** One thing you step through in a sheet: what it is, its value, and a button either way. */
function Stepper({ label, value, less, more, onLess, onMore, lessIcon = ICON.minus, moreIcon = ICON.plus, last }) {
  return (
    <View style={[styles.stepper, !last && styles.stepperRule]}>
      <Text style={styles.stepperLabel}>{label}</Text>
      <RoundButton size={34} icon={lessIcon} label={less} onPress={onLess} />
      <Text style={styles.stepperValue} accessibilityLiveRegion="polite">{value}</Text>
      <RoundButton size={34} icon={moreIcon} label={more} onPress={onMore} />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLOR.bg },
  flex: { flex: 1 },
  top: { paddingHorizontal: EDGE, paddingTop: 17 },
  bar: { height: 46, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10, marginBottom: 16 },
  barSide: { width: 46 },
  titleButton: { flex: 1, height: 46, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 5 },
  title: { flexShrink: 1, color: COLOR.strong, fontSize: 17, fontWeight: "600" },
  dayLine: { marginBottom: 8 },
  chevronOpen: { transform: [{ rotate: "180deg" }] },
  error: { color: COLOR.dim, fontSize: TYPE.meta, marginBottom: 8, marginLeft: 6 },
  danger: { color: COLOR.danger },
  accentText: { color: COLOR.accent },

  // The week strip and the month's grid: numbers in rings that only show when chosen (white, as a chosen Choice).
  week: { ...SURFACE, overflow: "hidden" },
  strip: { flexDirection: "row", paddingHorizontal: 8, paddingTop: 12, paddingBottom: 10 },
  cell: { flex: 1, alignItems: "center", gap: 6 },
  letter: { color: COLOR.dim, fontSize: TYPE.small, fontWeight: "500" },
  num: { width: 36, height: 36, borderRadius: 18, borderWidth: 1, borderColor: "transparent", alignItems: "center", justifyContent: "center" },
  numOn: SELECTED,
  numText: { color: COLOR.fg, fontSize: 16, fontWeight: "500", fontVariant: ["tabular-nums"] },
  numPast: { color: COLOR.dim },
  numTextOn: { color: COLOR.strong },
  numToday: { color: COLOR.accent, fontWeight: "600" },
  mark: { height: 4, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 3 },
  markDot: { width: 3.5, height: 3.5, borderRadius: 2, backgroundColor: COLOR.mut2 },
  markLate: { backgroundColor: COLOR.danger },
  markLine: { width: 12, height: 2, borderRadius: 1, backgroundColor: COLOR.dim },
  month: { ...SURFACE, paddingHorizontal: 8, paddingTop: 10, paddingBottom: 8, overflow: "hidden" },
  monthHead: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 6, marginBottom: 10 },
  monthNote: { flex: 1, textAlign: "center", color: COLOR.dim, fontSize: TYPE.meta },
  letters: { flexDirection: "row", marginBottom: 2 },
  letterCell: { flex: 1, textAlign: "center", color: COLOR.dim, fontSize: TYPE.small, fontWeight: "500" },
  monthRow: { flexDirection: "row" },
  monthCell: { flex: 1, height: 46, alignItems: "center", justifyContent: "center", gap: 3 },
  monthNum: { width: 34, height: 34, borderRadius: 17, borderWidth: 1, borderColor: "transparent", alignItems: "center", justifyContent: "center" },
  monthNumText: { color: COLOR.fg, fontSize: 15, fontVariant: ["tabular-nums"] },
  monthOut: { color: COLOR.faint },

  scroll: { paddingHorizontal: EDGE, paddingTop: 22, paddingBottom: TAB_H + 40 },
  summary: { marginBottom: 24 },
  summaryText: { color: COLOR.mut, fontSize: 14 },
  summaryTrack: { marginTop: 10 },

  // The hours.
  grid: { height: GRID_H },
  hour: { position: "absolute", left: 0, width: LABEL_W, color: COLOR.dim, fontSize: 12, lineHeight: 14, fontVariant: ["tabular-nums"] },
  hourPast: { color: COLOR.faint },
  slot: { position: "absolute", left: GUTTER, right: 0, height: HOUR / 2, borderRadius: 10, justifyContent: "center", paddingLeft: 14 },
  slotPressed: { backgroundColor: SELECTED.backgroundColor },
  slotText: { color: COLOR.accent, fontSize: 12.5, fontWeight: "600", fontVariant: ["tabular-nums"] },
  blocks: { ...StyleSheet.absoluteFill, pointerEvents: "box-none" },
  nowLine: { position: "absolute", left: GUTTER - 2, right: 0, height: 1.5, backgroundColor: COLOR.accent },
  nowDot: { position: "absolute", left: GUTTER - 6, width: 8, height: 8, borderRadius: 4, backgroundColor: COLOR.accent },
  nowText: { position: "absolute", left: 0, width: LABEL_W, color: COLOR.accent, fontSize: 12, lineHeight: 14, fontWeight: "600", fontVariant: ["tabular-nums"] },

  // A block: a small surface with its rail, as the app's surfaces are drawn.
  block: {
    position: "absolute", flexDirection: "row", alignItems: "flex-start", paddingLeft: 14, paddingRight: 8, overflow: "hidden",
    backgroundColor: SURFACE.backgroundColor, borderWidth: 1, borderColor: SURFACE.borderColor, borderRadius: 12,
  },
  blockCompact: { alignItems: "center" },
  blockNow: { borderColor: COLOR.accent },
  blockPressed: { backgroundColor: COLOR.sel },
  blockBody: { flex: 1, paddingVertical: 5, gap: 2 },
  blockLine: { flexDirection: "row", alignItems: "center", gap: 6 },
  blockDot: { width: 6, height: 6, borderRadius: 3 },
  blockTitle: { flex: 1, color: COLOR.fg, fontSize: 13.5, lineHeight: 17 },
  blockTitleNow: { color: COLOR.strong },
  blockDone: { color: COLOR.dim, textDecorationLine: "line-through" },
  blockOver: { color: COLOR.mut2 },
  blockTime: { color: COLOR.dim, fontVariant: ["tabular-nums"] },
  blockMeta: { color: COLOR.dim, fontSize: 12, lineHeight: 15, fontVariant: ["tabular-nums"] },
  rail: { position: "absolute", left: 4, top: 0 },
  railSolid: { position: "absolute", left: 5, top: 5, bottom: 5, width: 2, borderRadius: 1 },
  check: { width: 18, height: 18, borderRadius: 9, borderWidth: 1.5, borderColor: COLOR.faint, alignItems: "center", justifyContent: "center", marginLeft: 6 },
  checkTop: { marginTop: 5 },
  checkDone: { backgroundColor: COLOR.mut2, borderColor: COLOR.mut2 },

  // The sheet.
  modal: { flex: 1, justifyContent: "flex-end", backgroundColor: SCRIM },
  sheetList: { ...SURFACE, overflow: "hidden", marginTop: 20, flexGrow: 0 },
  sheetGroup: { marginTop: 20, marginBottom: 0 },
  sheetMeta: { color: COLOR.dim, fontSize: TYPE.meta },
  sheetActions: { marginTop: 24, gap: 10 },
  sheetRow: { flexDirection: "row", alignItems: "center", gap: 10, marginTop: 22 },
  sheetHalf: { flex: 1 },
  sheetHint: { color: COLOR.dim, fontSize: TYPE.meta, lineHeight: 19, marginTop: 12, marginHorizontal: 4 },
  eventTitle: { marginTop: 14 },
  stepper: { minHeight: 56, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16 },
  stepperRule: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: "rgba(255,255,255,0.09)" },
  stepperLabel: { flex: 1, color: COLOR.mut, fontSize: 15 },
  stepperValue: { minWidth: 96, textAlign: "center", color: COLOR.fg, fontSize: 16, fontVariant: ["tabular-nums"] },
  dot: { width: 8, height: 8, borderRadius: 4 },
  pills: { marginHorizontal: -EDGE, marginTop: 22, flexGrow: 0 },
  pillsInside: { paddingHorizontal: EDGE, gap: PILL_GAP },
  pill: { width: PILL },
});
