import { useEffect, useRef, useState } from "react";
import { Animated, BackHandler, Dimensions, Easing, Platform, Share, StyleSheet, Text, View } from "react-native";
import Reanimated, { KeyboardState, makeMutable, measure, useAnimatedKeyboard, useAnimatedRef, useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { WebView } from "react-native-webview";
import { COLOR, EDGE, ICON, SURFACE, Skeleton, SkeletonRows, useReducedMotion } from "./theme";
import { Button, RoundButton } from "./ui";
import { navigationDecision, shareableUrl } from "./navigation.cjs";
import { useOpenOutside, useSheet } from "./sheet";

// How tall the keyboard was when it last stood open, for every view: the next opening resizes to it at once.
const keyboardFull = makeMutable(0);

/**
 * Lifts a view's content over the keyboard: the view takes as padding under it as much of itself as the keyboard
 * covers, so a web page in it (Execute's composer, a form's last field) sits above the keys instead of behind them.
 * Drawn edge to edge, Android no longer shrinks the window for the keyboard. A web view resized on every frame of the
 * keyboard's slide lags behind it, so the view is resized once, to the keyboard's height when it last stood open, as
 * the keyboard starts to open, and once as it starts to close. The first opening, before that height is known, slides
 * the view up with the keyboard (moved, not resized) and resizes it once the keyboard stands. Only the view in sight
 * (`active`) does any of it: a padding change re-lays the whole app out, and the tabs kept behind it have web views
 * of their own. Give `ref` and `style` to a Reanimated.View.
 */
export function useKeyboardLift(active = true) {
  const ref = useAnimatedRef();
  const on = useSharedValue(active);
  useEffect(() => {
    on.set(active);
  }, [on, active]);
  const keyboard = useAnimatedKeyboard({ isStatusBarTranslucentAndroid: true, isNavigationBarTranslucentAndroid: true });
  const screen = Dimensions.get("screen").height;
  const style = useAnimatedStyle(() => {
    const rest = { paddingBottom: 0, transform: [{ translateY: 0 }] };
    if (!on.get()) return rest;
    const state = keyboard.state.get();
    const now = keyboard.height.get();
    if (state === KeyboardState.OPEN && now > 0) keyboardFull.set(now);
    const closing = state === KeyboardState.CLOSING || state === KeyboardState.CLOSED;
    const known = keyboardFull.get();
    const sliding = state === KeyboardState.OPENING && known <= 0;
    const height = closing ? 0 : state === KeyboardState.OPENING && known > 0 ? known : now;
    if (height <= 0) return rest;
    const box = measure(ref);
    const below = box ? Math.max(0, screen - (box.pageY + box.height)) : 0;
    const lift = Math.round(Math.max(0, height - below));
    return sliding ? { paddingBottom: 0, transform: [{ translateY: -lift }] } : { paddingBottom: lift, transform: [{ translateY: 0 }] };
  });
  return { ref, style };
}

// The same hardening for every view: no files, no popups, no media or location, no bridge into the app.
export const HARDENED = {
  javaScriptCanOpenWindowsAutomatically: false,
  setSupportMultipleWindows: true,
  allowFileAccess: false,
  allowFileAccessFromFileURLs: false,
  allowUniversalAccessFromFileURLs: false,
  thirdPartyCookiesEnabled: false,
  sharedCookiesEnabled: false,
  mediaCapturePermissionGrantType: "deny",
  geolocationEnabled: false,
  // Only in development builds (Metro), for chrome://inspect over USB; release builds never allow it.
  webviewDebuggingEnabled: __DEV__,
  allowsBackForwardNavigationGestures: true,
  originWhitelist: ["*"],
  // The hosted app hides its own header for the app (isNativeCompanion). A presentation hint, never authorization.
  applicationNameForUserAgent: "PacedMindNative/1.0",
  mixedContentMode: "never",
};

/** "More" as three round dots, solid at a round button's stroke (ICON.more's are drawn for a heavier one). */
const MORE = "M4.2 12a.8.8 0 1 0 1.6 0a.8.8 0 1 0 -1.6 0 M11.2 12a.8.8 0 1 0 1.6 0a.8.8 0 1 0 -1.6 0 M18.2 12a.8.8 0 1 0 1.6 0a.8.8 0 1 0 -1.6 0";

/**
 * A thin grey line along the top while a page loads, easing forward as the page comes (one view scaled on the native
 * driver); a new page starts it over at once.
 */
export function Progress({ value }) {
  const reduced = useReducedMotion();
  const target = Math.max(value, 0.1);
  const [scale] = useState(() => new Animated.Value(target));
  const at = useRef(target);
  useEffect(() => {
    const back = target < at.current;
    at.current = target;
    if (back || reduced) scale.setValue(target);
    else Animated.timing(scale, { toValue: target, duration: 260, easing: Easing.out(Easing.quad), useNativeDriver: true }).start();
  }, [target, scale, reduced]);
  return <View pointerEvents="none" accessibilityLabel="Loading" style={styles.progressTrack}>
    <Animated.View style={[styles.progress, { transform: [{ scaleX: scale }] }]} />
  </View>;
}

/**
 * What a page shows before its first paint: the shape of a page, still, with the progress line over it, then fading
 * away once the page is there (instead of a black screen). Once gone, it stays gone.
 */
export function Loading({ progress, label = "Loading", shown = true }) {
  const [opacity] = useState(() => new Animated.Value(1));
  const [gone, setGone] = useState(false);
  useEffect(() => {
    if (shown) return;
    Animated.timing(opacity, { toValue: 0, duration: 180, easing: Easing.out(Easing.quad), useNativeDriver: true })
      .start(({ finished }) => { if (finished) setGone(true); });
  }, [shown, opacity]);
  if (gone) return null;
  return (
    <Animated.View pointerEvents={shown ? "auto" : "none"} accessibilityLabel={label} style={[styles.cover, { opacity }]}>
      <View style={styles.coverBody}>
        <Skeleton width="58%" height={28} radius={10} />
        <Skeleton width="36%" height={13} style={styles.coverGap} />
        <SkeletonRows rows={6} />
      </View>
      <Progress value={progress} />
    </Animated.View>
  );
}


/**
 * One of the planner's pages in the app, under the app's own header (back, its title, and more). Back goes back in
 * the page first, then closes it. `bare` drops the header (signing in). `onUrl` hears each page of the planner it shows.
 * A new `url` needs a new view: give the element a key.
 */
export function WebPage({ origin, url, title, active = true, bare = false, onClose, onUrl }) {
  const { ref: liftRef, style: lifted } = useKeyboardLift(active);
  const view = useRef(null);
  const [source, setSource] = useState(url);
  const [generation, setGeneration] = useState(0);
  const [current, setCurrent] = useState(url);
  const [canGoBack, setCanGoBack] = useState(false);
  const [loading, setLoading] = useState(true);
  // Until the first page is there, its shape stands in for it; after that a line along the top.
  const [painted, setPainted] = useState(false);
  const [progress, setProgress] = useState(0);
  const [failed, setFailed] = useState(false);
  const shareUrl = shareableUrl(current, origin);
  const { ask } = useSheet();
  const askToOpen = useOpenOutside();

  function back() {
    if (canGoBack && !failed) {
      view.current?.goBack();
      return true;
    }
    if (onClose) {
      onClose();
      return true;
    }
    return false;
  }

  useEffect(() => {
    if (!active) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", back);
    return () => subscription.remove();
  });

  function reload() {
    setFailed(false);
    setSource(current);
    setGeneration((value) => value + 1);
  }

  function more() {
    ask({
      title,
      actions: [
        { text: "Reload", onPress: reload },
        ...(shareUrl ? [{ text: "Share", onPress: () => Share.share(Platform.OS === "ios" ? { url: shareUrl } : { message: shareUrl }).catch(() => {}) }] : []),
      ],
    });
  }

  function allow(target) {
    const decision = navigationDecision(target, origin);
    if (decision === "external") askToOpen(target);
    return decision === "internal";
  }

  return (
    <View style={styles.page}>
      {!bare && <View style={styles.bar}>
        {(onClose || canGoBack) ? <RoundButton icon={ICON.back} label="Back" onPress={back} /> : <View style={styles.barSpace} />}
        <Text accessibilityRole="header" numberOfLines={1} style={styles.headerTitle}>{title}</Text>
        <RoundButton icon={MORE} label="More" onPress={more} />
      </View>}
      <Reanimated.View ref={liftRef} style={[styles.body, lifted]}>
        <WebView
          {...HARDENED}
          key={generation}
          ref={view}
          source={{ uri: source }}
          style={styles.webview}
          onShouldStartLoadWithRequest={(request) => request.isTopFrame === false
            ? navigationDecision(request.url, origin) !== "block" : allow(request.url)}
          onOpenWindow={({ nativeEvent }) => {
            if (navigationDecision(nativeEvent.targetUrl, origin) === "internal") {
              setSource(nativeEvent.targetUrl);
              setCurrent(nativeEvent.targetUrl);
              setGeneration((value) => value + 1);
            } else if (navigationDecision(nativeEvent.targetUrl, origin) === "external") askToOpen(nativeEvent.targetUrl);
          }}
          onNavigationStateChange={(state) => {
            if (navigationDecision(state.url, origin) === "internal") {
              setCurrent(state.url);
              onUrl?.(state.url);
            }
            setCanGoBack(state.canGoBack);
          }}
          onLoadStart={() => { setLoading(true); setProgress(0); }}
          onLoadProgress={({ nativeEvent }) => {
            setProgress(nativeEvent.progress);
            // Most of a server-rendered page is there well before its last script.
            if (nativeEvent.progress >= 0.8) setPainted(true);
          }}
          onLoadEnd={() => { setLoading(false); setPainted(true); }}
          onError={() => { setFailed(true); setLoading(false); }}
          onHttpError={({ nativeEvent }) => {
            if (nativeEvent.url === current && nativeEvent.statusCode >= 500) setFailed(true);
          }}
          onContentProcessDidTerminate={() => { setFailed(true); setLoading(false); }}
          onRenderProcessGone={() => { setFailed(true); setLoading(false); }}
          // All origins go through the policy above. No onMessage, injectedJavaScript or native token bridge.
        />
        {!failed && <Loading shown={!painted} progress={progress} label={`Loading ${title}`} />}
        {loading && progress < 1 && painted && !failed && <Progress value={progress} />}
        {failed && <View style={styles.failure} accessibilityLiveRegion="polite">
          <Text style={styles.failureTitle}>This page could not load</Text>
          <Text style={styles.message}>Check your connection and try again.</Text>
          <Button small label="Try again" onPress={reload} style={styles.failureButton} />
        </View>}
      </Reanimated.View>
    </View>
  );
}

/**
 * Also the look other screens borrow (`styles as web`): `header`, `headerButton` and `headerTitle` for their bars,
 * `failure`, `failureTitle`, `message`, `retry` and `retryText` for a page that couldn't load.
 */
export const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: COLOR.bg },
  // The page's bar: round buttons on the screen's edge, its name between them, no line under it.
  bar: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: EDGE, paddingTop: 6, paddingBottom: 10 },
  barSpace: { width: 40, height: 40 },
  header: { height: 52, flexDirection: "row", alignItems: "center", paddingHorizontal: 6 },
  headerButton: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  headerTitle: { flex: 1, textAlign: "center", color: COLOR.strong, fontSize: 16, fontWeight: "500" },
  body: { flex: 1 },
  webview: { flex: 1, backgroundColor: COLOR.bg },
  cover: { ...StyleSheet.absoluteFill, backgroundColor: COLOR.bg },
  coverBody: { paddingHorizontal: EDGE, paddingTop: 24, gap: 6 },
  coverGap: { marginTop: 8, marginBottom: 12 },
  progressTrack: { position: "absolute", top: 0, left: 0, right: 0, height: 2, overflow: "hidden" },
  progress: { height: 2, width: "100%", backgroundColor: COLOR.dim, transformOrigin: "0% 50%" },
  failure: { ...StyleSheet.absoluteFill, backgroundColor: COLOR.bg, justifyContent: "center", alignItems: "center", paddingHorizontal: EDGE, gap: 10 },
  failureTitle: { color: COLOR.strong, fontSize: 22, lineHeight: 28, fontWeight: "300", letterSpacing: -0.3, textAlign: "center" },
  message: { color: COLOR.mut, fontSize: 15, textAlign: "center", lineHeight: 22 },
  failureButton: { marginTop: 10 },
  retry: { ...SURFACE, borderRadius: 20, minHeight: 40, paddingHorizontal: 16, justifyContent: "center", marginTop: 6 },
  retryText: { color: COLOR.fg, fontSize: 14.5, fontWeight: "500" },
});
