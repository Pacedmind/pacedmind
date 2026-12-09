import { useCallback, useEffect, useState } from "react";
import { BackHandler, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { SignedOut, cache, cached } from "./api";
import { COLOR, EDGE, FadeIn, ICON, INSET, Icon, SUBTITLE, SURFACE, SkeletonRows, TAB_H, TITLE, TYPE, haptic } from "./theme";
import { EventRow, Section, TaskRow, dayTitle, markDone } from "./tasks";
import { useSheet } from "./sheet";
import { styles as web } from "./web";

const EMPTY = {
  inbox: ["Your inbox is clear", "Tasks without an area or project land here."],
  upcoming: ["Nothing in the next two weeks", "Plan a task for a day and it shows here."],
};

/**
 * Inbox or Upcoming as the phone's own screen (src/server/mobile.ts mobileList): what the phone saw last at once,
 * then fresh, with the same rows as Home. A task opens its page in the planner. As a tab it has no back button;
 * opened from More it has one (`onClose`), and Android's back closes it.
 */
export function ListScreen({ which, title, origin, api, onOpen, onClose, onSignedOut, active = true, reload = 0 }) {
  const [list, setList] = useState(() => cached(origin, which)?.data ?? null);
  const [error, setError] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const { note } = useSheet();
  // The first time, sections come in one after another.
  const [stagger] = useState(() => !list);

  const refresh = useCallback(() => api.list(which).then((next) => {
    setList(next);
    setError(null);
    cache(origin, which, next);
  }, (e) => {
    if (e instanceof SignedOut) onSignedOut?.();
    else setError(e.message);
  }), [api, origin, which, onSignedOut]);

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

  async function toggle(task) {
    const change = (done) => setList((current) => {
      const next = markDone(current, task.id, done);
      cache(origin, which, next);
      return next;
    });
    change(!task.done);
    try {
      await api.done(task.id, !task.done);
    } catch (e) {
      haptic.warning();
      change(task.done);
      note(`Couldn't change the task. ${e.message}`);
    }
  }

  const today = new Date();
  const count = list?.sections.reduce((n, s) => n + s.tasks.filter((t) => !t.done).length, 0) ?? 0;
  const [emptyTitle, emptyText] = EMPTY[which] ?? ["Nothing here", ""];

  return (
    <View style={web.page}>
      {/* Opened from More: only the way back up here; the page's name is the large title below, as on Home. */}
      {onClose && <View style={styles.bar}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={onClose} hitSlop={8}
          android_ripple={{ color: COLOR.ctl, borderless: true, radius: 22 }} style={web.headerButton}>
          <Icon d={ICON.back} color={COLOR.fg} size={24} />
        </Pressable>
      </View>}
      <ScrollView contentContainerStyle={[styles.scroll, onClose && styles.under]}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={pull} tintColor={COLOR.mut} colors={[COLOR.accent]} progressBackgroundColor={COLOR.ctl} />}>
        <Text accessibilityRole="header" numberOfLines={1} style={TITLE}>{title}</Text>
        {list && <Text style={SUBTITLE}>
          {count ? `${count} ${count === 1 ? "task" : "tasks"}` : emptyTitle}
        </Text>}
        {error && <Text style={styles.stale} accessibilityLiveRegion="polite">{error}</Text>}
        {!list && !error && <View style={styles.loading}><SkeletonRows rows={6} /></View>}
        {list?.sections.map((s, i) => {
          const rows = s.events.length + s.tasks.length;
          if (!rows) return null;
          const body = (
            <Section key={s.id} first={i === 0} title={s.title ? dayTitle(s.title, today) : null} count={s.title ? s.tasks.filter((t) => !t.done).length : 0}>
              {s.events.map((e, j) => <EventRow key={e.id} event={e} last={!s.tasks.length && j === s.events.length - 1} />)}
              {s.tasks.map((t, j) => <TaskRow key={t.id} task={t} last={j === s.tasks.length - 1}
                onToggle={() => toggle(t)} onOpen={() => onOpen(t.href, t.key, t)} />)}
            </Section>
          );
          return stagger ? <FadeIn key={s.id} delay={Math.min(i, 6) * 45}>{body}</FadeIn> : body;
        })}
        {list && !list.sections.some((s) => s.tasks.length || s.events.length) && <FadeIn style={styles.empty}>
          <Text style={styles.emptyTitle}>{emptyTitle}</Text>
          <Text style={styles.emptyText}>{emptyText}</Text>
        </FadeIn>}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  // The back button's chevron lines up with the page's edge.
  bar: { height: 52, flexDirection: "row", alignItems: "center", paddingHorizontal: EDGE - 18 },
  scroll: { paddingHorizontal: EDGE, paddingTop: 18, paddingBottom: TAB_H + 32 },
  under: { paddingTop: 4 },
  stale: { color: COLOR.dim, fontSize: TYPE.meta, marginTop: 8 },
  loading: { ...SURFACE, paddingHorizontal: INSET, paddingVertical: 4, marginTop: 24 },
  empty: { alignItems: "center", paddingVertical: 64, gap: 8 },
  emptyTitle: { color: COLOR.fg2, fontSize: 17, fontWeight: "500", textAlign: "center" },
  emptyText: { color: COLOR.mut2, fontSize: 14.5, textAlign: "center", lineHeight: 21 },
});
