import { useEffect, useRef, useState } from "react";
import Svg, { Circle, G, Line, Rect, Text as SvgText } from "react-native-svg";
import { useSharedValue } from "react-native-reanimated";
import { ActivityIndicator, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import * as SecureStore from "expo-secure-store";
import { NeedsCode } from "./api";
import { CODE_INPUT, useExecute } from "./handoff";
import { AGENT, AGENT_COLOR, COLOR, DOT_ICON, DotIcon, EDGE, ICON, Icon, SUBTITLE, SkeletonRows, TAB_H, TYPE, animateLayout, haptic } from "./theme";
import { EventRow, Section, TaskRow, markDone } from "./tasks";
import { useSheet } from "./sheet";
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
 * list; and what an agent waits for you to answer (the sessions to review are under More). The
 * tab bar's + adds a task (`controls.add`). Opens on the last copy the phone saw; `start` is when it first shows.
 */
export function Home({ home, error, at, api, onRefresh, onChange, onOpen, onSignedOut, onExecute, scroll, controls, start, awake }) {
  const [refreshing, setRefreshing] = useState(false);
  const [sending, setSending] = useState(false);
  const [answering, setAnswering] = useState(null);
  const [view, setView] = useState("cards");
  const [locked, setLocked] = useState(false);
  // Where the top card is while you drag it: its buttons fill by it and the display answers (deck.jsx, dots.jsx).
  const dragX = useSharedValue(0);
  const dragY = useSharedValue(0);
  const [drag] = useState(() => ({ x: dragX, y: dragY }));
  const display = useRef(null);
  const { ask, note, askText } = useSheet();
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
    onChange((h) => markDone(h, task.id, !task.done));
    try {
      const { again } = await api.done(task.id, !task.done);
      // A repeating task came back on its next date.
      if (again) onRefresh();
    } catch (e) {
      haptic.warning();
      animateLayout();
      onChange((h) => markDone(h, task.id, task.done));
      note(`Couldn't change the task. ${e.message}`);
    }
  }

  /** Done from the hold sheet. A card swiped right is done through `toggle`: the deck already gave the haptic. */
  function done(task) {
    haptic.success();
    toggle(task);
  }

  /** Puts a task off to tomorrow: off today's list at once, back if the server refuses. */
  async function tomorrow(task) {
    onChange((h) => withTask(h, task.id, () => null));
    try {
      await api.tomorrow(task.id);
      note("Moved to tomorrow.");
    } catch (e) {
      haptic.warning();
      note(`Couldn't move it. ${e.message}`);
      onRefresh();
    }
  }

  /**
   * Executes a task on one of your computers, with the choice from the Execute sheet (handoff.jsx; asked here when
   * none came with it): off your cards at once, back if it doesn't go.
   */
  async function run(task, choice) {
    const chosen = choice ?? await execute.choose(task);
    if (!chosen) return;
    const busy = (running) => onChange((h) => withTask(h, task.id, (t) => ({ ...t, running })));
    busy(true);
    if (await execute.start(task, chosen)) onRefresh();
    else busy(false);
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

  /** A new task through the planner's quick add ("call Anna fri 10:00 #work !high"), planned for today. */
  async function add() {
    if (sending) return;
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
      haptic.success();
      animateLayout();
      await onRefresh();
    } catch (e) {
      note(`Couldn't add it. ${e.message}`);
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

  async function reply(question) {
    const value = await askText({
      title: question.title ?? `${AGENT[question.agent] ?? "The agent"} asks`,
      message: question.text,
      input: { placeholder: "Your answer", multiline: true, maxLength: 20000 },
      confirm: "Send",
    });
    if (value) answer(question, value);
  }

  const all = home?.sections.flatMap((s) => s.tasks) ?? [];
  const left = all.filter((t) => !t.done).length;
  const total = all.length;
  // The agents at work. A server from before `live`: the tasks an agent is at, without a clock.
  const live = home?.live ?? all.filter((t) => t.running).map((t) => ({ id: `task-${t.id}`, agent: t.doer ?? t.agent ?? "claude", since: null, waiting: false }));
  const overdue = home?.sections.find((s) => s.id === "overdue")?.tasks.filter((t) => !t.done).length ?? 0;
  // The cards: what's still open today, most pressing first, without what an agent is at.
  const cards = home?.sections.flatMap((s) => s.tasks.map((t) => ({
    ...t, overdue: s.id === "overdue", dueToday: s.id === "due",
    // A server from before `doer`: the task's own agent, else Claude Code.
    doer: t.doer ?? (t.agent === "human" ? "human" : (t.agent ?? "claude")),
  })))
    .filter((t) => !t.done && !t.running) ?? [];

  return (
    <View style={styles.screen}>
      <ScrollView ref={scroll} contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled" scrollEnabled={!locked}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={pull} tintColor={COLOR.mut} colors={[COLOR.accent]} progressBackgroundColor={COLOR.ctl} />}>
        <View style={styles.head}>
          <View style={styles.titleLine}>
            <DayTitle text={now.toLocaleDateString("en-GB", { weekday: "long" })} start={start} />
            <LivePill live={live} asks={home?.asks} start={start} onAnswer={answerAsk} onExecute={() => onExecute?.()} />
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
            start={start} awake={awake}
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
            <Text style={styles.emptyTitle}>All clear for today</Text>
            <Pressable accessibilityRole="button" onPress={() => onOpen("/upcoming", "Upcoming")} style={styles.retry}>
              <Text style={styles.retryText}>{"See what's next"}</Text>
            </Pressable>
          </View>)}

        {view === "cards" && home && <DayLine width={width - 2 * EDGE} events={home.events} tasks={all} live={live} onPress={() => onOpen("/calendar", "Calendar")} />}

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
  deck: { marginTop: 4 },
  dayLine: { marginTop: 34, marginBottom: 8 },
  dayHead: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 12, marginBottom: 6 },
  dayLabel: { color: COLOR.dim, fontSize: 13, fontWeight: "500" },
  dayNext: { color: COLOR.mut2, fontSize: 13, flexShrink: 1, textAlign: "right" },
  empty: { alignItems: "center", paddingVertical: 48, gap: 8 },
  emptyTitle: { color: COLOR.fg2, fontSize: 16.5, fontWeight: "500", textAlign: "center" },
  emptyText: { color: COLOR.mut2, fontSize: 14.5, textAlign: "center", lineHeight: 20 },
  retry: { minHeight: 42, paddingHorizontal: 20, borderRadius: 21, backgroundColor: COLOR.ctl, justifyContent: "center", marginTop: 6 },
  retryText: { color: COLOR.fg, fontSize: 15 },
  input: { flex: 1, color: COLOR.fg, fontSize: TYPE.body, paddingVertical: 11 },
});

/** A local "YYYY-MM-DDTHH:mm" as milliseconds. */
function stampMs(stamp) {
  const [y, m, d] = stamp.slice(0, 10).split("-").map(Number);
  const [h, min] = stamp.slice(11, 16).split(":").map(Number);
  return new Date(y, m - 1, d, h, min).getTime();
}

/** A row of dots from `from` to `to` at `y`, `gap` apart. */
function dotRow(from, to, y, gap, r, fill, key) {
  return Array.from({ length: Math.max(0, Math.floor((to - from) / gap) + 1) },
    (_, i) => <Circle key={`${key}${i}`} cx={from + i * gap} cy={y} r={r} fill={fill} />);
}

/**
 * Today on one line, under the cards: what's behind you solid, what's ahead dotted, now in navy. The calendar's
 * events sit on it as bars (dots while they're ahead), the planned tasks as marks at their times (filled once done),
 * and each agent at work as a line in its colour from when it started. Tap it for the calendar.
 */
function DayLine({ width, events, tasks, live, onPress }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const today = new Date(now);
  const at = (hour) => new Date(today.getFullYear(), today.getMonth(), today.getDate(), hour).getTime();
  const timed = (events ?? []).filter((e) => e.start?.length > 10)
    .map((e) => ({ ...e, from: stampMs(e.start), to: e.end?.length > 10 ? stampMs(e.end) : stampMs(e.start) + 30 * 60_000 }));
  const marks = tasks.filter((t) => t.plannedTime && t.planned)
    .map((t) => ({ id: t.id, done: t.done, at: stampMs(`${t.planned}T${t.plannedTime}`) }))
    .filter((m) => new Date(m.at).toDateString() === today.toDateString());
  const hours = [today.getHours(), ...timed.flatMap((e) => [new Date(e.from).getHours(), new Date(e.to).getHours() + 1]),
    ...marks.map((m) => new Date(m.at).getHours())];
  const first = Math.min(8, ...hours);
  const last = Math.min(24, Math.max(20, ...hours.map((h) => h + 1)));
  const start = at(first);
  const end = at(last);
  const pad = 4;
  const x = (ms) => pad + ((Math.min(end, Math.max(start, ms)) - start) / (end - start)) * (width - 2 * pad);
  const nowX = x(now);
  const axis = 34;
  const step = last - first > 12 ? 4 : 3;
  const labels = [];
  for (let h = Math.ceil(first / step) * step; h <= last; h += step) labels.push(h);
  const agents = (live ?? []).filter((l) => l.since);
  const next = timed.find((e) => e.from > now);
  const label = next ? `Next at ${new Date(next.from).toTimeString().slice(0, 5)}: ${next.title}`
    : timed.length ? "Nothing more on the calendar" : "Nothing on the calendar";
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`Your day. ${label}. Open the calendar`} onPress={onPress}
      style={({ pressed }) => [styles.dayLine, pressed && styles.headPressed]}>
      <View style={styles.dayHead}>
        <Text style={styles.dayLabel}>Your day</Text>
        <Text numberOfLines={1} style={styles.dayNext}>{label}</Text>
      </View>
      <Svg width={width} height={64}>
        {/* The day itself: solid behind you, dotted ahead. */}
        <Line x1={pad} y1={axis} x2={nowX} y2={axis} stroke={COLOR.lineStrong} strokeWidth={1.5} strokeLinecap="round" />
        {dotRow(nowX + 6, width - pad, axis, 6, 1, COLOR.faint, "a")}
        {/* The calendar's events: bars once begun, dots while ahead. */}
        {timed.map((e) => {
          const a = x(e.from);
          const b = Math.max(a + 3, x(e.to));
          const split = Math.min(b, Math.max(a, nowX));
          return <G key={e.id}>
            {split > a && <Rect x={a} y={axis - 14} width={split - a} height={6} rx={3} fill={e.done ? COLOR.dim : COLOR.mut2} />}
            {b > split && dotRow(Math.max(split + 2, a + 1.5), b - 1.5, axis - 11, 4, 1.4, COLOR.mut, e.id)}
          </G>;
        })}
        {/* Each agent at work, from when it started up to now, in its colour. */}
        {agents.map((l, i) => <Line key={l.id} x1={x(l.since)} y1={axis + 8 + i * 4} x2={nowX} y2={axis + 8 + i * 4}
          stroke={AGENT_COLOR[l.agent] ?? COLOR.fg} strokeWidth={2} strokeLinecap="round" />)}
        {/* The planned tasks at their times: filled once done, a ring while still to do. */}
        {marks.map((m) => (m.done
          ? <Circle key={`t${m.id}`} cx={x(m.at)} cy={axis} r={3} fill={COLOR.fg} />
          : <Circle key={`t${m.id}`} cx={x(m.at)} cy={axis} r={3} fill={COLOR.bg} stroke={COLOR.mut} strokeWidth={1.2} />))}
        {/* Now. */}
        <Line x1={nowX} y1={axis - 20} x2={nowX} y2={axis + 16} stroke={COLOR.accent} strokeWidth={1} opacity={0.6} />
        <Circle cx={nowX} cy={axis} r={4.5} fill={COLOR.accentStrong} stroke={COLOR.accent} strokeWidth={1.5} />
        {labels.map((h) => <SvgText key={h} x={x(at(h))} y={60} fill={COLOR.dim} fontSize={11}
          textAnchor={h === first ? "start" : h === last ? "end" : "middle"}>{String(h).padStart(2, "0")}</SvgText>)}
      </Svg>
    </Pressable>
  );
}
