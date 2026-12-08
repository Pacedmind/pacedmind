import { Animated, Pressable, StyleSheet, Text, View } from "react-native";
import { COLOR, ICON, Icon, TYPE, animateLayout, tick, usePop } from "./theme";

/** "HH:mm" from a local "YYYY-MM-DDTHH:mm", or null for a whole day. */
export const timeOf = (value) => (value && value.length > 10 ? value.slice(11, 16) : null);

const localDate = (value) => {
  const [y, m, d] = value.slice(0, 10).split("-").map(Number);
  return new Date(y, m - 1, d);
};

export const shortDate = (value) => localDate(value).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

/** A day's heading: "Tomorrow", then "Wednesday 10 Dec". */
export function dayTitle(value, today = new Date()) {
  const day = localDate(value);
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const days = Math.round((day - start) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  return day.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "short" });
}

/** A section of a list: its heading (with a count), then its rows. */
export function Section({ title, count, danger, children, first }) {
  return (
    <View style={[styles.section, first && styles.first]}>
      {title && <View style={styles.sectionHead}>
        <Text accessibilityRole="header" style={[styles.sectionTitle, danger && styles.danger]}>{title}</Text>
        {count > 0 && <Text style={[styles.count, danger && styles.danger]}>{count}</Text>}
      </View>}
      <View style={styles.group}>{children}</View>
    </View>
  );
}

/**
 * A task with a circle to check it off: the circle springs and the phone ticks under your finger. The row opens the
 * task's details. `overdue` shows its due date in muted red.
 */
export function TaskRow({ task, overdue, onToggle, onOpen, last }) {
  const [scale, pop] = usePop();
  const due = task.due && (overdue ? `Due ${shortDate(task.due)}` : timeOf(task.due) ?? null);
  const meta = [task.project, due ?? task.plannedTime].filter(Boolean);
  function toggle() {
    pop();
    if (!task.done) tick();
    animateLayout();
    onToggle();
  }
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={task.title} onPress={onOpen}
      android_ripple={{ color: COLOR.sel }} style={[styles.row, !last && styles.divider]}>
      <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: task.done }} accessibilityLabel={`Done: ${task.title}`}
        onPress={toggle} hitSlop={14}>
        <Animated.View style={[styles.circle, task.priority === 1 && !task.done && styles.urgent, task.done && styles.circleDone, { transform: [{ scale }] }]}>
          {task.done && <Icon d={ICON.check} size={15} width={3} color={COLOR.bg} />}
        </Animated.View>
      </Pressable>
      <View style={styles.rowText}>
        <Text numberOfLines={3} style={[styles.rowTitle, task.done && styles.doneText]}>{task.title}</Text>
        {meta.length > 0 && <View style={styles.meta}>
          {task.color && <View style={[styles.dot, { backgroundColor: task.color }]} />}
          <Text numberOfLines={1} style={[styles.metaText, overdue && !task.done && styles.danger]}>{meta.join(" · ")}</Text>
        </View>}
      </View>
    </Pressable>
  );
}

/** A calendar entry: its time (or All day) and its title. */
export function EventRow({ event, last }) {
  const start = timeOf(event.start);
  const end = timeOf(event.end);
  return (
    <View style={[styles.event, !last && styles.divider]}>
      <Text style={styles.eventTime}>{start ? `${start}${end ? `–${end}` : ""}` : "All day"}</Text>
      <Text numberOfLines={2} style={[styles.eventTitle, event.done && styles.doneText]}>{event.title}</Text>
    </View>
  );
}

/** Marks a task done or not in a list of sections, as `{ ...list, sections: [{ tasks }] }`. */
export const markDone = (list, id, done) => list && {
  ...list, sections: list.sections.map((s) => ({ ...s, tasks: s.tasks.map((t) => (t.id === id ? { ...t, done } : t)) })),
};

export const styles = StyleSheet.create({
  section: { marginTop: 30 },
  first: { marginTop: 18 },
  sectionHead: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", marginBottom: 6, paddingHorizontal: 2 },
  sectionTitle: { color: COLOR.fg2, fontSize: TYPE.section, fontWeight: "600", letterSpacing: 0.1 },
  count: { color: COLOR.mut2, fontSize: TYPE.small, fontVariant: ["tabular-nums"] },
  group: { borderRadius: 18, backgroundColor: COLOR.raised, borderWidth: StyleSheet.hairlineWidth, borderColor: COLOR.line2, paddingLeft: 16, overflow: "hidden" },
  danger: { color: COLOR.danger },
  row: { flexDirection: "row", alignItems: "flex-start", paddingVertical: 14, paddingRight: 14, gap: 14 },
  divider: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: COLOR.line2 },
  circle: { width: 24, height: 24, borderRadius: 12, borderWidth: 1.8, borderColor: COLOR.faint, marginTop: 0, alignItems: "center", justifyContent: "center" },
  urgent: { borderColor: COLOR.mut },
  circleDone: { backgroundColor: COLOR.mut, borderColor: COLOR.mut },
  rowText: { flex: 1 },
  rowTitle: { color: COLOR.fg, fontSize: TYPE.row, lineHeight: 23 },
  doneText: { color: COLOR.dim, textDecorationLine: "line-through" },
  meta: { flexDirection: "row", alignItems: "center", gap: 7, marginTop: 4 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  metaText: { color: COLOR.mut, fontSize: TYPE.meta, flexShrink: 1 },
  event: { flexDirection: "row", alignItems: "baseline", paddingVertical: 13, paddingRight: 14, gap: 14 },
  eventTime: { color: COLOR.mut, fontSize: TYPE.meta, width: 96, fontVariant: ["tabular-nums"] },
  eventTitle: { color: COLOR.fg, fontSize: TYPE.row - 1, lineHeight: 22, flex: 1 },
});
