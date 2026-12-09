import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, BackHandler, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { SignedOut, cache, cached } from "./api";
import { AGENT, AGENT_COLOR, COLOR, EDGE, FadeIn, INSET, SURFACE, SkeletonRows, TAB_H, TYPE, haptic } from "./theme";
import { Button, Empty, Group, PageHead, Row } from "./ui";
import { useSheet } from "./sheet";
import { WebPage } from "./web";

/**
 * Whether the server has the answers these pages read (Sessions, Projects, a project), as far as this run of the app
 * found: null until it answered once. A server from before them says 404; the next web deploy brings them, so a "no"
 * is asked again after a while (`missingAt`).
 */
let serverHas = null;
let missingAt = 0;
const ASK_AGAIN_MS = 10 * 60_000;
const knownMissing = () => serverHas === false && Date.now() - missingAt < ASK_AGAIN_MS;

/**
 * The data of a native page whose answer the server may not have yet. What the phone saw last shows at once. Without
 * it, the page shows nothing until the first answer (`mode` "wait"), unless this run already found the server has it
 * (then its placeholder rows), so that on an older server the planner's own page takes its place (`mode` "web")
 * without a native page flashing first. A 410 says the thing itself is gone (`gone`, its message).
 */
export function usePageData({ origin, name, load, onSignedOut, reload = 0 }) {
  const [saved] = useState(() => cached(origin, name)?.data ?? null);
  const [data, setData] = useState(saved);
  const [error, setError] = useState(null);
  const [gone, setGone] = useState(null);
  const [missing, setMissing] = useState(() => !saved && knownMissing());
  const held = useRef(!!saved);

  const refresh = useCallback(() => load().then((next) => {
    serverHas = true;
    held.current = true;
    setData(next);
    setError(null);
    setGone(null);
    cache(origin, name, next);
  }, (e) => {
    if (e instanceof SignedOut) onSignedOut?.();
    else if ((e.status === 404 || e.status === 405) && !held.current) {
      serverHas = false;
      missingAt = Date.now();
      setMissing(true);
    } else if (e.status === 410) {
      serverHas = true;
      held.current = false;
      setData(null);
      setGone(e.message);
      cache(origin, name, null);
    } else setError(e.message);
  }), [load, origin, name, onSignedOut]);

  useEffect(() => {
    if (!missing) refresh();
  }, [refresh, reload, missing]);

  const mode = missing ? "web" : data || error || gone || serverHas ? "native" : "wait";
  return { data, setData, error, gone, mode, refresh };
}

/**
 * A native page's frame: the planner's page in its place where the server hasn't its answer (with room for the tab
 * bar when it's a tab), nothing while the first answer is on its way (a quiet spinner and the way back only if that
 * takes a while), else the page, `children()`. Android's back closes it, but the planner's page goes back in itself first.
 */
export function PageFrame({ page, origin, url, title, onClose, active, reload, children }) {
  const web = page.mode === "web";
  useEffect(() => {
    if (!active || !onClose || web) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      onClose();
      return true;
    });
    return () => subscription.remove();
  }, [active, onClose, web]);

  if (web) {
    return (
      <View style={[styles.screen, !onClose && styles.aboveTabs]}>
        <WebPage key={`${url}#${reload}`} origin={origin} url={url} title={title} onClose={onClose} active={active} />
      </View>
    );
  }
  if (page.mode === "wait") {
    return (
      <View style={styles.screen}>
        <FadeIn delay={700} style={styles.wait}>
          <ActivityIndicator color={COLOR.mut} />
          {onClose ? <Button kind="quiet" small label="Back" onPress={onClose} /> : null}
        </FadeIn>
      </View>
    );
  }
  return <View style={styles.screen}>{children()}</View>;
}

/** Pull to refresh, the app's one look for it. */
export function usePull(refresh) {
  const [refreshing, setRefreshing] = useState(false);
  const pull = useCallback(async () => {
    setRefreshing(true);
    await refresh();
    setRefreshing(false);
  }, [refresh]);
  return <RefreshControl refreshing={refreshing} onRefresh={pull} tintColor={COLOR.mut} colors={[COLOR.accent]} progressBackgroundColor={COLOR.ctl} />;
}

/** The time now, again every `every` ms (a minute unless said) while `on`, for "how long" and "when". */
export function useNow(on, every = 60_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const timer = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(timer);
  }, [on, every]);
  return now;
}

/** A length of time: "under a minute", "12 min", "2 h 5 min", "3 days". */
function span(ms) {
  const min = Math.max(0, Math.round(ms / 60_000));
  if (min < 1) return "under a minute";
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h${h < 10 && min % 60 ? ` ${min % 60} min` : ""}`;
  const d = Math.floor(h / 24);
  return d === 1 ? "1 day" : `${d} days`;
}

/** When something happened: its time today, "Yesterday", the weekday this week, else its date. */
function when(ms, now) {
  if (!ms) return null;
  const at = new Date(ms);
  const day = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(new Date(now)) - day(at)) / 86_400_000);
  if (days <= 0) return at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (days === 1) return "Yesterday";
  if (days < 7) return at.toLocaleDateString("en-GB", { weekday: "short" });
  return at.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

const OUTCOME = { done: "Done", partial: "Partly done", blocked: "Blocked" };
const ENDED = { done: "Done", closed: "Closed", failed: "Failed", finished: "Finished" };
/** The run lines' scale: the longest session at work, or half an hour while every one is shorter. */
const RUN_SCALE = 30 * 60_000;

const pad2 = (n) => String(n).padStart(2, "0");
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const agentName = (s) => AGENT[s.agent] ?? s.agent;

/** A colour dot at a row's start: the project's, an agent's. */
export const Dot = ({ color }) => <View style={[styles.dot, { backgroundColor: color ?? COLOR.faint }]} />;

/**
 * A page's numbers under its title, big and thin, each with what it counts under it: "12 projects", "2 waiting for
 * you". `tone` "accent" (navy: what waits for you) or "danger" (late) colours a number.
 */
export function Stats({ items }) {
  return (
    <View style={styles.stats}>
      {items.filter(Boolean).map((s) => (
        <View key={s.label} style={styles.stat} accessible accessibilityLabel={`${s.value} ${s.label}`}>
          <Text style={[styles.statValue, s.tone === "accent" && styles.accent, s.tone === "danger" && styles.danger]}>{s.value}</Text>
          <Text style={styles.statLabel}>{s.label}</Text>
        </View>
      ))}
    </View>
  );
}

/** A session's line for the hold sheet: its project and agent, and how its report says it went. */
function line(s) {
  const r = s.report;
  return [
    s.task?.project,
    agentName(s),
    r && r.outcome !== "done" ? OUTCOME[r.outcome] : null,
    r?.questions ? plural(r.questions, "question", "questions") : null,
  ].filter(Boolean).join(" · ");
}

/** How long a session at work has been at it, a stopwatch that counts while the page shows: "12:05", "1:12:05". */
function Elapsed({ from, on }) {
  const now = useNow(on, 1000);
  const s = Math.max(0, Math.floor((now - from) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor(s / 60) % 60;
  const text = h ? `${h}:${pad2(m)}:${pad2(s % 60)}` : `${m}:${pad2(s % 60)}`;
  return <Text style={styles.elapsed} accessibilityLabel={`At it for ${span(now - from)}`}>{text}</Text>;
}

/**
 * The time a session at work has run, as a solid line in its agent's colour (solid: it's happening), as long against
 * the row as its time against the longest at work (or half an hour). It grows while the page shows.
 */
function RunLine({ from, oldest, color, on }) {
  const now = useNow(on, 10_000);
  const share = Math.min(1, Math.max(0.02, (now - from) / Math.max(RUN_SCALE, now - oldest)));
  return (
    <View style={styles.runLine}>
      <View style={[styles.run, { width: `${Math.round(share * 1000) / 10}%`, backgroundColor: color ?? COLOR.fg }]} />
    </View>
  );
}

/**
 * A session as a row, the same in every group: its colour dot, its task's title, its project and agent. At work
 * (`kind` "running"): the agent's colour, what it waits for you about (navy) or said last, a solid line for the time
 * it has run and a stopwatch. Ended ("waiting" for your review, or "earlier"): its report's first line, how it went,
 * how long it ran and, at its end, when it ended.
 */
function SessionRow({ s, kind, now, oldest, on, last, onPress, onLongPress }) {
  const title = s.title ?? "A session";
  const common = { last, label: title, title, onPress, onLongPress };
  if (kind === "running") {
    const where = `${agentName(s)}${s.computer ? ` on ${s.computer}` : ""}`;
    return (
      <Row {...common} start={<Dot color={AGENT_COLOR[s.agent]} />}
        meta={[s.task?.project, where, s.status === "starting" && "starting"].filter(Boolean).join(" · ")}
        end={s.startedAt ? <Elapsed from={s.startedAt} on={on} /> : null}>
        {s.waits ? <Text numberOfLines={1} style={styles.waits}>{s.waits}</Text>
          : s.latest ? <Text numberOfLines={1} style={styles.latest}>{s.latest}</Text> : null}
        {s.startedAt ? <RunLine from={s.startedAt} oldest={oldest} color={AGENT_COLOR[s.agent]} on={on} /> : null}
      </Row>
    );
  }
  const r = s.report;
  const outcome = r ? OUTCOME[r.outcome] ?? "Reported" : kind === "waiting" ? "No report" : ENDED[s.status] ?? "Ended";
  const ran = s.startedAt && s.endedAt && s.endedAt > s.startedAt ? span(s.endedAt - s.startedAt) : null;
  return (
    <Row {...common} start={<Dot color={s.task?.color} />} meta={[s.task?.project, agentName(s)].filter(Boolean).join(" · ")}
      end={when(s.endedAt, now)}>
      {r?.summary ? <Text numberOfLines={kind === "waiting" ? 2 : 1} style={styles.summary}>{r.summary}</Text> : null}
      <Text numberOfLines={1} style={styles.outcome}>
        <Text style={styles.outcomeWord}>{outcome}</Text>
        {ran ? ` · ran ${ran}` : ""}
        {r?.questions ? <Text style={kind === "waiting" ? styles.waits : null}>{` · ${plural(r.questions, "question", "questions")}`}</Text> : null}
      </Text>
    </Row>
  );
}

/**
 * Sessions as the phone's own screen (src/server/mobile.ts mobileSessions): how many wait for you and how many are at
 * work, in big numbers; then the ones finished and waiting for your review, with their report's first line and how
 * they went; the agents at work, each in its own colour, with what it waits for you about (navy) or said last, the
 * time it has run as a solid line and a stopwatch; and the last that ended, with how they went. A row opens its task;
 * holding it also offers the session's page in the planner, with the report in full.
 */
export function SessionsScreen({ origin, api, url, title = "Sessions", onOpen, onOpenWeb, onClose, onSignedOut, active = true, reload = 0 }) {
  const load = useCallback(() => api.sessions(), [api]);
  const page = usePageData({ origin, name: "sessions", load, onSignedOut, reload });
  const refreshControl = usePull(page.refresh);
  const { ask } = useSheet();
  const now = useNow(active);
  const web = onOpenWeb ?? ((path, name) => onOpen(path, name));

  function open(s) {
    if (s.task) onOpen(s.task.href, s.task.key, s.task);
    else web(s.href, title);
  }

  function hold(s) {
    haptic.hold();
    ask({
      title: s.title ?? "A session",
      message: line(s) || undefined,
      actions: [
        ...(s.task ? [{ text: "Open the task", primary: true, onPress: () => onOpen(s.task.href, s.task.key, s.task) }] : []),
        { text: "Open the session in the planner", onPress: () => web(s.href, title) },
      ],
    });
  }

  return (
    <PageFrame page={page} origin={origin} url={url} title={title} onClose={onClose} active={active} reload={reload}>
      {() => {
        const { data, error } = page;
        const waiting = data?.waiting ?? [];
        const running = data?.running ?? [];
        const earlier = data?.earlier ?? [];
        const oldest = Math.min(now, ...running.map((s) => s.startedAt ?? now));
        const busy = waiting.length > 0 || running.length > 0;
        const rows = (list, kind) => list.map((s, i) => (
          <SessionRow key={s.id} s={s} kind={kind} now={now} oldest={oldest} on={active} last={i === list.length - 1}
            onPress={() => open(s)} onLongPress={() => hold(s)} />
        ));
        return (
          <ScrollView contentContainerStyle={styles.scroll} refreshControl={refreshControl}>
            {/* Opened from More: the way back over the title; as a tab, the title alone. */}
            <PageHead title={title} subtitle={data && !busy ? "Nothing waits for you" : null} onBack={onClose}>
              {data && busy ? <Stats items={[
                { value: waiting.length, label: "waiting for you", tone: waiting.length ? "accent" : null },
                { value: running.length, label: "at work" },
              ]} /> : null}
              {error && data ? <Text style={styles.stale} accessibilityLiveRegion="polite">{error}</Text> : null}
            </PageHead>
            {!data && error ? <Empty title="Couldn't load your sessions" text={error} action="Try again" onAction={page.refresh} /> : null}
            {!data && !error ? <View style={styles.loading}><SkeletonRows rows={6} /></View> : null}

            {waiting.length > 0 && <Group label="Waiting for you" count={waiting.length}>{rows(waiting, "waiting")}</Group>}
            {running.length > 0 && <Group label="At work" count={running.length}>{rows(running, "running")}</Group>}
            {earlier.length > 0 && <Group label="Earlier">{rows(earlier, "earlier")}</Group>}

            {data && !waiting.length && !running.length && !earlier.length
              ? <Empty title="No sessions yet" text="Execute a task on one of your computers, and its session shows here." /> : null}
          </ScrollView>
        );
      }}
    </PageFrame>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLOR.bg },
  // The planner's page as a tab stops above the tab bar, as App's web tabs do.
  aboveTabs: { paddingBottom: TAB_H },
  wait: { flex: 1, alignItems: "center", justifyContent: "center", gap: 18, paddingBottom: TAB_H },
  scroll: { paddingHorizontal: EDGE, paddingTop: 18, paddingBottom: TAB_H + 40 },
  stale: { color: COLOR.dim, fontSize: TYPE.meta, marginTop: 8 },
  loading: { ...SURFACE, paddingHorizontal: INSET, paddingVertical: 4 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  accent: { color: COLOR.accent },
  danger: { color: COLOR.danger },
  stats: { flexDirection: "row", flexWrap: "wrap", columnGap: 30, rowGap: 12, marginTop: 16 },
  stat: { gap: 2 },
  // Big thin numbers, as the page's title is light.
  statValue: { color: COLOR.strong, fontSize: 34, lineHeight: 38, fontWeight: "200", letterSpacing: -0.8, fontVariant: ["tabular-nums"] },
  statLabel: { color: COLOR.dim, fontSize: TYPE.meta, fontWeight: "500" },
  summary: { color: COLOR.mut, fontSize: 14, lineHeight: 19 },
  latest: { color: COLOR.dim, fontSize: TYPE.meta },
  outcome: { color: COLOR.dim, fontSize: TYPE.meta, marginTop: 1 },
  outcomeWord: { color: COLOR.fg2, fontWeight: "500" },
  // What an agent at work waits for you about: navy, the planner's colour for what needs you now.
  waits: { color: COLOR.accent, fontSize: TYPE.meta, fontWeight: "500" },
  elapsed: { color: COLOR.mut2, fontSize: 14, fontVariant: ["tabular-nums"] },
  runLine: { height: 2, marginTop: 7, flexDirection: "row" },
  run: { height: 2, borderRadius: 1 },
});
