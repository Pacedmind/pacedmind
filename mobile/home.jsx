import { useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { AGENT, COLOR, ICON, Icon } from "./theme";
import { useSheet } from "./sheet";

const OUTCOME = { done: "Finished", partial: "Partly done", blocked: "Blocked" };

function greeting(now) {
  const hour = now.getHours();
  return hour < 5 ? "Good night" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
}

/** "HH:mm" from a local "YYYY-MM-DDTHH:mm", or null for a whole day. */
const timeOf = (value) => (value && value.length > 10 ? value.slice(11, 16) : null);

function shortDate(value) {
  const [y, m, d] = value.slice(0, 10).split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

const clock = (ms) => new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/**
 * Home: today at a glance, like a chat app's first screen. What's overdue, due and planned for today with a circle to
 * check each off, today's calendar, the agents' sessions waiting for you, and one box at the bottom to add a task
 * (the planner's quick add: "call Anna fri 10:00 #work !high"). Opens on the last copy the phone saw.
 */
export function Home({ home, error, at, api, onRefresh, onChange, onOpen, scroll }) {
  const [refreshing, setRefreshing] = useState(false);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  // Why the last add failed, over the box, until you type again.
  const [problem, setProblem] = useState(null);
  const { note } = useSheet();
  const now = new Date();

  async function pull() {
    setRefreshing(true);
    await onRefresh();
    setRefreshing(false);
  }

  async function toggle(task) {
    const mark = (done) => onChange((h) => h && {
      ...h, sections: h.sections.map((s) => ({ ...s, tasks: s.tasks.map((t) => (t.id === task.id ? { ...t, done } : t)) })),
    });
    mark(!task.done);
    try {
      const { again } = await api.done(task.id, !task.done);
      // A repeating task came back on its next date.
      if (again) onRefresh();
    } catch (e) {
      mark(task.done);
      note(`Couldn't change the task. ${e.message}`);
    }
  }

  async function add() {
    const value = text.trim();
    if (!value || sending) return;
    setSending(true);
    setProblem(null);
    try {
      await api.add(value);
      setText("");
      await onRefresh();
    } catch (e) {
      setProblem(`Couldn't add it. ${e.message}`);
    } finally {
      setSending(false);
    }
  }

  const open = home?.sections.flatMap((s) => s.tasks).filter((t) => !t.done).length ?? 0;
  const overdue = home?.sections.find((s) => s.id === "overdue")?.tasks.filter((t) => !t.done).length ?? 0;
  const summary = !home ? null
    : open ? `${open} ${open === 1 ? "task" : "tasks"} today${overdue ? ` · ${overdue} overdue` : ""}` : "Nothing left for today";

  return (
    <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView ref={scroll} contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={pull} tintColor={COLOR.mut} colors={[COLOR.accent]} progressBackgroundColor={COLOR.ctl} />}>
        <Text style={styles.date}>{now.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}</Text>
        <Text accessibilityRole="header" style={styles.greeting}>{greeting(now)}</Text>
        {summary && <Text style={styles.summary}>{summary}</Text>}
        {error && home && <Text style={styles.stale} accessibilityLiveRegion="polite">
          {error}{at ? ` Showing ${clock(at)}.` : ""}
        </Text>}

        {!home && (error
          ? <View style={styles.empty}>
            <Text style={styles.emptyTitle}>{error}</Text>
            <Pressable accessibilityRole="button" onPress={pull} style={styles.retry}><Text style={styles.retryText}>Try again</Text></Pressable>
          </View>
          : <View style={styles.empty}><ActivityIndicator color={COLOR.mut} /></View>)}

        {home?.waiting.length > 0 && <Section title="Waiting for you">
          {home.waiting.map((w) => (
            <Pressable key={w.id} accessibilityRole="button" onPress={() => w.href && onOpen(w.href, w.key ?? "Session")}
              android_ripple={{ color: COLOR.ctl }} style={styles.card}>
              <View style={styles.cardTop}>
                <Text style={styles.cardAgent}>{AGENT[w.agent] ?? "Agent"}</Text>
                <Text style={styles.cardStatus}>
                  {OUTCOME[w.outcome] ?? "Finished"}{w.questions ? ` · ${w.questions} ${w.questions === 1 ? "question" : "questions"}` : ""}
                </Text>
              </View>
              <Text numberOfLines={2} style={styles.cardTitle}>{w.title ?? "A session"}</Text>
            </Pressable>
          ))}
        </Section>}

        {home?.events.length > 0 && <Section title="Calendar">
          {home.events.map((e) => (
            <View key={e.id} style={styles.event}>
              <Text style={styles.eventTime}>{timeOf(e.start) ? `${timeOf(e.start)}${timeOf(e.end) ? `–${timeOf(e.end)}` : ""}` : "All day"}</Text>
              <Text numberOfLines={1} style={[styles.eventTitle, e.done && styles.doneText]}>{e.title}</Text>
            </View>
          ))}
        </Section>}

        {home?.sections.map((s) => (
          <Section key={s.id} title={s.title} danger={s.id === "overdue"}>
            {s.tasks.map((t) => <TaskRow key={t.id} task={t} overdue={s.id === "overdue"} onToggle={() => toggle(t)} onOpen={() => onOpen(t.href, t.key)} />)}
          </Section>
        ))}

        {home && !home.sections.length && <View style={styles.empty}>
          <Text style={styles.emptyTitle}>Nothing planned for today</Text>
          <Text style={styles.emptyText}>Add a task below, or plan the week in Upcoming.</Text>
        </View>}
      </ScrollView>

      <View style={styles.composerWrap}>
        {problem && <Text style={styles.problem} accessibilityLiveRegion="polite">{problem}</Text>}
        <View style={styles.composer}>
          <TextInput
            value={text}
            onChangeText={(value) => { setText(value); setProblem(null); }}
            placeholder="Add a task"
            placeholderTextColor={COLOR.dim}
            returnKeyType="send"
            onSubmitEditing={add}
            submitBehavior="submit"
            maxLength={500}
            accessibilityLabel="Add a task"
            accessibilityHint="Plans it for today. You can add a day, time, #project or !priority."
            style={styles.input}
          />
          <Pressable accessibilityRole="button" accessibilityLabel="Add" disabled={!text.trim() || sending} onPress={add}
            style={[styles.send, text.trim() && styles.sendReady]}>
            {sending ? <ActivityIndicator size="small" color={COLOR.bg} />
              : <Icon d={ICON.up} size={20} width={2.4} color={text.trim() ? COLOR.bg : COLOR.dim} />}
          </Pressable>
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

function Section({ title, danger, children }) {
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={[styles.sectionTitle, danger && styles.danger]}>{title}</Text>
      {children}
    </View>
  );
}

function TaskRow({ task, overdue, onToggle, onOpen }) {
  const due = task.due && (overdue ? `Due ${shortDate(task.due)}` : timeOf(task.due));
  const meta = [task.project, due ?? task.plannedTime].filter(Boolean);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={task.title} onPress={onOpen} android_ripple={{ color: COLOR.sel }} style={styles.row}>
      <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: task.done }} accessibilityLabel={`Done: ${task.title}`}
        onPress={onToggle} hitSlop={12} style={[styles.circle, task.done && styles.circleDone]}>
        {task.done && <Icon d={ICON.check} size={14} width={3} color={COLOR.bg} />}
      </Pressable>
      <View style={styles.rowText}>
        <Text numberOfLines={2} style={[styles.rowTitle, task.done && styles.doneText]}>{task.title}</Text>
        {meta.length > 0 && <View style={styles.meta}>
          {task.color && <View style={[styles.dot, { backgroundColor: task.color }]} />}
          <Text numberOfLines={1} style={[styles.metaText, overdue && !task.done && styles.danger]}>{meta.join(" · ")}</Text>
        </View>}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLOR.bg },
  scroll: { paddingHorizontal: 20, paddingTop: 28, paddingBottom: 24 },
  date: { color: COLOR.mut2, fontSize: 14 },
  greeting: { color: COLOR.strong, fontSize: 30, fontWeight: "600", marginTop: 4, letterSpacing: -0.3 },
  summary: { color: COLOR.mut, fontSize: 15, marginTop: 6 },
  stale: { color: COLOR.dim, fontSize: 13, marginTop: 10 },
  section: { marginTop: 28 },
  sectionTitle: { color: COLOR.mut2, fontSize: 13, fontWeight: "600", marginBottom: 8, letterSpacing: 0.2 },
  danger: { color: COLOR.danger },
  card: { backgroundColor: COLOR.raised, borderWidth: StyleSheet.hairlineWidth, borderColor: COLOR.line2, borderRadius: 16, padding: 14, marginBottom: 8, overflow: "hidden" },
  cardTop: { flexDirection: "row", justifyContent: "space-between", marginBottom: 6, gap: 8 },
  cardAgent: { color: COLOR.mut, fontSize: 13 },
  cardStatus: { color: COLOR.accentFg, fontSize: 13 },
  cardTitle: { color: COLOR.fg, fontSize: 16, lineHeight: 22 },
  event: { flexDirection: "row", alignItems: "baseline", paddingVertical: 8, gap: 14 },
  eventTime: { color: COLOR.mut2, fontSize: 14, width: 92, fontVariant: ["tabular-nums"] },
  eventTitle: { color: COLOR.fg, fontSize: 16, flex: 1 },
  row: { flexDirection: "row", alignItems: "flex-start", paddingVertical: 11, gap: 14 },
  circle: { width: 22, height: 22, borderRadius: 11, borderWidth: 1.5, borderColor: COLOR.faint, marginTop: 1, alignItems: "center", justifyContent: "center" },
  circleDone: { backgroundColor: COLOR.mut2, borderColor: COLOR.mut2 },
  rowText: { flex: 1 },
  rowTitle: { color: COLOR.fg, fontSize: 16, lineHeight: 22 },
  doneText: { color: COLOR.dim, textDecorationLine: "line-through" },
  meta: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 3 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  metaText: { color: COLOR.mut2, fontSize: 13, flexShrink: 1 },
  empty: { alignItems: "center", paddingVertical: 56, gap: 10 },
  emptyTitle: { color: COLOR.fg2, fontSize: 17, fontWeight: "500", textAlign: "center" },
  emptyText: { color: COLOR.mut2, fontSize: 15, textAlign: "center" },
  retry: { minHeight: 44, paddingHorizontal: 20, borderRadius: 22, backgroundColor: COLOR.ctl, justifyContent: "center", marginTop: 6 },
  retryText: { color: COLOR.fg, fontSize: 15 },
  problem: { color: COLOR.danger, fontSize: 13, lineHeight: 18, paddingHorizontal: 18, paddingBottom: 8 },
  composerWrap: { paddingHorizontal: 12, paddingTop: 6, paddingBottom: 10, backgroundColor: COLOR.bg },
  composer: { flexDirection: "row", alignItems: "center", minHeight: 52, borderRadius: 26, backgroundColor: COLOR.raised, borderWidth: 1, borderColor: COLOR.line2, paddingLeft: 18, paddingRight: 7 },
  input: { flex: 1, color: COLOR.fg, fontSize: 16, paddingVertical: 12 },
  send: { width: 38, height: 38, borderRadius: 19, backgroundColor: COLOR.ctl, alignItems: "center", justifyContent: "center" },
  sendReady: { backgroundColor: COLOR.strong },
});
