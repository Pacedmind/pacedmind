import { useCallback, useEffect, useState } from "react";
import { BackHandler, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import Svg, { Circle, Line, Path } from "react-native-svg";
import { SignedOut, cache, cached } from "./api";
import { COLOR, EDGE, INSET, LABEL, SUBTITLE, SURFACE, TAB_H, TYPE, haptic } from "./theme";
import { LoadingGroup, TaskRow, shortDate } from "./tasks";
import { Group, PageHead, Row, Track } from "./ui";
import { useSheet } from "./sheet";

const parse = (s) => {
  const [y, m, d] = s.slice(0, 10).split("-").map(Number);
  return new Date(y, m - 1, d);
};
const weekday = (s) => parse(s).toLocaleDateString("en-GB", { weekday: "short", day: "numeric" });
/** A project's page, which the phone opens as its own screen. */
const projectPath = (id) => `/project/${encodeURIComponent(id)}`;

/** "This week", "Next week", then "Week of 21 Dec". */
function weekTitle(start, i) {
  if (i === 0) return "This week";
  if (i === 1) return "Next week";
  return `Week of ${shortDate(start)}`;
}

/** A week's days: "8–14 Dec", or "29 Dec – 4 Jan" across a month's end. */
function weekDays(start) {
  const first = parse(start);
  const last = new Date(first.getFullYear(), first.getMonth(), first.getDate() + 6);
  const month = (d) => d.toLocaleDateString("en-GB", { month: "short" });
  return first.getMonth() === last.getMonth()
    ? `${first.getDate()}–${last.getDate()} ${month(last)}`
    : `${first.getDate()} ${month(first)} – ${last.getDate()} ${month(last)}`;
}

/** Whether a project's target passed with work left: the one thing in muted red. */
const lateOf = (p, today) => !!p.target && p.target.slice(0, 10) < today && p.done < p.total;

/** The line's column at the weeks' left, the gap to what it marks, and the height of a week's name. */
const RAIL = 14;
const RAIL_GAP = 12;
const HEAD_H = 18;
/** The space under each week's surface (a Group's own), where the line ends after the last. */
const GROUP_GAP = 28;

/**
 * A project under way as a card: its colour dot and name, how far along as a Track in its colour, and its tasks done of
 * all and when it lands (muted red once that passed with work left). It opens the project.
 */
function UnderwayCard({ p, today, onPress }) {
  const late = lateOf(p, today);
  const lands = p.target ? ` · ${late ? "late since" : "lands"} ${shortDate(p.target)}` : "";
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${p.name}, ${p.done} of ${p.total}${lands}`} onPress={onPress}
      android_ripple={{ color: COLOR.sel }} style={({ pressed }) => [styles.card, pressed && styles.pressed]}>
      <View style={styles.cardHead}>
        <View style={[styles.cardDot, { backgroundColor: p.color ?? COLOR.faint }]} />
        <Text numberOfLines={2} style={styles.cardName}>{p.name}</Text>
      </View>
      <Track done={p.done} total={p.total} color={p.color ?? COLOR.fg} />
      <Text numberOfLines={1} style={styles.cardMeta}>
        {p.done} of {p.total}{lands ? <Text style={late ? styles.danger : null}>{lands}</Text> : null}
      </Text>
    </Pressable>
  );
}

/** A week's node on the line: this week's navy (now), a week ahead's a ring of dots (still ahead). */
function WeekNode({ now }) {
  if (now) return <View style={styles.nowNode} />;
  return (
    <Svg width={RAIL} height={RAIL}>
      {/* The page's own colour under it, so the line stops at its edge. */}
      <Circle cx={RAIL / 2} cy={RAIL / 2} r={6} fill={COLOR.bg} />
      {Array.from({ length: 8 }, (_, k) => {
        const a = (k / 8) * Math.PI * 2;
        return <Circle key={k} cx={RAIL / 2 + 5.2 * Math.cos(a)} cy={RAIL / 2 + 5.2 * Math.sin(a)} r={1} fill={COLOR.dim} />;
      })}
    </Svg>
  );
}

/** A project landing on the line: a diamond in its colour, solid once its tasks are all done, an outline while some are left. */
function Diamond({ color, done }) {
  return (
    <Svg width={RAIL} height={RAIL}>
      <Path d="M7 1.4L12.6 7L7 12.6L1.4 7Z" fill={done ? color : COLOR.bg} stroke={color} strokeWidth={1.6} strokeLinejoin="round" />
    </Svg>
  );
}

/**
 * Timeline as the phone's own screen (src/server/mobile.ts mobileTimeline), read top to bottom instead of across:
 * the projects under way as cards (each with its Track), then the weeks on one line down the left, by the app's rule:
 * this week's node navy, the line dotted on through the weeks ahead, a project landing as a diamond in its colour on
 * it, and each week's tasks (planned or due) on a surface beside it, each by its day.
 */
export function TimelineScreen({ origin, api, onClose, onOpen, onSignedOut, onMissing, active = true, reload = 0 }) {
  const [data, setData] = useState(() => cached(origin, "timeline")?.data ?? null);
  const [error, setError] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [height, setHeight] = useState(0);
  const { note } = useSheet();

  const refresh = useCallback(() => api.timeline().then((next) => {
    setData(next);
    setError(null);
    cache(origin, "timeline", next);
  }, (e) => {
    if (e instanceof SignedOut) onSignedOut?.();
    // A server from before the phone's Timeline: the planner's page takes its place (App's OrWeb).
    else if ((e.status === 404 || e.status === 405) && !cached(origin, "timeline") && onMissing) onMissing();
    else setError(e.message);
  }), [api, origin, onSignedOut, onMissing]);

  useEffect(() => { refresh(); }, [refresh, reload]);
  useEffect(() => {
    if (!active || !onClose) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => { onClose(); return true; });
    return () => subscription.remove();
  }, [active, onClose]);

  async function pull() {
    setRefreshing(true);
    await refresh();
    setRefreshing(false);
  }

  async function toggle(task) {
    const flip = (done) => setData((d) => d && {
      ...d, weeks: d.weeks.map((w) => ({ ...w, tasks: w.tasks.map((t) => (t.id === task.id ? { ...t, done } : t)) })),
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

  const openProject = (p) => onOpen(projectPath(p.id), p.name);
  const today = data?.today ?? "";
  const weeks = (data?.weeks ?? []).map((w, i) => ({ ...w, i })).filter((w) => w.i === 0 || w.tasks.length || w.projects.length);

  return (
    <View style={styles.screen}>
      <ScrollView contentContainerStyle={styles.scroll}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={pull} tintColor={COLOR.mut} colors={[COLOR.accent]} progressBackgroundColor={COLOR.ctl} />}>
        {/* Opened from More: the way back over the title; as a tab, the title alone, as on Home. */}
        <PageHead title="Timeline" onBack={onClose}>
          {data?.overdue > 0 && <Text style={[SUBTITLE, styles.danger]}>{data.overdue} overdue: they&apos;re on Home</Text>}
          {!data && error ? <Text style={styles.error}>{error}</Text> : null}
        </PageHead>
        {!data && !error && <LoadingGroup rows={6} />}

        {/* The projects under way, as cards on surfaces in a row that runs off the screen's side. */}
        {data?.underway.length > 0 && <View style={styles.bleed}>
          <View style={styles.bleedLabel}>
            <Text style={LABEL_TEXT}>Under way</Text>
            <Text style={LABEL_TEXT}>{data.underway.length}</Text>
          </View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.cards}>
            {data.underway.map((p) => <UnderwayCard key={p.id} p={p} today={today} onPress={() => openProject(p)} />)}
          </ScrollView>
        </View>}

        {/* The weeks on one line: dotted from this week's navy node on (what's still ahead), drawn once behind them all. */}
        {weeks.length > 0 && <View onLayout={(e) => setHeight(Math.round(e.nativeEvent.layout.height))}>
          {height > HEAD_H + GROUP_GAP && <View pointerEvents="none" style={styles.rail}>
            <Svg width={RAIL} height={height}>
              <Line x1={RAIL / 2} y1={HEAD_H / 2} x2={RAIL / 2} y2={height - GROUP_GAP} stroke={COLOR.faint} strokeWidth={2}
                strokeDasharray="0.1 6" strokeLinecap="round" />
            </Svg>
          </View>}
          {weeks.map((w) => {
            const rows = w.tasks.length;
            // This week always says what it has; a week ahead with only a landing has no surface.
            const surface = rows > 0 || (w.i === 0 && !w.projects.length);
            return (
              <View key={w.start} style={!surface && styles.weekBare}>
                <View style={styles.weekHead}>
                  <View style={styles.railCell}><WeekNode now={w.i === 0} /></View>
                  <Text numberOfLines={1} style={[LABEL_TEXT, styles.flex, w.i === 0 && styles.nowText]}>
                    {weekTitle(w.start, w.i)}<Text style={styles.weekDays}>{`  ${weekDays(w.start)}`}</Text>
                  </Text>
                  {rows > 0 && <Text style={LABEL_TEXT}>{rows}</Text>}
                </View>
                {/* A project landing: its diamond on the line, its name and day beside it. */}
                {w.projects.map((p) => (
                  <Pressable key={p.id} accessibilityRole="button" accessibilityLabel={`${p.name} lands ${weekday(p.target)}`}
                    onPress={() => openProject(p)} style={({ pressed }) => [styles.landing, pressed && styles.pressed]}>
                    <View style={styles.landingRail}><Diamond color={p.color ?? COLOR.mut} done={p.total > 0 && p.done >= p.total} /></View>
                    <View style={styles.flex}>
                      <Text style={styles.landingName}>{p.name}</Text>
                      <Text style={styles.landingMeta}>Lands {weekday(p.target)} · {p.done} of {p.total}</Text>
                    </View>
                  </Pressable>
                ))}
                {surface && <Group style={styles.weekBody}>
                  {w.tasks.map((t, i) => <TaskRow key={t.id} task={t} last={i === rows - 1} end={weekday(t.planned ?? t.due)}
                    onToggle={() => toggle(t)} onOpen={() => onOpen(t.href, t.key, t)} />)}
                  {!rows && <Row meta="Nothing dated this week." last />}
                </Group>}
              </View>
            );
          })}
        </View>}
      </ScrollView>
    </View>
  );
}

// A week's name sits where a Group's label does, after its node on the line.
const { marginBottom: LABEL_GAP, marginLeft: LABEL_SIDE, ...LABEL_TEXT } = LABEL;

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLOR.bg },
  scroll: { paddingHorizontal: EDGE, paddingTop: 18, paddingBottom: TAB_H + 40 },
  flex: { flex: 1 },
  danger: { color: COLOR.danger },
  pressed: { opacity: 0.7 },
  error: { color: COLOR.dim, fontSize: TYPE.meta, marginTop: 8 },
  // Out to the screen's sides, so the cards scroll from edge to edge and start where the page does.
  bleed: { marginHorizontal: -EDGE, marginBottom: 28 },
  bleedLabel: { flexDirection: "row", justifyContent: "space-between", marginHorizontal: EDGE + LABEL_SIDE, marginBottom: LABEL_GAP },
  cards: { gap: 12, paddingHorizontal: EDGE },
  card: { ...SURFACE, width: 220, padding: INSET, gap: 12, overflow: "hidden" },
  cardHead: { flex: 1, flexDirection: "row", alignItems: "flex-start", gap: 8 },
  cardDot: { width: 8, height: 8, borderRadius: 4, marginTop: 6.5 },
  cardName: { color: COLOR.fg, fontSize: TYPE.row, lineHeight: 21, flex: 1 },
  cardMeta: { color: COLOR.dim, fontSize: TYPE.meta },
  // The line, behind the weeks, through the middle of their nodes.
  rail: { position: "absolute", left: 0, top: 0 },
  railCell: { width: RAIL, height: HEAD_H, alignItems: "center", justifyContent: "center" },
  nowNode: { width: 11, height: 11, borderRadius: 6, backgroundColor: COLOR.accentStrong, borderWidth: 2, borderColor: COLOR.accent },
  weekHead: { height: HEAD_H, flexDirection: "row", alignItems: "center", gap: RAIL_GAP, marginBottom: LABEL_GAP },
  nowText: { color: COLOR.accent },
  weekDays: { color: COLOR.faint, fontWeight: "400" },
  weekBare: { marginBottom: 18 },
  weekBody: { marginLeft: RAIL + RAIL_GAP, marginBottom: GROUP_GAP },
  landing: { flexDirection: "row", alignItems: "flex-start", gap: RAIL_GAP, paddingBottom: 12 },
  landingRail: { width: RAIL, height: 20, alignItems: "center", justifyContent: "center" },
  landingName: { color: COLOR.fg, fontSize: 15, lineHeight: 20 },
  landingMeta: { color: COLOR.dim, fontSize: TYPE.meta, lineHeight: 18 },
});
