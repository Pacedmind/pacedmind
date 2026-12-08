import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Linking, Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { WebView } from "react-native-webview";
import * as SecureStore from "expo-secure-store";
import { executeNavigation, executeOrigin, executePairing } from "./navigation.cjs";
import { COLOR, FadeIn, ICON, Icon, TYPE } from "./theme";
import { HARDENED, Loading, styles as web } from "./web";
import { useOpenOutside, useSheet } from "./sheet";
import { Computers } from "./computers";

/** The paired computer's Execute origin (http://100.101.2.3:4321): an address, no secret. Its session is a cookie in its view. */
const EXECUTE_KEY = "pacedmind.execute.origin";
/** That computer's name, as the account lists it (paired with a code: none). */
const NAME_KEY = "pacedmind.execute.name";

/**
 * Agents: the agent threads on one of your computers, in T3's own web app, which T3's server there serves on the
 * port PacedMind shares on private addresses (Settings → General → Execute on your other computers). Not paired yet,
 * it lists your computers (computers.jsx): pick one and it's asked through your account; or type the pairing code a
 * computer shows. T3 trades its one-time code for a session cookie in this view; the app keeps only the address.
 * `controls` gives the tab bar back, and once paired reload, switch (to another computer) and the computer's name.
 */
export function ExecuteView({ controls, api, origin, onSignedOut }) {
  const view = useRef(null);
  // undefined while the saved address is read; null when this phone isn't paired.
  const [paired, setPaired] = useState(undefined);
  const [name, setName] = useState(null);
  // Picking another computer while paired (the view stays behind it), or typing a code.
  const [choosing, setChoosing] = useState(false);
  const [typing, setTyping] = useState(false);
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
    Promise.all([SecureStore.getItemAsync(EXECUTE_KEY), SecureStore.getItemAsync(NAME_KEY).catch(() => null)])
      .then(([saved, savedName]) => {
        if (!live) return;
        const found = saved ? executeOrigin(saved) : null;
        setPaired(found);
        setName(found ? savedName : null);
        setStart(found ? `${found}/` : null);
      })
      .catch(() => { if (live) setPaired(null); });
    return () => { live = false; };
  }, []);
  useEffect(() => {
    controls.current = {
      back: () => {
        if (typing) {
          setTyping(false);
          return true;
        }
        if (choosing) {
          setChoosing(false);
          return true;
        }
        if (!paired || failed || !canGoBack) return false;
        view.current?.goBack();
        return true;
      },
      ...(paired ? { reload, switchComputer, forget, host: name ?? new URL(paired).hostname } : {}),
    };
  });

  /** Pairs this view with a computer's Execute: `url` is its pairing page, `computer` its name when the account named it. */
  function pairWith(at, url, computer) {
    SecureStore.setItemAsync(EXECUTE_KEY, at).catch(() => {});
    if (computer) SecureStore.setItemAsync(NAME_KEY, computer).catch(() => {});
    else SecureStore.deleteItemAsync(NAME_KEY).catch(() => {});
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
    pairWith(pairing.origin, pairing.url, null);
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
        setPaired(null);
        setName(null);
        setStart(null);
        setChoosing(false);
      } }],
    });
  }

  function reload() {
    setFailed(false);
    setStart(`${paired}/`);
    setNavigation((value) => value + 1);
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
    <Computers api={api} origin={origin} paired={paired} onSignedOut={onSignedOut} onCode={() => setTyping(true)}
      onPaired={pairWith} />
  );
  if (!paired) return <View style={styles.content}>{list}</View>;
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
      {loading && !failed && <Loading progress={progress} label={`Opening ${name ?? "your computer"}'s agents`} />}
      {failed && <View style={web.failure} accessibilityLiveRegion="polite">
        <Text style={web.failureTitle}>Can&apos;t reach {name ?? "your computer"}</Text>
        <Text style={web.message}>
          {new URL(paired).host} didn&apos;t answer. Be on the same Wi-Fi (or Tailscale on both), and check PacedMind is open there with
          Execute on your other computers on.
        </Text>
        <Pressable accessibilityRole="button" onPress={reload} style={web.retry}>
          <Text style={web.retryText}>Try again</Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={switchComputer} style={styles.link}>
          <Text style={styles.linkText}>Use another computer</Text>
        </Pressable>
      </View>}
      {choosing && <View style={[StyleSheet.absoluteFill, styles.over]}>
        <View style={web.header}>
          <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => setChoosing(false)} hitSlop={8}
            android_ripple={{ color: COLOR.ctl, borderless: true, radius: 22 }} style={web.headerButton}>
            <Icon d={ICON.back} color={COLOR.fg} size={24} />
          </Pressable>
          <Text accessibilityRole="header" style={web.headerTitle}>Your computers</Text>
          <View style={web.headerButton} />
        </View>
        {list}
      </View>}
    </View>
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
