import { useCallback, useEffect, useState } from "react";
import { BackHandler, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { SignedOut, cache, cached } from "./api";
import { COLOR, FadeIn, ICON, Icon, SkeletonRows, TAB_H, TYPE, haptic } from "./theme";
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
      <View style={web.header}>
        {onClose ? <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={onClose} hitSlop={8}
          android_ripple={{ color: COLOR.ctl, borderless: true, radius: 22 }} style={web.headerButton}>
          <Icon d={ICON.back} color={COLOR.fg} size={24} />
        </Pressable> : <View style={web.headerButton} />}
        <Text accessibilityRole="header" numberOfLines={1} style={web.headerTitle}>Timeline</Text>
        <View style={web.headerButton} />
      </View>
      <ScrollView contentContainerStyle={styles.scroll}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={pull} tintColor={COLOR.mut} colors={[COLOR.accent]} progressBackgroundColor={COLOR.ctl} />}>
        {!data && !error && <SkeletonRows rows={6} />}
        {!data && error && <Text style={styles.empty}>{error}</Text>}

        {data?.underway.length > 0 && <FadeIn>
          <Text style={styles.label}>Under way</Text>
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

        {data?.overdue > 0 && <Text style={styles.overdue}>{data.overdue} overdue: they&apos;re on Home</Text>}

        {weeks.map((w) => (
          <FadeIn key={w.start} delay={Math.min(w.i, 4) * 40} style={styles.week}>
            <View style={styles.weekHead}>
              <View style={[styles.node, w.i === 0 && styles.nodeNow]} />
              <Text style={styles.weekTitle}>{weekTitle(w.start, w.i)}</Text>
            </View>
            <View style={styles.weekBody}>
              {w.projects.map((p) => (
                <View key={p.id} style={styles.landing}>
                  <Icon d={ICON.diamond} size={14} color={p.color ?? COLOR.mut} width={2} />
                  <Text numberOfLines={1} style={styles.landingText}>{p.name} lands</Text>
                  <Text style={styles.landingDay}>{weekday(p.target)}</Text>
                </View>
              ))}
              {w.tasks.map((t, i) => (
                <View key={t.id} style={styles.taskLine}>
                  <Text style={styles.taskDay}>{weekday(t.planned ?? t.due)}</Text>
                  <View style={{ flex: 1 }}>
                    <TaskRow task={t} last={i === w.tasks.length - 1} onToggle={() => toggle(t)} onOpen={() => onOpen(t.href, t.key, t)} />
                  </View>
                </View>
              ))}
              {!w.tasks.length && !w.projects.length && <Text style={styles.empty}>Nothing dated this week.</Text>}
            </View>
          </FadeIn>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLOR.bg },
  scroll: { paddingHorizontal: 16, paddingTop: 16, paddingBottom: TAB_H + 32 },
  label: { color: COLOR.mut2, fontSize: TYPE.section, fontWeight: "600", marginBottom: 10, marginLeft: 4 },
  cards: { gap: 10, paddingRight: 16 },
  card: { width: 210, padding: 14, borderRadius: 16, backgroundColor: COLOR.raised, borderWidth: StyleSheet.hairlineWidth, borderColor: COLOR.line2, gap: 10 },
  cardHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  cardName: { color: COLOR.fg, fontSize: 15, fontWeight: "500", flex: 1 },
  track: { height: 4, borderRadius: 2, backgroundColor: COLOR.ctl, overflow: "hidden" },
  fill: { height: 4, borderRadius: 2 },
  cardMeta: { color: COLOR.dim, fontSize: 12.5 },
  overdue: { color: COLOR.danger, fontSize: 13.5, marginTop: 18, marginLeft: 4 },
  week: { marginTop: 26 },
  weekHead: { flexDirection: "row", alignItems: "center", gap: 12, marginLeft: 4 },
  node: { width: 10, height: 10, borderRadius: 5, borderWidth: 1.5, borderColor: COLOR.faint },
  nodeNow: { borderColor: COLOR.accent, backgroundColor: COLOR.accent },
  weekTitle: { color: COLOR.strong, fontSize: 17, fontWeight: "600" },
  weekBody: { marginLeft: 8.5, paddingLeft: 18, borderLeftWidth: 1, borderLeftColor: COLOR.line2, marginTop: 6, paddingTop: 2 },
  landing: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 9 },
  landingText: { color: COLOR.fg, fontSize: 15, fontWeight: "500", flex: 1 },
  landingDay: { color: COLOR.mut2, fontSize: 13 },
  taskLine: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  taskDay: { width: 50, color: COLOR.mut2, fontSize: 12.5, paddingTop: 14, fontVariant: ["tabular-nums"] },
  empty: { color: COLOR.dim, fontSize: 14, paddingVertical: 10 },
});
