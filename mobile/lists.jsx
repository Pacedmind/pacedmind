import { useCallback, useEffect, useState } from "react";
import { BackHandler, RefreshControl, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import Svg, { Circle, Rect, Text as SvgText } from "react-native-svg";
import { SignedOut, cache, cached } from "./api";
import { COLOR, EDGE, TAB_H, TYPE } from "./theme";
import { EventRow, LoadingGroup, TaskRow, dayTitle } from "./tasks";
import { Empty, Group, PageHead } from "./ui";
import { useTaskChanges } from "./task-changes";

const EMPTY = {
  inbox: ["Your inbox is clear", "Tasks without an area or project land here."],
  upcoming: ["Nothing in the next two weeks", "Plan a task for a day and it shows here."],
  todos: ["No to-dos", "Tasks in this area but in no project land here."],
};

/**
 * Inbox or Upcoming as the phone's own screen (src/server/mobile.ts mobileList): what the phone saw last at once,
 * then fresh, with the same rows as Home. A task opens its page in the planner. As a tab it has no back button;
 * opened from More it has one (`onClose`), and Android's back closes it.
 */
export function ListScreen({ which, name = which, load, title, origin, api, onOpen, onClose, onSignedOut, onMissing, active = true, reload = 0 }) {
  // An area's to-dos bring their own load and cache name; Inbox and Upcoming are lists by name.
  const [list, setList] = useState(() => cached(origin, name)?.data ?? null);
  const [error, setError] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const { changes, stage } = useTaskChanges();

  const fetchList = load ?? (() => api.list(which));
  const refresh = useCallback(() => fetchList().then((next) => {
    setList(next);
    setError(null);
    cache(origin, name, next);
  }, (e) => {
    if (e instanceof SignedOut) onSignedOut?.();
    else if ((e.status === 404 || e.status === 405) && onMissing) onMissing();
    else setError(e.message);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- load is made anew each render; the list follows its name.
  }), [api, origin, which, name, onSignedOut, onMissing]);

  useEffect(() => { refresh(); }, [refresh, reload]);

  useEffect(() => {
    if (!active || !onClose) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      onClose();
      return true;
    });
    return () => subscription.remove();
  }, [active, onClose]);

  async function pull() {
    setRefreshing(true);
    await refresh();
    setRefreshing(false);
  }

  function toggle(task) {
    stage(task.id, "done", () => setList((current) => {
      if (!current) return current;
      const next = { ...current, sections: current.sections.map((s) => ({
        ...s, tasks: s.tasks.filter((t) => t.id !== task.id),
      })) };
      cache(origin, name, next);
      return next;
    }), onSignedOut);
  }

  const today = new Date();
  const sections = list?.sections.map((s) => ({
    ...s, tasks: s.tasks.filter((t) => !t.done && changes.get(t.id)?.kind !== "done"),
  }));
  const count = sections?.reduce((n, s) => n + s.tasks.length, 0) ?? 0;
  const [emptyTitle, emptyText] = EMPTY[which] ?? ["Nothing here", ""];

  return (
    <View style={styles.screen}>
      <ScrollView contentContainerStyle={styles.scroll}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={pull} tintColor={COLOR.mut} colors={[COLOR.accent]} progressBackgroundColor={COLOR.ctl} />}>
        {/* Opened from More: the way back over the title; as a tab, the title alone, as on Home. */}
        <PageHead title={title} onBack={onClose}
          subtitle={list ? (count ? `${count} ${count === 1 ? "task" : "tasks"}` : emptyTitle) : null}>
          {error ? <Text style={styles.stale} accessibilityLiveRegion="polite">{error}</Text> : null}
        </PageHead>
        {!list && !error && <LoadingGroup rows={6} />}
        {which === "upcoming" && sections && <Load sections={sections} today={today} />}
        {sections?.map((s) => {
          if (!(s.events.length + s.tasks.length)) return null;
          const open = s.title ? s.tasks.length : 0;
          return (
            <Group key={s.id} label={s.title ? dayTitle(s.title, today) : null} count={open || null}>
              {s.events.map((e, j) => <EventRow key={e.id} event={e} last={!s.tasks.length && j === s.events.length - 1} />)}
              {s.tasks.map((t, j) => <TaskRow key={t.id} task={t} last={j === s.tasks.length - 1}
                onToggle={() => toggle(t)} onOpen={() => onOpen(t.href, t.key, t)} />)}
            </Group>
          );
        })}
        {sections && !sections.some((s) => s.tasks.length || s.events.length) && <Empty title={emptyTitle} text={emptyText} />}
      </ScrollView>
    </View>
  );
}

/** "YYYY-MM-DD" of a date, local. */
const dayOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/**
 * The next two weeks at a glance, over Upcoming's days: a column a day, a dot for each task (a ring of dots while
 * it's still to do, filled once done) and a short bar for each event, today in navy. How full each day is, before
 * you read the rows.
 */
function Load({ sections, today }) {
  const { width } = useWindowDimensions();
  const w = width - 2 * EDGE;
  const byDay = new Map(sections.filter((s) => s.title).map((s) => [s.title.slice(0, 10), s]));
  const days = Array.from({ length: 14 }, (_, i) => new Date(today.getFullYear(), today.getMonth(), today.getDate() + i));
  const col = w / days.length;
  const most = Math.max(4, ...days.map((d) => {
    const s = byDay.get(dayOf(d));
    return s ? s.tasks.length + s.events.length : 0;
  }));
  const pitch = Math.min(9, 84 / most);
  const base = 100;
  return (
    <View style={styles.load}>
      <Svg width={w} height={base + 34}>
        {days.map((d, i) => {
          const s = byDay.get(dayOf(d));
          const cx = col * i + col / 2;
          const isToday = i === 0;
          const weekend = d.getDay() === 0 || d.getDay() === 6;
          const items = s ? [...s.events.map((e) => ({ kind: "event", id: e.id, done: e.done })), ...s.tasks.map((t) => ({ kind: "task", id: t.id, done: t.done }))] : [];
          return [
            ...items.map((it, k) => {
              const cy = base - 6 - k * pitch;
              if (it.kind === "event") return <Rect key={`${i}e${it.id}`} x={cx - 5} y={cy - 1.5} width={10} height={3} rx={1.5} fill={COLOR.mut2} />;
              return it.done
                ? <Circle key={`${i}t${it.id}`} cx={cx} cy={cy} r={2.6} fill={COLOR.fg} />
                : <Circle key={`${i}t${it.id}`} cx={cx} cy={cy} r={2.4} fill="none" stroke={isToday ? COLOR.accent : COLOR.mut} strokeWidth={1.2} />;
            }),
            !items.length && <Circle key={`${i}z`} cx={cx} cy={base - 6} r={1} fill={COLOR.faint} />,
            <SvgText key={`${i}d`} x={cx} y={base + 14} fill={isToday ? COLOR.accent : weekend ? COLOR.faint : COLOR.dim} fontSize={10.5} fontWeight="500" textAnchor="middle">
              {d.toLocaleDateString("en-GB", { weekday: "narrow" })}
            </SvgText>,
            <SvgText key={`${i}n`} x={cx} y={base + 29} fill={isToday ? COLOR.accent : weekend ? COLOR.faint : COLOR.mut2} fontSize={12} textAnchor="middle">
              {String(d.getDate())}
            </SvgText>,
          ];
        })}
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLOR.bg },
  scroll: { paddingHorizontal: EDGE, paddingTop: 18, paddingBottom: TAB_H + 40 },
  stale: { color: COLOR.dim, fontSize: TYPE.meta, marginTop: 8 },
  load: { marginTop: -4, marginBottom: 26 },
});
