import { useEffect, useRef, useState } from "react";
import { useSharedValue } from "react-native-reanimated";
import { ActivityIndicator, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import * as SecureStore from "expo-secure-store";
import { NeedsCode, cache, cached } from "./api";
import { CODE_INPUT, useExecute } from "./handoff";
import { useNewTask } from "./newtask";
import { AGENT, COLOR, COMPOSER_H, DOT_ICON, DotIcon, EDGE, HEAD_H, ICON, Icon, SkeletonRows, TAB_H, TYPE, animateLayout, haptic } from "./theme";
import { EventRow, Section, TaskRow, markDone } from "./tasks";
import { useSheet } from "./sheet";
import { useTaskChanges } from "./task-changes";
import { FocusTask } from "./deck";
import { DayEvents, Queue } from "./queue";
import { orderedTasks } from "./home-queue.cjs";
import { DotDisplay } from "./dots";
import { LivePill } from "./header";
import { SCRIM_WITH_BAR, Scrims } from "./ui";

/** Whether Home shows today's tasks in focus (the legacy “cards” setting) or as a list. */
const VIEW_KEY = "pacedmind.homeView";

/** How many tasks of the coming days the queue takes after today's. */
const LATER_MAX = 40;

/** Home's copy with one task changed (`change` gives its new value, or null to take it off today's list). */
const withTask = (h, id, change) => h && {
  ...h,
  sections: h.sections.map((s) => ({ ...s, tasks: s.tasks.flatMap((t) => (t.id === id ? [change(t)].filter(Boolean) : [t])) }))
    .filter((s) => s.tasks.length),
};

const clock = (ms) => new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/**
 * Home: the focused task, today's events and a compact queue, or the full list. What the agents are doing floats at the top in a pill (the one at
 * work, or the one that asks you), between the app's round buttons; the bar over the tabs adds a task
 * (`controls.add`). Opens on the last copy the phone saw; `start` is when it first shows.
 */
export function Home({ home: snapshot, error, at, api, origin, onRefresh, onChange, onOpen, onSignedOut, onExecute, scroll, controls, start, awake, hero = "text" }) {
  const [refreshing, setRefreshing] = useState(false);
  const [sending, setSending] = useState(false);
  const [answering, setAnswering] = useState(null);
  const [view, setView] = useState("cards");
  const [order, setOrder] = useState("planner");
  const [focusId, setFocusId] = useState(null);
  const [expanded, setExpanded] = useState(false);
  // A new day starts over: the planner's order, its first task in focus, the short list.
  const [day, setDay] = useState(snapshot?.today);
  if (day !== snapshot?.today) {
    setDay(snapshot?.today);
    setFocusId(null);
    setOrder("planner");
    setExpanded(false);
  }

  function selectTask(id, nextOrder = order) {
    haptic.select();
    setOrder(nextOrder);
    setFocusId(id);
    setExpanded(false);
    scroll.current?.scrollTo({ y: 0, animated: true });
  }

  const [locked, setLocked] = useState(false);
  const [launching, setLaunching] = useState(() => new Set());
  const launchInFlight = useRef(new Set());
  const { changes, stage, revision } = useTaskChanges();
  // What comes after today (the Upcoming list), for the end of the queue: read again whenever Home is, and after a
  // change is saved.
  const [coming, setComing] = useState(() => cached(origin, "upcoming")?.data ?? null);
  useEffect(() => {
    let gone = false;
    api.list("upcoming").then((next) => {
      if (gone) return;
      cache(origin, "upcoming", next);
      setComing(next);
    }, () => {});
    return () => { gone = true; };
  }, [api, origin, at, revision]);
  // Where the top card is while you drag it: its buttons fill by it and the display answers (deck.jsx, dots.jsx).
  const dragX = useSharedValue(0);
  const dragY = useSharedValue(0);
  const [drag] = useState(() => ({ x: dragX, y: dragY }));
  const display = useRef(null);
  const { ask, note, askText } = useSheet();
  const newTask = useNewTask();
  const execute = useExecute(onSignedOut);
  const { width, fontScale } = useWindowDimensions();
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
   * A new task: the planner's quick add ("call Anna fri 10:00 #work !high"), planned for today, with its day, place,
   * priority and doer on chips under it (newtask.jsx). Home shows it once it's added.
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
  // The queue: what's still open today, most pressing first, without what an agent is at.
  const cards = home?.sections.flatMap((s) => s.tasks.map((t) => ({
    ...t, overdue: s.id === "overdue", dueToday: s.id === "due",
    // A server from before `doer`: the task's own agent, else Claude Code.
    doer: t.doer ?? (t.agent === "human" ? "human" : (t.agent ?? "claude")),
  })))
    .filter((t) => !t.done && !t.running && !launching.has(t.id) && !(t.launchPendingUntil > Date.now())) ?? [];

  // After today's, what the coming days hold, in their order: each once, without what's on today's list, what you
  // just changed and what an agent is at. Today's stay first whatever the order; one of the later ones comes into
  // focus only when you pick it.
  const taken = new Set(all.map((t) => t.id));
  const busy = new Set(live.map((s) => s.key).filter(Boolean));
  const later = [];
  for (const s of coming?.sections ?? []) {
    for (const t of s.tasks ?? []) {
      if (later.length >= LATER_MAX || t.done || taken.has(t.id) || changes.has(t.id) || launching.has(t.id) || busy.has(t.key)) continue;
      taken.add(t.id);
      later.push({ ...t, later: s.id, doer: t.doer ?? (t.agent === "human" ? "human" : (t.agent ?? "claude")) });
    }
  }
  const todays = orderedTasks(cards, order, focusId);
  const picked = later.find((t) => t.id === focusId);
  const focused = picked ?? todays[0];
  const queue = [...todays.filter((t) => t !== focused), ...later.filter((t) => t !== picked)];
  const compactHeader = width >= 360 && fontScale <= 1.15 && hero !== "dots" && !live.length && !home?.asks?.length;
  const cardsView = view === "cards" && !!home;
  const date = now.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
  const summary = left > 0 ? `${left} ${left === 1 ? "task" : "tasks"} left today` : total > 0 ? "All done for today" : "Nothing planned for today";
  const canSwitch = (home?.sections.length ?? 0) > 0;
  const switchLabel = view === "cards" ? "Show as a list" : "Show focus and queue";

  const heading = (
    <View style={[styles.hero, compactHeader && styles.fixed]}>
      <Pressable accessibilityRole="button" accessibilityLabel={`${date}. Open the calendar`} onPress={() => onOpen("/calendar", "Calendar")} hitSlop={6}>
        <Text numberOfLines={1} style={styles.heroDate}>{date}</Text>
      </Pressable>
      {home && <Pressable accessibilityRole="button" accessibilityLabel={canSwitch ? `${summary}. ${switchLabel}` : summary} disabled={!canSwitch}
        onPress={() => switchView(view === "cards" ? "list" : "cards")} hitSlop={8} style={({ pressed }) => [styles.heroLine, pressed && styles.headPressed]}>
        <Text numberOfLines={1} style={styles.heroLeft}>{summary}</Text>
        {canSwitch && <Icon d={view === "cards" ? ICON.list : ICON.cards} size={17} width={1.7} color={COLOR.dim} />}
      </Pressable>}
    </View>
  );

  return (
    <View style={styles.screen}>
      <ScrollView ref={scroll} contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled" scrollEnabled={!locked}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={pull} tintColor={COLOR.mut} colors={[COLOR.accent]} progressBackgroundColor={COLOR.ctl}
          progressViewOffset={HEAD_H - 20} />}>
        <View style={compactHeader ? undefined : styles.top}>
          {hero === "dots" && home ? <View style={styles.display}>
            <DotDisplay ref={display} drag={drag} width={width} left={left} total={total} overdue={overdue} inbox={home.inbox ?? 0} events={home.events} live={live}
              start={start} awake={awake && !execute.choosing}
              right={canSwitch && <Pressable accessibilityRole="button" accessibilityLabel={switchLabel}
                onPress={() => switchView(view === "cards" ? "list" : "cards")} hitSlop={10} style={({ pressed }) => pressed && styles.headPressed}>
                <DotIcon rows={view === "cards" ? DOT_ICON.list : DOT_ICON.cards} pitch={3} radius={1.05} color={COLOR.mut2} />
              </Pressable>} />
            <Pressable accessibilityRole="button" accessibilityLabel="Open the calendar" onPress={() => onOpen("/calendar", "Calendar")} hitSlop={6}>
              <Text numberOfLines={1} style={styles.displayDate}>{date}</Text>
            </Pressable>
          </View> : !compactHeader && heading}
          {error && home && <Text style={styles.stale} accessibilityLiveRegion="polite">
            {error}{at ? ` Showing ${clock(at)}.` : ""}
          </Text>}

          {!home && (error
            ? <View style={styles.empty}>
              <Text style={styles.emptyTitle}>{error}</Text>
              <Pressable accessibilityRole="button" onPress={pull} style={styles.retry}><Text style={styles.retryText}>Try again</Text></Pressable>
            </View>
            : <View style={styles.loading}><SkeletonRows rows={5} /></View>)}

          {cardsView && (focused
            ? <FocusTask top={focused} onDone={toggle} onTomorrow={tomorrow}
              onChoose={execute.choose} onRun={run} onHold={hold} onDrag={setLocked} drag={drag} onSlide={() => display.current?.show("left")} onOpen={(t) => onOpen(t.href, t.key, t)} />
            : home.sections.length > 0 && <View style={styles.empty}>
              <Icon d={ICON.check} size={28} color={COLOR.mut} width={2} />
              <Text style={styles.emptyTitle}>{awaitingStart ? "Waiting for the session to start" : "All clear for today"}</Text>
              <Pressable accessibilityRole="button" onPress={() => onOpen("/upcoming", "Upcoming")} style={styles.retry}>
                <Text style={styles.retryText}>{"See what's next"}</Text>
              </Pressable>
            </View>)}

          {cardsView && home.events.length > 0 && <DayEvents events={home.events} onOpen={() => onOpen("/calendar", "Calendar")} />}

          {home && !home.sections.length && <View style={styles.empty}>
            <Text style={styles.emptyText}>Add a task below, or plan the week in Upcoming.</Text>
          </View>}
        </View>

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

        {cardsView && queue.length > 0 && <Queue tasks={queue} order={order} expanded={expanded}
          onExpand={setExpanded} onOrder={(next) => selectTask(null, next)} onPick={selectTask} onHold={hold} />}

        {view === "list" && home?.events.length > 0 && <Section title="Calendar">
          {home.events.map((e, i) => <EventRow key={e.id} event={e} last={i === home.events.length - 1} />)}
        </Section>}

        {view === "list" && home?.sections.map((s) => (
          <Section key={s.id} title={s.title} danger={s.id === "overdue"} count={s.tasks.filter((t) => !t.done).length}>
            {s.tasks.map((t, i) => <TaskRow key={t.id} task={t} overdue={s.id === "overdue"} last={i === s.tasks.length - 1}
              onToggle={() => toggle(t)} onOpen={() => onOpen(t.href, t.key, t)} />)}
          </Section>
        ))}
      </ScrollView>

      <Scrims bottom={SCRIM_WITH_BAR} />
      {compactHeader && heading}
      {/* Between the app's round buttons, over the page: what the agents are doing. */}
      <View pointerEvents="box-none" style={styles.live}>
        <LivePill live={live} asks={home?.asks} start={start} onAnswer={answerAsk} onExecute={atWork} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLOR.bg },
  scroll: { paddingHorizontal: EDGE, paddingTop: HEAD_H, paddingBottom: TAB_H + COMPOSER_H + 40 },
  top: { paddingTop: 16 },
  fixed: { position: "absolute", left: 74, right: 74, top: 17, height: 46, backgroundColor: COLOR.bg, justifyContent: "center", marginBottom: 0 },
  live: { position: "absolute", top: 23, left: 70, right: 70, alignItems: "center" },
  hero: { alignItems: "center", marginBottom: 26 },
  heroDate: { color: COLOR.strong, fontSize: 17, lineHeight: 22, fontWeight: "600" },
  heroLine: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 4 },
  heroLeft: { color: COLOR.mut2, fontSize: 13, lineHeight: 18 },
  headPressed: { opacity: 0.6 },
  // Across the whole screen, out of the page's side margins.
  display: { marginHorizontal: -EDGE, marginBottom: 22 },
  displayDate: { color: COLOR.mut2, fontSize: 14.5, textAlign: "center", marginTop: 12 },
  stale: { color: COLOR.dim, fontSize: TYPE.small, textAlign: "center", marginTop: 0, marginBottom: 18 },
  loading: { marginTop: 4 },
  divider: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: COLOR.line2 },
  ask: { paddingVertical: 12, paddingRight: 4, gap: 3 },
  askTitle: { color: COLOR.fg, fontSize: TYPE.row, lineHeight: 22 },
  askWhat: { color: COLOR.accentFg, fontSize: TYPE.meta },
  askText: { color: COLOR.mut, fontSize: 14, lineHeight: 19, marginTop: 4 },
  mono: { fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace", fontSize: 12.5, lineHeight: 17 },
  askNote: { color: COLOR.dim, fontSize: TYPE.small, marginTop: 4 },
  askButtons: { flexDirection: "row", justifyContent: "flex-end", gap: 8, marginTop: 8 },
  askSpinner: { height: 38 },
  askButton: { minHeight: 38, minWidth: 84, paddingHorizontal: 16, borderRadius: 19, backgroundColor: "#262628", alignItems: "center", justifyContent: "center", overflow: "hidden" },
  askButtonText: { color: COLOR.fg, fontSize: 14.5, fontWeight: "600" },
  askPrimary: { backgroundColor: COLOR.strong },
  askPrimaryText: { color: COLOR.onLight },
  empty: { alignItems: "center", paddingVertical: 12, gap: 8 },
  emptyTitle: { color: COLOR.fg2, fontSize: 16.5, fontWeight: "500", textAlign: "center" },
  emptyText: { color: COLOR.mut2, fontSize: 14.5, textAlign: "center", lineHeight: 20 },
  retry: { minHeight: 42, paddingHorizontal: 20, borderRadius: 21, backgroundColor: "#262628", justifyContent: "center", marginTop: 6 },
  retryText: { color: COLOR.fg, fontSize: 15 },
});
