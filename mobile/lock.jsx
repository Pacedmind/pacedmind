import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Animated, AppState, BackHandler, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import * as LocalAuthentication from "expo-local-authentication";
import * as SecureStore from "expo-secure-store";
import { COLOR, haptic, useReducedMotion } from "./theme";
import { Emblem } from "./opening";

/** Whether the app opens locked: "on" or "off". */
const LOCK_KEY = "pacedmind.lock";
/** Set once the app offered the lock after sign-in, so it offers it only once. */
const OFFERED_KEY = "pacedmind.lockOffered";
/** How long the app may be in the background before it locks again. */
const RELOCK_MS = 60_000;
/**
 * How long after the system's prompt closes a trip to the background still counts as the prompt's own: on some phones
 * it takes the app to the background (the phone's PIN screen is an activity of its own), and the app's "background"
 * and "active" come around the prompt's answer.
 */
const QUIET_MS = 1500;
/** The phone's PIN, pattern or passcode stays the way in when the fingerprint doesn't work. */
const PROMPT = { promptMessage: "Unlock PacedMind", cancelLabel: "Cancel", disableDeviceFallback: false };
/** You (or the system) closed the prompt: no answer, no buzz. */
const CANCELS = ["user_cancel", "system_cancel", "app_cancel"];
/** What the phone unlocks with: the switch on More, the offer after sign-in. */
const WAYS = {
  fingerprint: { label: "Unlock with fingerprint", offer: "Unlock with your fingerprint?" },
  faceId: { label: "Unlock with Face ID", offer: "Unlock with Face ID?" },
  face: { label: "Unlock with your face", offer: "Unlock with your face?" },
};

const Context = createContext({
  available: false, on: false, locked: false, way: WAYS.fingerprint, turnOn: async () => false, turnOff: async () => false,
});

/**
 * The app lock: when it's on, PacedMind opens behind a lock screen and shows your data only once the phone's
 * fingerprint (or face) says it's you, with the phone's own PIN as the way in when that fails. It locks again after
 * more than a minute in the background. The account's session (the web view's cookies) stays as it is: this only
 * keeps the app closed. `available` (the phone has a fingerprint or face set up), `on`, `locked`, `way` (its words),
 * and `turnOn()`/`turnOff()`, which ask for the fingerprint first, so you can't lock yourself out.
 */
export const useLock = () => useContext(Context);

/**
 * Asks the phone whether it's you: "yes", "no", "cancel", or "none" when the phone has no screen lock at all (nothing
 * to check with). `asking` keeps it to one prompt at a time, and `quietUntil` marks the prompt's own trip to the
 * background, so AppState doesn't read it as you leaving (which would lock again and ask again, in a loop).
 */
async function verify(asking, quietUntil) {
  if (asking.current) return "busy";
  asking.current = true;
  quietUntil.current = Infinity;
  try {
    const result = await LocalAuthentication.authenticateAsync(PROMPT);
    if (result.success) return "yes";
    if (CANCELS.includes(result.error)) return "cancel";
    const level = await LocalAuthentication.getEnrolledLevelAsync().catch(() => null);
    return level === LocalAuthentication.SecurityLevel.NONE ? "none" : "no";
  } catch {
    return "no";
  } finally {
    asking.current = false;
    quietUntil.current = Date.now() + QUIET_MS;
  }
}

/**
 * Keeps the app behind the lock screen while it's locked. The setting is read before anything of the app shows; when
 * the app opens locked, its screens mount only once you're in. Locked again later, they stay as they were under an
 * opaque cover that takes the touches, hides them from the screen reader, and puts the sheets' windows (sheet.jsx,
 * handoff.jsx) aside until you're back.
 */
export function LockProvider({ children }) {
  // null until the setting is read.
  const [on, setOn] = useState(null);
  const [locked, setLocked] = useState(false);
  // The app's screens, mounted once the lock is off or the first unlock passed.
  const [opened, setOpened] = useState(false);
  const [phone, setPhone] = useState({ available: false, way: WAYS.fingerprint });
  const [fade] = useState(() => new Animated.Value(1));
  const reduced = useReducedMotion();
  const asking = useRef(false);
  const quietUntil = useRef(0);
  const awayAt = useRef(null);
  const now = useRef({ on: false, locked: false, reduced: false });
  useEffect(() => { now.current = { on: on === true, locked, reduced }; });

  /** What the phone can unlock with: anything set up at all, and whether that's a fingerprint or a face. */
  const sense = useCallback(() => Promise.all([
    LocalAuthentication.hasHardwareAsync(), LocalAuthentication.isEnrolledAsync(), LocalAuthentication.supportedAuthenticationTypesAsync(),
  ]).then(([hardware, enrolled, types]) => {
    const { FINGERPRINT, FACIAL_RECOGNITION } = LocalAuthentication.AuthenticationType;
    const face = !types.includes(FINGERPRINT) && types.includes(FACIAL_RECOGNITION);
    const available = hardware && enrolled;
    const way = !face ? WAYS.fingerprint : Platform.OS === "ios" ? WAYS.faceId : WAYS.face;
    setPhone((p) => (p.available === available && p.way === way ? p : { available, way }));
  }, () => {}), []);

  const save = useCallback((value) => {
    setOn(value);
    SecureStore.setItemAsync(LOCK_KEY, value ? "on" : "off").catch(() => {});
  }, []);

  /** Asks for the fingerprint and, once it's you, lets you in: the lock screen fades away. */
  const unlock = useCallback(async () => {
    const answer = await verify(asking, quietUntil);
    if (answer === "busy" || answer === "cancel") return;
    if (answer === "no") {
      haptic.warning();
      return;
    }
    // The phone's screen lock was taken off since: there's nothing to check with, so the lock goes off with it.
    if (answer === "none") save(false);
    haptic.success();
    setOpened(true);
    Animated.timing(fade, { toValue: 0, duration: now.current.reduced ? 1 : 200, useNativeDriver: true }).start(() => setLocked(false));
  }, [fade, save]);

  /** Turns the lock on or off once the phone says it's you. Resolves whether it changed. */
  const turn = useCallback(async (value) => {
    const answer = await verify(asking, quietUntil);
    if (answer === "yes" || (answer === "none" && !value)) {
      save(value);
      haptic.success();
      return true;
    }
    if (answer === "no" || answer === "none") haptic.warning();
    return false;
  }, [save]);
  const turnOn = useCallback(() => turn(true), [turn]);
  const turnOff = useCallback(() => turn(false), [turn]);

  // The setting, before anything of the app shows.
  useEffect(() => {
    sense();
    SecureStore.getItemAsync(LOCK_KEY).then((value) => value === "on", () => false).then((value) => {
      setOn(value);
      if (value) setLocked(true);
      else setOpened(true);
    });
  }, [sense]);

  // The lock screen asks as it appears.
  useEffect(() => {
    if (locked) unlock();
  }, [locked, unlock]);

  // More than a minute away locks again. A trip to the background that the prompt itself makes doesn't count.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "background") {
        if (Date.now() >= quietUntil.current && awayAt.current === null) awayAt.current = Date.now();
        return;
      }
      if (state !== "active") return;
      const away = awayAt.current;
      awayAt.current = null;
      // A fingerprint set up meanwhile shows the switch on More.
      sense();
      if (away === null || !now.current.on) return;
      if (now.current.locked) unlock();
      else if (Date.now() - away > RELOCK_MS) {
        fade.setValue(1);
        setLocked(true);
      }
    });
    return () => subscription.remove();
  }, [sense, unlock, fade]);

  // Android's back leaves the app from the lock screen, so the pages under it don't go back unseen.
  useEffect(() => {
    if (!locked) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      BackHandler.exitApp();
      return true;
    });
    return () => subscription.remove();
  }, [locked]);

  const value = useMemo(() => ({
    available: phone.available, way: phone.way, on: on === true, locked, turnOn, turnOff,
  }), [phone, on, locked, turnOn, turnOff]);

  return (
    <Context.Provider value={value}>
      <View style={styles.root} collapsable={false}>
        <View style={styles.root} pointerEvents={locked ? "none" : "auto"} accessibilityElementsHidden={locked}
          importantForAccessibility={locked ? "no-hide-descendants" : "auto"}>
          {opened && children}
        </View>
        {locked && <LockScreen fade={fade} onUnlock={unlock} />}
      </View>
    </Context.Provider>
  );
}

/** The lock screen: PacedMind's mark, "Locked", and Unlock, which asks again. */
function LockScreen({ fade, onUnlock }) {
  const insets = useSafeAreaInsets();
  return (
    <Animated.View accessibilityViewIsModal style={[styles.cover, { opacity: fade, paddingBottom: insets.bottom + 24 }]}>
      <StatusBar style="light" />
      <View style={styles.middle}>
        <View accessible accessibilityLabel="PacedMind"><Emblem size={88} /></View>
        <Text accessibilityRole="header" style={styles.locked}>Locked</Text>
      </View>
      <Pressable accessibilityRole="button" onPress={onUnlock}
        style={({ pressed }) => [styles.unlock, pressed && styles.pressed]}>
        <Text style={styles.unlockText}>Unlock</Text>
      </Pressable>
    </Animated.View>
  );
}

/**
 * Offers the lock once, after you sign in (`when`: signed in, Home there, the opening done), in the app's own sheet
 * (`ask` from sheet.jsx), on a phone that can and while it's off. Asked once for good, whatever the answer.
 */
export function useLockOffer(when, ask) {
  const { available, on, way, turnOn } = useLock();
  const offered = useRef(false);
  useEffect(() => {
    if (!when || !available || on || offered.current) return;
    offered.current = true;
    let live = true;
    let shown = false;
    let timer = null;
    SecureStore.getItemAsync(OFFERED_KEY).then((seen) => {
      if (seen || !live) return;
      // A moment after Home shows, not over its first frame.
      timer = setTimeout(() => {
        shown = true;
        SecureStore.setItemAsync(OFFERED_KEY, "yes").catch(() => {});
        ask({
          title: way.offer,
          message: "PacedMind will ask for it when you open the app.",
          actions: [{ text: "Turn on", primary: true, onPress: () => turnOn() }],
          cancel: "Not now",
        });
      }, 900);
    }, () => {});
    return () => {
      live = false;
      clearTimeout(timer);
      // Not asked yet: the next chance asks.
      if (!shown) offered.current = false;
    };
  }, [when, available, on, way, turnOn, ask]);
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLOR.bg },
  // Over everything in the app's window, the pages' own raised layers too.
  cover: { ...StyleSheet.absoluteFill, backgroundColor: COLOR.bg, paddingHorizontal: 24, zIndex: 100, elevation: 100 },
  middle: { flex: 1, alignItems: "center", justifyContent: "center", gap: 20 },
  locked: { color: COLOR.mut, fontSize: 17, fontWeight: "500" },
  unlock: { minHeight: 54, borderRadius: 27, backgroundColor: COLOR.strong, alignItems: "center", justifyContent: "center", paddingHorizontal: 20 },
  unlockText: { color: COLOR.bg, fontSize: 17, fontWeight: "600" },
  pressed: { opacity: 0.8, transform: [{ scale: 0.98 }] },
});
