import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import * as SecureStore from "expo-secure-store";
import Svg, { Circle, Line, Path, Text as SvgText } from "react-native-svg";
import { SignedOut, cache } from "./api";
import { AGENT, COLOR, EDGE, ICON, INSET, Icon, LABEL, SUBTITLE, SURFACE, SkeletonRows, TAB_H, TITLE, TYPE, animateLayout, haptic } from "./theme";
import { Empty, Fact, Group, PageHead, RoundButton, Row, Track } from "./ui";
import { TaskRow, shortDate } from "./tasks";
import { useSheet } from "./sheet";
import { Dot, PageFrame, Stats, useNow, usePageData, usePull } from "./sessions";

const DAY = 86_400_000;
const pad2 = (n) => String(n).padStart(2, "0");
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
/** A day as the planner writes it, "YYYY-MM-DD", from a time in ms. */
const dayOf = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};
/** The start of a day ("YYYY-MM-DD", or a date with its time) in ms, on the phone's clock. */
const dayMs = (s) => {
  const [y, m, d] = s.slice(0, 10).split("-").map(Number);
  return new Date(y, m - 1, d).getTime();
};
/** A time in ms as a date, "12 Dec" (with its year when it isn't this one's). */
const dateOf = (ms, now) => {
  const at = new Date(ms);
  const year = at.getFullYear() !== new Date(now).getFullYear() ? { year: "numeric" } : {};
  return at.toLocaleDateString("en-GB", { day: "numeric", month: "short", ...year });
};
/** How far a day is from today: "today", "tomorrow", "in 6 days", "3 days ago". */
function fromToday(s, today) {
  const n = Math.round((dayMs(s) - dayMs(today)) / DAY);
  if (n === 0) return "today";
  if (n === 1) return "tomorrow";
  if (n === -1) return "yesterday";
  return n > 0 ? `in ${n} days` : `${-n} days ago`;
}
/** A project's tasks still to do. */
const leftOf = (p) => p.open ?? Math.max(0, p.total - p.done);
/** Whether a project's target has passed with work left: the one thing drawn in muted red. */
const lateOf = (p, today) => !!p.target && p.target.slice(0, 10) < today && leftOf(p) > 0;

// A section's name in LABEL's look, on a line with a colour dot before it.
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- the label's own indent gives way to the dot column
const { marginBottom: LABEL_GAP, marginLeft: _side, ...LABEL_TEXT } = LABEL;

/** An area's name over its projects, as a Group's label is drawn, with the area's colour dot before it. */
function AreaLabel({ area, shut, onToggle }) {
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: !shut }}
      accessibilityLabel={`${area.name}, ${shut ? "show" : "hide"} its projects`} onPress={onToggle} hitSlop={6}
      style={({ pressed }) => [styles.areaLabel, pressed && styles.pressed]}>
      <View style={styles.areaDotBox}><View style={[styles.areaDot, { backgroundColor: area.color ?? COLOR.faint }]} /></View>
      <Text numberOfLines={1} style={[LABEL_TEXT, styles.flex]}>{area.name}</Text>
      {area.projects.length > 0 && <Text style={LABEL_TEXT}>{area.projects.length}</Text>}
      <View style={[styles.fold, !shut && styles.foldOpen]}><Icon d={ICON.chevron} size={14} color={COLOR.dim} /></View>
    </Pressable>
  );
}

/** The areas folded away on Projects, kept on the phone. */
const SHUT_KEY = "pacedmind.projects.shut";

function useShut() {
  const [shut, setShut] = useState(() => new Set());
  useEffect(() => {
    SecureStore.getItemAsync(SHUT_KEY).then((saved) => {
      const ids = saved ? JSON.parse(saved) : [];
      if (Array.isArray(ids)) setShut(new Set(ids.filter((id) => typeof id === "string")));
    }).catch(() => {});
  }, []);
  const toggle = useCallback((id) => {
    haptic.select();
    animateLayout();
    setShut((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      SecureStore.setItemAsync(SHUT_KEY, JSON.stringify([...next])).catch(() => {});
      return next;
    });
  }, []);
  return [shut, toggle];
}

/**
 * A project as a row: its colour dot, its name in full (wrapping, never cut), how far along it is as a Track in its
 * colour, its tasks done of all and when it lands (muted red once its target
 * passed with work left).
 */
function ProjectRow({ p, today, last, onPress }) {
  const late = lateOf(p, today);
  const count = p.total ? `${p.done} of ${p.total}` : "No tasks yet";
  const lands = p.target ? (late ? `Late since ${shortDate(p.target)}` : `Lands ${shortDate(p.target)}`) : null;
  return (
    <Row last={last} label={[p.name, count, lands].filter(Boolean).join(", ")} onPress={onPress}>
      <View style={styles.project}>
        <View style={styles.projectDot}><Dot color={p.color} /></View>
        <View style={styles.flex}>
          <Text style={styles.projectName}>{p.name}</Text>
          <Track done={p.done} total={p.total} color={p.color ?? COLOR.fg} style={styles.projectTrack} />
          <View style={styles.projectMeta}>
            <Text style={styles.meta}>{count}</Text>
            {lands ? <Text style={[styles.meta, late && styles.danger]}>{lands}</Text> : null}
          </View>
        </View>
      </View>
    </Row>
  );
}

/**
 * Projects as the phone's own screen (src/server/mobile.ts mobileProjects): how many there are, how many land this
 * month and how many are late, in big numbers; then your areas in their order, each with its projects (colour, name,
 * how far along, when it lands) and its to-dos when it has open ones. A project opens as the phone's own page; an
 * area's to-dos open in the planner.
 */
export function ProjectsScreen({ origin, api, url, title = "Projects", onOpen, onClose, onSignedOut, active = true, reload = 0 }) {
  const [shut, toggleShut] = useShut();
  const load = useCallback(() => api.projects(), [api]);
  const page = usePageData({ origin, name: "projects", load, onSignedOut, reload });
  const refreshControl = usePull(page.refresh);
  const now = useNow(active);
  const today = dayOf(now);
  return (
    <PageFrame page={page} origin={origin} url={url} title={title} onClose={onClose} active={active} reload={reload}>
      {() => {
        const { data, error } = page;
        const areas = (data?.areas ?? []).filter((a) => a.projects.length || a.todos);
        const all = areas.flatMap((a) => a.projects);
        const month = all.filter((p) => p.target && p.target.slice(0, 7) === today.slice(0, 7)).length;
        const late = all.filter((p) => lateOf(p, today)).length;
        return (
          <ScrollView contentContainerStyle={styles.scroll} refreshControl={refreshControl}>
            {/* Opened from More: the way back over the title; as a tab, the title alone. */}
            <PageHead title={title} subtitle={data && !data.count ? "No projects yet" : null} onBack={onClose}>
              {data?.count ? <Stats items={[
                { value: data.count, label: data.count === 1 ? "project" : "projects" },
                { value: month, label: month === 1 ? "lands this month" : "land this month" },
                late > 0 && { value: late, label: "late", tone: "danger" },
              ]} /> : null}
              {error && data ? <Text style={styles.stale} accessibilityLiveRegion="polite">{error}</Text> : null}
            </PageHead>
            {!data && error ? <Empty title="Couldn't load your projects" text={error} action="Try again" onAction={page.refresh} /> : null}
            {!data && !error ? <View style={styles.loading}><SkeletonRows rows={6} /></View> : null}
            {areas.map((a) => (
              <View key={a.id}>
                <AreaLabel area={a} shut={shut.has(a.id)} onToggle={() => toggleShut(a.id)} />
                {shut.has(a.id) ? <View style={styles.shutGap} /> : <Group>
                  {a.projects.map((p, i) => <ProjectRow key={p.id} p={p} today={today} last={i === a.projects.length - 1 && !a.todos}
                    onPress={() => onOpen(p.href, p.name)} />)}
                  {a.todos > 0 && <Row last label={`${a.name} to-dos`} title="To-dos" meta={`${a.todos} open`} chevron
                    start={<Icon d={ICON.list} size={18} color={COLOR.mut2} />} onPress={() => onOpen(a.todosHref, `${a.name} to-dos`)} />}
                </Group>}
              </View>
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

/**
 * Marks a task done or not in a project's lists; one of its own tasks also moves its counts and its chart (done now,
 * or the latest done taken back).
 */
const withDone = (data, id, done, at = Date.now()) => {
  if (!data) return data;
  const own = data.tasks.some((t) => t.id === id);
  const step = done ? 1 : -1;
  let burn = data.burn;
  if (own && burn) {
    const times = [...burn.done];
    if (done) times.push(at);
    else if (times.length) times.splice(times.indexOf(Math.max(...times)), 1);
    burn = { ...burn, done: times };
  }
  return {
    ...data,
    ...(own ? { done: Math.max(0, data.done + step), open: Math.max(0, leftOf(data) - step) } : {}),
    burn,
    tasks: data.tasks.map((t) => (t.id === id ? { ...t, done } : t)),
    related: data.related.map((t) => (t.id === id ? { ...t, done } : t)),
  };
};

/**
 * A project's chart, from when its tasks were made and done (`burn`): where it starts and ends (its start, else its
 * first task's making; its target or two weeks from now, whichever is later, stretched to the forecast's end when
 * that's close), the totals, and its pace over the last two weeks (or its life, when shorter) with the day it would be
 * done at it. Tasks made or done before the planner kept a time count from the start.
 */
function burnOf(p, now) {
  const created = (p.burn?.created ?? []).filter(Number.isFinite).sort((a, b) => a - b);
  const done = (p.burn?.done ?? []).filter(Number.isFinite).sort((a, b) => a - b);
  const total = Math.max(p.total, created.length);
  const doneNow = Math.min(total, Math.max(p.done, done.length));
  const begin = p.start ? dayMs(p.start) : created[0] ?? done[0] ?? now;
  const x0 = Math.min(begin, now - DAY);
  // On time is by the end of the target day.
  const target = p.target ? dayMs(p.target) + DAY - 1 : null;
  let x1 = Math.max(target ?? 0, now + 14 * DAY);
  const left = Math.max(0, total - doneNow);
  const window = Math.min(14 * DAY, Math.max(DAY, now - Math.min(x0, created[0] ?? x0)));
  const recent = done.filter((t) => t > now - window && t <= now).length;
  const pace = recent / window;
  const finish = left > 0 && pace > 0 ? now + left / pace : null;
  if (finish && finish > x1 && finish - x1 <= (x1 - x0) * 0.6) x1 = finish + (x1 - x0) * 0.04;
  return {
    created, done, total, doneNow, left, x0, x1, target, window, recent, pace, finish,
    createdBase: total - created.length, doneBase: doneNow - done.length,
  };
}

/** "3 days", "2 weeks": how late, roughly. */
function lateness(ms) {
  const days = Math.max(1, Math.round(ms / DAY));
  return days < 14 ? plural(days, "day", "days") : plural(Math.round(days / 7), "week", "weeks");
}

/**
 * The chart's verdict in one line, and what it's from under it: on track (done about when), about how late (muted
 * red), no pace yet (nothing done lately), or all done.
 */
function verdictOf(b, now) {
  if (b.left === 0) {
    const last = b.done.at(-1);
    return { text: "All done", meta: last ? `The last one on ${dateOf(last, now)}` : null };
  }
  const lately = b.window >= 14 * DAY ? "in the last two weeks" : `since ${dateOf(now - b.window, now)}`;
  if (!b.finish) return { text: "No pace yet", tone: "dim", meta: `Nothing done ${lately}` };
  const pace = `${b.recent} done ${lately}`;
  const finish = dateOf(b.finish, now);
  if (b.target == null) return { text: `Done about ${finish}`, meta: `At this pace: ${pace}` };
  if (b.finish <= b.target) return { text: `On track, done about ${finish}`, meta: `At this pace: ${pace}` };
  return { text: `About ${lateness(b.finish - b.target)} late`, tone: "danger", meta: `Done about ${finish} at this pace: ${pace}` };
}

const PLOT_H = 172;
/** Room over the lines for the target's name, under them for the dates, and at the sides for the lines' caps. */
const TOP = 26;
const FOOT = 24;
const SIDE = 4;
/** The forecast's dash. */
const DASH = "5 4";
const r1 = (n) => Math.round(n * 10) / 10;

/** A count over time as a step line from `from` to `to`: `base` plus the times up to each moment. */
function stepPath(times, base, from, to, x, y) {
  let v = base + times.filter((t) => t <= from).length;
  let d = `M${r1(x(from))} ${r1(y(v))}`;
  for (const t of times) {
    if (t <= from || t > to) continue;
    v += 1;
    d += `H${r1(x(t))}V${r1(y(v))}`;
  }
  return `${d}H${r1(x(to))}`;
}

/**
 * The lines of a project's chart (react-native-svg), what happened and what is ahead. All
 * its tasks as a dim step line, those done in the project's colour up to now, and from now the
 * forecast at the recent pace, dashed, until it reaches them all (flat, at rest, without a pace). The target is a thin navy
 * upright with its name over it, today a thin navy line; the dates run under them.
 */
function Plot({ b, width, color, now }) {
  const bottom = PLOT_H - FOOT;
  const x = (t) => SIDE + ((t - b.x0) / (b.x1 - b.x0)) * (width - 2 * SIDE);
  const y = (v) => bottom - (v / Math.max(1, b.total)) * (bottom - TOP);
  const xNow = r1(x(now));
  const yNow = r1(y(b.doneNow));
  const xEnd = r1(x(b.x1));
  const yTotal = r1(y(b.total));

  let forecast = null;
  let reach = null;
  if (b.left > 0 && b.finish) {
    const end = Math.min(b.finish, b.x1);
    forecast = `M${xNow} ${yNow}L${r1(x(end))} ${r1(y(b.doneNow + b.pace * (end - now)))}`;
    if (b.finish <= b.x1) reach = { cx: r1(x(b.finish)), cy: yTotal };
  } else if (b.left > 0) forecast = `M${xNow} ${yNow}H${xEnd}`;

  const xTarget = b.target != null && b.target >= b.x0 && b.target <= b.x1 ? r1(x(b.target)) : null;
  const anchor = (at) => (at > width - 60 ? "end" : at < 60 ? "start" : "middle");
  const labelX = (at) => (anchor(at) === "end" ? at + 2 : anchor(at) === "start" ? at - 2 : at);
  const base = PLOT_H - 7;

  return (
    <Svg width={width} height={PLOT_H}>
      {/* The ground: no tasks. */}
      <Line x1={SIDE} y1={bottom} x2={width - SIDE} y2={bottom} stroke={COLOR.line2} strokeWidth={1} />
      {/* All its tasks, dim. */}
      <Path d={stepPath(b.created, b.createdBase, b.x0, now, x, y)} stroke={COLOR.faint} strokeWidth={1.5} fill="none" strokeLinejoin="round" />
      <Path d={`M${xNow} ${yTotal}H${xEnd}`} stroke={COLOR.line2} strokeWidth={1.5} fill="none" />
      {/* The target, a thin navy upright with its name over it. */}
      {xTarget != null && <>
        <Line x1={xTarget} y1={TOP - 6} x2={xTarget} y2={bottom} stroke={COLOR.accent} strokeWidth={1} opacity={0.8} />
        <SvgText x={labelX(xTarget)} y={12} fill={COLOR.accent} fontSize={11.5} fontWeight="500" textAnchor={anchor(xTarget)}>
          {`Target ${dateOf(b.target, now)}`}
        </SvgText>
      </>}
      {/* Today: a thin navy line. */}
      <Line x1={xNow} y1={TOP - 6} x2={xNow} y2={bottom} stroke={COLOR.accent} strokeWidth={1} opacity={0.7} />
      {/* Done: solid in the project's colour up to now; the forecast dashed from there. */}
      <Path d={stepPath(b.done, b.doneBase, b.x0, now, x, y)} stroke={color} strokeWidth={2} fill="none" strokeLinejoin="round" strokeLinecap="round" />
      {forecast && <Path d={forecast} stroke={color} strokeWidth={1.6} fill="none" strokeDasharray={DASH} opacity={0.75} />}
      {reach && <Circle {...reach} r={3.2} fill={SURFACE.backgroundColor} stroke={color} strokeWidth={1.6} />}
      <Circle cx={xNow} cy={yNow} r={3.6} fill={color} stroke={SURFACE.backgroundColor} strokeWidth={2} />
      {/* The dates: where it starts, today, where it ends (those too close to today left out). */}
      {xNow - SIDE > 56 && <SvgText x={SIDE} y={base} fill={COLOR.dim} fontSize={11} textAnchor="start">{dateOf(b.x0, now)}</SvgText>}
      <SvgText x={labelX(xNow)} y={base} fill={COLOR.accent} fontSize={11} fontWeight="500" textAnchor={anchor(xNow)}>Today</SvgText>
      {xEnd - xNow > 56 && <SvgText x={width - SIDE} y={base} fill={COLOR.dim} fontSize={11} textAnchor="end">{dateOf(b.x1, now)}</SvgText>}
    </Svg>
  );
}

/** A project's chart on a surface, with its verdict under it: on track, how late, or no pace yet. */
function BurnChart({ p, now }) {
  const [width, setWidth] = useState(0);
  const b = useMemo(() => burnOf(p, now), [p, now]);
  const verdict = verdictOf(b, now);
  return (
    <View style={styles.chart}>
      <View style={styles.plot} onLayout={(e) => setWidth(Math.round(e.nativeEvent.layout.width))}
        accessible accessibilityLabel={`${p.done} of ${p.total} done. ${verdict.text}.`}>
        {width > 0 && <Plot b={b} width={width} color={p.color ?? COLOR.fg} now={now} />}
      </View>
      <View style={styles.verdict}>
        <Text style={[styles.verdictText, verdict.tone === "danger" && styles.danger, verdict.tone === "dim" && styles.dimText]}>{verdict.text}</Text>
        {verdict.meta ? <Text style={styles.meta}>{verdict.meta}</Text> : null}
      </View>
    </View>
  );
}

/** What's left, as a big thin number: "8 left of 20"; when it's all done, how many. */
function Left({ p }) {
  const left = leftOf(p);
  return (
    <View style={styles.left} accessible accessibilityLabel={left ? `${left} of ${p.total} left` : `All ${p.total} done`}>
      <Text style={styles.leftValue}>{left || p.total}</Text>
      <Text style={styles.leftUnit}>{left ? `left of ${p.total}` : "done, all of them"}</Text>
    </View>
  );
}

/**
 * One project as the phone's own page (src/server/mobile.ts mobileProject): its full name and area; what's left in a
 * big number; its chart (with `burn`, from the next web deploy: what's done solid, the forecast dashed, the target and
 * today in navy, and the verdict), else a Track; its facts (area, start, target, who does it, done); then its open
 * tasks in the roadmap's order, and the tasks about it kept in its area's to-dos. A task opens as the task screen; the
 * button at the top opens the project in the planner.
 */
export function ProjectScreen({ id, origin, api, url, title, onOpen, onOpenWeb, onClose, onSignedOut, active = true, reload = 0 }) {
  const name = savedName(id);
  const load = useCallback(() => api.project(id), [api, id]);
  const page = usePageData({ origin, name, load, onSignedOut, reload });
  const refreshControl = usePull(page.refresh);
  const now = useNow(active);
  const today = dayOf(now);
  const { note, ask } = useSheet();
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

  /** The project's menu: put it aside (Settings → Hidden areas and projects brings it back), or its planner page. */
  function menu(p) {
    haptic.hold();
    ask({
      title: p.name,
      actions: [
        { text: "Hide project", destructive: true, onPress: () => hide(p) },
        { text: "Open in the planner", onPress: () => web(p.href ?? url.slice(origin.length), p.name) },
      ],
    });
  }

  async function hide(p) {
    try {
      await api.hide("project", p.id, true);
      haptic.success();
      note(`${p.name} is hidden. Settings → Hidden areas and projects brings it back.`);
      onClose?.();
    } catch (e) {
      if (e instanceof SignedOut) onSignedOut?.();
      else note(e.status === 404 || e.status === 405 ? "Hiding a project comes with the next PacedMind update." : `Couldn't hide it. ${e.message}`);
    }
  }

  // In its own project a task's row needn't name the project: only when it is. Rows run to the surface's edges.
  const rows = (list) => list.map((t, i) => (
    <TaskRow key={t.id} task={{ ...t, project: null, color: null }} last={i === list.length - 1}
      onToggle={() => toggle(t)} onOpen={() => onOpen(t.href, t.key, t)} />
  ));

  /** Its facts, each as every detail is drawn (Fact): area, start, target, who does its tasks, how many are done. */
  function facts(p) {
    const late = lateOf(p, today);
    const list = [
      p.area && { key: "area", icon: ICON.grid, label: "Area", value: p.area.name, dot: p.area.color ?? COLOR.faint },
      p.start && { key: "start", icon: ICON.calendar, label: p.start.slice(0, 10) > today ? "Starts" : "Started", value: shortDate(p.start) },
      p.target && { key: "target", icon: ICON.diamond, label: "Target", value: `${shortDate(p.target)} · ${fromToday(p.target, today)}`, tone: late ? "danger" : null },
      { key: "who", icon: p.agent === "human" ? ICON.user : ICON.spark, label: "Who does it", value: AGENT[p.agent] ?? AGENT.claude },
      { key: "done", icon: ICON.check, label: "Done", value: p.total ? `${p.done} of ${p.total}` : "No tasks yet" },
    ].filter(Boolean);
    return list.map(({ key, ...f }, i) => <Fact key={key} {...f} last={i === list.length - 1} />);
  }

  return (
    <PageFrame page={page} origin={origin} url={url} title={title} onClose={onClose} active={active} reload={reload}>
      {() => {
        const { data: p, error, gone } = page;
        return (
          <ScrollView contentContainerStyle={styles.scroll} refreshControl={refreshControl}>
            {/* Its name in full, wrapping as long as it is, and its area under it. */}
            <PageHead onBack={onClose} backLabel="Close the project"
              right={p ? <RoundButton icon={ICON.more} label="More" onPress={() => menu(p)} /> : null}>
              <Text accessibilityRole="header" style={TITLE}>{p?.name ?? title}</Text>
              {p?.area ? <View style={styles.areaLine}>
                <Dot color={p.area.color} />
                <Text style={styles.areaName}>{p.area.name}</Text>
              </View> : null}
              {error && p ? <Text style={styles.stale} accessibilityLiveRegion="polite">{error}</Text> : null}
            </PageHead>
            {gone ? <Empty title="This project isn't here anymore" text="It was deleted, or put aside in Settings → Hidden areas and projects."
              action="Back" onAction={onClose} /> : null}
            {!p && !gone && error ? <Empty title="Couldn't load the project" text={error} action="Try again" onAction={page.refresh} /> : null}
            {!p && !gone && !error ? <View style={styles.loading}><SkeletonRows rows={6} /></View> : null}

            {p && p.total > 0 && <Left p={p} />}
            {p && p.total > 0 && (p.burn
              ? <BurnChart p={p} now={now} />
              : <Track done={p.done} total={p.total} color={p.color ?? COLOR.fg} style={styles.track} />)}
            {p && <Group>{facts(p)}</Group>}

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
  loading: { paddingVertical: 4 },
  flex: { flex: 1 },
  danger: { color: COLOR.danger },
  dimText: { color: COLOR.mut },
  meta: { color: COLOR.dim, fontSize: TYPE.meta, lineHeight: 18 },
  // The area's dot in the column of its projects' dots, its name over theirs.
  areaLabel: { flexDirection: "row", alignItems: "center", gap: 14, marginBottom: LABEL_GAP },
  areaDotBox: { width: 22, alignItems: "center" },
  // Folded: the chevron points along the line; open, down at the projects.
  fold: { width: 22, alignItems: "center" },
  foldOpen: { transform: [{ rotate: "90deg" }] },
  shutGap: { height: 18 },
  pressed: { opacity: 0.6 },
  areaDot: { width: 7, height: 7, borderRadius: 4 },
  // A project's row: its dot in the column where a row's start sits, its name, Track and counts beside it.
  project: { flexDirection: "row", gap: 14 },
  projectDot: { width: 22, height: 21, alignItems: "center", justifyContent: "center" },
  projectName: { color: COLOR.fg, fontSize: TYPE.row, lineHeight: 21 },
  projectTrack: { marginTop: 10 },
  projectMeta: { flexDirection: "row", justifyContent: "space-between", gap: 12, marginTop: 6 },
  areaLine: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 6 },
  areaName: { ...SUBTITLE, marginTop: 0, flexShrink: 1 },
  // What's left: a big thin number and its words on its baseline.
  left: { flexDirection: "row", alignItems: "baseline", gap: 10, marginBottom: 16 },
  leftValue: { color: COLOR.strong, fontSize: 64, lineHeight: 70, fontWeight: "200", letterSpacing: -2, fontVariant: ["tabular-nums"] },
  leftUnit: { color: COLOR.mut, fontSize: 17, fontWeight: "300" },
  track: { marginBottom: 28 },
  chart: { ...SURFACE, paddingHorizontal: INSET, paddingTop: 16, paddingBottom: 18, marginBottom: 28 },
  plot: { height: PLOT_H },
  verdict: { marginTop: 12, paddingTop: 14, gap: 3, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: COLOR.line2 },
  verdictText: { color: COLOR.fg, fontSize: 17, lineHeight: 23, fontWeight: "400" },
});
