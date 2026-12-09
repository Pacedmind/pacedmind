import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Animated, Easing, KeyboardAvoidingView, Modal, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { SignedOut } from "./api";
import { AGENT, COLOR, EDGE, ICON, Icon, LABEL, animateLayout, haptic, useReducedMotion } from "./theme";
import { Button, Choice, ChoiceText, Field, SCRIM, SHEET, SheetHead } from "./ui";
import { thinking } from "./handoff";
import { useLock } from "./lock";

const Context = createContext(null);

/** `add()` slides up the new task: resolves true once it's added, false when you cancel. */
export function useNewTask() {
  return useContext(Context);
}

const PRIORITIES = [[0, "None"], [1, "Urgent"], [2, "High"], [3, "Medium"], [4, "Low"]];
const ESTIMATES = [[null, "None"], [15, "15 min"], [30, "30 min"], [60, "1 h"], [120, "2 h"], [240, "4 h"]];
const REPEATS = [[null, "Never"], ["day", "Every day"], ["weekday", "Every weekday"], ["week", "Every week"], ["month", "Every month"]];
const AGENTS = ["claude", "codex"];

const pad = (n) => String(n).padStart(2, "0");
const dayOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** The days the pills offer: today, tomorrow, the coming Saturday and next Monday. */
function nearDays() {
  const now = new Date();
  const at = (n) => {
    const d = new Date(now);
    d.setDate(now.getDate() + n);
    return dayOf(d);
  };
  return { today: at(0), tomorrow: at(1), weekend: at((6 - now.getDay() + 7) % 7), nextWeek: at((1 - now.getDay() + 7) % 7 || 7) };
}

/**
 * A new task, as the planner's quick add makes one: its title first, which still reads a day, a time, #project and
 * !priority, and under Advanced the rest the desktop app's quick add has: a description, where it goes, its due date and
 * planned day, priority, labels, an estimate, how it repeats, who does it, and for an agent the computer, model and
 * thinking level its sessions get, and what must be true when it's done. What Advanced sets wins over the text.
 * Advanced's lists come from GET /api/mobile/tasks (mobileNewTaskOptions); a PacedMind from before it says so.
 */
export function NewTaskProvider({ api, children }) {
  const { locked } = useLock();
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const reduced = useReducedMotion();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [more, setMore] = useState(false);
  const [options, setOptions] = useState(null);
  const [failed, setFailed] = useState(null);
  const [set, setSet] = useState({});
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null);
  const [rise] = useState(() => new Animated.Value(0));
  const resolver = useRef(null);
  const days = useMemo(() => (open ? nearDays() : null), [open]);

  useEffect(() => {
    if (!open) return;
    rise.setValue(reduced ? 1 : 0);
    if (!reduced) Animated.timing(rise, { toValue: 1, duration: 240, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [open, rise, reduced]);

  const load = useCallback(async () => {
    setFailed(null);
    try {
      setOptions(await api.newTaskOptions());
    } catch (e) {
      // A PacedMind from before Advanced answers GET with 405: it would ignore what Advanced sets.
      setFailed(e?.status === 405 || e?.status === 404 ? "old" : e instanceof SignedOut ? "Sign in again first." : e.message);
    }
  }, [api]);

  const add = useCallback(() => new Promise((resolve) => {
    resolver.current?.(false);
    resolver.current = resolve;
    setText("");
    setSet({});
    setLabel("");
    setMore(false);
    setProblem(null);
    setOpen(true);
  }), []);

  function close(added) {
    setOpen(false);
    const resolve = resolver.current;
    resolver.current = null;
    resolve?.(added);
  }

  function toggleMore() {
    haptic.select();
    animateLayout();
    setMore((m) => !m);
    if (!options) load();
  }

  const change = (next) => {
    haptic.select();
    animateLayout();
    setSet((s) => ({ ...s, ...next }));
  };

  async function submit() {
    const value = text.trim();
    if (!value || busy) return;
    setBusy(true);
    setProblem(null);
    const body = {};
    if (more && options) {
      for (const key of ["description", "due", "planned", "priority", "estimate", "repeat", "agent", "deviceId", "model", "effort"]) {
        if (set[key] !== undefined) body[key] = set[key];
      }
      if (set.place !== undefined) Object.assign(body, set.place);
      if (set.labels?.length) body.labels = set.labels;
      const done = (set.doneWhen ?? "").split("\n").map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").trim()).filter(Boolean);
      if (done.length) body.doneWhen = done;
    }
    try {
      await api.add(value, body);
      haptic.success();
      close(true);
    } catch (e) {
      haptic.warning();
      setProblem(e instanceof SignedOut ? "Sign in again first." : e.message);
    } finally {
      setBusy(false);
    }
  }

  const value = useMemo(() => ({ add }), [add]);
  const projects = options ? [...options.areas.flatMap((a) => a.projects), ...options.projects] : [];
  const project = projects.find((p) => p.id === set.place?.projectId);
  // Who does it: you, an agent, or (unset) the project's default agent, else Claude Code.
  const agent = set.agent === "human" ? null : set.agent ?? project?.agent ?? "claude";
  const computers = options?.computers ?? [];
  const computer = computers.find((c) => c.id === set.deviceId);
  // The models: the chosen computer's, else those of the first computer (online first) that lists some.
  const source = computer ?? computers.find((c) => c.agents[agent]?.models.length);
  const models = (source?.agents[agent]?.models ?? []).filter((m) => m.id !== "default");
  const model = models.find((m) => m.id === set.model);
  const labels = [...new Set([...(options?.labels ?? []), ...(set.labels ?? [])])];
  const planned = set.planned !== undefined ? set.planned : set.due ? null : days?.today;
  const count = Object.keys(set).filter((k) => set[k] !== undefined && !(Array.isArray(set[k]) && !set[k].length) && set[k] !== "").length;

  const addLabel = () => {
    const l = label.trim().replace(/^#/, "");
    if (!l) return;
    change({ labels: [...new Set([...(set.labels ?? []), l])] });
    setLabel("");
  };
  const pills = (list, current, key, toBody = (v) => ({ [key]: v })) => (
    <View style={[styles.row, styles.wrap]}>
      {list.map(([v, name]) => <Choice key={String(v)} on={current === v} onPress={() => change(toBody(v))} label={name} />)}
    </View>
  );

  return (
    <Context.Provider value={value}>
      {children}
      <Modal visible={open && !locked} transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={() => close(false)}>
        <KeyboardAvoidingView behavior="padding" style={styles.modal}>
          <Pressable style={StyleSheet.absoluteFill} accessibilityRole="button" accessibilityLabel="Cancel" onPress={() => close(false)} />
          <Animated.View accessibilityViewIsModal style={[SHEET, { paddingBottom: insets.bottom + 12, maxHeight: height * 0.92,
            transform: [{ translateY: rise.interpolate({ inputRange: [0, 1], outputRange: [48, 0] }) }] }]}>
            <SheetHead title="New task" />
            <Field value={text} onChangeText={(v) => { setText(v); setProblem(null); }} autoFocus maxLength={500}
              placeholder="Call Anna fri 10:00" returnKeyType="done" onSubmitEditing={submit} accessibilityLabel="Task title" />
            <Text style={styles.hint}>Planned for today unless you add a day. A time, #project or !priority work too.</Text>
            <Pressable accessibilityRole="button" accessibilityState={{ expanded: more }} onPress={toggleMore} hitSlop={6}
              style={({ pressed }) => [styles.more, pressed && styles.pressed]}>
              <Text style={styles.moreText}>Advanced</Text>
              {count > 0 && <Text style={styles.moreCount}>{`${count} set`}</Text>}
              <View style={[styles.chevron, more && styles.chevronOpen]}><Icon d={ICON.chevron} size={16} color={COLOR.mut2} /></View>
            </Pressable>
            {more && <ScrollView style={styles.body} contentContainerStyle={styles.bodyInside} keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}>
              {failed === "old" ? <Text style={styles.note}>Advanced comes with the next PacedMind update. Until then the title says it all.</Text>
                : failed ? <View style={styles.failed}>
                  <Text style={styles.note}>{failed}</Text>
                  <Button small label="Try again" onPress={load} />
                </View>
                : !options ? <Text style={styles.note}>Loading your projects and computers…</Text>
                : <>
                  <Part label="Description">
                    <Field multiline value={set.description ?? ""} onChangeText={(v) => setSet((s) => ({ ...s, description: v || undefined }))}
                      placeholder="Add details… Markdown works" maxLength={20000} accessibilityLabel="Description" />
                  </Part>
                  <Part label="Where">
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.bleed} contentContainerStyle={[styles.row, styles.bleedInside]}
                      keyboardShouldPersistTaps="handled">
                      <Choice on={!set.place} onPress={() => change({ place: undefined })} label="Inbox" />
                      {options.areas.map((a) => [
                        <Place key={a.id} name={a.name} color={a.color} on={set.place?.areaId === a.id && !set.place?.projectId}
                          onPress={() => change({ place: { areaId: a.id, projectId: null } })} />,
                        ...a.projects.map((p) => <Place key={p.id} name={p.name} color={p.color} on={set.place?.projectId === p.id}
                          onPress={() => change({ place: { projectId: p.id, areaId: a.id } })} />),
                      ])}
                      {options.projects.map((p) => <Place key={p.id} name={p.name} color={p.color} on={set.place?.projectId === p.id}
                        onPress={() => change({ place: { projectId: p.id, areaId: null } })} />)}
                    </ScrollView>
                  </Part>
                  <Part label="Due">
                    {pills([[undefined, "None"], [days.today, "Today"], [days.tomorrow, "Tomorrow"], [days.weekend, "Saturday"], [days.nextWeek, "Next Monday"]],
                      set.due, "due")}
                  </Part>
                  <Part label="Plan for">
                    {pills([[days.today, "Today"], [days.tomorrow, "Tomorrow"], [days.weekend, "Saturday"], [days.nextWeek, "Next Monday"], [null, "No day"]],
                      planned, "planned")}
                  </Part>
                  <Part label="Priority">{pills(PRIORITIES, set.priority ?? 0, "priority")}</Part>
                  <Part label="Labels">
                    {labels.length > 0 && <View style={[styles.row, styles.wrap]}>
                      {labels.map((l) => {
                        const on = set.labels?.includes(l);
                        return <Choice key={l} on={on} label={`#${l}`}
                          onPress={() => change({ labels: on ? set.labels.filter((x) => x !== l) : [...(set.labels ?? []), l] })} />;
                      })}
                    </View>}
                    <Field value={label} onChangeText={setLabel} onSubmitEditing={addLabel} onBlur={addLabel} returnKeyType="done"
                      placeholder="Add a label" maxLength={40} autoCapitalize="none" accessibilityLabel="Add a label" style={styles.space} />
                  </Part>
                  <Part label="Estimate">{pills(ESTIMATES, set.estimate ?? null, "estimate")}</Part>
                  <Part label="Repeats">{pills(REPEATS, set.repeat ?? null, "repeat")}</Part>
                  <Part label="Who does it">
                    <View style={[styles.row, styles.wrap]}>
                      <Choice on={set.agent === undefined} onPress={() => change({ agent: undefined, model: undefined, effort: undefined })}
                        label={project?.agent ? `Project's (${AGENT[project.agent]})` : "Default"} />
                      <Choice on={set.agent === "human"} onPress={() => change({ agent: "human", deviceId: undefined, model: undefined, effort: undefined })} label="Me" />
                      {AGENTS.map((a) => <Choice key={a} on={set.agent === a} onPress={() => change({ agent: a, model: undefined, effort: undefined })} label={AGENT[a]} />)}
                    </View>
                  </Part>
                  {agent && computers.length > 0 && <Part label="Runs on">
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.bleed} contentContainerStyle={[styles.row, styles.bleedInside]}>
                      <Choice on={!set.deviceId} onPress={() => change({ deviceId: undefined })} label="Any computer" />
                      {computers.map((c) => {
                        const on = c.id === set.deviceId;
                        return (
                          <Choice key={c.id} on={on} onPress={() => change({ deviceId: c.id, model: undefined, effort: undefined })}
                            label={`${c.name}${c.online ? "" : ", offline"}`}>
                            <View style={[styles.online, on && styles.onlineOn, !c.online && styles.away]} />
                            <ChoiceText on={on}>{c.name}</ChoiceText>
                          </Choice>
                        );
                      })}
                    </ScrollView>
                  </Part>}
                  {agent && <Part label={`${AGENT[agent]}'s model`}>
                    <View style={[styles.row, styles.wrap]}>
                      <Choice on={!set.model} onPress={() => change({ model: undefined, effort: undefined })} label="Default" />
                      {models.map((m) => <Choice key={m.id} on={m.id === set.model} onPress={() => change({ model: m.id, effort: undefined })} label={m.name} />)}
                    </View>
                  </Part>}
                  {agent && model?.efforts.length > 0 && <Part label="Thinking">
                    {pills([[undefined, "Default"], ...model.efforts.map((e) => [e, thinking(e)])], set.effort, "effort")}
                  </Part>}
                  <Part label="Done when">
                    <Field multiline value={set.doneWhen ?? ""} onChangeText={(v) => setSet((s) => ({ ...s, doneWhen: v || undefined }))}
                      placeholder={"One per line, e.g.\nThe export has the filtered rows"} maxLength={8000} accessibilityLabel="Done when" />
                  </Part>
                </>}
            </ScrollView>}
            {problem && <Text style={styles.problem} accessibilityLiveRegion="polite">{problem}</Text>}
            <Button kind="primary" label="Add task" busy={busy} disabled={!text.trim()} onPress={submit} style={styles.go} />
            <Button kind="quiet" label="Cancel" onPress={() => close(false)} />
          </Animated.View>
        </KeyboardAvoidingView>
      </Modal>
    </Context.Provider>
  );
}

/** A place to put it: an area (its to-dos) or a project, its colour as a dot. */
function Place({ name, color, on, onPress }) {
  return (
    <Choice on={on} onPress={onPress} label={name}>
      <View style={[styles.dot, { backgroundColor: color ?? COLOR.mut }]} />
      <ChoiceText on={on}>{name}</ChoiceText>
    </Choice>
  );
}

/** One of Advanced's choices: its name, small and grey, over its pills or box. */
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
  hint: { color: COLOR.dim, fontSize: 13, lineHeight: 18, marginTop: 10 },
  more: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44, marginTop: 8 },
  moreText: { color: COLOR.fg, fontSize: 15, fontWeight: "500" },
  moreCount: { color: COLOR.mut2, fontSize: 13 },
  chevron: { marginLeft: "auto", transform: [{ rotate: "90deg" }] },
  chevronOpen: { transform: [{ rotate: "-90deg" }] },
  pressed: { opacity: 0.6 },
  body: { flexGrow: 0, flexShrink: 1, marginHorizontal: -EDGE },
  bodyInside: { paddingHorizontal: EDGE, paddingBottom: 8 },
  part: { marginTop: 18 },
  row: { flexDirection: "row", gap: 8 },
  wrap: { flexWrap: "wrap" },
  bleed: { marginHorizontal: -EDGE },
  bleedInside: { paddingHorizontal: EDGE },
  space: { marginTop: 10 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  online: { width: 8, height: 8, borderRadius: 4, backgroundColor: COLOR.mut },
  onlineOn: { backgroundColor: COLOR.strong },
  away: { backgroundColor: "transparent", borderWidth: 1.5, borderColor: COLOR.dim },
  note: { color: COLOR.mut, fontSize: 15, lineHeight: 22, marginTop: 8 },
  failed: { marginTop: 8, gap: 12, alignItems: "flex-start" },
  problem: { color: COLOR.danger, fontSize: 14, lineHeight: 20, marginTop: 14 },
  go: { marginTop: 14 },
});
