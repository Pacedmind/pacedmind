import { useEffect, useState } from "react";
import { ActivityIndicator, Animated, KeyboardAvoidingView, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { NeedsCode } from "./api";
import { AGENT, COLOR, FadeIn, ICON, Icon, Skeleton, SkeletonRows, TYPE, animateLayout, tick, usePop } from "./theme";
import { EventRow, Section, TaskRow, markDone } from "./tasks";
import { useSheet } from "./sheet";

const OUTCOME = { done: "Finished", partial: "Partly done", blocked: "Blocked" };

function greeting(now) {
  const hour = now.getHours();
  return hour < 5 ? "Good night" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
}

const clock = (ms) => new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/**
 * Home: today at a glance, like a chat app's first screen. First what the agents wait for you about (a permission or
 * a question to answer here, a session waiting in its terminal, a finished one with its report), then today's calendar
 * and what's overdue, due and planned for today with a circle to check each off, and one box at the bottom to add a
 * task (the planner's quick add: "call Anna fri 10:00 #work !high"). Opens on the last copy the phone saw.
 */
export function Home({ home, error, at, api, onRefresh, onChange, onOpen, scroll }) {
  const [refreshing, setRefreshing] = useState(false);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  // Why the last add failed, over the box, until you type again.
  const [problem, setProblem] = useState(null);
  const [answering, setAnswering] = useState(null);
  const { note, askText } = useSheet();
  const [sendScale, popSend] = usePop();
  // At start the sections come in one after another; later ones at once.
  const [stagger, setStagger] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setStagger(false), 1500);
    return () => clearTimeout(timer);
  }, []);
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

  async function add() {
    const value = text.trim();
    if (!value || sending) return;
    popSend();
    setSending(true);
    setProblem(null);
    try {
      await api.add(value);
      tick();
      setText("");
      animateLayout();
      await onRefresh();
    } catch (e) {
      setProblem(`Couldn't add it. ${e.message}`);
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
      title: `${AGENT[ask.agent] ?? "The agent"} asks`,
      message: ask.text,
      input: { placeholder: "Your answer", multiline: true, maxLength: 20000 },
      confirm: "Send",
    });
    if (value) answer(ask, value);
  }

  const open = home?.sections.flatMap((s) => s.tasks).filter((t) => !t.done).length ?? 0;
  const overdue = home?.sections.find((s) => s.id === "overdue")?.tasks.filter((t) => !t.done).length ?? 0;
  const forYou = (home?.asks?.length ?? 0) + (home?.attention?.length ?? 0) + (home?.waiting.length ?? 0);
  const summary = !home ? null : [
    open ? `${open} ${open === 1 ? "task" : "tasks"} today` : "Nothing left for today",
    overdue ? `${overdue} overdue` : null,
    forYou ? `${forYou} from your agents` : null,
  ].filter(Boolean).join(" · ");
  // Each section fades in once, as it first shows (at start, or when an agent's question comes in).
  const appear = (i, child) => <FadeIn key={child.key} delay={stagger ? Math.min(i, 8) * 50 : 0}>{child}</FadeIn>;
  let order = 0;

  return (
    <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView ref={scroll} contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={pull} tintColor={COLOR.mut} colors={[COLOR.accent]} progressBackgroundColor={COLOR.ctl} />}>
        <FadeIn distance={6}>
          <Text style={styles.date}>{now.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}</Text>
          <Text accessibilityRole="header" style={styles.greeting}>{greeting(now)}</Text>
          {summary ? <Text style={styles.summary}>{summary}</Text> : !error && <Skeleton width="55%" height={15} style={styles.summarySkeleton} />}
        </FadeIn>
        {error && home && <Text style={styles.stale} accessibilityLiveRegion="polite">
          {error}{at ? ` Showing ${clock(at)}.` : ""}
        </Text>}

        {!home && (error
          ? <View style={styles.empty}>
            <Text style={styles.emptyTitle}>{error}</Text>
            <Pressable accessibilityRole="button" onPress={pull} style={styles.retry}><Text style={styles.retryText}>Try again</Text></Pressable>
          </View>
          : <View style={styles.loading}><SkeletonRows rows={5} /></View>)}

        {home?.asks?.length > 0 && appear(order++, <Section key="asks" title="Your agents ask" count={home.asks.length}>
          {home.asks.map((a, i) => (
            <View key={a.id} style={[styles.ask, i < home.asks.length - 1 && styles.divider]}>
              <View style={styles.cardTop}>
                <Icon d={a.kind === "permission" ? ICON.shield : ICON.question} size={18} color={COLOR.accentFg} />
                <Text style={styles.askWho}>
                  {AGENT[a.agent] ?? "Agent"} {a.kind === "permission" ? `asks to use ${a.tool ?? "a tool"}` : "has a question"}
                </Text>
              </View>
              {a.title && <Text numberOfLines={1} style={styles.askTask}>{a.key ? `${a.key} · ` : ""}{a.title}</Text>}
              <Text numberOfLines={8} style={[styles.askText, a.kind === "permission" && styles.mono]}>{a.text}</Text>
              {!a.remoteOk ? <Text style={styles.askNote}>Its computer takes answers only there. Answer it there, or turn on Answer from elsewhere in that computer&apos;s Settings.</Text>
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
        </Section>)}

        {(home?.attention?.length > 0 || home?.waiting.length > 0) && appear(order++, <Section key="agents" title="Waiting for you"
          count={(home.attention?.length ?? 0) + home.waiting.length}>
          {[...(home.attention ?? []).map((s) => ({ ...s, status: s.words, live: true })),
            ...home.waiting.map((w) => ({ ...w, status: `${OUTCOME[w.outcome] ?? "Finished"}${w.questions ? ` · ${w.questions} ${w.questions === 1 ? "question" : "questions"}` : ""}` }))]
            .map((w, i, all) => (
              <Pressable key={w.id} accessibilityRole="button" onPress={() => w.href && onOpen(w.href, w.key ?? "Session")}
                android_ripple={{ color: COLOR.sel }} style={[styles.card, i < all.length - 1 && styles.divider]}>
                <View style={styles.cardTop}>
                  <View style={[styles.pulse, !w.live && styles.pulseDone]} />
                  <Text style={styles.cardAgent}>{AGENT[w.agent] ?? "Agent"}</Text>
                  <Text numberOfLines={1} style={styles.cardStatus}>{w.status}</Text>
                </View>
                <Text numberOfLines={2} style={styles.cardTitle}>{w.title ?? "A session"}</Text>
              </Pressable>
            ))}
        </Section>)}

        {home?.events.length > 0 && appear(order++, <Section key="calendar" title="Calendar">
          {home.events.map((e, i) => <EventRow key={e.id} event={e} last={i === home.events.length - 1} />)}
        </Section>)}

        {home?.sections.map((s) => appear(order++, (
          <Section key={s.id} title={s.title} danger={s.id === "overdue"} count={s.tasks.filter((t) => !t.done).length}>
            {s.tasks.map((t, i) => <TaskRow key={t.id} task={t} overdue={s.id === "overdue"} last={i === s.tasks.length - 1}
              onToggle={() => toggle(t)} onOpen={() => onOpen(t.href, t.key)} />)}
          </Section>
        )))}

        {home && !home.sections.length && <FadeIn style={styles.empty}>
          <Text style={styles.emptyTitle}>Nothing planned for today</Text>
          <Text style={styles.emptyText}>Add a task below, or plan the week in Upcoming.</Text>
        </FadeIn>}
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
          <Pressable accessibilityRole="button" accessibilityLabel="Add" disabled={!text.trim() || sending} onPress={add}>
            <Animated.View style={[styles.send, text.trim() && styles.sendReady, { transform: [{ scale: sendScale }] }]}>
              {sending ? <ActivityIndicator size="small" color={COLOR.bg} />
                : <Icon d={ICON.up} size={20} width={2.4} color={text.trim() ? COLOR.bg : COLOR.dim} />}
            </Animated.View>
          </Pressable>
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLOR.bg },
  scroll: { paddingHorizontal: 16, paddingTop: 26, paddingBottom: 24 },
  date: { color: COLOR.mut, fontSize: 15, marginLeft: 4 },
  greeting: { color: COLOR.strong, fontSize: TYPE.title, fontWeight: "700", marginTop: 4, letterSpacing: -0.4, marginLeft: 4 },
  summary: { color: COLOR.fg2, fontSize: 16, marginTop: 6, marginLeft: 4, lineHeight: 22 },
  summarySkeleton: { marginTop: 10, marginLeft: 4 },
  stale: { color: COLOR.mut2, fontSize: TYPE.small, marginTop: 10, marginLeft: 4 },
  loading: { marginTop: 24, paddingHorizontal: 6 },
  divider: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: COLOR.line2 },
  ask: { paddingVertical: 14, paddingRight: 16, gap: 6 },
  askWho: { color: COLOR.accentFg, fontSize: 15, fontWeight: "600", flex: 1 },
  askTask: { color: COLOR.mut, fontSize: TYPE.meta },
  askText: { color: COLOR.fg, fontSize: 16, lineHeight: 22 },
  mono: { fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace", fontSize: 14, lineHeight: 20, color: COLOR.fg2 },
  askNote: { color: COLOR.mut, fontSize: TYPE.small, lineHeight: 19, marginTop: 2 },
  askButtons: { flexDirection: "row", justifyContent: "flex-end", gap: 10, marginTop: 6 },
  askSpinner: { height: 44 },
  askButton: { minHeight: 44, minWidth: 96, paddingHorizontal: 18, borderRadius: 22, backgroundColor: COLOR.ctl, alignItems: "center", justifyContent: "center", overflow: "hidden" },
  askButtonText: { color: COLOR.fg, fontSize: 15.5, fontWeight: "600" },
  askPrimary: { backgroundColor: COLOR.strong },
  askPrimaryText: { color: COLOR.bg },
  card: { paddingVertical: 14, paddingRight: 16 },
  cardTop: { flexDirection: "row", alignItems: "center", marginBottom: 5, gap: 8 },
  pulse: { width: 8, height: 8, borderRadius: 4, backgroundColor: COLOR.fg2 },
  pulseDone: { backgroundColor: COLOR.accent },
  cardAgent: { color: COLOR.fg2, fontSize: TYPE.meta, fontWeight: "600" },
  cardStatus: { color: COLOR.accentFg, fontSize: TYPE.meta, flex: 1, textAlign: "right" },
  cardTitle: { color: COLOR.fg, fontSize: TYPE.row, lineHeight: 23 },
  empty: { alignItems: "center", paddingVertical: 56, gap: 10 },
  emptyTitle: { color: COLOR.fg2, fontSize: 18, fontWeight: "600", textAlign: "center" },
  emptyText: { color: COLOR.mut, fontSize: 15.5, textAlign: "center", lineHeight: 22 },
  retry: { minHeight: 46, paddingHorizontal: 22, borderRadius: 23, backgroundColor: COLOR.ctl, justifyContent: "center", marginTop: 6 },
  retryText: { color: COLOR.fg, fontSize: 16 },
  problem: { color: COLOR.danger, fontSize: TYPE.small, lineHeight: 19, paddingHorizontal: 18, paddingBottom: 8 },
  composerWrap: { paddingHorizontal: 12, paddingTop: 6, paddingBottom: 10, backgroundColor: COLOR.bg },
  composer: { flexDirection: "row", alignItems: "center", minHeight: 54, borderRadius: 27, backgroundColor: COLOR.raised, borderWidth: 1, borderColor: COLOR.lineStrong, paddingLeft: 18, paddingRight: 7 },
  input: { flex: 1, color: COLOR.strong, fontSize: TYPE.body, paddingVertical: 12 },
  send: { width: 40, height: 40, borderRadius: 20, backgroundColor: COLOR.ctl, alignItems: "center", justifyContent: "center" },
  sendReady: { backgroundColor: COLOR.strong },
});
