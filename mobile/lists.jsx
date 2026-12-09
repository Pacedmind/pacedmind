import { useCallback, useEffect, useState } from "react";
import { BackHandler, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { SignedOut, cache, cached } from "./api";
import { COLOR, EDGE, TAB_H, TYPE, haptic } from "./theme";
import { EventRow, LoadingGroup, TaskRow, dayTitle, markDone } from "./tasks";
import { Empty, Group, PageHead } from "./ui";
import { useSheet } from "./sheet";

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
    <View style={styles.screen}>
      <ScrollView contentContainerStyle={styles.scroll}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={pull} tintColor={COLOR.mut} colors={[COLOR.accent]} progressBackgroundColor={COLOR.ctl} />}>
        {/* Opened from More: the way back over the title; as a tab, the title alone, as on Home. */}
        <PageHead title={title} onBack={onClose}
          subtitle={list ? (count ? `${count} ${count === 1 ? "task" : "tasks"}` : emptyTitle) : null}>
          {error ? <Text style={styles.stale} accessibilityLiveRegion="polite">{error}</Text> : null}
        </PageHead>
        {!list && !error && <LoadingGroup rows={6} />}
        {list?.sections.map((s) => {
          if (!(s.events.length + s.tasks.length)) return null;
          const open = s.title ? s.tasks.filter((t) => !t.done).length : 0;
          return (
            <Group key={s.id} label={s.title ? dayTitle(s.title, today) : null} count={open || null}>
              {s.events.map((e, j) => <EventRow key={e.id} event={e} last={!s.tasks.length && j === s.events.length - 1} />)}
              {s.tasks.map((t, j) => <TaskRow key={t.id} task={t} last={j === s.tasks.length - 1}
                onToggle={() => toggle(t)} onOpen={() => onOpen(t.href, t.key, t)} />)}
            </Group>
          );
        })}
        {list && !list.sections.some((s) => s.tasks.length || s.events.length) && <Empty title={emptyTitle} text={emptyText} />}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLOR.bg },
  scroll: { paddingHorizontal: EDGE, paddingTop: 18, paddingBottom: TAB_H + 40 },
  stale: { color: COLOR.dim, fontSize: TYPE.meta, marginTop: 8 },
});
