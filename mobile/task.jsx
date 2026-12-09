import { useCallback, useEffect, useState } from "react";
import { Animated, BackHandler, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { SignedOut, cache, cached } from "./api";
import { AGENT, COLOR, EDGE, FadeIn, ICON, INSET, Icon, LABEL, SURFACE, Skeleton, TYPE, animateLayout, haptic, usePop } from "./theme";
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
    // A server from before the phone's task screen (no GET here yet): the planner's own page shows it instead.
    else if ((e.status === 404 || e.status === 405) && !cached(origin, name)) {
      onClose();
      onOpenWeb(row.href, row.key);
    } else setError(e.message);
  }), [api, origin, name, row.id, row.href, row.key, onSignedOut, onClose, onOpenWeb]);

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
      <View style={styles.bar}>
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

        {/* When and where it is, one line each on a raised surface. */}
        {facts.length > 0 && <View style={styles.facts}>
          {facts.map((f, i) => (
            <View key={f.key} style={[styles.fact, i < facts.length - 1 && styles.divider]}>
              <View style={styles.factMark}>
                {f.color && <View style={[styles.dot, { backgroundColor: f.color }]} />}
                {f.icon && <Icon d={f.icon} size={16} color={f.danger ? COLOR.danger : COLOR.mut2} />}
              </View>
              <Text numberOfLines={1} style={[styles.factText, f.danger && styles.danger]}>{f.text}</Text>
            </View>
          ))}
        </View>}

        {/* What you do with it, in one tap: its agent takes it on your computer, or it's done. */}
        <View style={styles.actions}>
          {!shown.done && !agentAtIt && <Pressable accessibilityRole="button" onPress={send} disabled={sending}
            android_ripple={{ color: COLOR.accent }} style={({ pressed }) => [styles.action, styles.send, pressed && styles.pressed]}>
            <Icon d={ICON.play} size={15} color={COLOR.accentFg} width={2.2} />
            <Text numberOfLines={1} style={styles.sendText}>{sending ? "Sending…" : "Execute"}</Text>
          </Pressable>}
          <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: !!shown.done }} accessibilityLabel={shown.done ? "Done. Open it again" : "Done"}
            onPress={toggle} android_ripple={{ color: COLOR.ctl }} style={({ pressed }) => [styles.action, styles.doneButton, pressed && styles.pressed]}>
            <Animated.View style={{ transform: [{ scale }] }}><Icon d={ICON.check} size={16} color={COLOR.fg} width={2.2} /></Animated.View>
            <Text style={styles.doneButtonText}>{shown.done ? "Done" : "Mark done"}</Text>
          </Pressable>
        </View>

        {!task && !error && <View style={[styles.box, styles.loading]}>
          <Skeleton width="92%" /><Skeleton width="70%" /><Skeleton width="80%" />
        </View>}
        {error && !task && <View style={[styles.box, styles.errorBox]}>
          <Text style={styles.error}>{error}</Text>
          <Pressable accessibilityRole="button" onPress={() => onOpenWeb(shown.href, shown.key)} hitSlop={8}>
            <Text style={styles.errorLink}>Open it in the planner</Text>
          </Pressable>
        </View>}

        {notes.length > 0 && <FadeIn style={[styles.box, styles.notes]}>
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
          <Text style={LABEL}>Steps · {subtasks.filter((s) => s.done).length} of {subtasks.length}</Text>
          <View style={styles.group}>
            {subtasks.map((s, i) => (
              <Pressable key={s.id} accessibilityRole="checkbox" accessibilityState={{ checked: s.done }} onPress={() => toggleSub(s)}
                android_ripple={{ color: COLOR.sel }} style={[styles.sub, i < subtasks.length - 1 && styles.divider]}>
                <View style={[styles.subCircle, s.done && styles.circleDone]}>
                  {s.done && <Icon d={ICON.check} size={12} width={3} color={COLOR.bg} />}
                </View>
                <Text style={[styles.subText, s.done && styles.doneText]}>{s.title}</Text>
              </Pressable>
            ))}
          </View>
        </FadeIn>}

        {/* Folded on its own surface: open, the list hangs under its heading inside the same surface. */}
        {forAgent && (forAgent.agent || forAgent.doneWhen.length > 0 || forAgent.session) && <FadeIn style={[styles.block, styles.agent]}>
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: agentOpen }} onPress={() => { animateLayout(); setAgentOpen(!agentOpen); }}
            android_ripple={{ color: COLOR.sel }} style={styles.agentHead}>
            <Icon d={ICON.spark} size={18} color={COLOR.mut2} />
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
  // The back button's chevron lines up with the page's edge, the planner's button mirrors it on the right.
  bar: { height: 52, flexDirection: "row", alignItems: "center", paddingHorizontal: EDGE - 18 },
  key: { flex: 1, textAlign: "center", color: COLOR.dim, fontSize: TYPE.meta, fontWeight: "500", fontVariant: ["tabular-nums"] },
  scroll: { paddingHorizontal: EDGE, paddingTop: 4, paddingBottom: 48 },
  circleDone: { backgroundColor: COLOR.mut2, borderColor: COLOR.mut2 },
  title: { color: COLOR.strong, fontSize: 29, lineHeight: 35, fontWeight: "300", letterSpacing: -0.6 },
  doneText: { color: COLOR.dim, textDecorationLine: "line-through" },
  box: { ...SURFACE, paddingHorizontal: INSET, paddingVertical: 18 },
  group: { ...SURFACE, paddingHorizontal: INSET, overflow: "hidden" },
  facts: { ...SURFACE, paddingHorizontal: INSET, marginTop: 24 },
  fact: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 50, paddingVertical: 13 },
  factMark: { width: 18, alignItems: "center", justifyContent: "center" },
  factText: { color: COLOR.fg2, fontSize: 15, flex: 1 },
  danger: { color: COLOR.danger },
  dot: { width: 8, height: 8, borderRadius: 4 },
  loading: { gap: 10, marginTop: 28 },
  actions: { flexDirection: "row", gap: 10, marginTop: 16 },
  action: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, height: 50, paddingHorizontal: INSET, borderRadius: 25, overflow: "hidden" },
  // The page's one primary button, navy as Home's Execute.
  send: { flex: 1, backgroundColor: COLOR.accentStrong, borderWidth: 1, borderColor: "rgba(255,255,255,0.08)" },
  sendText: { color: COLOR.accentFg, fontSize: 15, fontWeight: "600", flexShrink: 1 },
  doneButton: { backgroundColor: SURFACE.backgroundColor, borderWidth: SURFACE.borderWidth, borderColor: SURFACE.borderColor },
  doneButtonText: { color: COLOR.fg, fontSize: 15, fontWeight: "600" },
  pressed: { opacity: 0.85, transform: [{ scale: 0.97 }] },
  errorBox: { marginTop: 28, gap: 10 },
  error: { color: COLOR.mut2, fontSize: 14, lineHeight: 20 },
  errorLink: { color: COLOR.fg, fontSize: 14.5, fontWeight: "500" },
  notes: { marginTop: 28, gap: 6 },
  note: { color: COLOR.fg2, fontSize: TYPE.body, lineHeight: 23, flex: 1 },
  noteHead: { color: COLOR.strong, fontSize: TYPE.body, fontWeight: "600", marginTop: 6 },
  item: { flexDirection: "row", gap: 8 },
  bullet: { color: COLOR.dim, fontSize: TYPE.body, lineHeight: 23 },
  gap: { height: 4 },
  more: { color: COLOR.fg, fontSize: 14.5, fontWeight: "500", marginTop: 8 },
  block: { marginTop: 28 },
  sub: { flexDirection: "row", alignItems: "flex-start", gap: 14, minHeight: 54, paddingVertical: 15 },
  divider: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: COLOR.line2 },
  subCircle: { width: 20, height: 20, borderRadius: 10, borderWidth: 1.5, borderColor: COLOR.faint, marginTop: 1, alignItems: "center", justifyContent: "center" },
  subText: { flex: 1, color: COLOR.fg, fontSize: TYPE.row, lineHeight: 22 },
  agent: { ...SURFACE, overflow: "hidden" },
  agentHead: { flexDirection: "row", alignItems: "center", gap: 14, minHeight: 64, paddingVertical: 14, paddingHorizontal: INSET },
  agentTitle: { color: COLOR.fg, fontSize: TYPE.row },
  agentLine: { color: COLOR.dim, fontSize: TYPE.meta, marginTop: 2 },
  agentBody: { paddingHorizontal: INSET, paddingTop: 14, paddingBottom: 18, gap: 6, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: COLOR.line2 },
  small: { color: COLOR.dim, fontSize: TYPE.meta, marginTop: 4 },
  agentText: { color: COLOR.mut, fontSize: 14, lineHeight: 20, flex: 1 },
});
