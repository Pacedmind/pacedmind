import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, AppState, KeyboardAvoidingView, Linking, Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { WebView } from "react-native-webview";
import * as SecureStore from "expo-secure-store";
import { executeNavigation, executeOrigin, executePairing } from "./navigation.cjs";
import { COLOR, FadeIn, ICON, Icon, TYPE } from "./theme";
import Reanimated from "react-native-reanimated";
import { HARDENED, Loading, Progress, styles as web, useKeyboardLift } from "./web";
import { useOpenOutside, useSheet } from "./sheet";
import { Computers } from "./computers";
import { ConnectTailscale } from "./tailscale";

/** The paired computer's Execute origin (http://100.101.2.3:4321): an address, no secret. Its session is a cookie in its view. */
const EXECUTE_KEY = "pacedmind.execute.origin";
/** That computer's name, as the account lists it (paired with a code: none). */
const NAME_KEY = "pacedmind.execute.name";
/** That computer's id in the account, to ask it again when it forgot this phone (paired with a code: none). */
const ID_KEY = "pacedmind.execute.computer";
/** The computer this phone is paired with for Agents ({ origin, name, id }), or null: where a voice note's agent runs. */
export async function pairedComputer() {
  const [saved, name, id] = await Promise.all([
    SecureStore.getItemAsync(EXECUTE_KEY).catch(() => null), SecureStore.getItemAsync(NAME_KEY).catch(() => null),
    SecureStore.getItemAsync(ID_KEY).catch(() => null),
  ]);
  const origin = saved ? executeOrigin(saved) : null;
  return origin ? { origin, name: name || new URL(origin).hostname, id: id || null } : null;
}

/** A conversation's ids as T3 makes them, before one goes into an address. */
const THREAD_PART = /^[A-Za-z0-9_-]{1,100}$/;

/** How long T3's pairing page may take with a one-time code before the code counts as spent. */
const PAIR_PAGE_MS = 5000;
/** Its page itself, should the watcher below say nothing. */
const SHOW_ANYWAY_MS = 8000;

/**
 * Says when T3's app is up (its boot splash replaced) and on which path, so the phone keeps its own screen over the
 * splash and notices T3's pairing page (the computer forgot this phone). Only these two facts come back, and they
 * only decide what covers the view: the page gets nothing from the app. The page itself may say one more thing:
 * which of your computers to open instead (`{ open: [its ids] }`, from a new thread's Run on), which the phone pairs
 * with only if the account lists it, as the list of computers would.
 */
const WATCH = `(function () {
  if (window.__pacedmindWatch) return;
  window.__pacedmindWatch = true;
  var last = "";
  function check() {
    var root = document.getElementById("root");
    var first = root && root.firstElementChild;
    var state = JSON.stringify({ up: !!first && first.id !== "boot-shell", path: location.pathname });
    if (state !== last && window.ReactNativeWebView) {
      last = state;
      window.ReactNativeWebView.postMessage(state);
    }
  }
  function observe() {
    var root = document.getElementById("root");
    if (root) new MutationObserver(check).observe(root, { childList: true });
    check();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", observe, { once: true });
  else observe();
  window.addEventListener("popstate", check);
  ["pushState", "replaceState"].forEach(function (name) {
    var change = history[name];
    history[name] = function () {
      var result = change.apply(this, arguments);
      check();
      return result;
    };
  });
})();
true;`;

/**
 * Agents: the agent threads on one of your computers, in T3's own web app, which T3's server there serves on the
 * port PacedMind shares on private addresses (Settings → General → Execute on your other computers). Not paired yet,
 * it lists your computers (computers.jsx): pick one and it's asked through your account; or type the pairing code a
 * computer shows. T3 trades its one-time code for a session cookie in this view; the app keeps only the address.
 * `controls` gives the tab bar back, and once paired reload, switch (to another computer) and the computer's name.
 */
export function ExecuteView({ controls, api, origin, onSignedOut, active }) {
  // The page rises with the keyboard, so its composer stays in sight while you type.
  const { ref: liftRef, style: lifted } = useKeyboardLift(active);
  const view = useRef(null);
  // undefined while the saved address is read; null when this phone isn't paired.
  const [paired, setPaired] = useState(undefined);
  const [name, setName] = useState(null);
  const [computerId, setComputerId] = useState(null);
  // Picking another computer while paired (the view stays behind it), or typing a code.
  const [choosing, setChoosing] = useState(false);
  const [typing, setTyping] = useState(false);
  const [start, setStart] = useState(null);
  const [navigation, setNavigation] = useState(0);
  const [canGoBack, setCanGoBack] = useState(false);
  const [loading, setLoading] = useState(true);
  const [progress, setProgress] = useState(0);
  // Which view (navigation) has T3's app up: the phone's own screen covers it until then, a line along the top after.
  const [paintedAt, setPaintedAt] = useState(-1);
  const painted = paintedAt === navigation;
  // The view landed on T3's pairing page: the computer forgot this phone (PacedMind restarted there).
  const [lostAt, setLostAt] = useState(-1);
  const lost = lostAt === navigation;
  // Asking the computer again through the account, from the list of computers.
  const [again, setAgain] = useState(false);
  // Another computer the page asked to open (its ids): paired through the account, as from the list.
  const [goTo, setGoTo] = useState(null);
  const askedAgain = useRef(0);
  const lostView = useRef(-1);
  const timers = useRef({});
  const [failed, setFailed] = useState(false);
  const [link, setLink] = useState("");
  const [problem, setProblem] = useState(null);
  const { ask } = useSheet();
  const openOutside = useOpenOutside();

  useEffect(() => {
    let live = true;
    Promise.all([SecureStore.getItemAsync(EXECUTE_KEY), SecureStore.getItemAsync(NAME_KEY).catch(() => null),
      SecureStore.getItemAsync(ID_KEY).catch(() => null)])
      .then(([saved, savedName, savedId]) => {
        if (!live) return;
        const found = saved ? executeOrigin(saved) : null;
        setPaired(found);
        setName(found ? savedName : null);
        setComputerId(found ? savedId : null);
        setStart(found ? `${found}/` : null);
      })
      .catch(() => { if (live) setPaired(null); });
    return () => { live = false; };
  }, []);
  // A computer that forgot this phone is asked again through the account while Agents is on screen (it may want a
  // two-factor code), once a minute at most; otherwise the view says so and offers it.
  useEffect(() => {
    if (!lost || !active || !computerId || again || Date.now() - askedAgain.current < 60_000) return;
    askedAgain.current = Date.now();
    setAgain(true);
  }, [lost, active, computerId, again]);
  // A new view starts its own clocks.
  useEffect(() => () => {
    Object.values(timers.current).forEach(clearTimeout);
    timers.current = {};
  }, [navigation]);
  const reload = useCallback(() => {
    setFailed(false);
    setAgain(false);
    setStart(`${paired}/`);
    setNavigation((value) => value + 1);
  }, [paired]);

  useEffect(() => {
    if (!active || !failed) return;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") reload();
    });
    return () => subscription.remove();
  }, [active, failed, reload]);

  useEffect(() => {
    controls.current = {
      back: () => {
        if (typing) {
          setTyping(false);
          return true;
        }
        if (choosing || again || goTo) {
          setChoosing(false);
          setAgain(false);
          setGoTo(null);
          return true;
        }
        if (!paired || failed || !canGoBack) return false;
        view.current?.goBack();
        return true;
      },
      // One conversation (a note's or a voice note's) on the computer it runs on. On another computer than the one
      // Agents shows, Agents goes over to it: the phone has its session from when the note was handed there, and a
      // computer that forgot it since is asked again as any is.
      openThread: (at, environmentId, threadId, computer, id) => {
        const there = executeOrigin(at);
        if (!there || !THREAD_PART.test(environmentId) || !THREAD_PART.test(threadId)) return false;
        if (there !== paired) {
          pairWith(there, `${there}/${environmentId}/${threadId}`, computer || null, id || null);
          return true;
        }
        setFailed(false);
        setChoosing(false);
        setStart(`${paired}/${environmentId}/${threadId}`);
        setNavigation((value) => value + 1);
        return true;
      },
      ...(paired ? { reload, switchComputer, forget, host: name ?? new URL(paired).hostname } : {}),
    };
  });

  /**
   * Pairs this view with a computer's Execute: `url` is its pairing page, `computer` its name and `id` its id when the
   * account named it.
   */
  function pairWith(at, url, computer, id) {
    SecureStore.setItemAsync(EXECUTE_KEY, at).catch(() => {});
    if (computer) SecureStore.setItemAsync(NAME_KEY, computer).catch(() => {});
    else SecureStore.deleteItemAsync(NAME_KEY).catch(() => {});
    if (id) SecureStore.setItemAsync(ID_KEY, id).catch(() => {});
    else SecureStore.deleteItemAsync(ID_KEY).catch(() => {});
    setComputerId(id ?? null);
    setAgain(false);
    setGoTo(null);
    setProblem(null);
    setLink("");
    setFailed(false);
    setTyping(false);
    setChoosing(false);
    setName(computer ?? null);
    setPaired(at);
    setStart(url);
    setNavigation((value) => value + 1);
  }

  function connect() {
    const pairing = executePairing(link);
    if (!pairing) {
      setProblem("That isn't a pairing code from PacedMind. On your computer, open Devices at the foot of the sidebar and choose Show pairing code.");
      return;
    }
    pairWith(pairing.origin, pairing.url, null, null);
  }

  function switchComputer() {
    setTyping(false);
    setChoosing(true);
  }

  function forget() {
    ask({
      title: "Forget this computer?",
      message: "This phone stops using its agents. You can pick it again from your computers.",
      actions: [{ text: "Forget it", destructive: true, onPress: () => {
        SecureStore.deleteItemAsync(EXECUTE_KEY).catch(() => {});
        SecureStore.deleteItemAsync(NAME_KEY).catch(() => {});
        SecureStore.deleteItemAsync(ID_KEY).catch(() => {});
        setPaired(null);
        setComputerId(null);
        setName(null);
        setStart(null);
        setChoosing(false);
      } }],
    });
  }



  /** The computer forgot this phone: the effect below asks it again, or the view says so. */
  function forgotten(at) {
    lostView.current = at;
    setLostAt(at);
  }

  /** What WATCH says about the view `at`. */
  function seen(at, data) {
    let state;
    try {
      state = JSON.parse(data);
    } catch {
      return;
    }
    if (state?.chooseComputer === true) {
      switchComputer();
      return;
    }
    if (state && Array.isArray(state.open)) {
      const ids = state.open.filter((id) => typeof id === "string" && /^[0-9a-f-]{8,64}$/i.test(id)).slice(0, 20);
      if (ids.length && !ids.includes(computerId)) setGoTo(ids);
      return;
    }
    if (!state || typeof state.up !== "boolean" || typeof state.path !== "string") return;
    const clocks = timers.current;
    clearTimeout(clocks.pair);
    if (!state.up) return;
    if (state.path === "/pair" || state.path.startsWith("/pair/")) {
      // With a one-time code it trades it and moves on; without one, or once that failed, the phone is unknown there.
      if (start && start.includes("#token=")) clocks.pair = setTimeout(() => forgotten(at), PAIR_PAGE_MS);
      else forgotten(at);
      return;
    }
    clearTimeout(clocks.anyway);
    lostView.current = -1;
    setLostAt(-1);
    setPaintedAt(at);
  }

  /** Shows the page after a while even if WATCH never spoke (unless it's T3's pairing page). */
  function showAnyway(at) {
    if (timers.current.anyway) return;
    timers.current.anyway = setTimeout(() => { if (lostView.current !== at) setPaintedAt(at); }, SHOW_ANYWAY_MS);
  }

  if (paired === undefined) return <View style={styles.centered}><ActivityIndicator color={COLOR.mut} /></View>;
  if (typing) {
    return (
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={styles.content}>
        <View style={web.header}>
          <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => setTyping(false)} hitSlop={8}
            android_ripple={{ color: COLOR.ctl, borderless: true, radius: 22 }} style={web.headerButton}>
            <Icon d={ICON.back} color={COLOR.fg} size={24} />
          </Pressable>
          <Text accessibilityRole="header" style={web.headerTitle}>Pairing code</Text>
          <View style={web.headerButton} />
        </View>
        <FadeIn style={styles.pairing}>
          <Text style={styles.message}>
            On your computer, open Devices at the foot of PacedMind&apos;s sidebar and choose Show pairing code (or Settings → General →
            Execute → Pair a computer). Type it here.
          </Text>
          <TextInput
            value={link}
            onChangeText={(value) => { setLink(value); setProblem(null); }}
            placeholder="Pairing code"
            placeholderTextColor={COLOR.dim}
            autoCapitalize="characters"
            autoCorrect={false}
            autoComplete="off"
            spellCheck={false}
            autoFocus
            returnKeyType="go"
            onSubmitEditing={connect}
            accessibilityLabel="Pairing code"
            style={styles.input}
          />
          {problem && <Text style={styles.problem} accessibilityLiveRegion="polite">{problem}</Text>}
          <Pressable accessibilityRole="button" onPress={connect} style={styles.pair}>
            <Text style={styles.pairText}>Pair</Text>
          </Pressable>
        </FadeIn>
      </KeyboardAvoidingView>
    );
  }
  const list = (
    <Computers key="list" api={api} origin={origin} paired={paired} onSignedOut={onSignedOut} onCode={() => setTyping(true)}
      onPaired={pairWith} />
  );
  if (!paired) return <View style={styles.content}>{list}</View>;
  const againList = (
    <Computers key="again" api={api} origin={origin} paired={paired} onSignedOut={onSignedOut}
      onCode={() => { setAgain(false); setTyping(true); }} onPaired={pairWith} autoPair={computerId} />
  );
  const goToList = goTo && (
    <Computers key={`go-${goTo.join()}`} api={api} origin={origin} paired={paired} onSignedOut={onSignedOut}
      onCode={() => { setGoTo(null); setTyping(true); }} onPaired={pairWith} autoPair={goTo} />
  );
  return (
    <Reanimated.View ref={liftRef} style={[styles.content, lifted]}>
      <WebView
        {...HARDENED}
        key={navigation}
        ref={view}
        source={{ uri: start ?? `${paired}/` }}
        style={web.webview}
        onShouldStartLoadWithRequest={(request) => {
          const decision = executeNavigation(request.url, paired);
          if (decision === "external" && request.isTopFrame !== false) openOutside(request.url);
          return decision === "internal";
        }}
        onOpenWindow={({ nativeEvent }) => {
          if (executeNavigation(nativeEvent.targetUrl, paired) === "external") Linking.openURL(nativeEvent.targetUrl).catch(() => {});
        }}
        onNavigationStateChange={(state) => setCanGoBack(state.canGoBack)}
        onLoadStart={() => { setLoading(true); setProgress(0); }}
        injectedJavaScriptBeforeContentLoaded={WATCH}
        injectedJavaScript={WATCH}
        onMessage={({ nativeEvent }) => seen(navigation, nativeEvent.data)}
        onLoadProgress={({ nativeEvent }) => {
          setProgress(nativeEvent.progress);
          if (nativeEvent.progress >= 0.8) showAnyway(navigation);
        }}
        onLoadEnd={() => { setLoading(false); showAnyway(navigation); }}
        onError={() => { setFailed(true); setLoading(false); }}
        onContentProcessDidTerminate={() => { setFailed(true); setLoading(false); }}
        onRenderProcessGone={() => { setFailed(true); setLoading(false); }}
        // Only the paired computer's plain-HTTP page (executeNavigation); it loads nothing from elsewhere.
      />
      {!failed && !lost && <Loading key={navigation} shown={!painted} progress={progress} label={`Opening ${name ?? "your computer"}'s agents`} />}
      {lost && !failed && <View style={web.failure} accessibilityLiveRegion="polite">
        <Text style={web.failureTitle}>{name ?? "Your computer"} forgot this phone</Text>
        <Text style={web.message}>
          PacedMind restarted there, so it asks your phone to connect again.
          {computerId ? " Your account asks it for you." : " Type a new pairing code, or pick it from your computers."}
        </Text>
        <Pressable accessibilityRole="button" onPress={() => (computerId ? setAgain(true) : switchComputer())} style={web.retry}>
          <Text style={web.retryText}>Connect again</Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={switchComputer} style={styles.link}>
          <Text style={styles.linkText}>Use another computer</Text>
        </Pressable>
      </View>}
      {loading && progress < 1 && painted && !failed && <Progress value={progress} />}
      {failed && <View style={web.failure} accessibilityLiveRegion="polite">
        <Text style={web.failureTitle}>Can&apos;t reach {name ?? "your computer"}</Text>
        <Text style={web.message}>
          {new URL(paired).host} didn&apos;t answer. Be on the same Wi-Fi (or Tailscale on both), and check PacedMind is open there with
          Execute on your other computers on.
        </Text>
        <Pressable accessibilityRole="button" onPress={reload} style={web.retry}>
          <Text style={web.retryText}>Try again</Text>
        </Pressable>
        <ConnectTailscale onConnecting={() => {
          clearTimeout(timers.current.tailscale);
          timers.current.tailscale = setTimeout(reload, 1600);
        }} />
        <Pressable accessibilityRole="button" onPress={switchComputer} style={styles.link}>
          <Text style={styles.linkText}>Use another computer</Text>
        </Pressable>
      </View>}
      {(choosing || again || goTo) && <View style={[StyleSheet.absoluteFill, styles.over]}>
        <View style={web.header}>
          <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => { setChoosing(false); setAgain(false); setGoTo(null); }}
            hitSlop={8} android_ripple={{ color: COLOR.ctl, borderless: true, radius: 22 }} style={web.headerButton}>
            <Icon d={ICON.back} color={COLOR.fg} size={24} />
          </Pressable>
          <Text accessibilityRole="header" style={web.headerTitle}>Your computers</Text>
          <View style={web.headerButton} />
        </View>
        {goTo ? goToList : again && !choosing ? againList : list}
      </View>}
    </Reanimated.View>
  );
}

const styles = StyleSheet.create({
  content: { flex: 1, backgroundColor: COLOR.bg },
  over: { backgroundColor: COLOR.bg },
  centered: { flex: 1, alignItems: "center", justifyContent: "center" },
  pairing: { padding: 22, gap: 16 },
  message: { color: COLOR.mut, fontSize: 16, lineHeight: 23 },
  input: { minHeight: 56, borderWidth: 1, borderColor: COLOR.lineStrong, borderRadius: 16, paddingHorizontal: 18, color: COLOR.strong, fontSize: 20, letterSpacing: 2, backgroundColor: COLOR.raised },
  problem: { color: COLOR.danger, fontSize: 14.5, lineHeight: 20 },
  pair: { minHeight: 50, borderRadius: 25, backgroundColor: COLOR.strong, alignItems: "center", justifyContent: "center" },
  pairText: { color: COLOR.bg, fontSize: TYPE.body, fontWeight: "600" },
  link: { minHeight: 44, justifyContent: "center", paddingHorizontal: 8 },
  linkText: { color: COLOR.mut, fontSize: 15 },
});
