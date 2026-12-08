import { useState } from "react";
import { ActivityIndicator, Animated, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { NeedsCode } from "./api";
import { AGENT, COLOR, ICON, Icon, SkeletonRows, TYPE, animateLayout, tick, usePop } from "./theme";
import { EventRow, Section, TaskRow, markDone } from "./tasks";
import { useSheet } from "./sheet";

function greeting(now) {
  const hour = now.getHours();
  return hour < 5 ? "Good night" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
}

const clock = (ms) => new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/**
 * Home: your day. What an agent is stuck on until you answer (a permission or a question) comes first, since it waits
 * on you; then today's calendar and what's overdue, due and planned for today, with a circle to check each off; then
 * one line for the agents' sessions that wait for your review, which opens Sessions. The + at the top adds a task. Opens on the last copy the phone saw.
 */
export function Home({ home, error, at, api, onRefresh, onChange, onOpen, scroll }) {
  const [refreshing, setRefreshing] = useState(false);
  const [sending, setSending] = useState(false);
  const [answering, setAnswering] = useState(null);
  const { note, askText } = useSheet();
  const [plusScale, popPlus] = usePop();
  const now = new Date();

  async function pull() {
    setRefreshing(true);
    await onRefresh();
    setRefreshing(false);
  }

  async function toggle(task) {
    onChange((h) => markDone(h, task.id, !task.done));
    try {
      const { again } = await api.done(task.id, !task.done);
      // A repeating task came back on its next date.
      if (again) onRefresh();
    } catch (e) {
      animateLayout();
      onChange((h) => markDone(h, task.id, task.done));
      note(`Couldn't change the task. ${e.message}`);
    }
  }

  /** A new task through the planner's quick add ("call Anna fri 10:00 #work !high"), planned for today. */
  async function add() {
    if (sending) return;
    popPlus();
    const value = (await askText({
      title: "New task",
      message: "Planned for today, unless you add a day. A time, #project or !priority work too.",
      input: { placeholder: "Call Anna fri 10:00", maxLength: 500 },
      confirm: "Add",
    }))?.trim();
    if (!value) return;
    setSending(true);
    try {
      await api.add(value);
      tick();
      animateLayout();
      await onRefresh();
    } catch (e) {
      note(`Couldn't add it. ${e.message}`);
    } finally {
      setSending(false);
    }
  }

  /** Sends your answer; a current two-factor code first when the account asks for one. */
  async function answer(ask, value) {
    setAnswering(ask.id);
    try {
      let code = null;
      for (;;) {
        try {
          const { message } = await api.answer(ask.id, value, code);
          tick();
          animateLayout();
          onChange((h) => h && { ...h, asks: h.asks.filter((a) => a.id !== ask.id) });
          note(message ?? "Sent.");
          onRefresh();
          return;
        } catch (e) {
          if (!(e instanceof NeedsCode)) throw e;
          code = await askText({
            title: code ? "That code didn't work" : "Your two-factor code",
            message: code ? e.message : "Answering an agent on your computer from your phone takes a current code from your authenticator app.",
            input: { placeholder: "6-digit code", keyboardType: "number-pad", maxLength: 6 },
            confirm: "Send answer",
          });
          if (!code) return;
        }
      }
    } catch (e) {
      note(e.message);
      onRefresh();
    } finally {
      setAnswering(null);
    }
  }

  async function reply(ask) {
    const value = await askText({
      title: ask.title ?? `${AGENT[ask.agent] ?? "The agent"} asks`,
      message: ask.text,
      input: { placeholder: "Your answer", multiline: true, maxLength: 20000 },
      confirm: "Send",
    });
    if (value) answer(ask, value);
  }

  const left = home?.sections.flatMap((s) => s.tasks).filter((t) => !t.done).length ?? 0;
  const overdue = home?.sections.find((s) => s.id === "overdue")?.tasks.filter((t) => !t.done).length ?? 0;
  const summary = !home ? null : [left ? `${left} left today` : "Nothing left for today", overdue ? `${overdue} overdue` : null]
    .filter(Boolean).join(" · ");
  const waitingNow = home?.attention?.length ?? 0;
  const toReview = home?.waiting.length ?? 0;
  const sessions = [
    waitingNow ? `${plural(waitingNow, "session", "sessions")} waiting for you` : null,
    toReview ? `${plural(toReview, "session", "sessions")} to review` : null,
  ].filter(Boolean);

  return (
    <View style={styles.screen}>
      <ScrollView ref={scroll} contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={pull} tintColor={COLOR.mut} colors={[COLOR.accent]} progressBackgroundColor={COLOR.ctl} />}>
        <View style={styles.head}>
          <Pressable accessibilityRole="button" accessibilityLabel="New task" onPress={add} hitSlop={10} style={styles.plusSpot}>
            <Animated.View style={[styles.plus, { transform: [{ scale: plusScale }] }]}>
              {sending ? <ActivityIndicator size="small" color={COLOR.fg} /> : <Icon d={ICON.plus} size={20} width={2.2} color={COLOR.fg} />}
            </Animated.View>
          </Pressable>
          <Text style={styles.date}>{now.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}</Text>
          <Text accessibilityRole="header" style={styles.greeting}>{greeting(now)}</Text>
          {summary && <Text style={styles.summary}>{summary}</Text>}
          {error && home && <Text style={styles.stale} accessibilityLiveRegion="polite">
            {error}{at ? ` Showing ${clock(at)}.` : ""}
          </Text>}
        </View>

        {!home && (error
          ? <View style={styles.empty}>
            <Text style={styles.emptyTitle}>{error}</Text>
            <Pressable accessibilityRole="button" onPress={pull} style={styles.retry}><Text style={styles.retryText}>Try again</Text></Pressable>
          </View>
          : <View style={styles.loading}><SkeletonRows rows={5} /></View>)}

        {home?.asks?.length > 0 && <Section title="Needs your answer" count={home.asks.length}>
          {home.asks.map((a, i) => (
            <View key={a.id} style={[styles.ask, i < home.asks.length - 1 && styles.divider]}>
              <Text numberOfLines={2} style={styles.askTitle}>{a.title ?? "An agent's session"}</Text>
              <Text style={styles.askWhat}>{a.kind === "permission" ? `Wants to use ${a.tool ?? "a tool"}` : "Asks you"}</Text>
              <Text numberOfLines={5} style={[styles.askText, a.kind === "permission" && styles.mono]}>{a.text}</Text>
              {!a.remoteOk ? <Text style={styles.askNote}>Answer it on its computer.</Text>
                : <View style={styles.askButtons}>
                  {answering === a.id ? <ActivityIndicator color={COLOR.mut} style={styles.askSpinner} />
                    : a.kind === "permission" ? <>
                      <Pressable accessibilityRole="button" onPress={() => answer(a, "deny")} android_ripple={{ color: COLOR.faint }} style={styles.askButton}>
                        <Text style={styles.askButtonText}>Refuse</Text>
                      </Pressable>
                      <Pressable accessibilityRole="button" onPress={() => answer(a, "allow")} android_ripple={{ color: COLOR.mut }} style={[styles.askButton, styles.askPrimary]}>
                        <Text style={[styles.askButtonText, styles.askPrimaryText]}>Allow</Text>
                      </Pressable>
                    </> : <Pressable accessibilityRole="button" onPress={() => reply(a)} android_ripple={{ color: COLOR.mut }} style={[styles.askButton, styles.askPrimary]}>
                      <Text style={[styles.askButtonText, styles.askPrimaryText]}>Answer</Text>
                    </Pressable>}
                </View>}
            </View>
          ))}
        </Section>}

        {home?.events.length > 0 && <Section title="Calendar">
          {home.events.map((e, i) => <EventRow key={e.id} event={e} last={i === home.events.length - 1} />)}
        </Section>}

        {home?.sections.map((s) => (
          <Section key={s.id} title={s.title} danger={s.id === "overdue"} count={s.tasks.filter((t) => !t.done).length}>
            {s.tasks.map((t, i) => <TaskRow key={t.id} task={t} overdue={s.id === "overdue"} last={i === s.tasks.length - 1}
              onToggle={() => toggle(t)} onOpen={() => onOpen(t.href, t.key)} />)}
          </Section>
        ))}

        {home && !home.sections.length && <View style={styles.empty}>
          <Text style={styles.emptyTitle}>Nothing planned for today</Text>
          <Text style={styles.emptyText}>Add a task below, or plan the week in Upcoming.</Text>
        </View>}

        {sessions.length > 0 && <Pressable accessibilityRole="button" onPress={() => onOpen("/sessions", "Sessions")}
          android_ripple={{ color: COLOR.sel }} style={styles.sessions}>
          <Icon d={ICON.terminal} size={18} color={COLOR.mut2} />
          <Text numberOfLines={1} style={styles.sessionsText}>{sessions.join(" · ")}</Text>
          <Icon d={ICON.chevron} size={16} color={COLOR.dim} />
        </Pressable>}
      </ScrollView>

    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLOR.bg },
  scroll: { paddingHorizontal: 16, paddingTop: 22, paddingBottom: 24 },
  head: { paddingHorizontal: 4, paddingRight: 52 },
  plusSpot: { position: "absolute", right: 0, top: 4 },
  plus: { width: 40, height: 40, borderRadius: 20, backgroundColor: COLOR.ctl, alignItems: "center", justifyContent: "center" },
  date: { color: COLOR.mut2, fontSize: 13.5 },
  greeting: { color: COLOR.strong, fontSize: TYPE.title, fontWeight: "600", marginTop: 2, letterSpacing: -0.3 },
  summary: { color: COLOR.mut, fontSize: 14.5, marginTop: 4 },
  stale: { color: COLOR.dim, fontSize: TYPE.small, marginTop: 8 },
  loading: { marginTop: 20, paddingHorizontal: 4 },
  divider: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: COLOR.line2 },
  ask: { paddingVertical: 12, paddingRight: 4, gap: 3 },
  askTitle: { color: COLOR.fg, fontSize: TYPE.row, lineHeight: 22 },
  askWhat: { color: COLOR.accentFg, fontSize: TYPE.meta },
  askText: { color: COLOR.mut, fontSize: 14, lineHeight: 19, marginTop: 4 },
  mono: { fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace", fontSize: 12.5, lineHeight: 17 },
  askNote: { color: COLOR.dim, fontSize: TYPE.small, marginTop: 4 },
  askButtons: { flexDirection: "row", justifyContent: "flex-end", gap: 8, marginTop: 8 },
  askSpinner: { height: 38 },
  askButton: { minHeight: 38, minWidth: 84, paddingHorizontal: 16, borderRadius: 19, backgroundColor: COLOR.ctl, alignItems: "center", justifyContent: "center", overflow: "hidden" },
  askButtonText: { color: COLOR.fg, fontSize: 14.5, fontWeight: "600" },
  askPrimary: { backgroundColor: COLOR.strong },
  askPrimaryText: { color: COLOR.bg },
  sessions: { flexDirection: "row", alignItems: "center", gap: 12, marginTop: 26, paddingVertical: 13, paddingHorizontal: 4, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: COLOR.line2 },
  sessionsText: { color: COLOR.mut, fontSize: 14.5, flex: 1 },
  empty: { alignItems: "center", paddingVertical: 48, gap: 8 },
  emptyTitle: { color: COLOR.fg2, fontSize: 16.5, fontWeight: "500", textAlign: "center" },
  emptyText: { color: COLOR.mut2, fontSize: 14.5, textAlign: "center", lineHeight: 20 },
  retry: { minHeight: 42, paddingHorizontal: 20, borderRadius: 21, backgroundColor: COLOR.ctl, justifyContent: "center", marginTop: 6 },
  retryText: { color: COLOR.fg, fontSize: 15 },
  input: { flex: 1, color: COLOR.fg, fontSize: TYPE.body, paddingVertical: 11 },
});
