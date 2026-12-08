import { useCallback, useEffect, useState } from "react";
import { Animated, BackHandler, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { SignedOut, cache, cached } from "./api";
import { AGENT, COLOR, FadeIn, ICON, Icon, Skeleton, TYPE, animateLayout, haptic, usePop } from "./theme";
import { shortDate, timeOf } from "./tasks";
import { useSheet } from "./sheet";
import { useExecute } from "./handoff";
import { styles as web } from "./web";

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
 * A task as the phone's own screen (src/server/mobile.ts mobileTaskDetail): its title with the circle to check it
 * off, when and where it is, your notes and sub-tasks. What's there for its agent (the done-when list, what it
 * needs, its last session) waits folded at the foot. Everything else opens in the planner.
 */
export function TaskScreen({ task: row, origin, api, onClose, onOpenWeb, onSignedOut, onChanged, active = true }) {
  const name = `task-${row.id}`;
  const [task, setTask] = useState(() => cached(origin, name)?.data ?? null);
  const [error, setError] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [allNotes, setAllNotes] = useState(false);
  const [agentOpen, setAgentOpen] = useState(false);
  const [scale, pop] = usePop();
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
    pop();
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

  return (
    <View style={styles.screen}>
      <View style={web.header}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={onClose} hitSlop={8}
          android_ripple={{ color: COLOR.ctl, borderless: true, radius: 22 }} style={web.headerButton}>
          <Icon d={ICON.back} color={COLOR.fg} size={24} />
        </Pressable>
        <Text numberOfLines={1} style={styles.key}>{shown.key}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Open in the planner" onPress={() => onOpenWeb(shown.href, shown.key)} hitSlop={8}
          android_ripple={{ color: COLOR.ctl, borderless: true, radius: 22 }} style={web.headerButton}>
          <Icon d={ICON.external} color={COLOR.mut} size={20} />
        </Pressable>
      </View>
      <ScrollView contentContainerStyle={styles.scroll}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={pull} tintColor={COLOR.mut} colors={[COLOR.accent]} progressBackgroundColor={COLOR.ctl} />}>
        <Text accessibilityRole="header" style={[styles.title, shown.done && styles.doneText]}>{shown.title}</Text>

        {facts.length > 0 && <View style={styles.facts}>
          {facts.map((f) => (
            <View key={f.key} style={styles.fact}>
              {f.color && <View style={[styles.dot, { backgroundColor: f.color }]} />}
              {f.icon && <Icon d={f.icon} size={14} color={f.danger ? COLOR.danger : COLOR.mut2} />}
              <Text style={[styles.factText, f.danger && styles.danger]}>{f.text}</Text>
            </View>
          ))}
        </View>}

        {/* What you do with it, in one tap: its agent takes it on your computer, or it's done. */}
        <View style={styles.actions}>
          {!shown.done && !agentAtIt && <Pressable accessibilityRole="button" onPress={send} disabled={sending}
            android_ripple={{ color: COLOR.mut }} style={({ pressed }) => [styles.action, styles.send, pressed && styles.pressed]}>
            <Icon d={ICON.play} size={15} color={COLOR.bg} width={2.4} />
            <Text numberOfLines={1} style={styles.sendText}>{sending ? "Sending…" : "Execute"}</Text>
          </Pressable>}
          <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: !!shown.done }} accessibilityLabel={shown.done ? "Done. Open it again" : "Done"}
            onPress={toggle} android_ripple={{ color: COLOR.faint }} style={({ pressed }) => [styles.action, styles.doneButton, pressed && styles.pressed]}>
            <Animated.View style={{ transform: [{ scale }] }}><Icon d={ICON.check} size={16} color={COLOR.fg} width={2.4} /></Animated.View>
            <Text style={styles.doneButtonText}>{shown.done ? "Done" : "Mark done"}</Text>
          </Pressable>
        </View>

        {!task && !error && <View style={styles.loading}>
          <Skeleton width="92%" /><Skeleton width="70%" /><Skeleton width="80%" />
        </View>}
        {error && !task && <View style={styles.errorBox}>
          <Text style={styles.error}>{error}</Text>
          <Pressable accessibilityRole="button" onPress={() => onOpenWeb(shown.href, shown.key)} hitSlop={8}>
            <Text style={styles.errorLink}>Open it in the planner</Text>
          </Pressable>
        </View>}

        {notes.length > 0 && <FadeIn style={styles.notes}>
          {(allNotes ? notes : notes.slice(0, NOTES_BLOCKS)).map((b, i) => (
            b.kind === "gap" ? <View key={i} style={styles.gap} />
              : b.kind === "head" ? <Text key={i} style={styles.noteHead}>{b.text}</Text>
                : b.kind === "item" ? <View key={i} style={styles.item}><Text style={styles.bullet}>•</Text><Text style={styles.note}>{b.text}</Text></View>
                  : <Text key={i} style={styles.note}>{b.text}</Text>
          ))}
          {notes.length > NOTES_BLOCKS && <Pressable accessibilityRole="button" onPress={() => { animateLayout(); setAllNotes(!allNotes); }} hitSlop={8}>
            <Text style={styles.more}>{allNotes ? "Show less" : "Show all"}</Text>
          </Pressable>}
        </FadeIn>}

        {subtasks.length > 0 && <FadeIn style={styles.block}>
          <Text style={styles.label}>Steps · {subtasks.filter((s) => s.done).length} of {subtasks.length}</Text>
          {subtasks.map((s, i) => (
            <Pressable key={s.id} accessibilityRole="checkbox" accessibilityState={{ checked: s.done }} onPress={() => toggleSub(s)}
              android_ripple={{ color: COLOR.sel }} style={[styles.sub, i < subtasks.length - 1 && styles.divider]}>
              <View style={[styles.subCircle, s.done && styles.circleDone]}>
                {s.done && <Icon d={ICON.check} size={11} width={3} color={COLOR.bg} />}
              </View>
              <Text style={[styles.subText, s.done && styles.doneText]}>{s.title}</Text>
            </Pressable>
          ))}
        </FadeIn>}

        {forAgent && (forAgent.agent || forAgent.doneWhen.length > 0 || forAgent.session) && <FadeIn style={styles.block}>
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: agentOpen }} onPress={() => { animateLayout(); setAgentOpen(!agentOpen); }}
            android_ripple={{ color: COLOR.sel }} style={styles.agentHead}>
            <Icon d={ICON.spark} size={16} color={COLOR.mut2} />
            <View style={{ flex: 1 }}>
              <Text style={styles.agentTitle}>For the agent</Text>
              <Text numberOfLines={1} style={styles.agentLine}>{agentLine}</Text>
            </View>
            <View style={{ transform: [{ rotate: agentOpen ? "180deg" : "0deg" }] }}><Icon d={ICON.down} size={18} color={COLOR.dim} /></View>
          </Pressable>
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
        </FadeIn>}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLOR.bg },
  key: { flex: 1, textAlign: "center", color: COLOR.mut2, fontSize: 14, fontWeight: "500", fontVariant: ["tabular-nums"] },
  scroll: { paddingHorizontal: 20, paddingTop: 18, paddingBottom: 48 },
  circleDone: { backgroundColor: COLOR.mut2, borderColor: COLOR.mut2 },
  title: { color: COLOR.strong, fontSize: 26, lineHeight: 32, fontWeight: "700", letterSpacing: -0.5 },
  doneText: { color: COLOR.dim, textDecorationLine: "line-through" },
  facts: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 16 },
  fact: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10, height: 30, borderRadius: 15, backgroundColor: COLOR.raised, borderWidth: StyleSheet.hairlineWidth, borderColor: COLOR.line2 },
  factText: { color: COLOR.mut, fontSize: 13.5 },
  danger: { color: COLOR.danger },
  dot: { width: 8, height: 8, borderRadius: 4 },
  loading: { gap: 10, marginTop: 28 },
  actions: { flexDirection: "row", gap: 10, marginTop: 20 },
  action: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, height: 44, paddingHorizontal: 18, borderRadius: 22, overflow: "hidden" },
  send: { flex: 1, backgroundColor: COLOR.strong },
  sendText: { color: COLOR.bg, fontSize: 15, fontWeight: "600", flexShrink: 1 },
  doneButton: { backgroundColor: COLOR.ctl },
  doneButtonText: { color: COLOR.fg, fontSize: 15, fontWeight: "600" },
  pressed: { opacity: 0.85, transform: [{ scale: 0.97 }] },
  errorBox: { marginTop: 24, gap: 10 },
  error: { color: COLOR.mut2, fontSize: 14 },
  errorLink: { color: COLOR.fg, fontSize: 14.5, fontWeight: "500" },
  notes: { marginTop: 26, gap: 6 },
  note: { color: COLOR.fg2, fontSize: TYPE.body, lineHeight: 23, flex: 1 },
  noteHead: { color: COLOR.strong, fontSize: TYPE.body, fontWeight: "600", marginTop: 6 },
  item: { flexDirection: "row", gap: 8 },
  bullet: { color: COLOR.dim, fontSize: TYPE.body, lineHeight: 23 },
  gap: { height: 4 },
  more: { color: COLOR.accent, fontSize: 14.5, marginTop: 6 },
  block: { marginTop: 30 },
  label: { color: COLOR.mut2, fontSize: TYPE.section, fontWeight: "600", marginBottom: 4 },
  sub: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingVertical: 10 },
  divider: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: COLOR.line2 },
  subCircle: { width: 18, height: 18, borderRadius: 9, borderWidth: 1.5, borderColor: COLOR.faint, marginTop: 2, alignItems: "center", justifyContent: "center" },
  subText: { flex: 1, color: COLOR.fg, fontSize: 15, lineHeight: 21 },
  agentHead: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12, paddingHorizontal: 14, borderRadius: 14, backgroundColor: COLOR.raised, borderWidth: StyleSheet.hairlineWidth, borderColor: COLOR.line2, overflow: "hidden" },
  agentTitle: { color: COLOR.fg2, fontSize: 14.5, fontWeight: "500" },
  agentLine: { color: COLOR.dim, fontSize: 12.5, marginTop: 2 },
  agentBody: { paddingHorizontal: 14, paddingTop: 12, gap: 6 },
  small: { color: COLOR.dim, fontSize: 12.5, marginTop: 4 },
  agentText: { color: COLOR.mut, fontSize: 14, lineHeight: 20, flex: 1 },
});
