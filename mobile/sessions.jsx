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

/** The time now, again each minute while `on`, for "how long" and "when". */
function useNow(on) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, [on]);
  return now;
}

/** How long since `ms`: "just now", "12 min", "2 h 5 min", "3 days". */
function since(ms, now) {
  const min = Math.max(0, Math.round((now - ms) / 60_000));
  if (min < 1) return "just now";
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

/** A colour dot at a row's start: the project's, an agent's. */
export const Dot = ({ color }) => <View style={[styles.dot, { backgroundColor: color ?? COLOR.faint }]} />;

/** A session's line under its title: its project and agent, and how its report says it went. */
function line(s, { outcome = true } = {}) {
  const r = s.report;
  return [
    s.task?.project,
    AGENT[s.agent] ?? s.agent,
    outcome && r && r.outcome !== "done" ? OUTCOME[r.outcome] : null,
    r?.questions ? `${r.questions} ${r.questions === 1 ? "question" : "questions"}` : null,
  ].filter(Boolean).join(" · ");
}

/**
 * Sessions as the phone's own screen (src/server/mobile.ts mobileSessions): the ones finished and waiting for your
 * review, with their report's first line; the agents at work, each in its own colour, how long it has been at it and,
 * in navy, what it waits for you about; and the last that ended. A row opens its task; holding it also offers the
 * session's page in the planner, with the report in full.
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
        const subtitle = data && ([
          waiting.length && `${waiting.length} waiting for you`,
          running.length && `${running.length} at work`,
        ].filter(Boolean).join(" · ") || "Nothing waits for you");
        return (
          <ScrollView contentContainerStyle={styles.scroll} refreshControl={refreshControl}>
            {/* Opened from More: the way back over the title; as a tab, the title alone. */}
            <PageHead title={title} subtitle={subtitle} onBack={onClose}>
              {error && data ? <Text style={styles.stale} accessibilityLiveRegion="polite">{error}</Text> : null}
            </PageHead>
            {!data && error ? <Empty title="Couldn't load your sessions" text={error} action="Try again" onAction={page.refresh} /> : null}
            {!data && !error ? <View style={styles.loading}><SkeletonRows rows={6} /></View> : null}

            {waiting.length > 0 && <Group label="Waiting for you" count={waiting.length}>
              {waiting.map((s, i) => (
                <Row key={s.id} last={i === waiting.length - 1} label={s.title ?? "A session"} title={s.title ?? "A session"}
                  start={<Dot color={s.task?.color} />} meta={line(s)} end={when(s.endedAt, now)}
                  onPress={() => open(s)} onLongPress={() => hold(s)}>
                  {s.report?.summary ? <Text numberOfLines={2} style={styles.summary}>{s.report.summary}</Text>
                    : !s.report ? <Text numberOfLines={1} style={styles.meta}>No report</Text> : null}
                </Row>
              ))}
            </Group>}

            {running.length > 0 && <Group label="At work" count={running.length}>
              {running.map((s, i) => (
                <Row key={s.id} last={i === running.length - 1} label={s.title ?? "A session"} title={s.title ?? "A session"}
                  start={<Dot color={AGENT_COLOR[s.agent]} />}
                  meta={[AGENT[s.agent] ?? s.agent, s.computer && `on ${s.computer}`, s.status === "starting" && "starting"].filter(Boolean).join(" ")}
                  end={s.startedAt ? since(s.startedAt, now) : null}
                  onPress={() => open(s)} onLongPress={() => hold(s)}>
                  {s.waits ? <Text numberOfLines={1} style={styles.waits}>{s.waits}</Text>
                    : s.latest ? <Text numberOfLines={1} style={styles.meta}>{s.latest}</Text> : null}
                </Row>
              ))}
            </Group>}

            {earlier.length > 0 && <Group label="Earlier">
              {earlier.map((s, i) => (
                <Row key={s.id} last={i === earlier.length - 1} label={s.title ?? "A session"} title={s.title ?? "A session"}
                  start={<Dot color={s.task?.color} />}
                  meta={[line(s, { outcome: false }), s.report ? OUTCOME[s.report.outcome] : ENDED[s.status]].filter(Boolean).join(" · ")}
                  end={when(s.endedAt, now)} onPress={() => open(s)} onLongPress={() => hold(s)}>
                  {s.report?.summary ? <Text numberOfLines={1} style={styles.meta}>{s.report.summary}</Text> : null}
                </Row>
              ))}
            </Group>}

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
  meta: { color: COLOR.dim, fontSize: 13 },
  summary: { color: COLOR.mut, fontSize: 14, lineHeight: 19 },
  // What an agent at work waits for you about: navy, the planner's colour for what needs you now.
  waits: { color: COLOR.accent, fontSize: 13, fontWeight: "500" },
});
