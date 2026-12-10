import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Animated, Modal, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import * as SecureStore from "expo-secure-store";
import { NeedsCode, SignedOut } from "./api";
import { AGENT, AgentIcon, COLOR, ICON, Icon, LABEL, SPRING, Skeleton, animateLayout, haptic, useReducedMotion } from "./theme";
import { Button, Choice, ChoiceText, Row, SCRIM, SHEET, SheetHead } from "./ui";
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
const EDIT_TITLES = { computer: "Computer", agent: "Agent and account", model: "Model and thinking" };

const Context = createContext(null);

/**
 * Executing a task from the phone: where its session runs (one of your computers), which agent, on which model and how
 * hard it thinks. `choose(task)` slides up the Execute sheet with what PacedMind would pick (the task's computer and
 * model settings, else your last choice), and resolves with the choice, or null when you cancel. `start(task, choice)`
 * then sends it (POST /api/mobile/tasks/:id/start, mobileStart), asking for a current two-factor code when that
 * computer wants one, and resolves with the accepted request. Home's cards fly off between the two, so Execute feels instant.
 */
export function useExecute(onSignedOut) {
  const { choose, start, choosing } = useContext(Context);
  return useMemo(() => ({
    choose,
    choosing,
    start: (task, choice) => start(task, choice, onSignedOut),
    run: async (task) => {
      const choice = await choose(task);
      return choice ? start(task, choice, onSignedOut) : false;
    },
  }), [choose, start, choosing, onSignedOut]);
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
  const [editing, setEditing] = useState(null);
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
    setEditing(null);
    setAllModels(false);
    reveal.current = false;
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
    if (!pick?.deviceId || !resolver.current) return;
    const saved = last.current ?? {};
    last.current = {
      deviceId: pick.deviceId, agent: pick.agent,
      accounts: { ...saved.accounts, [pick.deviceId]: { ...saved.accounts?.[pick.deviceId], [pick.agent]: pick.executeAccountId } },
      models: { ...saved.models, [pick.agent]: { model: pick.model, effort: pick.effort } },
    };
    close(pick);
    SecureStore.setItemAsync(LAST_KEY, JSON.stringify(last.current)).catch(() => {});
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

  const value = useMemo(() => ({ choose, start, choosing: open }), [choose, start, open]);
  const computer = options?.computers.find((c) => c.id === pick?.deviceId);
  const tools = computer?.agents[pick?.agent];
  const accounts = tools?.accounts ?? [];
  const account = accounts.find((a) => a.id === pick?.executeAccountId);
  const models = account?.models ?? tools?.models ?? [];
  const model = models.find((m) => m.id === pick?.model);
  // The computer runs its sessions in Execute, which has no signed-in account of this agent: a thread would fail there.
  const signedOut = !!tools?.signedOut;
  const startDisabled = !computer?.takes || !tools?.has || signedOut;
  const how = !computer ? null
    : !computer.takes ? "This computer doesn't take requests from elsewhere."
      : signedOut ? SIGN_IN[pick.agent] + " on " + computer.name + " before starting."
        : !tools?.has ? "No usable agent on this computer."
          : [!computer.starts && "Approval on computer", computer.code && "Two-factor code",
            !computer.online && "Offline, waits up to 10 min"].filter(Boolean).join(" \u00b7 ");
  // The agent's own "default" entry is the sheet's Default; the rest after the first few wait behind "more".
  const listed = (models.length ? models : pick?.model ? [{ id: pick.model, name: pick.model, efforts: [] }] : []).filter((m) => m.id !== "default");
  const shownModels = allModels || listed.length <= FIRST_MODELS + 1 ? listed
    : listed.filter((m, i) => i < FIRST_MODELS || m.id === pick?.model);
  const change = (next) => {
    if (Object.keys(next).some((k) => next[k] !== pick?.[k])) haptic.select();
    if (!reduced) animateLayout();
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
    if (!reduced) animateLayout();
    setAllModels(false);
    setPick((p) => fit(options, { ...p, agent, executeAccountId: last.current?.accounts?.[p.deviceId]?.[agent] ?? null,
      model: saved?.model ?? null, effort: saved?.effort ?? null }));
  };

  function edit(section) {
    haptic.select();
    setAllModels(false);
    setEditing(section);
  }

  return (
    <Context.Provider value={value}>
      {children}
      {/* A window of its own over the app: it steps aside while the app is locked (lock.jsx), and comes back as it was. */}
      <Modal visible={open && !locked} transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={() => editing ? setEditing(null) : close(null)}>
        <View style={styles.modal}>
          <Pressable style={StyleSheet.absoluteFill} accessible={false} onPress={() => close(null)} />
          <Animated.View accessibilityViewIsModal style={[SHEET, { paddingBottom: insets.bottom + 12, maxHeight: height * 0.82,
            transform: [{ translateY: rise.interpolate({ inputRange: [0, 1], outputRange: [40, 0] }) }] }]}>
            <SheetHead kicker={editing ? undefined : "Execute"} title={editing ? EDIT_TITLES[editing] : task?.title} />
            <ScrollView key={editing ?? "summary"} ref={body} style={styles.body} keyboardShouldPersistTaps="handled"
              onContentSizeChange={() => { if (reveal.current) { reveal.current = false; body.current?.scrollToEnd({ animated: !reduced }); } }}>
              {failed ? <View style={styles.failed}>
                <Text style={styles.note}>{failed}</Text>
                <Button small label="Try again" onPress={() => load(task)} />
              </View> : !options || !pick ? <View style={styles.skeleton}>
                {[0, 1, 2].map((i) => <Skeleton key={i} height={35} radius={12} />)}
              </View> : !computer ? <Text style={[styles.note, styles.options]}>
                Sign in to PacedMind on a computer to run a session.
              </Text> : editing === "computer" ? <View style={styles.options}>
                {options.computers.map((c, i) => <Row key={c.id} title={c.name}
                  meta={!c.takes ? "Remote starts off" : c.online ? undefined : "Offline"}
                  end={c.id === pick.deviceId ? <Icon d={ICON.check} size={16} color={COLOR.accent} /> : null}
                  last={i === options.computers.length - 1} label={c.name}
                  onPress={c.takes ? () => {
                    change({ deviceId: c.id, executeAccountId: last.current?.accounts?.[c.id]?.[pick.agent] ?? null });
                    setEditing(null);
                  } : undefined} />)}
              </View> : editing === "agent" ? <View style={styles.options}>
                <Part label="Agent">
                  <View style={styles.choices} accessibilityRole="radiogroup">
                    {AGENTS.map((a) => {
                      const has = computer.agents[a]?.has;
                      const on = a === pick.agent;
                      return <Choice key={a} on={on} off={!has} onPress={() => pickAgent(a)}
                        label={has ? AGENT[a] : AGENT[a] + ", unavailable on this computer"}>
                        <AgentIcon agent={a} size={16} color={on ? COLOR.strong : COLOR.mut2} />
                        <ChoiceText on={on}>{AGENT[a]}</ChoiceText>
                      </Choice>;
                    })}
                  </View>
                </Part>
                {accounts.length > 0 && <Part label="Account">
                  <View style={styles.choices} accessibilityRole="radiogroup">
                    {accounts.map((a) => <Choice key={a.id} on={a.id === pick.executeAccountId}
                      onPress={() => change({ executeAccountId: a.id })} label={a.name} />)}
                  </View>
                </Part>}
              </View> : editing === "model" ? <View style={styles.options}>
                <Part label="Model">
                  <View style={styles.choices}>
                    <Choice on={!pick.model} onPress={() => pickModel(null)} label="Default" />
                    {shownModels.map((m) => <Choice key={m.id} on={m.id === pick.model} onPress={() => pickModel(m.id)} label={m.name} />)}
                    {shownModels.length < listed.length && <Choice label="More models" onPress={() => setAllModels(true)}>
                      <ChoiceText>{`${listed.length - shownModels.length} more`}</ChoiceText>
                    </Choice>}
                  </View>
                </Part>
                {model?.efforts.length > 0 && <Part label="Thinking">
                  <View style={styles.choices}>
                    {[null, ...model.efforts].map((e) => (
                      <Choice key={e ?? "default"} on={e === pick.effort} onPress={() => change({ effort: e })} label={e ? thinking(e) : "Default"} />
                    ))}
                  </View>
                </Part>}
              </View> : <View style={styles.summary}>
                <RunRow icon={<Icon d={ICON.computer} size={17} color={COLOR.mut2} />} label="Computer" value={computer.name}
                  onPress={options.computers.length > 1 ? () => edit("computer") : undefined} />
                <RunRow icon={<AgentIcon agent={pick.agent} size={17} />} label="Agent" value={AGENT[pick.agent]} detail={account?.name}
                  onPress={() => edit("agent")} />
                <RunRow icon={<Icon d={ICON.spark} size={17} color={COLOR.mut2} />} label="Model" value={model?.name ?? pick.model ?? "Default"} detail={pick.effort && thinking(pick.effort)}
                  onPress={() => edit("model")} last />
              </View>}
            </ScrollView>
            {editing ? <Button small kind="primary" label="Done" style={styles.actions} onPress={() => setEditing(null)} /> : <>
              {how ? <Text style={styles.how}>{how}</Text> : null}
              <View style={styles.actions}>
                <Button small kind="quiet" label="Cancel" onPress={() => close(null)} />
                <Button small kind="primary" label="Start" style={styles.start} disabled={startDisabled} onPress={go} />
              </View>
            </>}
          </Animated.View>
        </View>
      </Modal>
    </Context.Provider>
  );
}

function RunRow({ icon, label, value, detail, onPress, last }) {
  const end = detail ? <View style={styles.selection}>
    <Text numberOfLines={1} style={styles.selectionName}>{value}</Text>
    <Text numberOfLines={1} style={styles.selectionDetail}>{detail}</Text>
  </View> : value;
  return <Row start={icon} title={label} end={end}
    chevron={!!onPress} onPress={onPress} label={[label, value, detail].filter(Boolean).join(", ")} last={last} />;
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
  body: { flexGrow: 0, flexShrink: 1 },
  summary: { backgroundColor: COLOR.raised, borderColor: COLOR.line2, borderWidth: 1, borderRadius: 16, overflow: "hidden", marginTop: 16 },
  selection: { alignItems: "flex-end", flexShrink: 1, maxWidth: "55%" },
  selectionName: { color: COLOR.fg2, fontSize: 14 },
  selectionDetail: { color: COLOR.mut2, fontSize: 12 },
  options: { paddingTop: 16, gap: 16 },
  part: { gap: 4 },
  skeleton: { paddingTop: 18, gap: 8 },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  how: { color: COLOR.mut2, fontSize: 13, lineHeight: 18, marginTop: 11 },
  actions: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 14 },
  start: { flex: 1 },
  note: { color: COLOR.mut, fontSize: 15, lineHeight: 22 },
  failed: { marginTop: 16, gap: 12, alignItems: "flex-start" },
});
