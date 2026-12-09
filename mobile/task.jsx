import { useCallback, useEffect, useState } from "react";
import { BackHandler, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { SignedOut, cache, cached } from "./api";
import { AGENT, AGENT_COLOR, COLOR, EDGE, ICON, INSET, Icon, TITLE, TYPE, animateLayout, haptic } from "./theme";
import { Button, Group, RoundButton, Row } from "./ui";
import { shortDate, timeOf } from "./tasks";
import { useSheet } from "./sheet";
import { useExecute } from "./handoff";

const NOTES_BLOCKS = 6;
const PRIORITY = { 1: "Urgent", 2: "High", 3: "Medium", 4: "Low" };
const REPEAT = { day: "Every day", weekday: "Every weekday", week: "Every week", month: "Every month" };
const SESSION = { starting: "starting", running: "running", finished: "finished, waiting for you", done: "done", closed: "closed", failed: "failed" };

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

/**
 * A task as the phone's own screen (src/server/mobile.ts mobileTaskDetail): its title (on one line, sliding sideways
 * when long), Execute and Mark done, its agent while one is at it, when and where it is, your notes and sub-tasks. What's there for its agent (the done-when list, what it
 * needs, its last session) waits folded at the foot. Everything else opens in the planner.
 */
export function TaskScreen({ task: row, origin, api, onClose, onOpenWeb, onSignedOut, onChanged, active = true }) {
  const name = `task-${row.id}`;
  const [task, setTask] = useState(() => cached(origin, name)?.data ?? null);
  const [error, setError] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [allNotes, setAllNotes] = useState(false);
  const [agentOpen, setAgentOpen] = useState(false);
  // A server from before the phone's task screen (no GET for it yet): what the row says, and the rest in the planner.
  const [limited, setLimited] = useState(false);
  const [sending, setSending] = useState(false);
  const { note } = useSheet();
  const execute = useExecute(onSignedOut);
  const shown = { ...row, ...task };

  const refresh = useCallback(() => api.task(row.id).then((next) => {
    setTask(next);
    setError(null);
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
    return () => subscription.remove();
  }, [active, onClose]);

  async function pull() {
    setRefreshing(true);
    await refresh();
    setRefreshing(false);
  }

  async function toggle() {
    const done = !shown.done;
    if (done) haptic.success();
    setTask((t) => ({ ...(t ?? row), done }));
    try {
      const { again } = await api.done(row.id, done);
      onChanged?.();
      if (again) note(`Done. It comes back as ${again}.`);
    } catch (e) {
      setTask((t) => ({ ...(t ?? row), done: !done }));
      if (e instanceof SignedOut) onSignedOut?.();
      else {
        haptic.warning();
        note(e.message);
      }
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
      if (e instanceof SignedOut) onSignedOut?.();
      else {
        haptic.warning();
        note(e.message);
      }
    }
  }

  const due = shown.due && `Due ${shortDate(shown.due)}${timeOf(shown.due) ? ` ${timeOf(shown.due)}` : ""}`;
  const planned = shown.planned && `${shortDate(shown.planned)}${shown.plannedTime ? ` ${shown.plannedTime}` : ""}`;
  const overdue = shown.due && !shown.done && shown.due.slice(0, 10) < new Date().toISOString().slice(0, 10);
  const facts = [
    shown.project && { key: "project", text: shown.project, color: shown.color },
    planned && { key: "planned", icon: ICON.calendar, text: planned },
    due && { key: "due", icon: ICON.clock, text: due, danger: overdue },
    PRIORITY[shown.priority] && { key: "priority", text: PRIORITY[shown.priority] },
    shown.repeat && { key: "repeat", icon: ICON.repeat, text: REPEAT[shown.repeat] ?? "Repeats" },
    shown.estimateMin > 0 && { key: "estimate", text: shown.estimateMin >= 60 ? `${Math.round(shown.estimateMin / 6) / 10} h` : `${shown.estimateMin} min` },
  ].filter(Boolean);
  const notes = task?.description ? blocks(task.description) : [];
  const subtasks = task?.subtasks ?? [];
  const forAgent = task?.forAgent;
  const agentLine = forAgent && [
    forAgent.agent ? AGENT[forAgent.agent] : "You do it",
    forAgent.doneWhen.length ? `${forAgent.doneWhen.length} to check when done` : null,
    forAgent.session ? `last session ${SESSION[forAgent.session.status] ?? forAgent.session.status}` : null,
  ].filter(Boolean).join(" · ");
  const doer = shown.doer ?? (forAgent ? forAgent.agent ?? "human" : "claude");
  const agentAtIt = ["starting", "running"].includes(forAgent?.session?.status);

  /** Executes it on one of your computers: where, which agent and model in the Execute sheet (handoff.jsx). */
  async function send() {
    const it = { ...shown, doer };
    const choice = await execute.choose(it);
    if (!choice) return;
    setSending(true);
    const went = await execute.start(it, choice);
    setSending(false);
    if (went) {
      onChanged?.();
      refresh();
    }
  }

  const session = forAgent?.session;
  const at = (stamp) => stamp?.slice(11, 16);

  return (
    <View style={styles.screen}>
      <View style={styles.bar}>
        <RoundButton icon={ICON.back} label="Back" onPress={onClose} />
        <Text numberOfLines={1} style={styles.key}>{shown.key}</Text>
        <RoundButton icon={ICON.external} label="Open in the planner" onPress={() => onOpenWeb(shown.href, shown.key)} />
      </View>
      <ScrollView contentContainerStyle={styles.scroll}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={pull} tintColor={COLOR.mut} colors={[COLOR.accent]} progressBackgroundColor={COLOR.ctl} />}>
        {/* The title on one line: a long one slides sideways under your finger instead of wrapping. */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.titleLine} contentContainerStyle={styles.titleInside}>
          <Text accessibilityRole="header" numberOfLines={1} style={[TITLE, shown.done && styles.doneText]}>{shown.title}</Text>
        </ScrollView>

        {/* What you do with it, in one tap: its agent takes it on your computer, or it's done. */}
        <View style={styles.actions}>
          {!shown.done && !agentAtIt && <Button kind="primary" icon={ICON.play} label={sending ? "Sending…" : "Execute"} busy={sending}
            onPress={send} style={styles.flex} />}
          <Button icon={ICON.check} label={shown.done ? "Done" : "Mark done"} onPress={toggle} style={agentAtIt || shown.done ? styles.flex : null} />
        </View>

        {/* Its agent at work: what it does now, since when, and its session. */}
        {agentAtIt && <Group label="At work" style={styles.first}>
          <Row last start={<View style={[styles.dot, { backgroundColor: AGENT_COLOR[session.agent] ?? COLOR.fg }]} />}
            title={`${AGENT[session.agent] ?? "Its agent"} ${session.status === "starting" ? "is starting" : "is at it"}`}
            meta={session.startedAt ? `Since ${at(session.startedAt)}` : null} chevron
            onPress={() => onOpenWeb(session.href, "Sessions")} />
        </Group>}

        {facts.length > 0 && <Group style={agentAtIt ? null : styles.first}>
          {facts.map((f, i) => (
            <Row key={f.key} last={i === facts.length - 1} danger={f.danger} title={f.text}
              start={f.color ? <View style={[styles.dot, { backgroundColor: f.color }]} />
                : f.icon ? <Icon d={f.icon} size={16} color={f.danger ? COLOR.danger : COLOR.mut2} /> : <View />} />
          ))}
        </Group>}

        {limited && <Group>
          <Row last title="Notes and steps" meta="In the planner until the next update" chevron onPress={() => onOpenWeb(shown.href, shown.key)} />
        </Group>}
        {error && !task && <Group>
          <Row last title={error} meta="Open it in the planner" chevron onPress={() => onOpenWeb(shown.href, shown.key)} />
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

        {subtasks.length > 0 && <Group label="Steps" count={`${subtasks.filter((s) => s.done).length} of ${subtasks.length}`}>
          {subtasks.map((s, i) => (
            <Row key={s.id} last={i === subtasks.length - 1} muted={s.done} title={s.title} onPress={() => toggleSub(s)} label={s.title}
              start={<View style={[styles.circle, s.done && styles.circleDone]}>
                {s.done && <Icon d={ICON.check} size={12} width={3} color={COLOR.bg} />}
              </View>} />
          ))}
        </Group>}

        {/* Folded: open, its list hangs under its heading inside the same surface. */}
        {forAgent && (forAgent.agent || forAgent.doneWhen.length > 0 || forAgent.session) && <Group>
          <Row last={!agentOpen} title="For the agent" meta={agentLine} onPress={() => { animateLayout(); setAgentOpen(!agentOpen); }}
            start={<Icon d={ICON.spark} size={18} color={COLOR.mut2} />}
            end={<View style={{ transform: [{ rotate: agentOpen ? "180deg" : "0deg" }] }}><Icon d={ICON.down} size={18} color={COLOR.dim} /></View>} />
          {agentOpen && <View style={styles.agentBody}>
            {forAgent.doneWhen.length > 0 && <>
              <Text style={styles.small}>Done when</Text>
              {forAgent.doneWhen.map((d, i) => <View key={i} style={styles.item}><Text style={styles.bullet}>•</Text><Text style={styles.agentText}>{d}</Text></View>)}
            </>}
            {forAgent.needs.length > 0 && <Text style={styles.small}>Needs {forAgent.needs.join(", ")}</Text>}
            {forAgent.session && <Pressable accessibilityRole="link" onPress={() => onOpenWeb(forAgent.session.href, "Sessions")} hitSlop={6}>
              <Text style={styles.more}>Open its last session</Text>
            </Pressable>}
          </View>}
        </Group>}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLOR.bg },
  bar: { height: 60, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: EDGE },
  key: { flex: 1, textAlign: "center", color: COLOR.dim, fontSize: TYPE.meta, fontWeight: "500", fontVariant: ["tabular-nums"] },
  scroll: { paddingHorizontal: EDGE, paddingTop: 6, paddingBottom: 48 },
  // Out to the screen's edges so the title slides under them, its start still on the page's edge.
  titleLine: { marginHorizontal: -EDGE },
  titleInside: { paddingHorizontal: EDGE },
  doneText: { color: COLOR.dim, textDecorationLine: "line-through" },
  actions: { flexDirection: "row", gap: 10, marginTop: 20, marginBottom: 28 },
  flex: { flex: 1 },
  first: {},
  dot: { width: 8, height: 8, borderRadius: 4 },
  circle: { width: 20, height: 20, borderRadius: 10, borderWidth: 1.5, borderColor: COLOR.faint, alignItems: "center", justifyContent: "center" },
  circleDone: { backgroundColor: COLOR.mut2, borderColor: COLOR.mut2 },
  notes: { paddingHorizontal: INSET, paddingVertical: 18, gap: 6 },
  note: { color: COLOR.fg2, fontSize: TYPE.body, lineHeight: 23, flex: 1 },
  noteHead: { color: COLOR.strong, fontSize: TYPE.body, fontWeight: "600", marginTop: 6 },
  item: { flexDirection: "row", gap: 8 },
  bullet: { color: COLOR.dim, fontSize: TYPE.body, lineHeight: 23 },
  gap: { height: 4 },
  more: { color: COLOR.fg, fontSize: 14.5, fontWeight: "500", marginTop: 8 },
  agentBody: { paddingHorizontal: INSET, paddingTop: 14, paddingBottom: 18, gap: 6, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: COLOR.line2 },
  small: { color: COLOR.dim, fontSize: TYPE.meta, marginTop: 4 },
  agentText: { color: COLOR.mut, fontSize: 14, lineHeight: 20, flex: 1 },
});
