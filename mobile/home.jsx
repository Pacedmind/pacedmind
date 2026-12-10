import { useEffect, useRef, useState } from "react";
import { useSharedValue } from "react-native-reanimated";
import { ActivityIndicator, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import * as SecureStore from "expo-secure-store";
import { NeedsCode } from "./api";
import { CODE_INPUT, useExecute } from "./handoff";
import { useNewTask } from "./newtask";
import { AGENT, COLOR, DOT_ICON, DotIcon, EDGE, ICON, Icon, SUBTITLE, SkeletonRows, TAB_H, TYPE, animateLayout, haptic } from "./theme";
import { EventRow, Section, TaskRow, markDone } from "./tasks";
import { useSheet } from "./sheet";
import { useTaskChanges } from "./task-changes";
import { Deck } from "./deck";
import { DotDisplay } from "./dots";
import { DayTitle, LivePill } from "./header";

/** Whether Home shows today's tasks as cards (the default) or as a list. */
const VIEW_KEY = "pacedmind.homeView";

/** Home's copy with one task changed (`change` gives its new value, or null to take it off today's list). */
const withTask = (h, id, change) => h && {
  ...h,
  sections: h.sections.map((s) => ({ ...s, tasks: s.tasks.flatMap((t) => (t.id === id ? [change(t)].filter(Boolean) : [t])) }))
    .filter((s) => s.tasks.length),
};

const clock = (ms) => new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/**
 * Home: your day. The day's name with what the agents are doing in a pill (the one at work, or the one that asks you);
 * the dot display across the whole width (what's left, the day, the agent at work: dots.jsx); then today's open tasks
 * as a stack of cards (deck.jsx: done, tomorrow, or straight to its agent on your computer), or, switched once, as the
 * list; and what an agent waits for you to answer (the agents' threads are Execute's). The
 * tab bar's + adds a task (`controls.add`). Opens on the last copy the phone saw; `start` is when it first shows.
 */
export function Home({ home: snapshot, error, at, api, onRefresh, onChange, onOpen, onSignedOut, onExecute, scroll, controls, start, awake }) {
  const [refreshing, setRefreshing] = useState(false);
  const [sending, setSending] = useState(false);
  const [answering, setAnswering] = useState(null);
  const [view, setView] = useState("cards");
  const [locked, setLocked] = useState(false);
  const [launching, setLaunching] = useState(() => new Set());
  const launchInFlight = useRef(new Set());
  const { changes, stage } = useTaskChanges();
  // Where the top card is while you drag it: its buttons fill by it and the display answers (deck.jsx, dots.jsx).
  const dragX = useSharedValue(0);
  const dragY = useSharedValue(0);
  const [drag] = useState(() => ({ x: dragX, y: dragY }));
  const display = useRef(null);
  const { ask, note, askText } = useSheet();
  const newTask = useNewTask();
  const execute = useExecute(onSignedOut);
  const { width } = useWindowDimensions();
  const now = new Date();

  useEffect(() => {
    SecureStore.getItemAsync(VIEW_KEY).then((saved) => { if (saved === "list") setView("list"); }).catch(() => {});
  }, []);

  function switchView(next) {
    haptic.select();
    animateLayout();
    setView(next);
    SecureStore.setItemAsync(VIEW_KEY, next).catch(() => {});
  }

  async function pull() {
    setRefreshing(true);
    await onRefresh();
    setRefreshing(false);
  }

  async function toggle(task) {
    if (!task.done) {
      stage(task.id, "done", () => onChange((h) => markDone(h, task.id, true)), onSignedOut);
      return;
    }
    onChange((h) => markDone(h, task.id, false));
    try {
      await api.done(task.id, false);
    } catch (e) {
      haptic.warning();
      animateLayout();
      onChange((h) => markDone(h, task.id, true));
      note(`Couldn't change the task. ${e.message}`);
    }
  }

  /** Done from the hold sheet. A card swiped right is done through `toggle`: the deck already gave the haptic. */
  function done(task) {
    haptic.success();
    toggle(task);
  }

  function tomorrow(task) {
    stage(task.id, "tomorrow", () => onChange((h) => withTask(h, task.id, () => null)), onSignedOut);
  }

  /**
   * Executes a task on one of your computers, with the choice from the Execute sheet (handoff.jsx; asked here when
   * none came with it): off your cards at once, back if it doesn't go.
   */
  async function run(task, choice) {
    if (launchInFlight.current.has(task.id)) return;
    launchInFlight.current.add(task.id);
    try {
      const chosen = choice ?? await execute.choose(task);
      if (!chosen) return;
      setLaunching((ids) => new Set(ids).add(task.id));
      const sent = await execute.start(task, chosen);
      if (sent) {
        // Keep the handoff visible to Home while the computer receives the request or waits for approval.
        const launchPendingUntil = sent.launchPendingUntil ?? Date.now() + 10_000;
        onChange((h) => withTask(h, task.id, (t) => ({ ...t, launchPendingUntil })));
      }
      onRefresh();
    } finally {
      launchInFlight.current.delete(task.id);
      setLaunching((ids) => {
        if (!ids.has(task.id)) return ids;
        const next = new Set(ids);
        next.delete(task.id);
        return next;
      });
    }
  }

  /** Everything a card does, in a sheet (holding it). */
  function hold(task) {
    haptic.hold();
    ask({
      title: task.title,
      message: task.project ?? undefined,
      actions: [
        { text: "Done", primary: true, onPress: () => done(task) },
        { text: "Execute…", onPress: () => run(task) },
        { text: "Tomorrow", onPress: () => tomorrow(task) },
        { text: "Open", onPress: () => onOpen(task.href, task.key, task) },
      ],
    });
  }

  /**
   * A new task: the planner's quick add ("call Anna fri 10:00 #work !high"), planned for today, with the rest under
   * Advanced (newtask.jsx). Home shows it once it's added.
   */
  async function add() {
    if (sending) return;
    setSending(true);
    try {
      if (!(await newTask.add())) return;
      animateLayout();
      await onRefresh();
    } finally {
      setSending(false);
    }
  }

  /** Sends your answer; a current two-factor code first when the account asks for one. */
  async function answer(question, value) {
    setAnswering(question.id);
    try {
      let code = null;
      for (;;) {
        try {
          const { message } = await api.answer(question.id, value, code);
          haptic.success();
          animateLayout();
          onChange((h) => h && { ...h, asks: h.asks.filter((a) => a.id !== question.id) });
          note(message ?? "Sent.");
          onRefresh();
          return;
        } catch (e) {
          if (!(e instanceof NeedsCode)) throw e;
          code = await askText({
            title: code ? "That code didn't work" : "Your two-factor code",
            message: code ? e.message : "Answering an agent on your computer from your phone takes a current code from your authenticator app.",
            input: CODE_INPUT,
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

  /** A tap on the pill: the question's own answer, or a permission's Allow and Refuse. */
  function answerAsk(question) {
    if (!question) return onExecute?.();
    if (!question.remoteOk) return note("Answer it on its computer.");
    if (question.kind !== "permission") return reply(question);
    haptic.hold();
    ask({
      title: question.title ?? "An agent's session",
      message: `Wants to use ${question.tool ?? "a tool"}: ${question.text}`,
      actions: [
        { text: "Allow", primary: true, onPress: () => answer(question, "allow") },
        { text: "Refuse", onPress: () => answer(question, "deny") },
      ],
    });
  }

  if (controls) controls.current = { add };

  /** A tap on the pill while agents work: which tasks they're at and since when, then Execute. */
  function atWork() {
    const running = live.filter((s) => !s.waiting);
    if (!running.length) return onExecute?.();
    haptic.hold();
    const since = (ms) => {
      const d = new Date(ms);
      const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
      return d.toDateString() === new Date().toDateString() ? `since ${time}` : `since ${d.toLocaleDateString("en-GB", { weekday: "short" })} ${time}`;
    };
    ask({
      title: running.length === 1 ? `${AGENT[running[0].agent] ?? "An agent"} at work` : `${running.length} sessions at work`,
      message: running.map((s) => [AGENT[s.agent], [s.key, s.title].filter(Boolean).join(" "), s.since && since(s.since)]
        .filter(Boolean).join(" · ")).join("\n\n"),
      actions: [{ text: "Open Execute", primary: true, onPress: () => onExecute?.() }],
    });
  }

  async function reply(question) {
    const value = await askText({
      title: question.title ?? `${AGENT[question.agent] ?? "The agent"} asks`,
      message: question.text,
      input: { placeholder: "Your answer", multiline: true, maxLength: 20000 },
      confirm: "Send",
    });
    if (value) answer(question, value);
  }

  const home = snapshot && changes.size ? {
    ...snapshot,
    sections: snapshot.sections.map((s) => ({
      ...s, tasks: s.tasks.flatMap((t) => {
        const change = changes.get(t.id)?.kind;
        if (change === "tomorrow") return [];
        return [change === "done" ? { ...t, done: true } : t];
      }),
    })).filter((s) => s.tasks.length),
  } : snapshot;
  const all = home?.sections.flatMap((s) => s.tasks) ?? [];
  const left = all.filter((t) => !t.done).length;
  const total = all.length;
  const awaitingStart = all.some((t) => launching.has(t.id) || t.launchPendingUntil > Date.now());
  // The agents at work. A server from before `live`: the tasks an agent is at, without a clock.
  const live = home?.live ?? all.filter((t) => t.running).map((t) => ({ id: `task-${t.id}`, agent: t.doer ?? t.agent ?? "claude", since: null, waiting: false }));
  const overdue = home?.sections.find((s) => s.id === "overdue")?.tasks.filter((t) => !t.done).length ?? 0;
  // The cards: what's still open today, most pressing first, without what an agent is at.
  const cards = home?.sections.flatMap((s) => s.tasks.map((t) => ({
    ...t, overdue: s.id === "overdue", dueToday: s.id === "due",
    // A server from before `doer`: the task's own agent, else Claude Code.
    doer: t.doer ?? (t.agent === "human" ? "human" : (t.agent ?? "claude")),
  })))
    .filter((t) => !t.done && !t.running && !launching.has(t.id) && !(t.launchPendingUntil > Date.now())) ?? [];

  return (
    <View style={styles.screen}>
      <ScrollView ref={scroll} contentContainerStyle={[styles.scroll, view === "cards" && cards.length > 0 && styles.scrollCards]} keyboardShouldPersistTaps="handled" scrollEnabled={!locked}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={pull} tintColor={COLOR.mut} colors={[COLOR.accent]} progressBackgroundColor={COLOR.ctl} />}>
        <View style={styles.head}>
          <View style={styles.titleLine}>
            <DayTitle text={now.toLocaleDateString("en-GB", { weekday: "long" })} start={start} />
            <LivePill live={live} asks={home?.asks} start={start} onAnswer={answerAsk} onExecute={atWork} />
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel="Open the calendar" onPress={() => onOpen("/calendar", "Calendar")} hitSlop={6}>
            <Text numberOfLines={1} style={SUBTITLE}>{now.toLocaleDateString("en-GB", { day: "numeric", month: "long" })}</Text>
          </Pressable>
          {error && home && <Text style={styles.stale} accessibilityLiveRegion="polite">
            {error}{at ? ` Showing ${clock(at)}.` : ""}
          </Text>}
        </View>

        {home && <View style={styles.display}>
          <DotDisplay ref={display} drag={drag} width={width} left={left} total={total} overdue={overdue} inbox={home.inbox ?? 0} events={home.events} live={live}
            start={start} awake={awake && !execute.choosing}
            right={home.sections.length > 0 && <Pressable accessibilityRole="button" accessibilityLabel={view === "cards" ? "Show as a list" : "Show as cards"}
              onPress={() => switchView(view === "cards" ? "list" : "cards")} hitSlop={10} style={({ pressed }) => pressed && styles.headPressed}>
              <DotIcon rows={view === "cards" ? DOT_ICON.list : DOT_ICON.cards} pitch={3} radius={1.05} color={COLOR.mut2} />
            </Pressable>} />
        </View>}

        {!home && (error
          ? <View style={styles.empty}>
            <Text style={styles.emptyTitle}>{error}</Text>
            <Pressable accessibilityRole="button" onPress={pull} style={styles.retry}><Text style={styles.retryText}>Try again</Text></Pressable>
          </View>
          : <View style={styles.loading}><SkeletonRows rows={5} /></View>)}

        {view === "cards" && home && (cards.length > 0
          ? <View style={styles.deck}>
            <Deck tasks={cards} progress={{ done: total - left, total }} onDone={toggle} onTomorrow={tomorrow}
              onChoose={execute.choose} onRun={run} onHold={hold} onDrag={setLocked} drag={drag} onSlide={() => display.current?.show("left")} onOpen={(t) => onOpen(t.href, t.key, t)} />
          </View>
          : home.sections.length > 0 && <View style={styles.empty}>
            <Icon d={ICON.check} size={28} color={COLOR.mut} width={2} />
            <Text style={styles.emptyTitle}>{awaitingStart ? "Waiting for the session to start" : "All clear for today"}</Text>
            <Pressable accessibilityRole="button" onPress={() => onOpen("/upcoming", "Upcoming")} style={styles.retry}>
              <Text style={styles.retryText}>{"See what's next"}</Text>
            </Pressable>
          </View>)}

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

        {view === "list" && home?.events.length > 0 && <Section title="Calendar">
          {home.events.map((e, i) => <EventRow key={e.id} event={e} last={i === home.events.length - 1} />)}
        </Section>}

        {view === "list" && home?.sections.map((s) => (
          <Section key={s.id} title={s.title} danger={s.id === "overdue"} count={s.tasks.filter((t) => !t.done).length}>
            {s.tasks.map((t, i) => <TaskRow key={t.id} task={t} overdue={s.id === "overdue"} last={i === s.tasks.length - 1}
              onToggle={() => toggle(t)} onOpen={() => onOpen(t.href, t.key, t)} />)}
          </Section>
        ))}

        {home && !home.sections.length && <View style={styles.empty}>
          <Text style={styles.emptyTitle}>Nothing planned for today</Text>
          <Text style={styles.emptyText}>Add a task below, or plan the week in Upcoming.</Text>
        </View>}

      </ScrollView>

    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLOR.bg },
  scroll: { paddingHorizontal: EDGE, paddingTop: 18, paddingBottom: TAB_H + 40 },
  // The tab bar's pill starts 9 pt into its 72: room for it alone, so the middle is the middle of what shows.
  scrollCards: { flexGrow: 1, paddingBottom: TAB_H - 4 },
  head: {},
  titleLine: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  headPressed: { opacity: 0.6 },
  // Across the whole screen, out of the page's side margins.
  display: { marginHorizontal: -EDGE, marginTop: 24 },
  stale: { color: COLOR.dim, fontSize: TYPE.small, marginTop: 8 },
  loading: { marginTop: 20 },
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
  // The cards and their buttons in the middle of what the display and the tab bar leave.
  deck: { flexGrow: 1, justifyContent: "center", paddingVertical: 12 },
  empty: { alignItems: "center", paddingVertical: 48, gap: 8 },
  emptyTitle: { color: COLOR.fg2, fontSize: 16.5, fontWeight: "500", textAlign: "center" },
  emptyText: { color: COLOR.mut2, fontSize: 14.5, textAlign: "center", lineHeight: 20 },
  retry: { minHeight: 42, paddingHorizontal: 20, borderRadius: 21, backgroundColor: COLOR.ctl, justifyContent: "center", marginTop: 6 },
  retryText: { color: COLOR.fg, fontSize: 15 },
  input: { flex: 1, color: COLOR.fg, fontSize: TYPE.body, paddingVertical: 11 },
});
