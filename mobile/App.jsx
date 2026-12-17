import { useCallback, useEffect, useRef, useState } from "react";
import { Animated, AppState, BackHandler, Easing, Linking, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import Constants from "expo-constants";
import * as SecureStore from "expo-secure-store";
import { WebView } from "react-native-webview";
import { devOrigin, nativeCallbackUrl, navigationDecision, validateOrigin } from "./navigation.cjs";
import { SignedOut, cacheHome, cachedHome, createApi, forgetAll } from "./api";
import { BlurTargetView, BlurView } from "expo-blur";
import { COLOR, EDGE, GLASS, HAIRLINE, ICON, Icon, SPRING, TAB_H, animateLayout, haptic, useReducedMotion } from "./theme";
import { Home } from "./home";
import { Menu } from "./menu";
import { MAX_PINS, More, PAGES } from "./more";
import { RoundButton, SCRIM_WITH_BAR, Scrims } from "./ui";
import { HARDENED, WebPage } from "./web";
import { ListScreen } from "./lists";
import { NoteScreen, NotesTab, forgetDrafts } from "./notes";
import { ExecuteView } from "./execute";
import { SheetProvider, useSheet } from "./sheet";
import { ExecuteProvider } from "./handoff";
import { NewTaskProvider } from "./newtask";
import { TabBar } from "./tabbar";
import { VoiceNote } from "./voice";
import { Opening } from "./opening";
import { TaskScreen } from "./task";
import { TaskChangesProvider, useTaskChanges } from "./task-changes";
import { CalendarScreen } from "./calendar";
import { TimelineScreen } from "./timeline";
import { SessionsScreen } from "./sessions";
import { AreaScreen, ProjectScreen, ProjectsScreen } from "./projects";
import { LockProvider, useLockOffer } from "./lock";

// A development build (Metro) may use the hosted app running on the developer's computer, over USB (adb reverse).
const origin = (__DEV__ && devOrigin(process.env.EXPO_PUBLIC_PACEDMIND_DEV_ORIGIN)) || validateOrigin(Constants.expoConfig.extra.origin);
const api = createApi(origin);
/** The pages pinned to the tab bar (ids from PAGES). */
const PINS_KEY = "pacedmind.pins";
/** What Home shows over today's tasks: "text" (the date and what's left) or "dots" (the dot display). */
const HERO_KEY = "pacedmind.homeHero";
/**
 * The planner's pages the phone shows as its own screens (lists.jsx, calendar.jsx, timeline.jsx, sessions.jsx,
 * projects.jsx), by path; a project's page (/project/<id>, without a task in its address) too. Anything else is the web page.
 */
const NATIVE = {
  "/inbox": "inbox", "/upcoming": "upcoming", "/calendar": "calendar", "/timeline": "timeline", "/sessions": "sessions", "/projects": "projects",
};
const PROJECT_PATH = /^\/project\/([^/?#]+)$/;
const TODOS_PATH = /^\/area\/([^/?#]+)\/todos$/;
const AREA_PATH = /^\/area\/([^/?#]+)$/;
const nativeKind = (path) => NATIVE[path]
  ?? (PROJECT_PATH.test(path) ? "project" : TODOS_PATH.test(path) ? "todos" : AREA_PATH.test(path) ? "area" : "web");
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
 * The app: native screens first, like a chat app. Home (today, what the agents wait for you about), Notes (what you
 * wrote down before it was a task), Execute (your computers' agent threads), up to two pinned pages, and More (every
 * page of the planner, as tiles). Over them float the app's own controls, in glass on black: a round menu button at
 * the top left, whose menu frosts the whole screen over (menu.jsx); at the foot the tabs as bare icons, and over them
 * a bar that adds a task on Home and writes a note on Notes. Home, Notes, Inbox and
 * Upcoming come from the hosted app's small mobile API and are kept on the phone, so they open at once; the planner's
 * other pages slide in over them, with a back button. Signing in happens on the hosted app's page, whose cookies the
 * API requests use.
 */
/** The sides the app's frame keeps clear itself; the top is each page's own (see Companion). */
const EDGES = ["bottom", "left", "right"];

function Companion() {
  const insets = useSafeAreaInsets();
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
  const [hero, setHero] = useState("text");
  // The menu: mounted while it shows, and how far it's open (the controls under it fade as it comes).
  const [menuOpen, setMenuOpen] = useState(false);
  const [menu] = useState(() => new Animated.Value(0));
  const [reloads, setReloads] = useState({});
  // A hidden view that loads one page of the planner after start, so the first page you open finds the web engine
  // started and the planner's scripts in its cache.
  const [warm, setWarm] = useState(false);
  const warmed = useRef(false);
  const execute = useRef({});
  const scroll = useRef(null);
  // What Home lets the bar at the foot do: add a task. And Notes: write a note.
  const homeControls = useRef({});
  const notesControls = useRef({});
  // Counts the changes to notes made on a note's page, so the Notes tab reads them again.
  const [notesChanged, setNotesChanged] = useState(0);
  // The voice note being recorded, over everything.
  const [voice, setVoice] = useState(false);
  const handledCallback = useRef(null);
  const { ask } = useSheet();
  const { clear: clearTaskChanges, revision } = useTaskChanges();
  const homeRead = useRef(0);
  const { width, height } = useWindowDimensions();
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
    forgetDrafts();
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
    SecureStore.getItemAsync(HERO_KEY).then((saved) => { if (saved === "dots") setHero("dots"); }).catch(() => {});
  }, []);

  function chooseHero(next) {
    haptic.select();
    setHero(next);
    SecureStore.setItemAsync(HERO_KEY, next).catch(() => {});
  }

  function openMenu() {
    haptic.select();
    setMenuOpen(true);
    // Unhurried: the frost comes over the page as the menu slides in, slower at its end.
    Animated.timing(menu, { toValue: 1, duration: reduced ? 1 : 460, easing: Easing.bezier(0.22, 1, 0.36, 1), useNativeDriver: true }).start();
  }

  function closeMenu() {
    Animated.timing(menu, { toValue: 0, duration: reduced ? 1 : 300, easing: Easing.bezier(0.4, 0, 0.6, 1), useNativeDriver: true })
      .start(({ finished }) => { if (finished) setMenuOpen(false); });
  }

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
  useEffect(() => { now.current = { signedOut, page, tab, stack, menuOpen }; });
  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      const { signedOut: out, page: over, tab: current, menuOpen: inMenu } = now.current;
      if (out || over) return false;
      if (inMenu) {
        closeMenu();
        return true;
      }
      if (current === "agents" && execute.current.back?.()) return true;
      if (current !== "home") {
        select("home");
        return true;
      }
      return false;
    });
    return () => subscription.remove();
    // select and closeMenu only read refs and setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Opens a page over what's there: a task (`task`, a row from a list) or one of the planner's pages by path, as the
   * phone's own screen where it has one, unless `kind` says otherwise ("web": the planner's page itself).
   */
  function open(path, title, task, kind = task ? "task" : nativeKind(path), from = null) {
    const progress = new Animated.Value(reduced ? 1 : 0);
    // `from` is where on the screen the page comes out of (a note's card): it grows from there instead of sliding in.
    const entry = { key: `${Date.now()}`, kind, url: `${origin}${path}`, path, title, task, progress, from: reduced ? null : from };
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
  const places = [
    { id: "home", label: "Home", icon: ICON.home },
    { id: "notes", label: "Notes", icon: ICON.note },
    { id: "agents", label: "Execute", icon: ICON.terminal },
    { id: "more", label: "More", icon: ICON.grid },
  ];
  const tabs = [places[0], places[1], places[2], ...pinned.map((p) => ({ id: p.id, label: p.label, icon: p.icon })), places[3]];
  // The app's own screens have the menu's button floating over them; Execute and the planner's own pages keep their top.
  const floats = tab === "home" || tab === "notes" || tab === "more" || pinned.some((p) => p.id === tab && nativeKind(p.path) !== "web");
  // A voice note's conversation with an agent, in Agents on the computer it runs on.
  function openConversation(link) {
    if (!execute.current.openThread?.(link.origin, link.environmentId, link.threadId, link.computer, link.computerId)) return false;
    setStack([]);
    select("agents");
    return true;
  }
  // A task a note lists, as the lists' rows open one.
  const openTask = (t) => open(t.href, t.key, { id: t.id, key: t.key, title: t.title, done: t.done, href: t.href });
  const noteChanged = () => {
    setNotesChanged((n) => n + 1);
    // Tasks made from a note may be today's.
    refresh();
  };
  // Every tab's page keeps the fade, the hidden ones too: a value no view uses any more stops its animation, and
  // the page that mounts in the same pass would stay at zero.
  const shown = (id) => [styles.content, tab !== id && styles.hidden, {
    opacity: fade, transform: [{ scale: fade.interpolate({ inputRange: [0, 1], outputRange: [0.985, 1] }) }],
  }];
  // The page under the one at `i` moves back and darkens as it slides in; under one that grows out of a card it stays.
  const behind = (i) => (stack[i].from ? 0 : stack[i].progress.interpolate({ inputRange: [0, 1], outputRange: [0, -width * BEHIND] }));
  // A page that grows out of a card: from the card's place and width to the whole screen, there at once.
  const grown = (entry) => {
    const small = Math.min(1, entry.from.width / width);
    return {
      opacity: entry.progress.interpolate({ inputRange: [0, 0.28], outputRange: [0, 1], extrapolate: "clamp" }),
      transform: [
        { translateX: entry.progress.interpolate({ inputRange: [0, 1], outputRange: [entry.from.x - ((1 - small) * width) / 2, 0] }) },
        { translateY: entry.progress.interpolate({ inputRange: [0, 1], outputRange: [entry.from.y - ((1 - small) * height) / 2, 0] }) },
        { scale: entry.progress.interpolate({ inputRange: [0, 1], outputRange: [small, 1] }) },
      ],
    };
  };
  const shade = (i) => stack[i].progress.interpolate({ inputRange: [0, 1], outputRange: [0, 0.5] });
  const openWeb = (path, name) => open(path, name, null, "web");
  const screen = (kind, { title, url, path, key, task, active, reload = 0, onClose }) => {
    const common = { origin, api, onOpen: open, onSignedOut: signOut, active, reload: reload + revision, onClose };
    if (kind === "task") return <TaskScreen task={task} {...common} onOpenWeb={openWeb} onChanged={refresh} />;
    if (kind === "note") return <NoteScreen note={task} api={api} origin={origin} onClose={onClose} onOpenTask={openTask} onThread={openConversation} onSignedOut={signOut} onChanged={noteChanged} active={active} />;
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
    if (kind === "area") {
      return <AreaScreen key={path} id={decodeURIComponent(AREA_PATH.exec(path)[1])} {...common} url={url} title={title} onOpenWeb={openWeb} />;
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
    <SafeAreaView edges={EDGES} style={styles.screen}>
      <StatusBar style="light" />
      {/* Edge to edge at the top: the pages keep clear of the status bar themselves (`insets.top`), so the menu's
          frost and a page's shade go under it, as the system's own apps do. */}
      <View style={styles.content}>
        <Animated.View style={[styles.content, page && { transform: [{ translateX: behind(0) }] }]}>
          <BlurTargetView ref={blurTarget} style={[styles.content, { paddingTop: insets.top }]}>
            <Animated.View style={shown("home")}>
              <Home home={home} error={error} at={at} api={api} origin={origin} onRefresh={refresh} onChange={change} onOpen={open} onSignedOut={signOut} scroll={scroll}
                controls={homeControls} start={!opening} awake={tab === "home" && stack.length === 0 && !menuOpen} hero={hero} onExecute={() => {
                  haptic.select();
                  select("agents");
                }} />
            </Animated.View>
            {opened.has("notes") && <Animated.View style={shown("notes")}>
              <NotesTab origin={origin} api={api} controls={notesControls} reload={(reloads.notes ?? 0) + notesChanged} onSignedOut={signOut}
                onOpenNote={(n, from) => open(`/notes/${n.id}`, "Note", n, "note", from)} />
              <Scrims bottom={SCRIM_WITH_BAR} />
            </Animated.View>}
            {opened.has("agents") && <Animated.View style={[shown("agents"), styles.aboveTabs]}>
              <ExecuteView controls={execute} api={api} origin={origin} onSignedOut={signOut} active={tab === "agents" && !page} />
            </Animated.View>}
            {pinned.filter((p) => opened.has(p.id)).map((p) => {
              const kind = nativeKind(p.path);
              return (
                <Animated.View key={p.id} style={[shown(p.id), kind === "web" && styles.aboveTabs]}>
                  {screen(kind, { title: p.label, path: p.path, url: `${origin}${p.path}`, key: reloads[p.id] ?? 0, reload: reloads[p.id] ?? 0, active: tab === p.id && !page })}
                  {kind !== "web" && <Scrims />}
                </Animated.View>
              );
            })}
            {opened.has("more") && <Animated.View style={shown("more")}>
              <More inbox={home?.inbox ?? 0} pins={pins} onOpen={open} onHold={hold} hero={hero} onHero={chooseHero} />
              <Scrims />
            </Animated.View>}
          </BlurTargetView>
          {/* The app's own controls, floating over the page in glass; they fade as the menu comes over them. */}
          <Animated.View pointerEvents="box-none" style={[StyleSheet.absoluteFill, { top: insets.top, opacity: menu.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }) }]}>
            {floats && <RoundButton icon={ICON.menu} label="Menu" size={46} onPress={openMenu} style={styles.menuButton} />}
            {(tab === "more" || tab === "notes") && <View pointerEvents="none" style={styles.tabTitle}>
              <Text accessibilityRole="header" style={styles.tabTitleText}>{tab === "more" ? "More" : "Notes"}</Text>
            </View>}
            <Animated.View pointerEvents="box-none" style={[styles.dock, { transform: [{ translateY: dock.interpolate({ inputRange: [0, 1], outputRange: [0, 150] }) }] }]}>
              {/* The bar: on Home a tap writes a task, with the keyboard up at once; on Notes it writes a note. */}
              {(tab === "home" || tab === "notes") && <Pressable accessibilityRole="button" accessibilityLabel={tab === "home" ? "Add a task" : "Write a note"}
                onPress={() => (tab === "home" ? homeControls.current.add?.() : notesControls.current.write?.())}
                style={({ pressed }) => [styles.composer, pressed && styles.pressed]}>
                <BlurView blurTarget={blurTarget} intensity={50} tint="dark" blurMethod="dimezisBlurViewSdk31Plus" style={StyleSheet.absoluteFill} />
                <View style={[StyleSheet.absoluteFill, styles.frost]} />
                <View style={styles.composerSide}><Icon d={tab === "home" ? ICON.plus : ICON.edit} size={tab === "home" ? 22 : 19} width={1.9} color={COLOR.fg2} /></View>
                <Text numberOfLines={1} style={styles.composerText}>{tab === "home" ? "Add a task…" : "Write a note…"}</Text>
                <Pressable accessibilityRole="button" accessibilityLabel="Record a voice note" hitSlop={4}
                  onPress={() => {
                    haptic.select();
                    setVoice(true);
                  }} style={({ pressed }) => [styles.composerSide, pressed && styles.pressed]}>
                  <Icon d={ICON.mic} size={21} width={1.8} color={COLOR.fg2} />
                </Pressable>
              </Pressable>}
              <TabBar tab={tab} full={tabs.length > 5} reduced={reduced}
                tabs={tabs.map((t) => {
                  // A pinned page's tab: hold it to unpin it (as its tile in More does).
                  const page = pinned.find((p) => p.id === t.id);
                  return {
                    ...t, count: t.id === "home" ? (home?.asks?.length ?? 0) : 0, hint: page ? "Hold to unpin it from the tab bar." : undefined,
                    onHold: t.id === "agents" && tab === t.id ? agentsMenu : page ? () => hold(page) : undefined,
                  };
                })}
                onSelect={(id) => {
                  if (id !== tab) haptic.select();
                  select(id);
                }} />
            </Animated.View>
          </Animated.View>
          {menuOpen && <Menu progress={menu} blurTarget={blurTarget} origin={origin} api={api} tabs={places} tab={tab} inbox={home?.inbox ?? 0} top={insets.top}
            onClose={closeMenu}
            onTab={(id) => {
              closeMenu();
              if (id !== tab) haptic.select();
              select(id);
            }}
            onOpen={(path, title) => {
              closeMenu();
              open(path, title);
            }}
            onNewTask={() => {
              closeMenu();
              if (tab !== "home") select("home");
              homeControls.current.add?.();
            }} />}
          {page && <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.shade, { opacity: shade(0) }]} />}
        </Animated.View>
        {stack.map((entry, i) => {
          const top = i === stack.length - 1;
          const x = entry.progress.interpolate({ inputRange: [0, 1], outputRange: [width, 0] });
          const move = entry.from ? grown(entry) : { transform: [{ translateX: x }] };
          return (
            <Animated.View key={entry.key} pointerEvents={top && !entry.closing ? "auto" : "none"}
              style={[StyleSheet.absoluteFill, styles.page, { paddingTop: insets.top }, move,
                !top && { transform: [...move.transform, { translateX: behind(i + 1) }] }]}>
              {screen(entry.kind, { ...entry, active: top, onClose: closePage })}
              {!top && <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.shade, { opacity: shade(i + 1) }]} />}
            </Animated.View>
          );
        })}
        {voice && <VoiceNote api={api} dots={hero === "dots"} onClose={(changed) => {
          setVoice(false);
          if (changed) noteChanged();
        }} onSaved={(note) => {
          setVoice(false);
          noteChanged();
          open(`/notes/${note.id}`, "Note", note, "note");
        }} onThread={(link) => {
          setVoice(false);
          noteChanged();
          openConversation(link);
        }} />}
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
            <ExecuteProvider api={api}><NewTaskProvider api={api} origin={origin}><Companion /></NewTaskProvider></ExecuteProvider>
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
  // Where a page's back button would be: the tabs' own screens leave that row empty for it.
  menuButton: { position: "absolute", top: 17, left: EDGE },
  tabTitle: { position: "absolute", top: 17, left: 80, right: 80, height: 46, alignItems: "center", justifyContent: "center" },
  tabTitleText: { color: COLOR.strong, fontSize: 17, fontWeight: "600" },
  dock: { position: "absolute", left: 0, right: 0, bottom: 0 },
  // The bar over the tabs: glass, frosted where the page shows through.
  composer: {
    marginHorizontal: EDGE, marginBottom: 10, height: 50, borderRadius: 25, flexDirection: "row", alignItems: "center", paddingHorizontal: 6, overflow: "hidden",
    borderWidth: 1, borderColor: HAIRLINE,
  },
  frost: { backgroundColor: GLASS.backgroundColor },
  composerSide: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
  composerText: { flex: 1, color: "#9a9aa0", fontSize: 16, marginLeft: 2 },
  pressed: { opacity: 0.7, transform: [{ scale: 0.96 }] },
  warm: { position: "absolute", left: 0, bottom: 0, width: 1, height: 1, opacity: 0 },
  warmView: { width: 1, height: 1 },
});
