import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Linking, Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { WebView } from "react-native-webview";
import * as SecureStore from "expo-secure-store";
import { executeNavigation, executeOrigin, executePairing } from "./navigation.cjs";
import { COLOR } from "./theme";
import { HARDENED, Progress, styles as web } from "./web";
import { useOpenOutside, useSheet } from "./sheet";

/** The paired computer's Execute origin (http://192.168.1.5:3999): an address, no secret. Its session is a cookie in its view. */
const EXECUTE_KEY = "pacedmind.execute.origin";

/**
 * Agents: the agent threads on one of your computers, in T3's own web app, which T3's server there serves on the
 * port PacedMind shares on private addresses (Settings → General → Execute → Other computers). Paired once with the
 * link that page shows: T3 trades its one-time code for a session cookie in this view; the app keeps only the address.
 * `controls` gives the tab bar back, and once paired reload and forget (with the computer's host).
 */
export function ExecuteView({ controls }) {
  const view = useRef(null);
  // undefined while the saved address is read; null when this phone isn't paired.
  const [paired, setPaired] = useState(undefined);
  const [start, setStart] = useState(null);
  const [navigation, setNavigation] = useState(0);
  const [canGoBack, setCanGoBack] = useState(false);
  const [loading, setLoading] = useState(true);
  const [progress, setProgress] = useState(0);
  const [failed, setFailed] = useState(false);
  const [link, setLink] = useState("");
  const [problem, setProblem] = useState(null);
  const { ask } = useSheet();
  const openOutside = useOpenOutside();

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
    controls.current = {
      back: () => {
        if (!paired || failed || !canGoBack) return false;
        view.current?.goBack();
        return true;
      },
      ...(paired ? { reload, forget, host: new URL(paired).hostname } : {}),
    };
  });

  function connect() {
    const pairing = executePairing(link);
    if (!pairing) {
      setProblem("That isn't a pairing code from PacedMind. On your computer, open Devices at the foot of the sidebar and choose Show pairing code.");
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
    ask({
      title: "Pair with another computer?",
      message: "This phone forgets its computer. You can pair again with a new link from PacedMind there.",
      actions: [{ text: "Forget this computer", destructive: true, onPress: () => {
        SecureStore.deleteItemAsync(EXECUTE_KEY).catch(() => {});
        setPaired(null);
        setStart(null);
      } }],
    });
  }

  function reload() {
    setFailed(false);
    setStart(`${paired}/`);
    setNavigation((value) => value + 1);
  }

  if (paired === undefined) return <View style={styles.centered}><ActivityIndicator color={COLOR.mut} /></View>;
  if (!paired) {
    return (
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={styles.pairing}>
        <Text accessibilityRole="header" style={styles.title}>Your agents</Text>
        <Text style={styles.message}>
          See and start your agents&apos; threads from this phone. On your computer, open Devices at the foot of PacedMind&apos;s
          sidebar, choose Show pairing code and type it here (or Settings → General → Execute → Pair a computer). Your phone needs
          the same Wi-Fi, or Tailscale on both.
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
          returnKeyType="go"
          onSubmitEditing={connect}
          accessibilityLabel="Pairing code"
          style={styles.input}
        />
        {problem && <Text style={styles.problem} accessibilityLiveRegion="polite">{problem}</Text>}
        <Pressable accessibilityRole="button" onPress={connect} style={styles.pair}>
          <Text style={styles.pairText}>Pair</Text>
        </Pressable>
      </KeyboardAvoidingView>
    );
  }
  return (
    <View style={styles.content}>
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
        onLoadProgress={({ nativeEvent }) => setProgress(nativeEvent.progress)}
        onLoadEnd={() => setLoading(false)}
        onError={() => { setFailed(true); setLoading(false); }}
        onContentProcessDidTerminate={() => { setFailed(true); setLoading(false); }}
        onRenderProcessGone={() => { setFailed(true); setLoading(false); }}
        // Only the paired computer's plain-HTTP page (executeNavigation); it loads nothing from elsewhere.
      />
      {loading && !failed && <Progress value={progress} />}
      {failed && <View style={web.failure} accessibilityLiveRegion="polite">
        <Text style={web.failureTitle}>Can&apos;t reach your computer</Text>
        <Text style={web.message}>
          {new URL(paired).host} didn&apos;t answer. Be on the same Wi-Fi (or Tailscale), and check PacedMind is open there with Other computers on.
        </Text>
        <Pressable accessibilityRole="button" onPress={reload} style={web.retry}>
          <Text style={web.retryText}>Try again</Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={forget} style={styles.link}>
          <Text style={styles.linkText}>Pair with another computer</Text>
        </Pressable>
      </View>}
    </View>
  );
}

const styles = StyleSheet.create({
  content: { flex: 1 },
  centered: { flex: 1, alignItems: "center", justifyContent: "center" },
  pairing: { flex: 1, justifyContent: "center", padding: 24, gap: 16 },
  title: { color: COLOR.strong, fontSize: 26, fontWeight: "600" },
  message: { color: COLOR.mut, fontSize: 15, lineHeight: 22 },
  input: { minHeight: 50, borderWidth: 1, borderColor: COLOR.lineStrong, borderRadius: 25, paddingHorizontal: 18, color: COLOR.fg, fontSize: 15, backgroundColor: COLOR.raised },
  problem: { color: COLOR.danger, fontSize: 14, lineHeight: 20 },
  pair: { minHeight: 48, borderRadius: 24, backgroundColor: COLOR.strong, alignItems: "center", justifyContent: "center" },
  pairText: { color: COLOR.bg, fontSize: 16, fontWeight: "600" },
  link: { minHeight: 44, justifyContent: "center", paddingHorizontal: 8 },
  linkText: { color: COLOR.mut, fontSize: 14 },
});
