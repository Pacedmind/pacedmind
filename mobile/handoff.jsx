import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Animated, Modal, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import * as SecureStore from "expo-secure-store";
import { NeedsCode, SignedOut } from "./api";
import { AGENT, COLOR, SPRING, Skeleton, animateLayout, haptic, useReducedMotion } from "./theme";
import { useSheet } from "./sheet";
import { useLock } from "./lock";

export const CODE_INPUT = { placeholder: "6-digit code", keyboardType: "number-pad", maxLength: 6 };

/** The last choice, so the next task starts where the last one went: the computer, the agent, each agent's model. */
const LAST_KEY = "pacedmind.execute";
const AGENTS = ["claude", "codex"];
const THINKING = { none: "None", minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max" };
const thinking = (effort) => THINKING[effort] ?? effort;
/** Models shown before "more": an agent lists its current ones first (Claude Code then its older versions). */
const FIRST_MODELS = 4;

const Context = createContext(null);

/**
 * Executing a task from the phone: where its session runs (one of your computers), which agent, on which model and how
 * hard it thinks. `choose(task)` slides up the Execute sheet with what PacedMind would pick (the task's computer and
 * model settings, else your last choice), and resolves with the choice, or null when you cancel. `start(task, choice)`
 * then sends it (POST /api/mobile/tasks/:id/start, mobileStart), asking for a current two-factor code when that
 * computer wants one, and resolves true once it went. Home's cards fly off between the two, so Execute feels instant.
 */
export function useExecute(onSignedOut) {
  const { choose, start } = useContext(Context);
  return useMemo(() => ({
    choose,
    start: (task, choice) => start(task, choice, onSignedOut),
    run: async (task) => {
      const choice = await choose(task);
      return choice ? start(task, choice, onSignedOut) : false;
    },
  }), [choose, start, onSignedOut]);
}

/** Fits a choice to what the computer has: an agent it runs, a model it lists, a thinking level that model has. */
function fit(options, pick) {
  const computer = options.computers.find((c) => c.id === pick.deviceId)
    ?? options.computers.find((c) => c.takes && c.online) ?? options.computers.find((c) => c.takes) ?? options.computers[0];
  if (!computer) return { ...pick, deviceId: null };
  let agent = pick.agent;
  if (!computer.agents[agent]?.has) agent = AGENTS.find((a) => computer.agents[a]?.has) ?? agent;
  const models = computer.agents[agent]?.models ?? [];
  let { model, effort } = agent === pick.agent ? pick : { model: null, effort: null };
  // A computer that didn't say which models it has keeps the task's own; one that did, only one of those.
  if (models.length) {
    const m = models.find((x) => x.id === model);
    if (!m) model = effort = null;
    else if (effort && !m.efforts.includes(effort)) effort = null;
  }
  return { deviceId: computer.id, agent, model: model ?? null, effort: model ? effort ?? null : null };
}

export function ExecuteProvider({ api, children }) {
  const { askText, note } = useSheet();
  const { locked } = useLock();
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const reduced = useReducedMotion();
  const [open, setOpen] = useState(false);
  const [task, setTask] = useState(null);
  const [options, setOptions] = useState(null);
  const [failed, setFailed] = useState(null);
  const [pick, setPick] = useState(null);
  const [allModels, setAllModels] = useState(false);
  const [rise] = useState(() => new Animated.Value(0));
  const resolver = useRef(null);
  const last = useRef(null);
  const body = useRef(null);
  // Set when a model is picked: the thinking levels it brings scroll into view once they're laid out.
  const reveal = useRef(false);

  useEffect(() => {
    SecureStore.getItemAsync(LAST_KEY).then((saved) => { if (saved) last.current = JSON.parse(saved); }).catch(() => {});
  }, []);

  useEffect(() => {
    if (!open) return;
    rise.setValue(reduced ? 1 : 0);
    if (!reduced) Animated.spring(rise, { toValue: 1, ...SPRING }).start();
  }, [open, rise, reduced]);

  const load = useCallback(async (t) => {
    setOptions(null);
    setFailed(null);
    try {
      const o = await api.runOptions(t.id);
      const saved = last.current;
      const chosen = { ...o.chosen };
      const by = (id) => o.computers.find((c) => c.id === id);
      // Your last computer, unless the task is pinned to its own or the last one is away while PacedMind's is there.
      const was = saved?.deviceId && by(saved.deviceId);
      if (!o.pinned && was?.takes && (was.online || !by(chosen.deviceId)?.online)) chosen.deviceId = was.id;
      if (t.doer === "human" && AGENTS.includes(saved?.agent)) chosen.agent = saved.agent;
      if (!chosen.model && saved?.models?.[chosen.agent]?.model) Object.assign(chosen, saved.models[chosen.agent]);
      setOptions(o);
      setPick(fit(o, chosen));
    } catch (e) {
      setFailed(e instanceof SignedOut ? "Sign in again to use your computers." : e.message);
    }
  }, [api]);

  const choose = useCallback((t) => new Promise((resolve) => {
    resolver.current?.(null);
    resolver.current = resolve;
    setTask(t);
    setPick(null);
    setAllModels(false);
    setOpen(true);
    load(t);
  }), [load]);

  function close(choice) {
    setOpen(false);
    const resolve = resolver.current;
    resolver.current = null;
    resolve?.(choice);
  }

  // No haptic here: Home's card gives a firm one as it flies, and `start` a success once the session went.
  function go() {
    if (!pick?.deviceId) return;
    const saved = last.current ?? {};
    last.current = { deviceId: pick.deviceId, agent: pick.agent, models: { ...saved.models, [pick.agent]: { model: pick.model, effort: pick.effort } } };
    SecureStore.setItemAsync(LAST_KEY, JSON.stringify(last.current)).catch(() => {});
    close(pick);
  }

  const start = useCallback(async (t, choice, onSignedOut) => {
    let code = null;
    try {
      for (;;) {
        try {
          const { message } = await api.start(t.id, { ...choice, code });
          haptic.success();
          note(message ?? "Sent.");
          return true;
        } catch (e) {
          if (!(e instanceof NeedsCode)) throw e;
          code = await askText({
            title: code ? "That code didn't work" : "Your two-factor code",
            message: code ? e.message : "Starting a session on your computer from your phone takes a current code from your authenticator app.",
            input: CODE_INPUT,
            confirm: "Start",
          });
          if (!code) return false;
        }
      }
    } catch (e) {
      if (e instanceof SignedOut) onSignedOut?.();
      else {
        // The callers put the task back as it was.
        haptic.warning();
        note(e.message);
      }
      return false;
    }
  }, [api, askText, note]);

  const value = useMemo(() => ({ choose, start }), [choose, start]);
  const computer = options?.computers.find((c) => c.id === pick?.deviceId);
  const models = computer?.agents[pick?.agent]?.models ?? [];
  const model = models.find((m) => m.id === pick?.model);
  // The agent's own "default" entry is the sheet's Default; the rest after the first few wait behind "more".
  const listed = (models.length ? models : pick?.model ? [{ id: pick.model, name: pick.model, efforts: [] }] : []).filter((m) => m.id !== "default");
  const shownModels = allModels || listed.length <= FIRST_MODELS + 1 ? listed
    : listed.filter((m, i) => i < FIRST_MODELS || m.id === pick?.model);
  const change = (next) => {
    if (Object.keys(next).some((k) => next[k] !== pick?.[k])) haptic.select();
    animateLayout();
    setPick((p) => fit(options, { ...p, ...next }));
  };
  /** A model picked folds the older ones away again (the picked one stays) and brings its thinking levels into view. */
  const pickModel = (id) => {
    reveal.current = !!id;
    setAllModels(false);
    change({ model: id, effort: id === pick.model ? pick.effort : null });
  };
  const pickAgent = (agent) => {
    const saved = last.current?.models?.[agent];
    if (agent !== pick?.agent) haptic.select();
    animateLayout();
    setAllModels(false);
    setPick((p) => fit(options, { ...p, agent, model: saved?.model ?? null, effort: saved?.effort ?? null }));
  };

  return (
    <Context.Provider value={value}>
      {children}
      {/* A window of its own over the app: it steps aside while the app is locked (lock.jsx), and comes back as it was. */}
      <Modal visible={open && !locked} transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={() => close(null)}>
        <View style={styles.modal}>
          <Pressable style={StyleSheet.absoluteFill} accessibilityRole="button" accessibilityLabel="Cancel" onPress={() => close(null)} />
          <Animated.View accessibilityViewIsModal style={[styles.panel, { paddingBottom: insets.bottom + 12, maxHeight: height * 0.88,
            transform: [{ translateY: rise.interpolate({ inputRange: [0, 1], outputRange: [64, 0] }) }] }]}>
            <View style={styles.handle} />
            <Text style={styles.kicker}>Execute</Text>
            <Text accessibilityRole="header" numberOfLines={2} style={styles.title}>{task?.title}</Text>
            <ScrollView ref={body} style={styles.body} contentContainerStyle={styles.bodyInside} showsVerticalScrollIndicator={false}
              onContentSizeChange={() => { if (reveal.current) { reveal.current = false; body.current?.scrollToEnd({ animated: true }); } }}>
              {failed ? <View style={styles.failed}>
                <Text style={styles.failedText}>{failed}</Text>
                <Pressable accessibilityRole="button" onPress={() => load(task)} style={styles.retry}><Text style={styles.retryText}>Try again</Text></Pressable>
              </View> : !options || !pick ? <View style={styles.group}>
                <Skeleton width={90} height={12} />
                <View style={styles.row}>{[120, 104, 132].map((w) => <Skeleton key={w} width={w} height={40} radius={20} />)}</View>
                <Skeleton width={70} height={12} style={styles.gap} />
                <Skeleton height={40} radius={12} />
              </View> : !options.computers.length ? <Text style={styles.failedText}>
                There's no computer to run it on yet. Sign in to PacedMind on your computer and it shows here.
              </Text> : <>
                <Group label={options.pinned ? "Runs on its own computer" : "Runs on"}>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row}>
                    {options.computers.map((c) => (
                      <Chip key={c.id} on={c.id === pick.deviceId} off={!c.takes} onPress={() => change({ deviceId: c.id })}
                        label={`${c.name}${c.online ? "" : ", offline"}${c.takes ? "" : ", doesn't take sessions from elsewhere"}`}>
                        <View style={[styles.online, !c.online && styles.away, c.id === pick.deviceId && c.online && styles.onlineOn]} />
                        <Text numberOfLines={1} style={[styles.chipText, c.id === pick.deviceId && styles.chipTextOn]}>{c.name}</Text>
                      </Chip>
                    ))}
                  </ScrollView>
                </Group>
                <Group label="Agent">
                  <View style={styles.segments} accessibilityRole="radiogroup">
                    {AGENTS.map((a) => {
                      const has = computer?.agents[a]?.has;
                      const on = a === pick.agent;
                      return (
                        <Pressable key={a} accessibilityRole="radio" accessibilityState={{ selected: on, disabled: !has }} disabled={!has}
                          onPress={() => pickAgent(a)} style={[styles.segment, on && styles.segmentOn]}>
                          <Text numberOfLines={1} style={[styles.segmentText, on && styles.segmentTextOn, !has && styles.segmentOff]}>
                            {AGENT[a]}{has ? "" : " · not there"}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </Group>
                <Group label="Model">
                  <View style={[styles.row, styles.wrap]}>
                    <Chip on={!pick.model} onPress={() => pickModel(null)} label="Default">
                      <Text style={[styles.chipText, !pick.model && styles.chipTextOn]}>Default</Text>
                    </Chip>
                    {shownModels.map((m) => (
                      <Chip key={m.id} on={m.id === pick.model} onPress={() => pickModel(m.id)} label={m.name}>
                        <Text numberOfLines={1} style={[styles.chipText, m.id === pick.model && styles.chipTextOn]}>{m.name}</Text>
                      </Chip>
                    ))}
                    {shownModels.length < listed.length && <Chip label="Older models" onPress={() => { animateLayout(); setAllModels(true); }}>
                      <Text style={styles.chipMore}>{`${listed.length - shownModels.length} more`}</Text>
                    </Chip>}
                  </View>
                </Group>
                {model?.efforts.length > 0 && <Group label="Thinking">
                  <View style={[styles.row, styles.wrap]}>
                    {[null, ...model.efforts].map((e) => (
                      <Chip key={e ?? "default"} on={e === pick.effort} onPress={() => change({ effort: e })} label={e ? thinking(e) : "Default"}>
                        <Text style={[styles.chipText, e === pick.effort && styles.chipTextOn]}>{e ? thinking(e) : "Default"}</Text>
                      </Chip>
                    ))}
                  </View>
                </Group>}
              </>}
            </ScrollView>
            {computer && <Text style={styles.how}>
              {!computer.takes ? `${computer.name} doesn't take sessions from elsewhere. Change that in its Settings.`
                : [computer.starts ? "Starts right away" : "Asks you there first", computer.code && "needs a code",
                  !computer.online && "offline, waits 10 min"].filter(Boolean).join(" · ")}
            </Text>}
            <Pressable accessibilityRole="button" disabled={!computer?.takes} onPress={go}
              style={({ pressed }) => [styles.go, !computer?.takes && styles.goOff, pressed && styles.pressed]}>
              <Text numberOfLines={1} style={styles.goText}>{computer ? `Start on ${computer.name}` : "Start"}</Text>
            </Pressable>
            <Pressable accessibilityRole="button" onPress={() => close(null)} style={styles.cancel}>
              <Text style={styles.cancelText}>Cancel</Text>
            </Pressable>
          </Animated.View>
        </View>
      </Modal>
    </Context.Provider>
  );
}

function Group({ label, children }) {
  return (
    <View style={styles.group}>
      <Text style={styles.label}>{label}</Text>
      {children}
    </View>
  );
}

function Chip({ on, off, label, onPress, children }) {
  return (
    <Pressable accessibilityRole="radio" accessibilityLabel={label} accessibilityState={{ selected: on, disabled: off }} disabled={off} onPress={onPress}
      style={({ pressed }) => [styles.chip, on && styles.chipOn, off && styles.chipOff, pressed && styles.pressed]}>
      {children}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  modal: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0,0,0,0.62)" },
  panel: { backgroundColor: "#141417", borderTopLeftRadius: 28, borderTopRightRadius: 28, borderWidth: StyleSheet.hairlineWidth, borderBottomWidth: 0, borderColor: COLOR.lineStrong, paddingHorizontal: 20, paddingTop: 10 },
  handle: { alignSelf: "center", width: 36, height: 4, borderRadius: 2, backgroundColor: COLOR.faint, marginBottom: 16 },
  kicker: { color: COLOR.mut2, fontSize: 13, fontWeight: "600", letterSpacing: 0.6, textTransform: "uppercase" },
  title: { color: COLOR.strong, fontSize: 21, lineHeight: 27, fontWeight: "700", letterSpacing: -0.3, marginTop: 4 },
  body: { flexGrow: 0, marginTop: 6 },
  bodyInside: { paddingBottom: 4 },
  group: { marginTop: 18, gap: 10 },
  gap: { marginTop: 8 },
  label: { color: COLOR.mut2, fontSize: 13, fontWeight: "500" },
  row: { flexDirection: "row", gap: 8 },
  wrap: { flexWrap: "wrap" },
  chip: { height: 40, borderRadius: 20, paddingHorizontal: 15, backgroundColor: COLOR.ctl, flexDirection: "row", alignItems: "center", gap: 8, maxWidth: 260 },
  chipOn: { backgroundColor: COLOR.strong },
  chipOff: { opacity: 0.4 },
  chipText: { color: COLOR.fg, fontSize: 15, fontWeight: "500" },
  chipTextOn: { color: COLOR.bg, fontWeight: "600" },
  chipMore: { color: COLOR.mut, fontSize: 15 },
  online: { width: 8, height: 8, borderRadius: 4, backgroundColor: COLOR.fg2 },
  onlineOn: { backgroundColor: COLOR.bg },
  away: { backgroundColor: "transparent", borderWidth: 1.5, borderColor: COLOR.dim },
  segments: { flexDirection: "row", backgroundColor: COLOR.ctl, borderRadius: 12, padding: 3, height: 42 },
  segment: { flex: 1, borderRadius: 9, alignItems: "center", justifyContent: "center", paddingHorizontal: 6 },
  segmentOn: { backgroundColor: "#3a3a40" },
  segmentText: { color: COLOR.mut, fontSize: 15, fontWeight: "500" },
  segmentTextOn: { color: COLOR.strong, fontWeight: "600" },
  segmentOff: { color: COLOR.faint },
  how: { color: COLOR.mut2, fontSize: 13, lineHeight: 18, marginTop: 18, textAlign: "center" },
  go: { marginTop: 12, minHeight: 54, borderRadius: 27, backgroundColor: COLOR.strong, alignItems: "center", justifyContent: "center", paddingHorizontal: 20 },
  goOff: { opacity: 0.35 },
  goText: { color: COLOR.bg, fontSize: 17, fontWeight: "600" },
  pressed: { opacity: 0.8, transform: [{ scale: 0.98 }] },
  cancel: { minHeight: 46, alignItems: "center", justifyContent: "center", marginTop: 4 },
  cancelText: { color: COLOR.mut, fontSize: 16 },
  failed: { marginTop: 18, gap: 12, alignItems: "flex-start" },
  failedText: { color: COLOR.mut, fontSize: 15, lineHeight: 22, marginTop: 18 },
  retry: { height: 38, borderRadius: 19, paddingHorizontal: 16, backgroundColor: COLOR.ctl, justifyContent: "center" },
  retryText: { color: COLOR.fg, fontSize: 15, fontWeight: "500" },
});
