import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Animated, Easing, Keyboard, KeyboardAvoidingView, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { SignedOut } from "./api";
import { AGENT, AgentIcon, COLOR, HAIRLINE, ICON, Icon, animateLayout, haptic, useReducedMotion } from "./theme";
import { AreaMark, SCRIM } from "./ui";
import { useLock } from "./lock";

const Context = createContext(null);

/** `add()` opens the new task over the keyboard, ready to type: resolves true once it's added, false when you cancel. */
export function useNewTask() {
  return useContext(Context);
}

const PRIORITIES = [[undefined, "No priority"], [1, "Urgent"], [2, "High"], [3, "Medium"], [4, "Low"]];
const DOERS = [[undefined, "Default"], ["human", "Me"], ["claude", AGENT.claude], ["codex", AGENT.codex]];

const pad = (n) => String(n).padStart(2, "0");
const dayOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** The days the new task offers: today (unset, as the planner plans it), tomorrow, the coming Saturday, next Monday, or none. */
function nearDays() {
  const now = new Date();
  const at = (n) => {
    const d = new Date(now);
    d.setDate(now.getDate() + n);
    return dayOf(d);
  };
  const saturday = (6 - now.getDay() + 7) % 7 || 7;
  const monday = (1 - now.getDay() + 7) % 7 || 7;
  return [[undefined, "Today"], [at(1), "Tomorrow"], ...(saturday > 1 ? [[at(saturday), "Saturday"]] : []), ...(monday > 1 ? [[at(monday), "Next Monday"]] : []),
    [null, "No day"]];
}

/**
 * A new task in a box over the keyboard, which is up as soon as the box is: you type its title and send it with the
 * white button. The title still reads a day, a time, #project and !priority, as the planner's quick add does. Under
 * it four quiet chips say the rest, each opening a short list in the box: the day it's planned for, where it goes
 * (the Inbox, an area or a project), its priority, and who does it. What a chip sets wins over the text. The places
 * come from GET /api/mobile/tasks (mobileNewTaskOptions); on a PacedMind from before it the chips stay away and the
 * title says it all.
 */
export function NewTaskProvider({ api, origin, children }) {
  const { locked } = useLock();
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  // What the chips set: { planned, place, priority, agent }, each unset until you choose.
  const [set, setSet] = useState({});
  // The chip whose list is open: "when", "where", "priority", "who", or null.
  const [menu, setMenu] = useState(null);
  const [options, setOptions] = useState(null);
  const [old, setOld] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null);
  const [rise] = useState(() => new Animated.Value(0));
  const resolver = useRef(null);
  const input = useRef(null);
  const days = useMemo(() => (open ? nearDays() : []), [open]);

  useEffect(() => {
    if (!open) return;
    rise.setValue(reduced ? 1 : 0);
    if (!reduced) Animated.timing(rise, { toValue: 1, duration: 260, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [open, rise, reduced]);

  const load = useCallback(() => api.newTaskOptions().then((next) => {
    setOptions(next);
    setOld(false);
  }, (e) => {
    // A PacedMind from before the chips answers GET with 405: it would ignore what they set.
    if (e?.status === 405 || e?.status === 404) setOld(true);
  }), [api]);

  const add = useCallback(() => new Promise((resolve) => {
    resolver.current?.(false);
    resolver.current = resolve;
    setText("");
    setSet({});
    setMenu(null);
    setProblem(null);
    setOpen(true);
    load();
  }), [load]);

  /**
   * The keyboard, as soon as the box shows. Android doesn't raise it for a box that took the focus before its window
   * had it, so the box asks once the window is up, and once more if the keyboard still hasn't come.
   */
  function raise() {
    input.current?.focus();
    setTimeout(() => input.current?.focus(), 80);
    setTimeout(() => {
      if (Keyboard.isVisible()) return;
      input.current?.blur();
      input.current?.focus();
    }, 420);
  }

  function close(added) {
    setOpen(false);
    const resolve = resolver.current;
    resolver.current = null;
    resolve?.(added);
  }

  function toggle(which) {
    haptic.select();
    animateLayout();
    setMenu((m) => (m === which ? null : which));
  }

  function choose(next) {
    haptic.select();
    animateLayout();
    setSet((s) => ({ ...s, ...next }));
    setMenu(null);
  }

  async function submit() {
    const value = text.trim();
    if (!value || busy) return;
    setBusy(true);
    setProblem(null);
    const body = {};
    if (options) {
      for (const key of ["planned", "priority", "agent"]) if (set[key] !== undefined) body[key] = set[key];
      if (set.place) Object.assign(body, set.place);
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
  const areas = options?.areas ?? [];
  const loose = options?.projects ?? [];
  const projects = [...areas.flatMap((a) => a.projects.map((p) => ({ ...p, areaId: a.id }))), ...loose];
  const project = projects.find((p) => p.id === set.place?.projectId);
  const area = areas.find((a) => a.id === set.place?.areaId);
  const day = days.find(([v]) => v === set.planned)?.[1] ?? "Today";
  const priority = PRIORITIES.find(([v]) => v === set.priority)?.[1];
  // Who does it when nothing says: the project's agent, else Claude Code.
  const usual = project?.agent && project.agent !== "human" ? AGENT[project.agent] : project?.agent === "human" ? "Me" : AGENT.claude;

  return (
    <Context.Provider value={value}>
      {children}
      <Modal visible={open && !locked} transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onShow={raise}
        onRequestClose={() => (menu ? setMenu(null) : close(false))}>
        <KeyboardAvoidingView behavior="padding" style={styles.modal}>
          <Pressable style={StyleSheet.absoluteFill} accessibilityRole="button" accessibilityLabel="Cancel" onPress={() => close(false)} />
          <Animated.View accessibilityViewIsModal style={[styles.box, { marginBottom: insets.bottom + 10,
            opacity: rise, transform: [{ translateY: rise.interpolate({ inputRange: [0, 1], outputRange: [28, 0] }) }] }]}>
            <TextInput ref={input} value={text} onChangeText={(v) => { setText(v); setProblem(null); }} autoFocus maxLength={500} multiline submitBehavior="submit"
              placeholder="Add a task…" placeholderTextColor={COLOR.dim} returnKeyType="done" onSubmitEditing={submit}
              accessibilityLabel="Task title" style={styles.title} />
            {problem && <Text style={styles.problem} accessibilityLiveRegion="polite">{problem}</Text>}

            {/* The list of the chip you tapped, in the box itself: the keyboard stays where it is. */}
            {menu && <ScrollView style={styles.menu} keyboardShouldPersistTaps="always" showsVerticalScrollIndicator={false}>
              {menu === "when" && days.map(([v, name]) => <Option key={String(v)} label={name} on={set.planned === v} onPress={() => choose({ planned: v })} />)}
              {menu === "priority" && PRIORITIES.map(([v, name]) => <Option key={String(v)} label={name} on={set.priority === v} onPress={() => choose({ priority: v })} />)}
              {menu === "who" && DOERS.map(([v, name]) => (
                <Option key={String(v)} label={v === undefined ? `${name} (${usual})` : name} on={set.agent === v} onPress={() => choose({ agent: v })}
                  start={v === "claude" || v === "codex" ? <AgentIcon agent={v} size={17} color={COLOR.fg2} />
                    : <Icon d={v === "human" ? ICON.user : ICON.spark} size={18} color={COLOR.fg2} />} />
              ))}
              {menu === "where" && <>
                <Option label="Inbox" on={!set.place} onPress={() => choose({ place: undefined })} start={<Icon d={ICON.inbox} size={19} color={COLOR.fg2} />} />
                {areas.map((a) => [
                  <Option key={a.id} label={a.name} on={set.place?.areaId === a.id && !set.place?.projectId}
                    onPress={() => choose({ place: { areaId: a.id, projectId: null } })} start={<AreaMark area={a} origin={origin} size={24} />} />,
                  ...a.projects.map((p) => <Option key={p.id} inner label={p.name} on={set.place?.projectId === p.id}
                    onPress={() => choose({ place: { projectId: p.id, areaId: a.id } })} start={<View style={[styles.dot, { backgroundColor: p.color ?? COLOR.mut }]} />} />),
                ])}
                {loose.map((p) => <Option key={p.id} label={p.name} on={set.place?.projectId === p.id}
                  onPress={() => choose({ place: { projectId: p.id, areaId: null } })} start={<View style={[styles.dot, { backgroundColor: p.color ?? COLOR.mut }]} />} />)}
                {!options && <Text style={styles.wait}>Loading your areas…</Text>}
              </>}
            </ScrollView>}

            <View style={styles.bar}>
              {old ? <Text numberOfLines={2} style={styles.hint}>A day, a time, #project or !priority in the title work.</Text>
                : <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="always" style={styles.chips} contentContainerStyle={styles.chipsInside}>
                  <Chip icon={ICON.calendar} label={day} set={set.planned !== undefined} on={menu === "when"} name="Planned for" onPress={() => toggle("when")} />
                  <Chip label={project?.name ?? area?.name ?? "Inbox"} set={!!set.place} on={menu === "where"} name="Where" onPress={() => toggle("where")}
                    start={project ? <View style={[styles.dot, { backgroundColor: project.color ?? COLOR.mut }]} />
                      : area ? <AreaMark area={area} origin={origin} size={18} /> : <Icon d={ICON.inbox} size={16} width={1.8} color={COLOR.mut} />} />
                  <Chip icon={ICON.flag} label={set.priority ? priority : null} set={!!set.priority} on={menu === "priority"} name="Priority" onPress={() => toggle("priority")} />
                  <Chip icon={set.agent === "human" ? ICON.user : ICON.spark} label={set.agent ? DOERS.find(([v]) => v === set.agent)?.[1] : null}
                    set={!!set.agent} on={menu === "who"} name="Who does it" onPress={() => toggle("who")}
                    start={set.agent === "claude" || set.agent === "codex" ? <AgentIcon agent={set.agent} size={15} color={COLOR.strong} /> : null} />
                </ScrollView>}
              <Pressable accessibilityRole="button" accessibilityLabel="Add task" accessibilityState={{ disabled: !text.trim(), busy }}
                disabled={!text.trim() || busy} onPress={submit} hitSlop={6}
                style={({ pressed }) => [styles.send, !text.trim() && styles.sendOff, pressed && styles.pressed]}>
                {busy ? <ActivityIndicator color={COLOR.onLight} /> : <Icon d={ICON.up} size={20} width={2.4} color={COLOR.onLight} />}
              </Pressable>
            </View>
          </Animated.View>
        </KeyboardAvoidingView>
      </Modal>
    </Context.Provider>
  );
}

/**
 * One of the new task's chips: its icon (or `start`, a mark drawn by hand) and, once it says something, its value.
 * Grey until you set it; `on` while its list is open.
 */
function Chip({ icon, start, label, set, on, name, onPress }) {
  const color = set ? COLOR.strong : COLOR.mut;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label ? `${name}: ${label}` : name} accessibilityState={{ expanded: !!on }} onPress={onPress} hitSlop={4}
      style={({ pressed }) => [styles.chip, !label && styles.chipBare, on && styles.chipOn, pressed && styles.pressed]}>
      {start ?? <Icon d={icon} size={16} width={1.8} color={color} />}
      {label ? <Text numberOfLines={1} style={[styles.chipText, { color }]}>{label}</Text> : null}
    </Pressable>
  );
}

/** A line of a chip's list: what's before it (a mark, a dot), its name, and a check when it's the one chosen. */
function Option({ label, start, on, inner, onPress }) {
  return (
    <Pressable accessibilityRole="radio" accessibilityLabel={label} accessibilityState={{ selected: !!on }} onPress={onPress}
      android_ripple={{ color: "rgba(255,255,255,0.06)" }} style={({ pressed }) => [styles.option, inner && styles.optionInner, pressed && styles.optionPressed]}>
      {start ? <View style={styles.optionStart}>{start}</View> : null}
      <Text numberOfLines={1} style={[styles.optionText, on && styles.optionOn]}>{label}</Text>
      {on ? <Icon d={ICON.check} size={17} width={2.2} color={COLOR.strong} /> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  modal: { flex: 1, justifyContent: "flex-end", backgroundColor: SCRIM },
  // The bar at Home's foot, grown: a box over the keyboard, a little in from the screen's sides.
  box: { marginHorizontal: 10, borderRadius: 28, backgroundColor: "#252527", borderWidth: 1, borderColor: HAIRLINE, paddingTop: 14, paddingBottom: 10 },
  title: { color: COLOR.strong, fontSize: 17, lineHeight: 24, minHeight: 36, maxHeight: 120, paddingVertical: 6, paddingHorizontal: 20, textAlignVertical: "top" },
  problem: { color: COLOR.danger, fontSize: 14, lineHeight: 20, marginTop: 6, marginHorizontal: 20 },
  // A chip's list: plain lines between the title and the chips.
  menu: { flexGrow: 0, maxHeight: 236, marginTop: 6, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: "rgba(255,255,255,0.09)" },
  option: { minHeight: 46, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 20 },
  optionInner: { paddingLeft: 34 },
  optionPressed: { backgroundColor: "rgba(255,255,255,0.06)" },
  optionStart: { width: 24, alignItems: "center" },
  optionText: { flex: 1, color: COLOR.fg2, fontSize: 16 },
  optionOn: { color: COLOR.strong, fontWeight: "500" },
  wait: { color: COLOR.mut2, fontSize: 14.5, paddingHorizontal: 20, paddingVertical: 12 },
  dot: { width: 9, height: 9, borderRadius: 5 },
  bar: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 10, paddingLeft: 12, paddingRight: 10 },
  hint: { flex: 1, color: COLOR.dim, fontSize: 13, lineHeight: 18, paddingLeft: 8 },
  chips: { flex: 1 },
  chipsInside: { gap: 6, alignItems: "center", paddingRight: 6 },
  chip: { height: 36, borderRadius: 18, paddingHorizontal: 12, flexDirection: "row", alignItems: "center", gap: 7, backgroundColor: "rgba(255,255,255,0.07)", maxWidth: 170 },
  chipBare: { width: 36, paddingHorizontal: 0, justifyContent: "center" },
  chipOn: { backgroundColor: "rgba(255,255,255,0.16)" },
  chipText: { fontSize: 14.5, fontWeight: "500", flexShrink: 1 },
  send: { width: 38, height: 38, borderRadius: 19, backgroundColor: COLOR.strong, alignItems: "center", justifyContent: "center" },
  sendOff: { opacity: 0.3 },
  pressed: { opacity: 0.6 },
});
