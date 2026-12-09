import { useCallback, useEffect, useState } from "react";
import { BackHandler, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { SignedOut, cache, cached } from "./api";
import { COLOR, EDGE, ICON, INSET, Icon, LABEL, SUBTITLE, SURFACE, TAB_H, TYPE, haptic } from "./theme";
import { LoadingGroup, TaskRow, shortDate } from "./tasks";
import { Group, PageHead, Row } from "./ui";
import { useSheet } from "./sheet";

const parse = (s) => {
  const [y, m, d] = s.slice(0, 10).split("-").map(Number);
  return new Date(y, m - 1, d);
};
const weekday = (s) => parse(s).toLocaleDateString("en-GB", { weekday: "short", day: "numeric" });

/** "This week", "Next week", then "Week of 21 Dec". */
function weekTitle(start, i) {
  if (i === 0) return "This week";
  if (i === 1) return "Next week";
  return `Week of ${shortDate(start)}`;
}

/**
 * Timeline as the phone's own screen (src/server/mobile.ts mobileTimeline), read top to bottom instead of across:
 * the projects under way with how far along they are, then week by week the projects due to land and the tasks
 * planned or due, each by its day.
 */
export function TimelineScreen({ origin, api, onClose, onOpen, onSignedOut, onMissing, active = true, reload = 0 }) {
  const [data, setData] = useState(() => cached(origin, "timeline")?.data ?? null);
  const [error, setError] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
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
          <Text style={[LABEL, styles.bleedLabel]}>Under way</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.cards}>
            {data.underway.map((p) => {
              const share = p.total ? p.done / p.total : 0;
              return (
                <View key={p.id} style={styles.card}>
                  <View style={styles.cardHead}>
                    <View style={[styles.dot, { backgroundColor: p.color ?? COLOR.faint }]} />
                    <Text numberOfLines={1} style={styles.cardName}>{p.name}</Text>
                  </View>
                  <View style={styles.track}><View style={[styles.fill, { width: `${Math.round(share * 100)}%`, backgroundColor: p.color ?? COLOR.mut2 }]} /></View>
                  <Text style={styles.cardMeta}>{p.done} of {p.total}{p.target ? ` · lands ${shortDate(p.target)}` : ""}</Text>
                </View>
              );
            })}
          </ScrollView>
        </View>}

        {/* Week by week: its name (this week's dot in navy), then its rows on one surface, each with its day at the end. */}
        {weeks.map((w) => {
          const rows = w.projects.length + w.tasks.length;
          return (
            <View key={w.start}>
              <View style={styles.weekHead}>
                <View style={[styles.node, w.i === 0 && styles.nodeNow]} />
                <Text style={styles.weekTitle}>{weekTitle(w.start, w.i)}</Text>
              </View>
              <Group>
                {/* A project landing sits in a task's columns: its mark where the circle is, its name, its day. */}
                {w.projects.map((p, i) => <Row key={p.id} last={i === rows - 1} title={`${p.name} lands`} end={weekday(p.target)}
                  start={<Icon d={ICON.diamond} size={15} color={p.color ?? COLOR.mut} width={2} />} />)}
                {w.tasks.map((t, i) => <TaskRow key={t.id} task={t} last={w.projects.length + i === rows - 1} end={weekday(t.planned ?? t.due)}
                  onToggle={() => toggle(t)} onOpen={() => onOpen(t.href, t.key, t)} />)}
                {!rows && <Row meta="Nothing dated this week." last />}
              </Group>
            </View>
          );
        })}
      </ScrollView>
    </View>
  );
}

// A week's name sits where a Group's label does; the node before it is this week's mark.
const { marginBottom: LABEL_GAP, marginLeft: LABEL_SIDE, ...LABEL_TEXT } = LABEL;

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLOR.bg },
  scroll: { paddingHorizontal: EDGE, paddingTop: 18, paddingBottom: TAB_H + 40 },
  danger: { color: COLOR.danger },
  error: { color: COLOR.dim, fontSize: TYPE.meta, marginTop: 8 },
  // Out to the screen's sides, so the cards scroll from edge to edge and start where the page does.
  bleed: { marginHorizontal: -EDGE, marginBottom: 28 },
  bleedLabel: { marginLeft: EDGE + LABEL_SIDE },
  cards: { gap: 12, paddingHorizontal: EDGE },
  card: { ...SURFACE, width: 220, padding: INSET, gap: 12 },
  cardHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  cardName: { color: COLOR.fg, fontSize: TYPE.row, flex: 1 },
  track: { height: 4, borderRadius: 2, backgroundColor: COLOR.ctl, overflow: "hidden" },
  fill: { height: 4, borderRadius: 2 },
  cardMeta: { color: COLOR.dim, fontSize: TYPE.meta },
  weekHead: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: LABEL_GAP, marginLeft: LABEL_SIDE },
  node: { width: 7, height: 7, borderRadius: 4, borderWidth: 1.2, borderColor: COLOR.faint },
  nodeNow: { borderColor: COLOR.accent, backgroundColor: COLOR.accent },
  weekTitle: LABEL_TEXT,
});
