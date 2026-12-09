import { useCallback } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { SignedOut, cache } from "./api";
import { COLOR, EDGE, ICON, INSET, Icon, SURFACE, SkeletonRows, TAB_H, TYPE, haptic } from "./theme";
import { Empty, Group, PageHead, RoundButton, Row } from "./ui";
import { TaskRow, shortDate } from "./tasks";
import { useSheet } from "./sheet";
import { Dot, PageFrame, usePageData, usePull } from "./sessions";

/** How far along, as a thin bar in the project's colour with its share over it. */
function Progress({ done, total, color, wide }) {
  const share = total ? Math.round((done / total) * 100) : 0;
  return (
    <View style={wide ? styles.progressWide : styles.progress} accessibilityLabel={`${done} of ${total} done`}>
      {!wide && <Text style={styles.share}>{total ? `${share}%` : "–"}</Text>}
      <View style={styles.track}><View style={[styles.fill, { width: `${share}%`, backgroundColor: color ?? COLOR.mut2 }]} /></View>
    </View>
  );
}

/** A project's line under its name: what's open in it and when it lands. */
const projectLine = (p) => [p.open ? `${p.open} open` : p.total ? "Nothing open" : "No tasks yet", p.target && `lands ${shortDate(p.target)}`]
  .filter(Boolean).join(" · ");

/**
 * Projects as the phone's own screen (src/server/mobile.ts mobileProjects): your areas in their order, each with its
 * projects (colour, what's open, when it lands, how far along) and its to-dos when it has open ones. A project opens
 * as the phone's own page; an area's to-dos open in the planner.
 */
export function ProjectsScreen({ origin, api, url, title = "Projects", onOpen, onOpenWeb, onClose, onSignedOut, active = true, reload = 0 }) {
  const load = useCallback(() => api.projects(), [api]);
  const page = usePageData({ origin, name: "projects", load, onSignedOut, reload });
  const refreshControl = usePull(page.refresh);
  const web = onOpenWeb ?? ((path, name) => onOpen(path, name));

  return (
    <PageFrame page={page} origin={origin} url={url} title={title} onClose={onClose} active={active} reload={reload}>
      {() => {
        const { data, error } = page;
        const areas = (data?.areas ?? []).filter((a) => a.projects.length || a.todos);
        const subtitle = data && (data.count ? `${data.count} ${data.count === 1 ? "project" : "projects"}` : "No projects yet");
        return (
          <ScrollView contentContainerStyle={styles.scroll} refreshControl={refreshControl}>
            {/* Opened from More: the way back over the title; as a tab, the title alone. */}
            <PageHead title={title} subtitle={subtitle} onBack={onClose}>
              {error && data ? <Text style={styles.stale} accessibilityLiveRegion="polite">{error}</Text> : null}
            </PageHead>
            {!data && error ? <Empty title="Couldn't load your projects" text={error} action="Try again" onAction={page.refresh} /> : null}
            {!data && !error ? <View style={styles.loading}><SkeletonRows rows={6} /></View> : null}
            {areas.map((a) => (
              <Group key={a.id} label={a.name}>
                {a.projects.map((p, i) => (
                  <Row key={p.id} last={i === a.projects.length - 1 && !a.todos} label={p.name} title={p.name} start={<Dot color={p.color} />}
                    meta={projectLine(p)} end={<Progress done={p.done} total={p.total} color={p.color} />} onPress={() => onOpen(p.href, p.name)} />
                ))}
                {a.todos > 0 && <Row last label={`${a.name} to-dos`} title="To-dos" meta={`${a.todos} open`} chevron
                  start={<Icon d={ICON.list} size={18} color={COLOR.mut2} />} onPress={() => web(a.todosHref, `${a.name} to-dos`)} />}
              </Group>
            ))}
            {data && !areas.length
              ? <Empty title="No projects yet" text="Make one in the planner, or ask an agent to plan one with you." /> : null}
          </ScrollView>
        );
      }}
    </PageFrame>
  );
}

/** A file name for a project's saved copy. */
const savedName = (id) => `project-${String(id).replace(/[^\w-]/g, "_")}`;

/** Marks a task done or not in a project's lists. */
const withDone = (data, id, done) => data && {
  ...data,
  tasks: data.tasks.map((t) => (t.id === id ? { ...t, done } : t)),
  related: data.related.map((t) => (t.id === id ? { ...t, done } : t)),
};

/**
 * One project as the phone's own page (src/server/mobile.ts mobileProject): its name, its area and when it lands, how
 * far along it is, then its open tasks in the roadmap's order, and the tasks about it kept in its area's to-dos. A task
 * opens as the task screen; the button at the top opens the project in the planner.
 */
export function ProjectScreen({ id, origin, api, url, title, onOpen, onOpenWeb, onClose, onSignedOut, active = true, reload = 0 }) {
  const name = savedName(id);
  const load = useCallback(() => api.project(id), [api, id]);
  const page = usePageData({ origin, name, load, onSignedOut, reload });
  const refreshControl = usePull(page.refresh);
  const { note } = useSheet();
  const web = onOpenWeb ?? ((path, label) => onOpen(path, label));
  const { setData } = page;

  async function toggle(task) {
    const flip = (done) => setData((current) => {
      const next = withDone(current, task.id, done);
      if (next) cache(origin, name, next);
      return next;
    });
    flip(!task.done);
    try {
      await api.done(task.id, !task.done);
    } catch (e) {
      flip(task.done);
      if (e instanceof SignedOut) onSignedOut?.();
      else {
        haptic.warning();
        note(`Couldn't change the task. ${e.message}`);
      }
    }
  }

  // In its own project a task's row needn't name the project: only when it is. Rows run to the surface's edges.
  const rows = (list) => list.map((t, i) => (
    <TaskRow key={t.id} task={{ ...t, project: null, color: null }} last={i === list.length - 1}
      onToggle={() => toggle(t)} onOpen={() => onOpen(t.href, t.key, t)} />
  ));

  return (
    <PageFrame page={page} origin={origin} url={url} title={title} onClose={onClose} active={active} reload={reload}>
      {() => {
        const { data: p, error, gone } = page;
        const subtitle = p && [p.area?.name, p.target && `lands ${shortDate(p.target)}`, p.total && `${p.done} of ${p.total} done`]
          .filter(Boolean).join(" · ");
        return (
          <ScrollView contentContainerStyle={styles.scroll} refreshControl={refreshControl}>
            <PageHead title={p?.name ?? title} subtitle={subtitle} onBack={onClose}
              right={<RoundButton icon={ICON.external} label="Open in the planner" onPress={() => web(p?.href ?? url.slice(origin.length), p?.name ?? title)} />}>
              {p && p.total > 0 ? <Progress wide done={p.done} total={p.total} color={p.color} /> : null}
              {error && p ? <Text style={styles.stale} accessibilityLiveRegion="polite">{error}</Text> : null}
            </PageHead>
            {gone ? <Empty title="This project isn't here anymore" text="It was deleted, or put aside in Settings → Hidden areas and projects."
              action="Back" onAction={onClose} /> : null}
            {!p && !gone && error ? <Empty title="Couldn't load the project" text={error} action="Try again" onAction={page.refresh} /> : null}
            {!p && !gone && !error ? <View style={styles.loading}><SkeletonRows rows={6} /></View> : null}

            {p && p.tasks.length > 0 && <Group label="Open" count={p.tasks.filter((t) => !t.done).length}>{rows(p.tasks)}</Group>}
            {p && !p.tasks.length ? <Empty title={p.total ? "Nothing open" : "No tasks yet"}
              text={p.total ? `Every task in ${p.name} is done.` : "Add them in the planner, or ask an agent to plan the project with you."} /> : null}
            {p && p.related.length > 0 && <Group label="Related" count={p.related.filter((t) => !t.done).length}>{rows(p.related)}</Group>}
          </ScrollView>
        );
      }}
    </PageFrame>
  );
}

const styles = StyleSheet.create({
  scroll: { paddingHorizontal: EDGE, paddingTop: 18, paddingBottom: TAB_H + 40 },
  stale: { color: COLOR.dim, fontSize: TYPE.meta, marginTop: 8 },
  loading: { ...SURFACE, paddingHorizontal: INSET, paddingVertical: 4 },
  progress: { width: 52, gap: 6, alignItems: "flex-end" },
  progressWide: { marginTop: 16 },
  share: { color: COLOR.mut2, fontSize: TYPE.meta, fontVariant: ["tabular-nums"] },
  track: { alignSelf: "stretch", height: 4, borderRadius: 2, backgroundColor: COLOR.ctl, overflow: "hidden" },
  fill: { height: 4, borderRadius: 2 },
});
