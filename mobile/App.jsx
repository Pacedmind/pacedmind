import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, BackHandler, Linking, Pressable, StyleSheet, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import Constants from "expo-constants";
import * as SecureStore from "expo-secure-store";
import { devOrigin, nativeCallbackUrl, validateOrigin } from "./navigation.cjs";
import { SignedOut, cacheHome, cachedHome, createApi, forgetHome } from "./api";
import { COLOR, ICON, Icon } from "./theme";
import { Home } from "./home";
import { MAX_PINS, More, PAGES } from "./more";
import { WebPage } from "./web";
import { ExecuteView } from "./execute";
import { SheetProvider, useSheet } from "./sheet";

// A development build (Metro) may use the hosted app running on the developer's computer, over USB (adb reverse).
const origin = (__DEV__ && devOrigin(process.env.EXPO_PUBLIC_PACEDMIND_DEV_ORIGIN)) || validateOrigin(Constants.expoConfig.extra.origin);
const api = createApi(origin);
/** The pages pinned to the tab bar (ids from PAGES). */
const PINS_KEY = "pacedmind.pins";

/**
 * The app: native screens first, like a chat app. Home (today, what waits for you, a box to add a task), Agents (your
 * computer's agent threads), up to two pinned pages, and More (every page of the planner, as tiles). Home's data comes
 * from the hosted app's small mobile API and is kept on the phone, so it opens at once; the planner's own pages open
 * over it, with a back button. Signing in happens on the hosted app's page, whose cookies the API requests use.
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
  const execute = useRef({});
  const scroll = useRef(null);
  const handledCallback = useRef(null);
  const { ask } = useSheet();

  const refresh = useCallback(() => api.home().then((next) => {
    setHome(next);
    setAt(Date.now());
    setError(null);
    setSignedOut(false);
    cacheHome(origin, next);
    return true;
  }, (e) => {
    if (e instanceof SignedOut) {
      forgetHome();
      setHome(null);
      setSignedOut(true);
    } else setError(e.message);
    return false;
  }), []);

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
  // registered after it) go back in their page first; Agents' page goes back through its controls.
  const now = useRef({});
  useEffect(() => { now.current = { signedOut, page, tab }; });
  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      const { signedOut: out, page: over, tab: current } = now.current;
      if (out || over) return false;
      if (current === "agents" && execute.current.back?.()) return true;
      if (current !== "home") {
        setTab("home");
        return true;
      }
      return false;
    });
    return () => subscription.remove();
  }, []);

  function open(path, title) {
    setPage({ url: `${origin}${path}`, title, key: Date.now() });
  }

  function closePage() {
    setPage(null);
    // What you did there may have changed today.
    refresh();
  }

  function select(id) {
    if (id === tab) {
      if (id === "home") {
        scroll.current?.scrollTo({ y: 0, animated: true });
        refresh();
      } else if (id === "agents") execute.current.reload?.();
      else if (id !== "more") setReloads((r) => ({ ...r, [id]: (r[id] ?? 0) + 1 }));
      return;
    }
    setOpened((set) => (set.has(id) ? set : new Set(set).add(id)));
    setTab(id);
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
    const { reload, forget, host } = execute.current;
    if (!reload) return;
    ask({
      title: "Agents",
      message: `Paired with ${host}`,
      actions: [{ text: "Reload", primary: true, onPress: reload }, { text: "Pair with another computer", onPress: forget }],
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
  const shown = (id) => [styles.content, (tab !== id || page) && styles.hidden];

  return (
    <SafeAreaView style={styles.screen}>
      <StatusBar style="light" />
      <View style={shown("home")}>
        <Home home={home} error={error} at={at} api={api} onRefresh={refresh} onChange={change} onOpen={open} scroll={scroll} />
      </View>
      {opened.has("agents") && <View style={shown("agents")}><ExecuteView controls={execute} /></View>}
      {pinned.filter((p) => opened.has(p.id)).map((p) => (
        <View key={p.id} style={shown(p.id)}>
          <WebPage key={reloads[p.id] ?? 0} origin={origin} url={`${origin}${p.path}`} title={p.label} active={tab === p.id && !page} />
        </View>
      ))}
      {opened.has("more") && <View style={shown("more")}>
        <More inbox={home?.inbox ?? 0} pins={pins} onOpen={open} onHold={hold} />
      </View>}
      {page && <View style={styles.content}>
        <WebPage key={page.key} origin={origin} url={page.url} title={page.title} onClose={closePage} />
      </View>}
      {!page && <View style={styles.tabs} accessibilityRole="tablist">
        {tabs.map(({ id, label, icon }) => {
          const selected = tab === id;
          return <Pressable key={id} accessibilityRole="tab" accessibilityLabel={label} accessibilityState={{ selected }}
            onPress={() => select(id)} onLongPress={id === "agents" && selected ? agentsMenu : undefined}
            android_ripple={{ color: COLOR.ctl, borderless: true, radius: 28 }} style={styles.tab}>
            <Icon d={icon} size={24} color={selected ? COLOR.strong : COLOR.dim} width={selected ? 2 : 1.8} />
          </Pressable>;
        })}
      </View>}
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
  tabs: { flexDirection: "row", borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: COLOR.line2, backgroundColor: COLOR.bg },
  tab: { flex: 1, height: 52, alignItems: "center", justifyContent: "center" },
});
