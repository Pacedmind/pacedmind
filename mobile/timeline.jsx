import { useCallback, useEffect, useState } from "react";
import { BackHandler, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { SignedOut, cache, cached } from "./api";
import { COLOR, EDGE, FadeIn, ICON, INSET, Icon, LABEL, SUBTITLE, SURFACE, SkeletonRows, TAB_H, TITLE, TYPE, haptic } from "./theme";
import { TaskRow, shortDate } from "./tasks";
import { useSheet } from "./sheet";
import { styles as web } from "./web";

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
export function TimelineScreen({ origin, api, onClose, onOpen, onSignedOut, active = true, reload = 0 }) {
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
    else setError(e.message);
  }), [api, origin, onSignedOut]);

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
      {/* Opened from More: only the way back up here; the page's name is the large title below, as on Home. */}
      {onClose && <View style={styles.bar}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={onClose} hitSlop={8}
          android_ripple={{ color: COLOR.ctl, borderless: true, radius: 22 }} style={web.headerButton}>
          <Icon d={ICON.back} color={COLOR.fg} size={24} />
        </Pressable>
      </View>}
      <ScrollView contentContainerStyle={[styles.scroll, onClose && styles.under]}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={pull} tintColor={COLOR.mut} colors={[COLOR.accent]} progressBackgroundColor={COLOR.ctl} />}>
        <Text accessibilityRole="header" numberOfLines={1} style={TITLE}>Timeline</Text>
        {data?.overdue > 0 && <Text style={[SUBTITLE, styles.danger]}>{data.overdue} overdue: they&apos;re on Home</Text>}
        {!data && !error && <View style={[styles.group, styles.loading]}><SkeletonRows rows={6} /></View>}
        {!data && error && <Text style={styles.error}>{error}</Text>}

        {/* The projects under way, as raised cards in a row that runs off the screen's side. */}
        {data?.underway.length > 0 && <FadeIn style={[styles.section, styles.bleed]}>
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
        </FadeIn>}

        {/* Week by week: its name (this week's dot in navy), then its rows on one surface, each by its day. */}
        {weeks.map((w) => {
          const rows = w.projects.length + w.tasks.length;
          return (
            <FadeIn key={w.start} delay={Math.min(w.i, 4) * 40} style={styles.section}>
              <View style={styles.weekHead}>
                <View style={[styles.node, w.i === 0 && styles.nodeNow]} />
                <Text style={styles.weekTitle}>{weekTitle(w.start, w.i)}</Text>
              </View>
              <View style={styles.group}>
                {w.projects.map((p, i) => (
                  <View key={p.id} style={[styles.line, i < rows - 1 && styles.divider]}>
                    <Text style={styles.day}>{weekday(p.target)}</Text>
                    <View style={styles.landingMark}><Icon d={ICON.diamond} size={15} color={p.color ?? COLOR.mut} width={2} /></View>
                    <Text numberOfLines={1} style={styles.landingText}>{p.name} lands</Text>
                  </View>
                ))}
                {w.tasks.map((t, i) => (
                  <View key={t.id} style={[styles.taskLine, w.projects.length + i < rows - 1 && styles.divider]}>
                    <Text style={[styles.day, styles.taskDay]}>{weekday(t.planned ?? t.due)}</Text>
                    <View style={{ flex: 1 }}>
                      <TaskRow task={t} last onToggle={() => toggle(t)} onOpen={() => onOpen(t.href, t.key, t)} />
                    </View>
                  </View>
                ))}
                {!rows && <Text style={styles.empty}>Nothing dated this week.</Text>}
              </View>
            </FadeIn>
          );
        })}
      </ScrollView>
    </View>
  );
}

const DAY_W = 50;

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLOR.bg },
  // The back button's chevron lines up with the page's edge.
  bar: { height: 52, flexDirection: "row", alignItems: "center", paddingHorizontal: EDGE - 18 },
  scroll: { paddingHorizontal: EDGE, paddingTop: 18, paddingBottom: TAB_H + 32 },
  under: { paddingTop: 4 },
  danger: { color: COLOR.danger },
  error: { color: COLOR.dim, fontSize: TYPE.meta, marginTop: 8 },
  loading: { marginTop: 24, paddingVertical: 4 },
  section: { marginTop: 28 },
  // Out to the screen's sides, so the cards scroll from edge to edge and start where the page does.
  bleed: { marginHorizontal: -EDGE },
  bleedLabel: { marginLeft: EDGE + LABEL.marginLeft },
  cards: { gap: 12, paddingHorizontal: EDGE },
  card: { ...SURFACE, width: 220, padding: INSET, gap: 12 },
  cardHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  cardName: { color: COLOR.fg, fontSize: 15, fontWeight: "500", flex: 1 },
  track: { height: 4, borderRadius: 2, backgroundColor: COLOR.ctl, overflow: "hidden" },
  fill: { height: 4, borderRadius: 2 },
  cardMeta: { color: COLOR.dim, fontSize: TYPE.meta },
  weekHead: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: LABEL.marginBottom, marginLeft: LABEL.marginLeft },
  node: { width: 7, height: 7, borderRadius: 4, borderWidth: 1.2, borderColor: COLOR.faint },
  nodeNow: { borderColor: COLOR.accent, backgroundColor: COLOR.accent },
  weekTitle: { color: LABEL.color, fontSize: LABEL.fontSize, fontWeight: LABEL.fontWeight },
  group: { ...SURFACE, paddingHorizontal: INSET, overflow: "hidden" },
  divider: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: COLOR.line2 },
  // A project landing sits in the same columns as a task: its day, its mark where the circle is, its name.
  line: { flexDirection: "row", alignItems: "flex-start", gap: 10, minHeight: 54, paddingVertical: 15 },
  landingMark: { width: 22, height: 22, alignItems: "center", justifyContent: "center", marginRight: 4 },
  landingText: { color: COLOR.fg, fontSize: TYPE.row, lineHeight: 22, flex: 1 },
  taskLine: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  day: { width: DAY_W, color: COLOR.mut2, fontSize: TYPE.meta, lineHeight: 22, fontVariant: ["tabular-nums"] },
  // Level with the task's first line (the row's own padding).
  taskDay: { paddingTop: 15 },
  empty: { color: COLOR.dim, fontSize: 14.5, paddingVertical: 17 },
});
