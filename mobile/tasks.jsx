import { Animated, Pressable, StyleSheet, Text, View } from "react-native";
import { COLOR, ICON, INSET, Icon, LABEL, SURFACE, TYPE, animateLayout, haptic, usePop } from "./theme";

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

/** A section of a list: its name (with a count) in small grey, then its rows together on one raised surface. */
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
 * A task with a circle to check it off: the circle springs and the phone confirms under your finger. The row opens the
 * task's details. `overdue` shows its due date in muted red.
 */
export function TaskRow({ task, overdue, onToggle, onOpen, last }) {
  const [scale, pop] = usePop();
  const due = task.due && (overdue ? `Due ${shortDate(task.due)}` : timeOf(task.due) ?? null);
  const when = due ?? task.plannedTime;
  function toggle() {
    pop();
    if (!task.done) haptic.success();
    animateLayout();
    onToggle();
  }
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={task.title} onPress={onOpen}
      android_ripple={{ color: COLOR.sel }} style={[styles.row, !last && styles.divider]}>
      <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: task.done }} accessibilityLabel={`Done: ${task.title}`}
        onPress={toggle} hitSlop={14}>
        <Animated.View style={[styles.circle, task.priority === 1 && !task.done && styles.urgent, task.done && styles.circleDone, { transform: [{ scale }] }]}>
          {task.done && <Icon d={ICON.check} size={13} width={3} color={COLOR.bg} />}
        </Animated.View>
      </Pressable>
      <View style={styles.rowText}>
        <Text numberOfLines={2} style={[styles.rowTitle, task.done && styles.doneText]}>{task.title}</Text>
        {(task.project || when) && <View style={styles.meta}>
          {task.color && <View style={[styles.dot, { backgroundColor: task.color }]} />}
          <Text numberOfLines={1} style={styles.metaText}>
            {task.project}{task.project && when ? " · " : ""}
            {when && <Text style={overdue && !task.done ? styles.danger : null}>{when}</Text>}
          </Text>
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

// A section's name sits LABEL's distance over its surface; the count mirrors it on the right.
const { marginBottom: LABEL_GAP, marginLeft: LABEL_SIDE, ...LABEL_TEXT } = LABEL;

export const styles = StyleSheet.create({
  section: { marginTop: 28 },
  first: { marginTop: 24 },
  sectionHead: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 12, marginBottom: LABEL_GAP, marginHorizontal: LABEL_SIDE },
  sectionTitle: { ...LABEL_TEXT, flexShrink: 1 },
  count: { color: COLOR.dim, fontSize: TYPE.meta, fontVariant: ["tabular-nums"] },
  group: { ...SURFACE, paddingHorizontal: INSET, overflow: "hidden" },
  danger: { color: COLOR.danger },
  row: { flexDirection: "row", alignItems: "flex-start", minHeight: 54, paddingVertical: 15, gap: 14 },
  divider: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: COLOR.line2 },
  circle: { width: 22, height: 22, borderRadius: 11, borderWidth: 1.5, borderColor: COLOR.faint, alignItems: "center", justifyContent: "center" },
  urgent: { borderColor: COLOR.mut },
  circleDone: { backgroundColor: COLOR.mut2, borderColor: COLOR.mut2 },
  rowText: { flex: 1 },
  rowTitle: { color: COLOR.fg, fontSize: TYPE.row, lineHeight: 22 },
  doneText: { color: COLOR.dim, textDecorationLine: "line-through" },
  meta: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 3 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  metaText: { color: COLOR.mut2, fontSize: TYPE.meta, flexShrink: 1 },
  event: { flexDirection: "row", alignItems: "baseline", minHeight: 54, paddingVertical: 15, gap: 14 },
  eventTime: { color: COLOR.mut2, fontSize: TYPE.meta, width: 88, fontVariant: ["tabular-nums"] },
  eventTitle: { color: COLOR.fg, fontSize: TYPE.row, lineHeight: 22, flex: 1 },
});
