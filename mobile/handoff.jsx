import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Animated, Modal, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import * as SecureStore from "expo-secure-store";
import { NeedsCode, SignedOut } from "./api";
import { AGENT, COLOR, EDGE, LABEL, SPRING, Skeleton, animateLayout, haptic, useReducedMotion } from "./theme";
import { Button, Choice, ChoiceText, SCRIM, SHEET, SheetHead } from "./ui";
import { useSheet } from "./sheet";
import { useLock } from "./lock";

export const CODE_INPUT = { placeholder: "6-digit code", keyboardType: "number-pad", maxLength: 6 };

/** The last choice, so the next task starts where the last one went: the computer, the agent, each agent's model. */
const LAST_KEY = "pacedmind.execute";
const AGENTS = ["claude", "codex"];
/** How each agent's CLI signs in on a computer, for when Execute there has no signed-in account of it. */
const SIGN_IN = { claude: "claude auth login", codex: "codex login" };
const THINKING = { none: "None", minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max" };
export const thinking = (effort) => THINKING[effort] ?? effort;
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
  const tools = computer.agents[agent];
  const account = tools?.accounts?.find((a) => a.id === pick.executeAccountId) ?? tools?.accounts?.[0];
  const models = account?.models ?? tools?.models ?? [];
  let { model, effort } = agent === pick.agent ? pick : { model: null, effort: null };
  // A computer that didn't say which models it has keeps the task's own; one that did, only one of those.
  if (models.length) {
    const m = models.find((x) => x.id === model);
    if (!m) model = effort = null;
    else if (effort && !m.efforts.includes(effort)) effort = null;
  }
  return { deviceId: computer.id, agent, executeAccountId: account?.id ?? null, model: model ?? null, effort: model ? effort ?? null : null };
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
    const resolve = resolver.current;
    setOptions(null);
    setFailed(null);
    try {
      const o = await api.runOptions(t.id);
      if (resolve !== resolver.current) return;
      const saved = last.current;
      const chosen = { ...o.chosen };
      const by = (id) => o.computers.find((c) => c.id === id);
      // Your last computer, unless the task is pinned to its own or the last one is away while PacedMind's is there.
      const was = saved?.deviceId && by(saved.deviceId);
      if (!o.pinned && was?.takes && (was.online || !by(chosen.deviceId)?.online)) chosen.deviceId = was.id;
      if (t.doer === "human" && AGENTS.includes(saved?.agent)) chosen.agent = saved.agent;
      chosen.executeAccountId = saved?.accounts?.[chosen.deviceId]?.[chosen.agent] ?? null;
      if (!chosen.model && saved?.models?.[chosen.agent]?.model) Object.assign(chosen, saved.models[chosen.agent]);
      setOptions(o);
      setPick(fit(o, chosen));
    } catch (e) {
      if (resolve === resolver.current) setFailed(e instanceof SignedOut ? "Sign in again to use your computers." : e.message);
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
    if (!resolver.current) return;
    last.current = {
      deviceId: pick.deviceId, agent: pick.agent,
      accounts: { ...saved.accounts, [pick.deviceId]: { ...saved.accounts?.[pick.deviceId], [pick.agent]: pick.executeAccountId } },
      models: { ...saved.models, [pick.agent]: { model: pick.model, effort: pick.effort } },
    };
    SecureStore.setItemAsync(LAST_KEY, JSON.stringify(last.current)).catch(() => {});
    close(pick);
  }

  const start = useCallback(async (t, choice, onSignedOut) => {
    let code = null;
    try {
      for (;;) {
        try {
          const sent = await api.start(t.id, { ...choice, code });
          haptic.success();
          note(sent.message ?? "Sent.");
          return sent;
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
  const tools = computer?.agents[pick?.agent];
  const accounts = tools?.accounts ?? [];
  const models = accounts.find((a) => a.id === pick?.executeAccountId)?.models ?? tools?.models ?? [];
  const model = models.find((m) => m.id === pick?.model);
  // The computer runs its sessions in Execute, which has no signed-in account of this agent: a thread would fail there.
  const signedOut = !!computer?.agents[pick?.agent]?.signedOut;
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
    setPick((p) => fit(options, { ...p, agent, executeAccountId: last.current?.accounts?.[p.deviceId]?.[agent] ?? null,
      model: saved?.model ?? null, effort: saved?.effort ?? null }));
  };

  return (
    <Context.Provider value={value}>
      {children}
      {/* A window of its own over the app: it steps aside while the app is locked (lock.jsx), and comes back as it was. */}
      <Modal visible={open && !locked} transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={() => close(null)}>
        <View style={styles.modal}>
          <Pressable style={StyleSheet.absoluteFill} accessibilityRole="button" accessibilityLabel="Cancel" onPress={() => close(null)} />
          <Animated.View accessibilityViewIsModal style={[SHEET, { paddingBottom: insets.bottom + 12, maxHeight: height * 0.88,
            transform: [{ translateY: rise.interpolate({ inputRange: [0, 1], outputRange: [64, 0] }) }] }]}>
            <SheetHead kicker="Execute" title={task?.title} />
            <ScrollView ref={body} style={styles.body} contentContainerStyle={styles.bodyInside} showsVerticalScrollIndicator={false}
              onContentSizeChange={() => { if (reveal.current) { reveal.current = false; body.current?.scrollToEnd({ animated: true }); } }}>
              {failed ? <View style={styles.failed}>
                <Text style={styles.note}>{failed}</Text>
                <Button small label="Try again" onPress={() => load(task)} />
              </View> : !options || !pick ? <View style={styles.skeleton}>
                <Skeleton width={90} height={12} />
                <View style={styles.row}>{[120, 104, 132].map((w) => <Skeleton key={w} width={w} height={42} radius={21} />)}</View>
                <Skeleton width={70} height={12} style={styles.gap} />
                <Skeleton height={42} radius={21} />
              </View> : !options.computers.length ? <Text style={[styles.note, styles.part]}>
                {"There's no computer to run it on yet. Sign in to PacedMind on your computer and it shows here."}
              </Text> : <>
                <Part label={options.pinned ? "Runs on its own computer" : "Runs on"}>
                  {/* Out to the sheet's edges, so a long list scrolls in from the side instead of stopping at the margin. */}
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.bleed} contentContainerStyle={[styles.row, styles.bleedInside]}>
                    {options.computers.map((c) => {
                      const on = c.id === pick.deviceId;
                      return (
                        <Choice key={c.id} on={on} off={!c.takes} onPress={() => change({ deviceId: c.id, executeAccountId: last.current?.accounts?.[c.id]?.[pick.agent] ?? null })}
                          label={`${c.name}${c.online ? "" : ", offline"}${c.takes ? "" : ", doesn't take sessions from elsewhere"}`}>
                          <View style={[styles.online, on && styles.onlineOn, !c.online && styles.away]} />
                          <ChoiceText on={on}>{c.name}</ChoiceText>
                        </Choice>
                      );
                    })}
                  </ScrollView>
                </Part>
                <Part label="Agent">
                  <View style={styles.row} accessibilityRole="radiogroup">
                    {AGENTS.map((a) => {
                      const has = computer?.agents[a]?.has;
                      return <Choice key={a} flex on={a === pick.agent} off={!has} onPress={() => pickAgent(a)} label={`${AGENT[a]}${has ? "" : " · not there"}`} />;
                    })}
                  </View>
                </Part>
                {accounts.length > 0 && <Part label="Account">
                  <View style={[styles.row, styles.wrap]} accessibilityRole="radiogroup">
                    {accounts.map((a) => <Choice key={a.id} on={a.id === pick.executeAccountId}
                      onPress={() => change({ executeAccountId: a.id })} label={a.name} />)}
                  </View>
                </Part>}
                <Part label="Model">
                  <View style={[styles.row, styles.wrap]}>
                    <Choice on={!pick.model} onPress={() => pickModel(null)} label="Default" />
                    {shownModels.map((m) => <Choice key={m.id} on={m.id === pick.model} onPress={() => pickModel(m.id)} label={m.name} />)}
                    {shownModels.length < listed.length && <Choice label="Older models" onPress={() => { animateLayout(); setAllModels(true); }}>
                      <ChoiceText>{`${listed.length - shownModels.length} more`}</ChoiceText>
                    </Choice>}
                  </View>
                </Part>
                {model?.efforts.length > 0 && <Part label="Thinking">
                  <View style={[styles.row, styles.wrap]}>
                    {[null, ...model.efforts].map((e) => (
                      <Choice key={e ?? "default"} on={e === pick.effort} onPress={() => change({ effort: e })} label={e ? thinking(e) : "Default"} />
                    ))}
                  </View>
                </Part>}
              </>}
            </ScrollView>
            {computer && <Text style={styles.how}>
              {!computer.takes ? `${computer.name} doesn't take sessions from elsewhere. Change that in its Settings.`
                : signedOut ? `${AGENT[pick.agent]} isn't signed in on ${computer.name}. Sign in there (${SIGN_IN[pick.agent]} in a terminal), then start it.`
                : [computer.starts ? "Starts right away" : "Asks you there first", computer.code && "needs a code",
                  !computer.online && "offline, waits 10 min"].filter(Boolean).join(" · ")}
            </Text>}
            <Button kind="primary" label={computer ? `Start on ${computer.name}` : "Start"} disabled={!computer?.takes || signedOut} onPress={go} style={styles.go} />
            <Button kind="quiet" label="Cancel" onPress={() => close(null)} />
          </Animated.View>
        </View>
      </Modal>
    </Context.Provider>
  );
}

/** One of the sheet's choices: its name, small and grey, over its pills. */
function Part({ label, children }) {
  return (
    <View style={styles.part}>
      <Text style={LABEL}>{label}</Text>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  modal: { flex: 1, justifyContent: "flex-end", backgroundColor: SCRIM },
  // The body runs to the sheet's sides (its content back on the edge), so the computers' row can scroll out to them.
  body: { flexGrow: 0, marginTop: 2, marginHorizontal: -EDGE },
  bodyInside: { paddingBottom: 4, paddingHorizontal: EDGE },
  part: { marginTop: 22 },
  skeleton: { marginTop: 22, gap: 10 },
  gap: { marginTop: 12 },
  row: { flexDirection: "row", gap: 8 },
  wrap: { flexWrap: "wrap" },
  bleed: { marginHorizontal: -EDGE },
  bleedInside: { paddingHorizontal: EDGE },
  // Online is a filled dot, offline an empty ring: the state in grey, the chosen computer's in its chosen text's colour.
  online: { width: 8, height: 8, borderRadius: 4, backgroundColor: COLOR.mut },
  onlineOn: { backgroundColor: COLOR.strong },
  away: { backgroundColor: "transparent", borderWidth: 1.5, borderColor: COLOR.dim },
  how: { color: COLOR.dim, fontSize: 13, lineHeight: 18, marginTop: 22, textAlign: "center" },
  go: { marginTop: 12 },
  note: { color: COLOR.mut, fontSize: 15, lineHeight: 22 },
  failed: { marginTop: 22, gap: 14, alignItems: "flex-start" },
});
