import { useCallback, useEffect, useRef, useState } from "react";
import { Animated, AppState, BackHandler, Easing, Linking, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import Constants from "expo-constants";
import * as SecureStore from "expo-secure-store";
import { WebView } from "react-native-webview";
import { devOrigin, nativeCallbackUrl, navigationDecision, validateOrigin } from "./navigation.cjs";
import { SignedOut, cacheHome, cachedHome, createApi, forgetAll } from "./api";
import { BlurTargetView, BlurView } from "expo-blur";
import { COLOR, ICON, Icon, SPRING, TAB_H, animateLayout, haptic, useReducedMotion } from "./theme";
import { Home } from "./home";
import { MAX_PINS, More, PAGES } from "./more";
import { HARDENED, WebPage } from "./web";
import { ListScreen } from "./lists";
import { ExecuteView } from "./execute";
import { SheetProvider, useSheet } from "./sheet";
import { ExecuteProvider } from "./handoff";
import { NewTaskProvider } from "./newtask";
import { Opening } from "./opening";
import { TaskScreen } from "./task";
import { TaskChangesProvider, useTaskChanges } from "./task-changes";
import { CalendarScreen } from "./calendar";
import { TimelineScreen } from "./timeline";
import { SessionsScreen } from "./sessions";
import { ProjectScreen, ProjectsScreen } from "./projects";
import { LockProvider, useLockOffer } from "./lock";

// A development build (Metro) may use the hosted app running on the developer's computer, over USB (adb reverse).
const origin = (__DEV__ && devOrigin(process.env.EXPO_PUBLIC_PACEDMIND_DEV_ORIGIN)) || validateOrigin(Constants.expoConfig.extra.origin);
const api = createApi(origin);
/** The pages pinned to the tab bar (ids from PAGES). */
const PINS_KEY = "pacedmind.pins";
/**
 * The planner's pages the phone shows as its own screens (lists.jsx, calendar.jsx, timeline.jsx, sessions.jsx,
 * projects.jsx), by path; a project's page (/project/<id>, without a task in its address) too. Anything else is the web page.
 */
const NATIVE = {
  "/inbox": "inbox", "/upcoming": "upcoming", "/calendar": "calendar", "/timeline": "timeline", "/sessions": "sessions", "/projects": "projects",
};
const PROJECT_PATH = /^\/project\/([^/?#]+)$/;
const TODOS_PATH = /^\/area\/([^/?#]+)\/todos$/;
const nativeKind = (path) => NATIVE[path] ?? (PROJECT_PATH.test(path) ? "project" : TODOS_PATH.test(path) ? "todos" : "web");
/** How far the page underneath moves back while another slides over it, as a share of the width. */
const BEHIND = 0.28;

/**
 * The native pages whose list a server from before them doesn't have (404/405): when it was found missing, so the
 * planner's own page opens in their place for a while (then the phone asks again, to pick up the next web deploy).
 */
const missingLists = new Map();
const ASK_AGAIN_MS = 10 * 60_000;
const recentlyMissing = (kind) => Date.now() - (missingLists.get(kind) ?? -Infinity) < ASK_AGAIN_MS;
const noteMissing = (kind) => missingLists.set(kind, Date.now());

/** A native page, or the planner's page in its place while the server hasn't its list. */
function OrWeb({ kind, url, title, origin, onClose, active, reload, children }) {
  const [missing, setMissing] = useState(() => recentlyMissing(kind));
  if (missing) {
    return (
      <View style={[styles.content, !onClose && styles.aboveTabs]}>
        <WebPage key={`${url}#${reload}`} origin={origin} url={url} title={title} onClose={onClose} active={active} />
      </View>
    );
  }
  return children(() => {
    noteMissing(kind);
    setMissing(true);
  });
}

/**
 * The app: native screens first, like a chat app. Home (today, what the agents wait for you about, a box to add a
 * task), Agents (your computers' agent threads), up to two pinned pages, and More (every page of the planner, as
 * tiles). Home, Inbox and Upcoming come from the hosted app's small mobile API and are kept on the phone, so they open
 * at once; the planner's other pages slide in over them, with a back button. Signing in happens on the hosted app's
 * page, whose cookies the API requests use.
 */
function Companion() {
  const [initial] = useState(() => cachedHome(origin));
  const [home, setHome] = useState(initial?.home ?? null);
  const [at, setAt] = useState(initial?.at ?? null);
  const [error, setError] = useState(null);
  const [signedOut, setSignedOut] = useState(false);
  const [signIn, setSignIn] = useState(`${origin}/login`);
  const [tab, setTab] = useState("home");
  // Tabs stay loaded once opened, so switching back is instant and Agents keeps streaming.
  const [opened, setOpened] = useState(() => new Set(["home"]));
  // Pages opened over the tabs, each sliding in over the one before: { key, kind, url, title, task, progress }.
  const [stack, setStack] = useState([]);
  const page = stack.length > 0;
  const blurTarget = useRef(null);
  const [pins, setPins] = useState([]);
  const [reloads, setReloads] = useState({});
  // A hidden view that loads one page of the planner after start, so the first page you open finds the web engine
  // started and the planner's scripts in its cache.
  const [warm, setWarm] = useState(false);
  const warmed = useRef(false);
  const execute = useRef({});
  const scroll = useRef(null);
  // What Home lets the tab bar do: add a task.
  const homeControls = useRef({});
  const handledCallback = useRef(null);
  const { ask } = useSheet();
  const { clear: clearTaskChanges, revision } = useTaskChanges();
  const homeRead = useRef(0);
  const { width } = useWindowDimensions();
  const reduced = useReducedMotion();
  const [fade] = useState(() => new Animated.Value(1));
  const [opening, setOpening] = useState(true);
  const endOpening = useCallback(() => setOpening(false), []);
  const intro = opening && <Opening ready={home !== null || error !== null || signedOut} onDone={endOpening} />;
  // The tab bar rises in once the opening has gone.
  const [dock] = useState(() => new Animated.Value(reduced ? 0 : 1));
  useEffect(() => {
    if (opening) return;
    Animated.spring(dock, { toValue: 0, stiffness: 200, damping: 20, mass: 1, delay: 650, useNativeDriver: true }).start();
  }, [opening, dock]);
  // Signed in and Home there: the fingerprint lock is offered once (lock.jsx).
  useLockOffer(!opening && !signedOut && home !== null, ask);

  const signOut = useCallback(() => {
    homeRead.current++;
    clearTaskChanges();
    forgetAll();
    setHome(null);
    setSignedOut(true);
  }, [clearTaskChanges]);

  const refresh = useCallback(() => {
    const read = ++homeRead.current;
    return api.home().then((next) => {
      if (read !== homeRead.current) return false;
      setHome(next);
      setAt(Date.now());
      setError(null);
      setSignedOut(false);
      cacheHome(origin, next);
      return true;
    }, (e) => {
      if (read !== homeRead.current) return false;
      if (e instanceof SignedOut) signOut();
      else setError(e.message);
      return false;
    });
  }, [signOut]);

  const change = useCallback((update) => setHome((current) => {
    const next = update(current);
    if (next) cacheHome(origin, next);
    return next;
  }), []);

  useEffect(() => { if (revision) refresh(); }, [revision, refresh]);

  const launchPending = home?.sections.some((s) => s.tasks.some((t) => t.launchPendingUntil > Date.now()));
  useEffect(() => {
    if (!launchPending) return;
    let stopped = false;
    let timer;
    function later() {
      timer = setTimeout(async () => {
        if (AppState.currentState === "active") await refresh();
        if (!stopped) later();
      }, 5_000);
    }
    later();
    return () => { stopped = true; clearTimeout(timer); };
  }, [launchPending, refresh]);

  useEffect(() => {
    refresh();
    // Back in the app after a while: fresh data.
    const subscription = AppState.addEventListener("change", (state) => { if (state === "active") refresh(); });
    return () => subscription.remove();
  }, [refresh]);

  useEffect(() => {
    if (!home || warmed.current) return;
    warmed.current = true;
    const timer = setTimeout(() => setWarm(true), 1500);
    return () => clearTimeout(timer);
  }, [home]);

  useEffect(() => {
    SecureStore.getItemAsync(PINS_KEY)
      .then((saved) => {
        const ids = JSON.parse(saved ?? "[]");
        if (Array.isArray(ids)) setPins(ids.filter((id) => PAGES.some((p) => p.id === id)).slice(-MAX_PINS));
      })
      .catch(() => {});
  }, []);

  // Signing in through the system browser (Google) comes back as pacedmind://auth/callback with a PKCE code only.
  useEffect(() => {
    let active = true;
    const finishSignIn = (url) => {
      const callback = nativeCallbackUrl(url, origin);
      if (!active || !callback || handledCallback.current === callback) return;
      handledCallback.current = callback;
      setSignedOut(true);
      setSignIn(callback);
    };
    Linking.getInitialURL().then((url) => { if (url) finishSignIn(url); }).catch(() => {});
    const subscription = Linking.addEventListener("url", ({ url }) => finishSignIn(url));
    return () => { active = false; subscription.remove(); };
  }, []);

  // Android's back: out of a tab to Home, then out of the app. Registered once, so the pages' own handlers (WebPage,
  // ListScreen, registered after it) go back in their page first; Agents' page goes back through its controls.
  const now = useRef({});
  useEffect(() => { now.current = { signedOut, page, tab, stack }; });
  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      const { signedOut: out, page: over, tab: current } = now.current;
      if (out || over) return false;
      if (current === "agents" && execute.current.back?.()) return true;
      if (current !== "home") {
        select("home");
        return true;
      }
      return false;
    });
    return () => subscription.remove();
    // select only reads refs and setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Opens a page over what's there: a task (`task`, a row from a list) or one of the planner's pages by path, as the
   * phone's own screen where it has one, unless `kind` says otherwise ("web": the planner's page itself).
   */
  function open(path, title, task, kind = task ? "task" : nativeKind(path)) {
    const progress = new Animated.Value(reduced ? 1 : 0);
    const entry = { key: `${Date.now()}`, kind, url: `${origin}${path}`, path, title, task, progress };
    setStack((s) => [...s, entry]);
    if (!reduced) Animated.spring(progress, { toValue: 1, ...SPRING }).start();
  }

  function closePage() {
    const top = now.current.stack?.at(-1);
    if (!top || top.closing) return;
    top.closing = true;
    Animated.spring(top.progress, { toValue: 0, ...SPRING, overshootClamping: true, restDisplacementThreshold: 0.02, restSpeedThreshold: 0.2 })
      .start(() => {
        setStack((s) => s.filter((e) => e !== top));
        // What you did there may have changed today.
        refresh();
      });
  }

  function select(id) {
    if (id === now.current.tab) {
      if (id === "home") {
        scroll.current?.scrollTo({ y: 0, animated: true });
        refresh();
      } else if (id === "agents") execute.current.reload?.();
      else if (id !== "more") setReloads((r) => ({ ...r, [id]: (r[id] ?? 0) + 1 }));
      return;
    }
    setOpened((set) => (set.has(id) ? set : new Set(set).add(id)));
    animateLayout();
    setTab(id);
    fade.setValue(reduced ? 1 : 0);
    Animated.timing(fade, { toValue: 1, duration: 240, easing: Easing.bezier(0.2, 0.8, 0.2, 1), useNativeDriver: true }).start();
  }

  function hold(p) {
    haptic.hold();
    const pinned = pins.includes(p.id);
    const save = (next) => {
      setPins(next);
      SecureStore.setItemAsync(PINS_KEY, JSON.stringify(next)).catch(() => {});
    };
    const dropped = !pinned && pins.length >= MAX_PINS ? PAGES.find((x) => x.id === pins[0]) : null;
    ask({
      title: p.label,
      message: pinned ? "Pinned to the tab bar." : dropped ? `${dropped.label} leaves the tab bar to make room.` : "Keep it one tap away in the tab bar.",
      actions: [pinned
        ? { text: "Unpin from the tab bar", onPress: () => {
          save(pins.filter((id) => id !== p.id));
          // Its tab goes with it: from that page you land on Home.
          if (tab === p.id) select("home");
        } }
        : { text: "Pin to the tab bar", primary: true, onPress: () => save([...pins, p.id].slice(-MAX_PINS)) }],
    });
  }

  function agentsMenu() {
    const { reload, switchComputer, forget, host } = execute.current;
    if (!reload) return;
    haptic.hold();
    ask({
      title: "Execute",
      message: `Using ${host}`,
      actions: [
        { text: "Reload", primary: true, onPress: reload },
        { text: "Use another computer", onPress: switchComputer },
        { text: "Forget this computer", destructive: true, onPress: forget },
      ],
    });
  }

  if (signedOut) {
    return (
      <SafeAreaView style={styles.screen}>
        <StatusBar style="light" />
        <WebPage key={signIn} origin={origin} url={signIn} title="Sign in" bare onUrl={(url) => {
          // Signed in once the planner shows a page of its own (it sends a signed-in visitor on from /login).
          if (!/^\/(login|auth|oauth)(\/|$)/.test(new URL(url).pathname)) refresh();
        }} />
        {intro}
      </SafeAreaView>
    );
  }

  const pinned = pins.map((id) => PAGES.find((p) => p.id === id)).filter(Boolean);
  const tabs = [
    { id: "home", label: "Home", icon: ICON.home },
    { id: "agents", label: "Execute", icon: ICON.terminal },
    ...pinned.map((p) => ({ id: p.id, label: p.label, icon: p.icon })),
    { id: "more", label: "More", icon: ICON.grid },
  ];
  const shown = (id) => [styles.content, tab !== id && styles.hidden, tab === id && {
    opacity: fade, transform: [{ scale: fade.interpolate({ inputRange: [0, 1], outputRange: [0.985, 1] }) }],
  }];
  // The page under the one at `i` moves back and darkens as it slides in.
  const behind = (i) => stack[i].progress.interpolate({ inputRange: [0, 1], outputRange: [0, -width * BEHIND] });
  const shade = (i) => stack[i].progress.interpolate({ inputRange: [0, 1], outputRange: [0, 0.5] });
  const openWeb = (path, name) => open(path, name, null, "web");
  const screen = (kind, { title, url, path, key, task, active, reload = 0, onClose }) => {
    const common = { origin, api, onOpen: open, onSignedOut: signOut, active, reload: reload + revision, onClose };
    if (kind === "task") return <TaskScreen task={task} {...common} onOpenWeb={openWeb} onChanged={refresh} />;
    if (kind === "calendar" || kind === "timeline") {
      const Screen = kind === "calendar" ? CalendarScreen : TimelineScreen;
      return <OrWeb kind={kind} url={url} title={title} origin={origin} onClose={onClose} active={active} reload={reload}>
        {(onMissing) => <Screen {...common} onMissing={onMissing} />}
      </OrWeb>;
    }
    // On a server without their answers yet, these show the planner's page in their place (PageFrame in sessions.jsx).
    if (kind === "sessions") return <SessionsScreen {...common} url={url} title={title} onOpenWeb={openWeb} />;
    if (kind === "projects") return <ProjectsScreen {...common} url={url} title={title} onOpenWeb={openWeb} />;
    if (kind === "project") {
      return <ProjectScreen key={path} id={decodeURIComponent(PROJECT_PATH.exec(path)[1])} {...common} url={url} title={title} onOpenWeb={openWeb} />;
    }
    if (kind === "todos") {
      const id = decodeURIComponent(TODOS_PATH.exec(path)[1]);
      return <OrWeb kind={kind} url={url} title={title} origin={origin} onClose={onClose} active={active} reload={reload}>
        {(onMissing) => <ListScreen key={path} which="todos" name={`todos-${id}`} load={() => api.todos(id)} title={title} {...common} onMissing={onMissing} />}
      </OrWeb>;
    }
    if (kind !== "web") return <ListScreen which={kind} title={title} {...common} />;
    return <WebPage key={key} origin={origin} url={url} title={title} onClose={onClose} active={active} />;
  };

  return (
    <SafeAreaView style={styles.screen}>
      <StatusBar style="light" />
      {/* Inside the safe area's padding: an absolute child of the SafeAreaView itself would start under the camera. */}
      <View style={styles.content}>
        <Animated.View style={[styles.content, page && { transform: [{ translateX: behind(0) }] }]}>
          <BlurTargetView ref={blurTarget} style={styles.content}>
            <Animated.View style={shown("home")}>
              <Home home={home} error={error} at={at} api={api} onRefresh={refresh} onChange={change} onOpen={open} onSignedOut={signOut} scroll={scroll}
                controls={homeControls} start={!opening} awake={tab === "home" && stack.length === 0} onExecute={() => {
                  haptic.select();
                  select("agents");
                }} />
            </Animated.View>
            {opened.has("agents") && <Animated.View style={[shown("agents"), styles.aboveTabs]}>
              <ExecuteView controls={execute} api={api} origin={origin} onSignedOut={signOut} active={tab === "agents" && !page} />
            </Animated.View>}
            {pinned.filter((p) => opened.has(p.id)).map((p) => {
              const kind = nativeKind(p.path);
              return (
                <Animated.View key={p.id} style={[shown(p.id), kind === "web" && styles.aboveTabs]}>
                  {screen(kind, { title: p.label, path: p.path, url: `${origin}${p.path}`, key: reloads[p.id] ?? 0, reload: reloads[p.id] ?? 0, active: tab === p.id && !page })}
                </Animated.View>
              );
            })}
            {opened.has("more") && <Animated.View style={shown("more")}>
              <More inbox={home?.inbox ?? 0} pins={pins} onOpen={open} onHold={hold} />
            </Animated.View>}
          </BlurTargetView>
          {/* Floating frosted glass: the tabs in a pill (the one you're on opens to its name), and + for a new task. */}
          <Animated.View pointerEvents="box-none" style={[styles.dock, { transform: [{ translateY: dock.interpolate({ inputRange: [0, 1], outputRange: [0, 110] }) }] }]}>
            <View style={styles.tabBar} accessibilityRole="tablist">
              {tab !== "agents" && <BlurView blurTarget={blurTarget} intensity={50} tint="dark"
                blurMethod="dimezisBlurViewSdk31Plus" style={StyleSheet.absoluteFill} />}
              <View style={[styles.tabTint, tab === "agents" && styles.tabSolid]} />
              {tabs.map(({ id, label, icon }) => {
                const selected = tab === id;
                const count = id === "home" ? (home?.asks?.length ?? 0) : 0;
                // A pinned page's tab: hold it to unpin it (as its tile in More does).
                const page = pinned.find((p) => p.id === id);
                return <Pressable key={id} accessibilityRole="tab" accessibilityLabel={label} accessibilityState={{ selected }}
                  onPress={() => {
                    if (!selected) haptic.select();
                    select(id);
                  }} onLongPress={id === "agents" && selected ? agentsMenu : page ? () => hold(page) : undefined}
                  accessibilityHint={page ? "Hold to unpin it from the tab bar." : undefined}
                  style={({ pressed }) => [styles.tab, selected && styles.tabOn, pressed && styles.tabPressed]}>
                  <View>
                    <Icon d={icon} size={21} color={selected ? COLOR.strong : COLOR.mut2} width={selected ? 2 : 1.7} />
                    {count > 0 && <View style={styles.badge} />}
                  </View>
                  {selected && <Text numberOfLines={1} style={styles.tabLabelOn}>{label}</Text>}
                </Pressable>;
              })}
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel="New task" onPress={() => {
              if (tab !== "home") select("home");
              homeControls.current.add?.();
            }} style={({ pressed }) => [styles.fab, pressed && styles.tabPressed]}>
              <Icon d={ICON.plus} size={22} width={1.8} color={COLOR.strong} />
            </Pressable>
          </Animated.View>
          {page && <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.shade, { opacity: shade(0) }]} />}
        </Animated.View>
        {stack.map((entry, i) => {
          const top = i === stack.length - 1;
          const x = entry.progress.interpolate({ inputRange: [0, 1], outputRange: [width, 0] });
          return (
            <Animated.View key={entry.key} pointerEvents={top && !entry.closing ? "auto" : "none"}
              style={[StyleSheet.absoluteFill, styles.page, { transform: [{ translateX: top ? x : Animated.add(x, behind(i + 1)) }] }]}>
              {screen(entry.kind, { ...entry, active: top, onClose: closePage })}
              {!top && <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.shade, { opacity: shade(i + 1) }]} />}
            </Animated.View>
          );
        })}
      </View>
      {warm && <View pointerEvents="none" style={styles.warm} importantForAccessibility="no-hide-descendants">
        <WebView {...HARDENED} source={{ uri: `${origin}/today` }} style={styles.warmView}
          onShouldStartLoadWithRequest={(request) => navigationDecision(request.url, origin) === "internal"}
          onLoadEnd={() => setTimeout(() => setWarm(false), 1000)} onError={() => setWarm(false)} />
      </View>}
      {intro}
    </SafeAreaView>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      {/* Outermost after the insets: its lock screen covers the whole app, and the sheets step aside while locked. */}
      <LockProvider>
        <SheetProvider>
          <TaskChangesProvider api={api}>
            <ExecuteProvider api={api}><NewTaskProvider api={api}><Companion /></NewTaskProvider></ExecuteProvider>
          </TaskChangesProvider>
        </SheetProvider>
      </LockProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLOR.bg },
  content: { flex: 1 },
  hidden: { display: "none" },
  page: { backgroundColor: COLOR.bg, elevation: 24, shadowColor: "#000", shadowOpacity: 0.6, shadowRadius: 16, shadowOffset: { width: -4, height: 0 } },
  shade: { backgroundColor: "#000" },
  // A view that can't scroll under the glass (a web page) stops above it.
  aboveTabs: { paddingBottom: TAB_H },
  dock: { position: "absolute", left: 0, right: 0, bottom: 0, height: TAB_H, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 10 },
  tabBar: {
    height: 54, borderRadius: 27, flexDirection: "row", alignItems: "center", paddingHorizontal: 6, gap: 2, overflow: "hidden",
    borderWidth: 1, borderColor: "rgba(255,255,255,0.07)",
    shadowColor: "#000", shadowOpacity: 0.6, shadowRadius: 16, shadowOffset: { width: 0, height: 10 }, elevation: 12,
  },
  tabTint: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(12,12,14,0.62)" },
  tabSolid: { backgroundColor: COLOR.ctl },
  tab: { height: 42, minWidth: 48, borderRadius: 21, paddingHorizontal: 13, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7 },
  tabOn: { backgroundColor: "rgba(255,255,255,0.08)", paddingRight: 16 },
  tabPressed: { opacity: 0.7, transform: [{ scale: 0.95 }] },
  tabLabelOn: { color: COLOR.strong, fontSize: 14, fontWeight: "500" },
  // Not frosted: a second live blur would cost every scrolled frame again.
  fab: {
    width: 54, height: 54, borderRadius: 27, overflow: "hidden", alignItems: "center", justifyContent: "center", backgroundColor: "rgba(22,22,25,0.94)",
    borderWidth: 1, borderColor: "rgba(255,255,255,0.07)", elevation: 12,
  },
  badge: { position: "absolute", top: -2, right: -4, width: 9, height: 9, borderRadius: 5, backgroundColor: COLOR.accent, borderWidth: 1.5, borderColor: COLOR.bg },
  warm: { position: "absolute", left: 0, bottom: 0, width: 1, height: 1, opacity: 0 },
  warmView: { width: 1, height: 1 },
});
