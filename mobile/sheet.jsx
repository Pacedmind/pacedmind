import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { Animated, Easing, KeyboardAvoidingView, Linking, Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { COLOR, EDGE, SURFACE, useReducedMotion } from "./theme";
import { Button, DangerButton, Field, SCRIM, SHEET, SheetHead } from "./ui";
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
  const reduced = useReducedMotion();
  // The sheet keeps its content while it fades out.
  const [sheet, setSheet] = useState(null);
  const [open, setOpen] = useState(false);
  const [toast, setToast] = useState(null);
  const [undo, setUndo] = useState(null);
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
  const value = useMemo(() => ({ ask, note, askText, setUndo }), [ask, note, askText]);

  // The panel rises once, easing out: no bounce.
  useEffect(() => {
    if (!open) return;
    rise.setValue(reduced ? 1 : 0);
    if (!reduced) Animated.timing(rise, { toValue: 1, duration: 240, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [open, sheet, rise, reduced]);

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
        {undo && !locked ? <View pointerEvents="box-none" style={[styles.toastWrap, { bottom: insets.bottom + 136 }]}>
          <View style={[styles.toast, styles.undoToast]}>
            <Text accessibilityLiveRegion="polite" style={styles.toastText}>{undo.text}</Text>
            <Pressable accessibilityRole="button" onPress={undo.onPress} hitSlop={8} style={styles.undoButton}>
              <Text style={styles.undoText}>Undo</Text>
            </Pressable>
          </View>
        </View> : toast && <Animated.View pointerEvents="none" accessibilityLiveRegion="polite"
          style={[styles.toastWrap, { bottom: insets.bottom + 136, opacity: fade, transform: [{ translateY: fade.interpolate({ inputRange: [0, 1], outputRange: [8, 0] }) }] }]}>
          <View style={styles.toast}><Text style={styles.toastText}>{toast.text}</Text></View>
        </Animated.View>}
      </View>
      {/* A window of its own over the app: it steps aside while the app is locked (lock.jsx), and comes back as it was. */}
      <Modal visible={open && !locked} transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={() => choose(null)}>
        <KeyboardAvoidingView behavior="padding" style={styles.modal}>
          <Pressable style={StyleSheet.absoluteFill} accessibilityRole="button" accessibilityLabel="Cancel" onPress={() => choose(null)} />
          {sheet && <Animated.View accessibilityViewIsModal
            style={[SHEET, { paddingBottom: insets.bottom + 14, transform: [{ translateY: rise.interpolate({ inputRange: [0, 1], outputRange: [48, 0] }) }] }]}>
            <SheetHead title={sheet.title} message={sheet.message} />
            {sheet.input && <Field
              value={typed}
              onChangeText={setTyped}
              autoFocus
              placeholder={sheet.input.placeholder}
              keyboardType={sheet.input.keyboardType ?? "default"}
              maxLength={sheet.input.maxLength ?? 2000}
              multiline={!!sheet.input.multiline}
              code={sheet.input.keyboardType === "number-pad"}
              autoComplete={sheet.input.keyboardType === "number-pad" ? "one-time-code" : "off"}
              textContentType={sheet.input.keyboardType === "number-pad" ? "oneTimeCode" : "none"}
              returnKeyType={sheet.input.multiline ? "default" : "done"}
              onSubmitEditing={() => { if (!sheet.input.multiline) choose(sheet.actions.find((a) => a.primary)); }}
              accessibilityLabel={sheet.input.placeholder}
              style={styles.input}
            />}
            <View style={styles.actions}>
              {sheet.actions.map((action) => (action.destructive && !action.primary
                ? <DangerButton key={action.text} label={action.text} onPress={() => choose(action)} />
                : <Button key={action.text} kind={action.primary ? "primary" : "plain"} label={action.text} onPress={() => choose(action)} />))}
              <Button kind="quiet" label={sheet.cancel ?? "Cancel"} onPress={() => choose(null)} />
            </View>
          </Animated.View>}
        </KeyboardAvoidingView>
      </Modal>
    </Context.Provider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  modal: { flex: 1, justifyContent: "flex-end", backgroundColor: SCRIM },
  input: { marginTop: 20 },
  actions: { marginTop: 24, gap: 10 },
  toastWrap: { position: "absolute", left: EDGE, right: EDGE, alignItems: "center" },
  // A small surface of its own over the page, its edge a little stronger so it reads over the cards too.
  toast: { ...SURFACE, borderRadius: 22, borderColor: COLOR.lineStrong, paddingHorizontal: 18, paddingVertical: 11, maxWidth: "100%" },
  undoToast: { flexDirection: "row", alignItems: "center", gap: 18, paddingVertical: 5 },
  undoButton: { paddingVertical: 9, paddingHorizontal: 2 },
  undoText: { color: COLOR.accent, fontSize: 14, fontWeight: "600" },
  toastText: { color: COLOR.fg, fontSize: 14, lineHeight: 20, textAlign: "center" },
});
