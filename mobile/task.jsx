import { useCallback, useEffect, useState } from "react";
import { BackHandler, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { SignedOut, cache, cached } from "./api";
import { AGENT, AGENT_COLOR, COLOR, DOT_ICON, EDGE, ICON, INSET, Icon, TITLE, TYPE, animateLayout, haptic } from "./theme";
import { DotButton, Fact, Group, LifeLine, Row, RoundButton, Track } from "./ui";
import { shortDate, timeOf } from "./tasks";
import { useSheet } from "./sheet";
import { useExecute } from "./handoff";

const NOTES_BLOCKS = 6;
const PRIORITY = { 1: "Urgent", 2: "High", 3: "Medium", 4: "Low" };
const REPEAT = { day: "Every day", weekday: "Every weekday", week: "Every week", month: "Every month" };
const OUTCOME = { done: "Handed back as done", partial: "Handed back partly done", blocked: "Handed back blocked" };

/** The task's notes as blocks: headings, list items and paragraphs, with Markdown's marks taken out. */
function blocks(text) {
  const plain = (line) => line.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/(\*\*|__|`)/g, "");
  return text.split(/\n/).map((l) => l.trimEnd()).filter((l, i, all) => l || (all[i - 1] && all[i + 1]))
    .map((line) => {
      const head = line.match(/^#{1,6}\s+(.*)/);
      if (head) return { kind: "head", text: plain(head[1]) };
      const item = line.match(/^\s*(?:[-*+]|\d+\.)\s+(?:\[[ xX]\]\s+)?(.*)/);
      if (item) return { kind: "item", text: plain(item[1]) };
      return { kind: line ? "text" : "gap", text: plain(line) };
    });
}

/** A local "YYYY-MM-DD" or "YYYY-MM-DDTHH:mm[:ss]" as milliseconds, a day alone at `hour`. */
function msOf(stamp, hour = 0) {
  if (!stamp) return null;
  const [y, m, d] = stamp.slice(0, 10).split("-").map(Number);
  const [h, min] = stamp.length > 10 ? stamp.slice(11, 16).split(":").map(Number) : [hour, 0];
  return new Date(y, m - 1, d, h, min).getTime();
}

/** "Wed 9 Dec", and its time when it has one: "Wed 9 Dec, 14:02". */
function when(ms, withTime = true) {
  const date = new Date(ms);
  const day = date.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
  return withTime ? `${day}, ${date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}` : day;
}

/** How long: "12 min", "1 h 8 min", "3 days". */
function span(ms) {
  const min = Math.max(1, Math.round(ms / 60_000));
  if (min < 60) return `${min} min`;
  if (min < 48 * 60) return `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ""}`;
  return `${Math.round(min / 1440)} days`;
}

const clock = (ms) => new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/**
 * The task's life, oldest first, for its LifeLine: made, planned, each session and hand-back, done, now, then what's
 * ahead (due, its project landing). From the server's `timeline` (src/server/mobile.ts), else from what the task
 * itself says (a server from before it).
 */
function lifeOf(task, now) {
  const items = [];
  const line = task.timeline;
  const add = (at, item) => at != null && items.push({ at, ...item });
  add(line?.created, { key: "made", title: "Made", meta: line?.created ? when(line.created) : null });
  if (task.planned) {
    const at = msOf(task.planned, 0) + (task.plannedTime ? 0 : 1);
    add(task.plannedTime ? msOf(`${task.planned}T${task.plannedTime}`) : at, {
      key: "planned", title: `Planned for ${when(at, false)}${task.plannedTime ? `, ${task.plannedTime}` : ""}`,
    });
  }
  const sessions = line?.sessions ?? (task.forAgent?.session ? [{
    id: "last", agent: task.forAgent.session.agent, status: task.forAgent.session.status,
    start: msOf(task.forAgent.session.startedAt), end: ["starting", "running"].includes(task.forAgent.session.status) ? null : msOf(task.forAgent.session.finishedAt),
  }] : []);
  for (const s of sessions) {
    if (s.start == null) continue;
    const running = s.end == null;
    const who = AGENT[s.agent] ?? "Its agent";
    add(s.start, {
      key: `s-${s.id}`, span: true, color: AGENT_COLOR[s.agent] ?? COLOR.fg,
      title: running ? `${who} is at it` : `${who} worked on it`,
      meta: running ? `Since ${clock(s.start)}, ${span(now - s.start)}` : `${when(s.start)} to ${clock(s.end)}, ${span(s.end - s.start)}`,
    });
  }
  for (const r of line?.reports ?? []) {
    add(r.at, { key: `r-${r.at}`, title: OUTCOME[r.outcome] ?? "Handed back", meta: [when(r.at), r.summary].filter(Boolean).join(" · ") });
  }
  if (task.done) add(line?.done ?? now, { key: "done", title: "Done", meta: line?.done ? when(line.done) : null });
  else add(now, { key: "now", when: "now", title: "Now", meta: when(now) });
  if (task.due) {
    const at = msOf(task.due, 23) + (timeOf(task.due) ? 0 : 59 * 60_000);
    const late = !task.done && at < now;
    add(at, {
      key: "due", tone: late ? "danger" : null,
      title: `Due ${when(at, !!timeOf(task.due))}`,
      meta: late ? `${span(now - at)} late` : !task.done && at > now ? `In ${span(at - now)}` : null,
    });
  }
  if (task.target) {
    const at = msOf(task.target, 23);
    add(at, { key: "target", title: `${task.project ?? "Its project"} lands ${when(at, false)}` });
  }
  items.sort((a, b) => a.at - b.at);
  // Before now (or its finish) solid, after it dotted: what's ahead.
  const pivot = items.find((i) => i.key === "now" || i.key === "done")?.at ?? now;
  return items.map((i) => ({ ...i, when: i.when ?? (i.at > pivot ? "ahead" : "past") }));
}

/**
 * A task as the phone's own screen (src/server/mobile.ts mobileTaskDetail): where it belongs, its whole title, when
 * it is; the same three round buttons as Home's cards (Tomorrow, Execute, Done); its life on a line (made, planned,
 * its agent's sessions and hand-backs, now, due); its details as facts, its steps with how far they got, and your
 * notes. What's there for its agent (done when, what it needs) closes the page. Everything else opens in the planner.
 */
export function TaskScreen({ task: row, origin, api, onClose, onOpen, onOpenWeb, onSignedOut, onChanged, active = true }) {
  const name = `task-${row.id}`;
  const [task, setTask] = useState(() => cached(origin, name)?.data ?? null);
  const [error, setError] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [allNotes, setAllNotes] = useState(false);
  // A server from before the phone's task screen (no GET for it yet): what the row says, and the rest in the planner.
  const [limited, setLimited] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const { note } = useSheet();
  const execute = useExecute(onSignedOut);
  const shown = { ...row, ...task };

  const refresh = useCallback(() => api.task(row.id).then((next) => {
    setTask(next);
    setError(null);
    setNow(Date.now());
    cache(origin, name, next);
  }, (e) => {
    if (e instanceof SignedOut) onSignedOut?.();
    else if (e.status === 404 || e.status === 405) setLimited(true);
    else setError(e.message);
  }), [api, origin, name, row.id, onSignedOut]);

  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => {
    if (!active) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => { onClose(); return true; });
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => {
      subscription.remove();
      clearInterval(timer);
    };
  }, [active, onClose]);

  async function pull() {
    setRefreshing(true);
    await refresh();
    setRefreshing(false);
  }

  /** Says what went wrong, or signs out. */
  function failed(e) {
    if (e instanceof SignedOut) onSignedOut?.();
    else {
      haptic.warning();
      note(e.message);
    }
  }

  async function toggle() {
    const done = !shown.done;
    if (done) haptic.success();
    setTask((t) => ({ ...(t ?? row), done }));
    try {
      const { again } = await api.done(row.id, done);
      onChanged?.();
      refresh();
      if (again) note(`Done. It comes back as ${again}.`);
    } catch (e) {
      setTask((t) => ({ ...(t ?? row), done: !done }));
      failed(e);
    }
  }

  async function tomorrow() {
    haptic.select();
    try {
      const moved = await api.tomorrow(row.id);
      onChanged?.();
      note(`Moved to ${shortDate(moved.tomorrow)}.`);
      refresh();
    } catch (e) {
      failed(e);
    }
  }

  async function toggleSub(sub) {
    const flip = (done) => setTask((t) => t && { ...t, subtasks: t.subtasks.map((s) => (s.id === sub.id ? { ...s, done } : s)) });
    if (!sub.done) haptic.success();
    animateLayout();
    flip(!sub.done);
    try {
      await api.subtask(row.id, sub.id, !sub.done);
    } catch (e) {
      flip(sub.done);
      failed(e);
    }
  }

  const forAgent = task?.forAgent;
  const doer = shown.doer ?? (forAgent ? forAgent.agent ?? "human" : "claude");
  const session = forAgent?.session;
  const agentAtIt = ["starting", "running"].includes(session?.status);

  /** Executes it on one of your computers: where, which agent and model in the Execute sheet (handoff.jsx). */
  async function send() {
    if (agentAtIt) {
      onOpenWeb(session.href, "Sessions");
      return;
    }
    const it = { ...shown, doer };
    const choice = await execute.choose(it);
    if (!choice) return;
    const went = await execute.start(it, choice);
    if (went) {
      onChanged?.();
      refresh();
    }
  }

  const today = new Date(now);
  const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  const overdue = !!shown.due && !shown.done && shown.due.slice(0, 10) < todayStr;
  const dueAt = shown.due && `${shortDate(shown.due)}${timeOf(shown.due) ? `, ${timeOf(shown.due)}` : ""}`;
  const plannedAt = shown.planned && `${shortDate(shown.planned)}${shown.plannedTime ? `, ${shown.plannedTime}` : ""}`;
  // One line under the title: what matters about it now.
  const status = shown.done ? "Done"
    : agentAtIt ? `${AGENT[session.agent] ?? "Its agent"} is at it`
      : overdue ? `Overdue, due ${dueAt}`
        : shown.planned === todayStr ? `Today${shown.plannedTime ? `, ${shown.plannedTime}` : ""}`
          : plannedAt ? `Planned ${plannedAt}` : dueAt ? `Due ${dueAt}` : "Not planned";
  const notes = task?.description ? blocks(task.description) : [];
  const subtasks = task?.subtasks ?? [];
  const life = task ? lifeOf(shown, now) : [];
  const estimate = shown.estimateMin > 0 ? (shown.estimateMin >= 60 ? `${Math.round(shown.estimateMin / 6) / 10} h` : `${shown.estimateMin} min`) : null;
  const facts = [
    shown.project && { key: "project", icon: ICON.box, label: "Project", value: shown.project, dot: shown.color },
    { key: "planned", icon: ICON.calendar, label: "Planned", value: plannedAt ?? "Not planned", tone: shown.planned === todayStr ? "accent" : null },
    { key: "due", icon: ICON.clock, label: "Due", value: dueAt ?? "No deadline", tone: overdue ? "danger" : null },
    PRIORITY[shown.priority] && { key: "priority", icon: ICON.up, label: "Priority", value: PRIORITY[shown.priority] },
    estimate && { key: "estimate", icon: ICON.timeline, label: "Estimate", value: estimate },
    shown.repeat && { key: "repeat", icon: ICON.repeat, label: "Repeats", value: REPEAT[shown.repeat] ?? "Repeats" },
    { key: "who", icon: ICON.user, label: "Who does it", value: AGENT[doer] ?? "You", dot: AGENT_COLOR[doer] },
    task?.labels?.length > 0 && { key: "labels", icon: ICON.pin, label: "Labels", value: task.labels.join(", ") },
  ].filter(Boolean);
  const stepsDone = subtasks.filter((s) => s.done).length;

  return (
    <View style={styles.screen}>
      <View style={styles.bar}>
        <RoundButton icon={ICON.back} label="Back" onPress={onClose} />
        <Text numberOfLines={1} style={styles.key}>{shown.key}</Text>
        <RoundButton icon={ICON.external} label="Open in the planner" onPress={() => onOpenWeb(shown.href, shown.key)} />
      </View>
      <ScrollView contentContainerStyle={styles.scroll}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={pull} tintColor={COLOR.mut} colors={[COLOR.accent]} progressBackgroundColor={COLOR.ctl} />}>
        {/* Where it belongs, its whole title (never cut), and what matters about it now. */}
        {shown.project ? <View style={styles.where}>
          <View style={[styles.dot, { backgroundColor: shown.color ?? COLOR.faint }]} />
          <Text numberOfLines={1} style={styles.whereText}>{shown.project}</Text>
        </View> : null}
        <Text accessibilityRole="header" style={[styles.title, shown.done && styles.doneText]}>{shown.title}</Text>
        <Text style={[styles.status, overdue && styles.danger, (agentAtIt || shown.planned === todayStr) && styles.accent]}>{status}</Text>

        {/* The same three buttons as Home's cards: dotted at rest, solid and filling as you press. */}
        <View style={styles.actions}>
          <DotButton rows={DOT_ICON.later} icon={ICON.later} caption="Tomorrow" fill={COLOR.mut} disabled={shown.done} onPress={tomorrow} />
          <DotButton rows={DOT_ICON.play} icon={ICON.play} caption={agentAtIt ? "At work" : "Execute"} primary disabled={shown.done} onPress={send} />
          <DotButton rows={DOT_ICON.check} icon={ICON.check} caption={shown.done ? "Reopen" : "Done"} fill={COLOR.strong} onPress={toggle} />
        </View>

        {limited && <Group>
          <Row last title="Its timeline, notes and steps" meta="In the planner until the next update" chevron onPress={() => onOpenWeb(shown.href, shown.key)} />
        </Group>}
        {error && !task && <Group>
          <Row last title={error} meta="Open it in the planner" chevron onPress={() => onOpenWeb(shown.href, shown.key)} />
        </Group>}

        {/* Its life on a line: solid up to now, dotted for what's ahead. */}
        {life.length > 1 && <Group label="Timeline">
          <LifeLine items={life} />
        </Group>}

        <Group label="Details">
          {facts.map((f, i) => <Fact key={f.key} last={i === facts.length - 1} {...f} />)}
        </Group>

        {subtasks.length > 0 && <Group label="Steps" count={`${stepsDone} of ${subtasks.length}`}>
          <View style={styles.trackLine}><Track done={stepsDone} total={subtasks.length} /></View>
          {subtasks.map((s, i) => (
            <Row key={s.id} last={i === subtasks.length - 1} muted={s.done} title={s.title} onPress={() => toggleSub(s)} label={s.title}
              start={<View style={[styles.circle, s.done && styles.circleDone]}>
                {s.done && <Icon d={ICON.check} size={12} width={3} color={COLOR.bg} />}
              </View>} />
          ))}
        </Group>}

        {notes.length > 0 && <Group label="Notes">
          <View style={styles.notes}>
            {(allNotes ? notes : notes.slice(0, NOTES_BLOCKS)).map((b, i) => (
              b.kind === "gap" ? <View key={i} style={styles.gap} />
                : b.kind === "head" ? <Text key={i} style={styles.noteHead}>{b.text}</Text>
                  : b.kind === "item" ? <View key={i} style={styles.item}><Text style={styles.bullet}>•</Text><Text style={styles.note}>{b.text}</Text></View>
                    : <Text key={i} style={styles.note}>{b.text}</Text>
            ))}
            {notes.length > NOTES_BLOCKS && <Pressable accessibilityRole="button" onPress={() => { animateLayout(); setAllNotes(!allNotes); }} hitSlop={8}>
              <Text style={styles.more}>{allNotes ? "Show less" : "Show all"}</Text>
            </Pressable>}
          </View>
        </Group>}

        {/* What its agent goes by: the checks that say it's done, and what it needs on the computer. */}
        {forAgent && (forAgent.doneWhen.length > 0 || forAgent.needs.length > 0) && <Group label="For the agent">
          {forAgent.doneWhen.map((d, i) => (
            <Fact key={`w${i}`} icon={i === 0 ? ICON.check : null} label={i === 0 ? "Done when" : ""} value={d}
              last={i === forAgent.doneWhen.length - 1 && !forAgent.needs.length} />
          ))}
          {forAgent.needs.length > 0 && <Fact icon={ICON.computer} label="Needs" value={forAgent.needs.join(", ")} last />}
        </Group>}
        {session && !agentAtIt && <Group>
          <Row last title="Its last session" meta={`${AGENT[session.agent] ?? "Agent"}, ${session.status}`} chevron
            start={<View style={[styles.dot, { backgroundColor: AGENT_COLOR[session.agent] ?? COLOR.fg }]} />}
            onPress={() => (onOpen ? onOpen("/sessions", "Sessions") : onOpenWeb(session.href, "Sessions"))} />
        </Group>}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLOR.bg },
  bar: { height: 60, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: EDGE },
  key: { flex: 1, textAlign: "center", color: COLOR.dim, fontSize: TYPE.meta, fontWeight: "500", fontVariant: ["tabular-nums"] },
  scroll: { paddingHorizontal: EDGE, paddingTop: 10, paddingBottom: 48 },
  where: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 10 },
  whereText: { color: COLOR.mut2, fontSize: 14, flexShrink: 1 },
  title: { ...TITLE, fontSize: 28, lineHeight: 34, letterSpacing: -0.6 },
  status: { color: COLOR.dim, fontSize: 14.5, marginTop: 8 },
  danger: { color: COLOR.danger },
  accent: { color: COLOR.accent },
  doneText: { color: COLOR.dim, textDecorationLine: "line-through" },
  actions: { flexDirection: "row", justifyContent: "center", alignItems: "flex-start", gap: 40, marginTop: 30, marginBottom: 34 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  trackLine: { paddingHorizontal: INSET, paddingTop: 16, paddingBottom: 4 },
  circle: { width: 20, height: 20, borderRadius: 10, borderWidth: 1.5, borderColor: COLOR.faint, alignItems: "center", justifyContent: "center" },
  circleDone: { backgroundColor: COLOR.mut2, borderColor: COLOR.mut2 },
  notes: { paddingHorizontal: INSET, paddingVertical: 18, gap: 6 },
  note: { color: COLOR.fg2, fontSize: TYPE.body, lineHeight: 23, flex: 1 },
  noteHead: { color: COLOR.strong, fontSize: TYPE.body, fontWeight: "600", marginTop: 6 },
  item: { flexDirection: "row", gap: 8 },
  bullet: { color: COLOR.dim, fontSize: TYPE.body, lineHeight: 23 },
  gap: { height: 4 },
  more: { color: COLOR.fg, fontSize: 14.5, fontWeight: "500", marginTop: 8 },
});
