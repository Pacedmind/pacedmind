import { useCallback, useEffect, useRef, useState } from "react";
import { Animated, AppState, BackHandler, Easing, Linking, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import Constants from "expo-constants";
import * as SecureStore from "expo-secure-store";
import { WebView } from "react-native-webview";
import { devOrigin, nativeCallbackUrl, navigationDecision, validateOrigin } from "./navigation.cjs";
import { SignedOut, cacheHome, cachedHome, createApi, forgetAll } from "./api";
import { COLOR, ICON, Icon, useReducedMotion } from "./theme";
import { Home } from "./home";
import { MAX_PINS, More, PAGES } from "./more";
import { HARDENED, WebPage } from "./web";
import { ListScreen } from "./lists";
import { ExecuteView } from "./execute";
import { SheetProvider, useSheet } from "./sheet";
import { Opening } from "./opening";

// A development build (Metro) may use the hosted app running on the developer's computer, over USB (adb reverse).
const origin = (__DEV__ && devOrigin(process.env.EXPO_PUBLIC_PACEDMIND_DEV_ORIGIN)) || validateOrigin(Constants.expoConfig.extra.origin);
const api = createApi(origin);
/** The pages pinned to the tab bar (ids from PAGES). */
const PINS_KEY = "pacedmind.pins";
/** The planner's pages the phone shows as its own screens (lists.jsx), by path. */
const NATIVE = { "/inbox": "inbox", "/upcoming": "upcoming" };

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
  const [page, setPage] = useState(null);
  const [pins, setPins] = useState([]);
  const [reloads, setReloads] = useState({});
  // A hidden view that loads one page of the planner after start, so the first page you open finds the web engine
  // started and the planner's scripts in its cache.
  const [warm, setWarm] = useState(false);
  const warmed = useRef(false);
  const execute = useRef({});
  const scroll = useRef(null);
  const handledCallback = useRef(null);
  const { ask } = useSheet();
  const { width } = useWindowDimensions();
  const reduced = useReducedMotion();
  const [slide] = useState(() => new Animated.Value(0));
  const [fade] = useState(() => new Animated.Value(1));
  const [opening, setOpening] = useState(true);
  const endOpening = useCallback(() => setOpening(false), []);
  const intro = opening && <Opening ready={home !== null || error !== null || signedOut} onDone={endOpening} />;

  const signOut = useCallback(() => {
    forgetAll();
    setHome(null);
    setSignedOut(true);
  }, []);

  const refresh = useCallback(() => api.home().then((next) => {
    setHome(next);
    setAt(Date.now());
    setError(null);
    setSignedOut(false);
    cacheHome(origin, next);
    return true;
  }, (e) => {
    if (e instanceof SignedOut) signOut();
    else setError(e.message);
    return false;
  }), [signOut]);

  const change = useCallback((update) => setHome((current) => {
    const next = update(current);
    if (next) cacheHome(origin, next);
    return next;
  }), []);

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
  useEffect(() => { now.current = { signedOut, page, tab }; });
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

  function open(path, title) {
    setPage({ url: `${origin}${path}`, list: NATIVE[path] ?? null, title, key: Date.now() });
    slide.setValue(0);
    Animated.timing(slide, { toValue: 1, duration: reduced ? 1 : 220, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }

  function closePage() {
    Animated.timing(slide, { toValue: 0, duration: reduced ? 1 : 170, easing: Easing.in(Easing.cubic), useNativeDriver: true }).start(() => {
      setPage(null);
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
    setTab(id);
    fade.setValue(reduced ? 1 : 0);
    Animated.timing(fade, { toValue: 1, duration: 130, easing: Easing.out(Easing.quad), useNativeDriver: true }).start();
  }

  function hold(p) {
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
        ? { text: "Unpin from the tab bar", onPress: () => save(pins.filter((id) => id !== p.id)) }
        : { text: "Pin to the tab bar", primary: true, onPress: () => save([...pins, p.id].slice(-MAX_PINS)) }],
    });
  }

  function agentsMenu() {
    const { reload, switchComputer, forget, host } = execute.current;
    if (!reload) return;
    ask({
      title: "Agents",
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
    { id: "agents", label: "Agents", icon: ICON.terminal },
    ...pinned.map((p) => ({ id: p.id, label: p.label, icon: p.icon })),
    { id: "more", label: "More", icon: ICON.grid },
  ];
  const shown = (id) => [styles.content, tab !== id && styles.hidden, tab === id && { opacity: fade }];

  return (
    <SafeAreaView style={styles.screen}>
      <StatusBar style="light" />
      <View style={styles.content}>
        <Animated.View style={shown("home")}>
          <Home home={home} error={error} at={at} api={api} onRefresh={refresh} onChange={change} onOpen={open} scroll={scroll} />
        </Animated.View>
        {opened.has("agents") && <Animated.View style={shown("agents")}>
          <ExecuteView controls={execute} api={api} origin={origin} onSignedOut={signOut} active={tab === "agents" && !page} />
        </Animated.View>}
        {pinned.filter((p) => opened.has(p.id)).map((p) => (
          <Animated.View key={p.id} style={shown(p.id)}>
            {NATIVE[p.path]
              ? <ListScreen which={NATIVE[p.path]} title={p.label} origin={origin} api={api} onOpen={open} onSignedOut={signOut}
                reload={reloads[p.id] ?? 0} active={tab === p.id && !page} />
              : <WebPage key={reloads[p.id] ?? 0} origin={origin} url={`${origin}${p.path}`} title={p.label} active={tab === p.id && !page} />}
          </Animated.View>
        ))}
        {opened.has("more") && <Animated.View style={shown("more")}>
          <More inbox={home?.inbox ?? 0} pins={pins} onOpen={open} onHold={hold} />
        </Animated.View>}
        <View style={styles.tabs} accessibilityRole="tablist">
          {tabs.map(({ id, label, icon }) => {
            const selected = tab === id;
            const count = id === "home" ? (home?.asks?.length ?? 0) : 0;
            return <Pressable key={id} accessibilityRole="tab" accessibilityLabel={label} accessibilityState={{ selected }}
              onPress={() => select(id)} onLongPress={id === "agents" && selected ? agentsMenu : undefined}
              android_ripple={{ color: COLOR.ctl, borderless: true, radius: 32 }} style={styles.tab}>
              <View>
                <Icon d={icon} size={23} color={selected ? COLOR.strong : COLOR.mut2} width={selected ? 2.1 : 1.8} />
                {count > 0 && <View style={styles.badge} />}
              </View>
              <Text numberOfLines={1} style={[styles.tabLabel, selected && styles.tabLabelOn]}>{label}</Text>
            </Pressable>;
          })}
        </View>
        {/* Inside the safe area's padding: an absolute child of the SafeAreaView itself would start under the camera. */}
        {page && <Animated.View style={[StyleSheet.absoluteFill, styles.page, {
          transform: [{ translateX: slide.interpolate({ inputRange: [0, 1], outputRange: [width, 0] }) }],
        }]}>
          {page.list
            ? <ListScreen which={page.list} title={page.title} origin={origin} api={api} onOpen={open} onClose={closePage} onSignedOut={signOut} />
            : <WebPage key={page.key} origin={origin} url={page.url} title={page.title} onClose={closePage} />}
        </Animated.View>}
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
  return <SafeAreaProvider><SheetProvider><Companion /></SheetProvider></SafeAreaProvider>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLOR.bg },
  content: { flex: 1 },
  hidden: { display: "none" },
  page: { backgroundColor: COLOR.bg },
  tabs: { flexDirection: "row", borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: COLOR.line2, backgroundColor: COLOR.bg },
  tab: { flex: 1, height: 60, alignItems: "center", justifyContent: "center", gap: 3 },
  tabLabel: { color: COLOR.mut2, fontSize: 11.5, fontWeight: "500" },
  tabLabelOn: { color: COLOR.strong },
  badge: { position: "absolute", top: -2, right: -4, width: 9, height: 9, borderRadius: 5, backgroundColor: COLOR.accent, borderWidth: 1.5, borderColor: COLOR.bg },
  warm: { position: "absolute", left: 0, bottom: 0, width: 1, height: 1, opacity: 0 },
  warmView: { width: 1, height: 1 },
});
