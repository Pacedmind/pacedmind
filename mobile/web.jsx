import { useEffect, useRef, useState } from "react";
import { Animated, BackHandler, Platform, Pressable, Share, StyleSheet, Text, View } from "react-native";
import { WebView } from "react-native-webview";
import { COLOR, ICON, Icon, Skeleton, SkeletonRows } from "./theme";
import { navigationDecision, shareableUrl } from "./navigation.cjs";
import { useOpenOutside, useSheet } from "./sheet";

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

/** A thin line along the top while a page loads. */
export function Progress({ value }) {
  return <View pointerEvents="none" accessibilityLabel="Loading" style={styles.progressTrack}>
    <View style={[styles.progress, { width: `${Math.round(Math.max(value, 0.1) * 100)}%` }]} />
  </View>;
}

/**
 * What a page shows before its first paint: the shape of a page, breathing, with the progress line over it, then
 * fading away once the page is there (instead of a black screen). Once gone, it stays gone.
 */
export function Loading({ progress, label = "Loading", shown = true }) {
  const [opacity] = useState(() => new Animated.Value(1));
  const [gone, setGone] = useState(false);
  useEffect(() => {
    if (shown) return;
    Animated.timing(opacity, { toValue: 0, duration: 180, useNativeDriver: true }).start(({ finished }) => { if (finished) setGone(true); });
  }, [shown, opacity]);
  if (gone) return null;
  return (
    <Animated.View pointerEvents={shown ? "auto" : "none"} accessibilityLabel={label} style={[styles.cover, { opacity }]}>
      <View style={styles.coverBody}>
        <Skeleton width="58%" height={24} radius={8} />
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
      {!bare && <View style={styles.header}>
        {(onClose || canGoBack) ? <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={back} hitSlop={8}
          android_ripple={{ color: COLOR.ctl, borderless: true, radius: 22 }} style={styles.headerButton}>
          <Icon d={ICON.back} color={COLOR.fg} size={24} />
        </Pressable> : <View style={styles.headerButton} />}
        <Text accessibilityRole="header" numberOfLines={1} style={styles.headerTitle}>{title}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="More" onPress={more} hitSlop={8}
          android_ripple={{ color: COLOR.ctl, borderless: true, radius: 22 }} style={styles.headerButton}>
          <Icon d={ICON.more} color={COLOR.fg} size={24} width={2.6} />
        </Pressable>
      </View>}
      <View style={styles.body}>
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
        {loading && painted && !failed && <Progress value={progress} />}
        {failed && <View style={styles.failure} accessibilityLiveRegion="polite">
          <Text style={styles.failureTitle}>This page could not load</Text>
          <Text style={styles.message}>Check your connection and try again.</Text>
          <Pressable accessibilityRole="button" onPress={reload} style={styles.retry}>
            <Text style={styles.retryText}>Try again</Text>
          </Pressable>
        </View>}
      </View>
    </View>
  );
}

export const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: COLOR.bg },
  header: { height: 52, flexDirection: "row", alignItems: "center", paddingHorizontal: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: COLOR.line2 },
  headerButton: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  headerTitle: { flex: 1, textAlign: "center", color: COLOR.strong, fontSize: 17, fontWeight: "600" },
  body: { flex: 1 },
  webview: { flex: 1, backgroundColor: COLOR.bg },
  cover: { ...StyleSheet.absoluteFillObject, backgroundColor: COLOR.bg },
  coverBody: { paddingHorizontal: 20, paddingTop: 28, gap: 6 },
  coverGap: { marginTop: 8, marginBottom: 12 },
  progressTrack: { position: "absolute", top: 0, left: 0, right: 0, height: 2 },
  progress: { height: 2, backgroundColor: COLOR.accent },
  failure: { ...StyleSheet.absoluteFillObject, backgroundColor: COLOR.bg, justifyContent: "center", alignItems: "center", padding: 28, gap: 16 },
  failureTitle: { color: COLOR.strong, fontSize: 18, fontWeight: "600" },
  message: { color: COLOR.mut, fontSize: 15, textAlign: "center", lineHeight: 22 },
  retry: { minHeight: 46, paddingHorizontal: 22, backgroundColor: COLOR.ctl, borderRadius: 23, justifyContent: "center" },
  retryText: { color: COLOR.fg, fontSize: 15, fontWeight: "500" },
});
