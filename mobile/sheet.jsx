import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { Animated, KeyboardAvoidingView, Linking, Modal, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { COLOR } from "./theme";
import { useLock } from "./lock";

const Context = createContext({ ask: () => {}, note: () => {}, askText: async () => null });

/**
 * The app's own dialogs, in place of the system's popups. `ask({ title, message, actions })` slides a sheet up from
 * the bottom with the choices (each `{ text, onPress, primary?, destructive? }`) and always a Cancel (`cancel` names
 * it otherwise, such as "Not now"); tapping outside or Android's back cancels too (`onCancel`). With `input`
 * (`{ placeholder, keyboardType, maxLength, multiline }`) it has a box to type in, whose text each action's onPress
 * gets. `askText(...)` is that as a promise: the text, or null when cancelled (a two-factor code, an answer to an
 * agent). `note(text)` shows a short line over the bottom of the screen that goes by itself, for what went wrong or
 * what happened.
 */
export const useSheet = () => useContext(Context);

/** Asks before a link leaves the app for the browser. */
export function useOpenOutside() {
  const { ask, note } = useSheet();
  return useCallback((url) => ask({
    title: "Open in your browser?",
    message: new URL(url).hostname,
    actions: [{ text: "Open", primary: true, onPress: () => Linking.openURL(url).catch(() => note("This link could not be opened.")) }],
  }), [ask, note]);
}

const NOTE_MS = 3500;

export function SheetProvider({ children }) {
  const insets = useSafeAreaInsets();
  const { locked } = useLock();
  // The sheet keeps its content while it fades out.
  const [sheet, setSheet] = useState(null);
  const [open, setOpen] = useState(false);
  const [toast, setToast] = useState(null);
  const [typed, setTyped] = useState("");
  const [rise] = useState(() => new Animated.Value(0));
  const [fade] = useState(() => new Animated.Value(0));

  const ask = useCallback((next) => {
    setSheet(next);
    setTyped(next.input?.value ?? "");
    setOpen(true);
  }, []);
  const note = useCallback((text) => setToast({ text, at: Date.now() }), []);
  const askText = useCallback(({ title, message, input, confirm = "Continue" }) => new Promise((resolve) => {
    ask({
      title, message, input,
      actions: [{ text: confirm, primary: true, onPress: (text) => resolve(text.trim() || null) }],
      onCancel: () => resolve(null),
    });
  }), [ask]);
  const value = useMemo(() => ({ ask, note, askText }), [ask, note, askText]);

  useEffect(() => {
    if (!open) return;
    rise.setValue(0);
    Animated.timing(rise, { toValue: 1, duration: 220, useNativeDriver: true }).start();
  }, [open, sheet, rise]);

  useEffect(() => {
    if (!toast) return;
    fade.setValue(0);
    Animated.timing(fade, { toValue: 1, duration: 160, useNativeDriver: true }).start();
    const timer = setTimeout(() => {
      Animated.timing(fade, { toValue: 0, duration: 200, useNativeDriver: true }).start(({ finished }) => {
        if (finished) setToast((current) => (current === toast ? null : current));
      });
    }, NOTE_MS);
    return () => clearTimeout(timer);
  }, [toast, fade]);

  function choose(action) {
    setOpen(false);
    if (action) action.onPress?.(typed);
    else sheet?.onCancel?.();
  }

  return (
    <Context.Provider value={value}>
      <View style={styles.root}>
        {children}
        {toast && <Animated.View pointerEvents="none" accessibilityLiveRegion="polite"
          style={[styles.toastWrap, { bottom: insets.bottom + 136, opacity: fade, transform: [{ translateY: fade.interpolate({ inputRange: [0, 1], outputRange: [8, 0] }) }] }]}>
          <View style={styles.toast}><Text style={styles.toastText}>{toast.text}</Text></View>
        </Animated.View>}
      </View>
      {/* A window of its own over the app: it steps aside while the app is locked (lock.jsx), and comes back as it was. */}
      <Modal visible={open && !locked} transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={() => choose(null)}>
        <KeyboardAvoidingView behavior="padding" style={styles.modal}>
          <Pressable style={StyleSheet.absoluteFill} accessibilityRole="button" accessibilityLabel="Cancel" onPress={() => choose(null)} />
          {sheet && <Animated.View accessibilityViewIsModal
            style={[styles.panel, { paddingBottom: insets.bottom + 14, transform: [{ translateY: rise.interpolate({ inputRange: [0, 1], outputRange: [48, 0] }) }] }]}>
            <View style={styles.handle} />
            {sheet.title && <Text accessibilityRole="header" style={styles.title}>{sheet.title}</Text>}
            {sheet.message && <Text style={styles.message}>{sheet.message}</Text>}
            {sheet.input && <TextInput
              value={typed}
              onChangeText={setTyped}
              autoFocus
              placeholder={sheet.input.placeholder}
              placeholderTextColor={COLOR.dim}
              keyboardType={sheet.input.keyboardType ?? "default"}
              maxLength={sheet.input.maxLength ?? 2000}
              multiline={!!sheet.input.multiline}
              autoComplete={sheet.input.keyboardType === "number-pad" ? "one-time-code" : "off"}
              textContentType={sheet.input.keyboardType === "number-pad" ? "oneTimeCode" : "none"}
              returnKeyType={sheet.input.multiline ? "default" : "done"}
              onSubmitEditing={() => { if (!sheet.input.multiline) choose(sheet.actions.find((a) => a.primary)); }}
              accessibilityLabel={sheet.input.placeholder}
              style={[styles.input, sheet.input.keyboardType === "number-pad" && styles.code, sheet.input.multiline && styles.multiline]}
            />}
            <View style={styles.actions}>
              {sheet.actions.map((action) => (
                <Pressable key={action.text} accessibilityRole="button" onPress={() => choose(action)}
                  android_ripple={{ color: action.primary ? COLOR.mut : COLOR.faint }}
                  style={[styles.action, action.primary && styles.primary]}>
                  <Text style={[styles.actionText, action.primary && styles.primaryText, action.destructive && !action.primary && styles.destructive]}>
                    {action.text}
                  </Text>
                </Pressable>
              ))}
              <Pressable accessibilityRole="button" onPress={() => choose(null)} android_ripple={{ color: COLOR.ctl }} style={styles.cancel}>
                <Text style={styles.cancelText}>{sheet.cancel ?? "Cancel"}</Text>
              </Pressable>
            </View>
          </Animated.View>}
        </KeyboardAvoidingView>
      </Modal>
    </Context.Provider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  modal: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0,0,0,0.62)" },
  panel: { backgroundColor: "#141417", borderTopLeftRadius: 26, borderTopRightRadius: 26, borderWidth: StyleSheet.hairlineWidth, borderBottomWidth: 0, borderColor: COLOR.lineStrong, paddingHorizontal: 18, paddingTop: 10 },
  handle: { alignSelf: "center", width: 36, height: 4, borderRadius: 2, backgroundColor: COLOR.faint, marginBottom: 18 },
  title: { color: COLOR.strong, fontSize: 19, fontWeight: "600", paddingHorizontal: 4 },
  message: { color: COLOR.mut, fontSize: 15, lineHeight: 22, marginTop: 6, paddingHorizontal: 4 },
  actions: { marginTop: 20, gap: 8 },
  input: { marginTop: 16, minHeight: 52, borderRadius: 16, borderWidth: 1, borderColor: COLOR.lineStrong, backgroundColor: COLOR.raised, color: COLOR.strong, fontSize: 17, paddingHorizontal: 16 },
  code: { fontSize: 26, letterSpacing: 8, textAlign: "center", fontVariant: ["tabular-nums"] },
  multiline: { minHeight: 96, maxHeight: 200, paddingTop: 14, textAlignVertical: "top" },
  action: { minHeight: 52, borderRadius: 26, backgroundColor: COLOR.ctl, alignItems: "center", justifyContent: "center", paddingHorizontal: 20, overflow: "hidden" },
  actionText: { color: COLOR.fg, fontSize: 16, fontWeight: "500" },
  primary: { backgroundColor: COLOR.strong },
  primaryText: { color: COLOR.bg, fontWeight: "600" },
  destructive: { color: COLOR.danger },
  cancel: { minHeight: 48, borderRadius: 24, alignItems: "center", justifyContent: "center", overflow: "hidden" },
  cancelText: { color: COLOR.mut, fontSize: 16 },
  toastWrap: { position: "absolute", left: 20, right: 20, alignItems: "center" },
  toast: { backgroundColor: COLOR.ctl, borderWidth: StyleSheet.hairlineWidth, borderColor: COLOR.lineStrong, borderRadius: 22, paddingHorizontal: 18, paddingVertical: 11, maxWidth: "100%" },
  toastText: { color: COLOR.fg, fontSize: 14, lineHeight: 20, textAlign: "center" },
});
