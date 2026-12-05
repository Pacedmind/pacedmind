import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, BackHandler, KeyboardAvoidingView, Linking, Platform, Pressable, Share, StyleSheet, Text, TextInput, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";
import { StatusBar } from "expo-status-bar";
import Constants from "expo-constants";
import * as SecureStore from "expo-secure-store";
import { executeNavigation, executeOrigin, executePairing, nativeCallbackUrl, navigationDecision, shareableUrl, validateOrigin } from "./navigation.cjs";

const origin = validateOrigin(Constants.expoConfig.extra.origin);
// Plan's pages, and Execute: the agent threads on one of your computers (ExecuteView). Sessions are Execute's threads now.
const tabs = [["Today", "/today"], ["Inbox", "/inbox"], ["Execute", null], ["Settings", "/settings"]];
/** The paired computer's Execute origin (http://192.168.1.5:3999): an address, no secret. Its session is a cookie in its view. */
const EXECUTE_KEY = "pacedmind.execute.origin";

// The same hardening for both views: no files, no popups, no media or location, no bridge into the app.
const HARDENED = {
  javaScriptCanOpenWindowsAutomatically: false,
  setSupportMultipleWindows: true,
  allowFileAccess: false,
  allowFileAccessFromFileURLs: false,
  allowUniversalAccessFromFileURLs: false,
  thirdPartyCookiesEnabled: false,
  sharedCookiesEnabled: false,
  mediaCapturePermissionGrantType: "deny",
  geolocationEnabled: false,
  webviewDebuggingEnabled: false,
  allowsBackForwardNavigationGestures: true,
  originWhitelist: ["*"],
  applicationNameForUserAgent: "PacedMindNative/1.0",
};

function Companion() {
  const browser = useRef(null);
  const handledCallback = useRef(null);
  const [source, setSource] = useState(`${origin}/today`);
  const [navigation, setNavigation] = useState(0);
  const [currentUrl, setCurrentUrl] = useState(source);
  const [canGoBack, setCanGoBack] = useState(false);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  // Execute stays loaded once opened, so its threads keep streaming while you look at Plan.
  const [mode, setMode] = useState("plan");
  const [executeOpened, setExecuteOpened] = useState(false);
  const executeBack = useRef(null);
  const shareUrl = shareableUrl(currentUrl, origin);
  useEffect(() => {
    let active = true;
    const finishSignIn = (url) => {
      const callback = nativeCallbackUrl(url, origin);
      if (!active || !callback || handledCallback.current === callback) return;
      handledCallback.current = callback;
      setMode("plan");
      setFailed(false);
      setSource(callback);
      setCurrentUrl(callback);
      setNavigation((value) => value + 1);
    };
    Linking.getInitialURL().then((url) => { if (url) finishSignIn(url); }).catch(() => {});
    const subscription = Linking.addEventListener("url", ({ url }) => finishSignIn(url));
    return () => { active = false; subscription.remove(); };
  }, []);
  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      if (mode === "execute") return executeBack.current?.() ?? false;
      if (!canGoBack || failed) return false;
      browser.current?.goBack();
      return true;
    });
    return () => subscription.remove();
  }, [canGoBack, failed, mode]);

  function openExternal(url) {
    if (navigationDecision(url, origin) !== "external") return;
    Alert.alert("Open in your browser?", new URL(url).hostname, [
      { text: "Cancel", style: "cancel" },
      { text: "Open", onPress: () => Linking.openURL(url).catch(() => Alert.alert("This link could not be opened.")) },
    ]);
  }

  function navigate(url) {
    const decision = navigationDecision(url, origin);
    if (decision === "external") openExternal(url);
    return decision === "internal";
  }

  function go(path) {
    setMode("plan");
    setFailed(false);
    setSource(`${origin}${path}`);
    setCurrentUrl(`${origin}${path}`);
    // Next can change the current URL without changing the native source prop. A fresh WebView makes
    // every tab selection load its destination; the platform's persistent cookie store stays intact.
    setNavigation((value) => value + 1);
  }

  function openExecute() {
    setMode("execute");
    setExecuteOpened(true);
  }

  function reload() {
    setFailed(false);
    setSource(currentUrl);
    setNavigation((value) => value + 1);
  }

  return (
    <SafeAreaView style={styles.screen}>
      <StatusBar style="light" />
      {mode === "plan" && <View style={styles.header}>
        <Text accessibilityRole="header" style={styles.title}>PacedMind</Text>
        {loading && !failed && <ActivityIndicator color="#ffffff" accessibilityLabel="Loading" />}
        <Pressable accessibilityRole="button" accessibilityLabel="Reload page" onPress={reload} style={styles.button}>
          <Text style={styles.buttonText}>Reload</Text>
        </Pressable>
        {shareUrl && <Pressable accessibilityRole="button" accessibilityLabel="Share this page" onPress={() => Share.share(Platform.OS === "ios" ? { url: shareUrl } : { message: shareUrl }).catch(() => {})} style={styles.button}>
          <Text style={styles.buttonText}>Share</Text>
        </Pressable>}
      </View>}
      <View style={[styles.content, mode !== "plan" && styles.hidden]}>
        <WebView
          {...HARDENED}
          key={navigation}
          ref={browser}
          source={{ uri: source }}
          style={styles.webview}
          onShouldStartLoadWithRequest={(request) => request.isTopFrame === false
            ? navigationDecision(request.url, origin) !== "block" : navigate(request.url)}
          onOpenWindow={({ nativeEvent }) => {
            if (navigationDecision(nativeEvent.targetUrl, origin) === "internal") {
              setSource(nativeEvent.targetUrl);
              setCurrentUrl(nativeEvent.targetUrl);
              setNavigation((value) => value + 1);
            }
            else openExternal(nativeEvent.targetUrl);
          }}
          onNavigationStateChange={(state) => {
            if (navigationDecision(state.url, origin) === "internal") setCurrentUrl(state.url);
            setCanGoBack(state.canGoBack);
          }}
          onLoadStart={() => setLoading(true)}
          onLoadEnd={() => setLoading(false)}
          onError={() => { setFailed(true); setLoading(false); }}
          onHttpError={({ nativeEvent }) => {
            if (nativeEvent.url === currentUrl && nativeEvent.statusCode >= 500) setFailed(true);
          }}
          onContentProcessDidTerminate={() => { setFailed(true); setLoading(false); }}
          onRenderProcessGone={() => { setFailed(true); setLoading(false); }}
          mixedContentMode="never"
          // All origins go through the policy above. No onMessage, injectedJavaScript or native token bridge.
        />
        {failed && <View style={styles.failure} accessibilityLiveRegion="polite">
          <Text style={styles.title}>PacedMind could not load</Text>
          <Text style={styles.message}>Check your connection and try again. Your plans stay in your account.</Text>
          <Pressable accessibilityRole="button" onPress={reload} style={styles.retry}>
            <Text style={styles.buttonText}>Try again</Text>
          </Pressable>
        </View>}
      </View>
      {executeOpened && <View style={[styles.content, mode !== "execute" && styles.hidden]}>
        <ExecuteView backRef={executeBack} />
      </View>}
      <View style={styles.tabs}>
        {tabs.map(([label, path]) => {
          const selected = path ? mode === "plan" && currentUrl.startsWith(`${origin}${path}`) : mode === "execute";
          return <Pressable key={label} accessibilityRole="tab" accessibilityState={{ selected }} onPress={() => (path ? go(path) : openExecute())} style={styles.tab}>
            <Text style={[styles.buttonText, selected && styles.selected]}>{label}</Text>
          </Pressable>;
        })}
      </View>
    </SafeAreaView>
  );
}

/**
 * Execute: the agent threads on one of your computers, in T3's own web app, which T3's server there serves on the
 * port PacedMind shares on private addresses (Settings → General → Execute → Other computers). Paired once with the
 * link that page shows: T3 trades its one-time code for a session cookie in this view; the app keeps only the address.
 */
function ExecuteView({ backRef }) {
  const view = useRef(null);
  // undefined while the saved address is read; null when this phone isn't paired.
  const [paired, setPaired] = useState(undefined);
  const [start, setStart] = useState(null);
  const [navigation, setNavigation] = useState(0);
  const [canGoBack, setCanGoBack] = useState(false);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [link, setLink] = useState("");
  const [problem, setProblem] = useState(null);

  useEffect(() => {
    let live = true;
    SecureStore.getItemAsync(EXECUTE_KEY)
      .then((saved) => {
        if (!live) return;
        const found = saved ? executeOrigin(saved) : null;
        setPaired(found);
        setStart(found ? `${found}/` : null);
      })
      .catch(() => { if (live) setPaired(null); });
    return () => { live = false; };
  }, []);
  useEffect(() => {
    backRef.current = () => {
      if (!paired || failed || !canGoBack) return false;
      view.current?.goBack();
      return true;
    };
  }, [backRef, paired, failed, canGoBack]);

  function connect() {
    const pairing = executePairing(link);
    if (!pairing) {
      setProblem("That isn't a pairing link from PacedMind. Copy it from Settings → General → Execute → Other computers on your computer.");
      return;
    }
    SecureStore.setItemAsync(EXECUTE_KEY, pairing.origin).catch(() => {});
    setProblem(null);
    setLink("");
    setFailed(false);
    setPaired(pairing.origin);
    setStart(pairing.url);
    setNavigation((value) => value + 1);
  }

  function forget() {
    Alert.alert("Pair with another computer?", "This phone forgets its computer. You can pair again with a new link from PacedMind there.", [
      { text: "Cancel", style: "cancel" },
      { text: "Forget", style: "destructive", onPress: () => {
        SecureStore.deleteItemAsync(EXECUTE_KEY).catch(() => {});
        setPaired(null);
        setStart(null);
      } },
    ]);
  }

  function reload() {
    setFailed(false);
    setStart(`${paired}/`);
    setNavigation((value) => value + 1);
  }

  if (paired === undefined) return <View style={styles.centered}><ActivityIndicator color="#ffffff" /></View>;
  if (!paired) {
    return (
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={styles.pairing}>
        <Text accessibilityRole="header" style={styles.title}>Execute on your computer</Text>
        <Text style={styles.message}>
          See and start your agents&apos; threads from this phone. On your computer, open PacedMind → Settings → General → Execute,
          turn on Other computers, make a pairing code and paste its link here. Your phone needs the same Wi-Fi, or Tailscale on both.
        </Text>
        <TextInput
          value={link}
          onChangeText={(value) => { setLink(value); setProblem(null); }}
          placeholder="http://192.168.1.5:3999/pair#token=…"
          placeholderTextColor="#777777"
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          returnKeyType="go"
          onSubmitEditing={connect}
          accessibilityLabel="Pairing link"
          style={styles.input}
        />
        {problem && <Text style={styles.problem} accessibilityLiveRegion="polite">{problem}</Text>}
        <Pressable accessibilityRole="button" onPress={connect} style={styles.retry}>
          <Text style={styles.buttonText}>Pair</Text>
        </Pressable>
      </KeyboardAvoidingView>
    );
  }
  return (
    <View style={styles.content}>
      <View style={styles.header}>
        <Text accessibilityRole="header" style={styles.title} numberOfLines={1}>Execute</Text>
        {loading && !failed && <ActivityIndicator color="#ffffff" accessibilityLabel="Loading" />}
        <Pressable accessibilityRole="button" accessibilityLabel="Reload Execute" onPress={reload} style={styles.button}>
          <Text style={styles.buttonText}>Reload</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={`Paired with ${new URL(paired).hostname}`} onPress={forget} style={styles.button}>
          <Text style={styles.buttonText}>{new URL(paired).hostname}</Text>
        </Pressable>
      </View>
      <WebView
        {...HARDENED}
        key={navigation}
        ref={view}
        source={{ uri: start ?? `${paired}/` }}
        style={styles.webview}
        onShouldStartLoadWithRequest={(request) => {
          const decision = executeNavigation(request.url, paired);
          if (decision === "external" && request.isTopFrame !== false) {
            Alert.alert("Open in your browser?", new URL(request.url).hostname, [
              { text: "Cancel", style: "cancel" },
              { text: "Open", onPress: () => Linking.openURL(request.url).catch(() => {}) },
            ]);
          }
          return decision === "internal";
        }}
        onOpenWindow={({ nativeEvent }) => {
          if (executeNavigation(nativeEvent.targetUrl, paired) === "external") Linking.openURL(nativeEvent.targetUrl).catch(() => {});
        }}
        onNavigationStateChange={(state) => setCanGoBack(state.canGoBack)}
        onLoadStart={() => setLoading(true)}
        onLoadEnd={() => setLoading(false)}
        onError={() => { setFailed(true); setLoading(false); }}
        onContentProcessDidTerminate={() => { setFailed(true); setLoading(false); }}
        onRenderProcessGone={() => { setFailed(true); setLoading(false); }}
        // Only the paired computer's plain-HTTP page (executeNavigation); it loads nothing from elsewhere.
        mixedContentMode="never"
      />
      {failed && <View style={styles.failure} accessibilityLiveRegion="polite">
        <Text style={styles.title}>Can&apos;t reach your computer</Text>
        <Text style={styles.message}>
          {new URL(paired).host} didn&apos;t answer. Be on the same Wi-Fi (or Tailscale), and check PacedMind is open there with Other computers on.
        </Text>
        <Pressable accessibilityRole="button" onPress={reload} style={styles.retry}>
          <Text style={styles.buttonText}>Try again</Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={forget} style={styles.button}>
          <Text style={styles.buttonText}>Pair with another computer</Text>
        </Pressable>
      </View>}
    </View>
  );
}

export default function App() {
  return <SafeAreaProvider><Companion /></SafeAreaProvider>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#111111" },
  header: { flexDirection: "row", alignItems: "center", paddingHorizontal: 16, gap: 8, minHeight: 52 },
  title: { color: "#ffffff", fontSize: 18, fontWeight: "600", flexShrink: 1, marginRight: "auto" },
  button: { minHeight: 44, justifyContent: "center", paddingHorizontal: 8 },
  buttonText: { color: "#ffffff", fontSize: 14 },
  selected: { fontWeight: "700" },
  content: { flex: 1 },
  hidden: { display: "none" },
  centered: { flex: 1, alignItems: "center", justifyContent: "center" },
  webview: { flex: 1, backgroundColor: "#111111" },
  failure: { ...StyleSheet.absoluteFillObject, backgroundColor: "#111111", justifyContent: "center", alignItems: "center", padding: 28, gap: 18 },
  message: { color: "#cccccc", fontSize: 16, textAlign: "center", lineHeight: 24 },
  retry: { minHeight: 48, paddingHorizontal: 24, backgroundColor: "#333333", borderRadius: 8, justifyContent: "center" },
  pairing: { flex: 1, justifyContent: "center", padding: 24, gap: 16 },
  input: { minHeight: 48, borderWidth: 1, borderColor: "#444444", borderRadius: 8, paddingHorizontal: 12, color: "#ffffff", fontSize: 14 },
  problem: { color: "#e5a0a0", fontSize: 14, lineHeight: 20 },
  tabs: { flexDirection: "row", borderTopWidth: 1, borderTopColor: "#333333" },
  tab: { flex: 1, minHeight: 52, alignItems: "center", justifyContent: "center" },
});
