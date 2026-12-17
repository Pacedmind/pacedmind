import { Children, isValidElement } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { COLOR, ICON, INSET, Icon, SkeletonRows, TYPE, haptic } from "./theme";
import { Group, Row } from "./ui";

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

/**
 * A section of Home's list: a Group (its name and a count over one surface) that keeps Home's spacing. Rows (TaskRow,
 * EventRow, Row) run to the surface's edges; anything else in it (Home's questions) sits INSET in from them.
 */
export function Section({ title, count, danger, children, first }) {
  return (
    <Group label={title} count={count > 0 ? count : null} danger={danger} style={[styles.section, first && styles.first]}>
      {Children.map(children, (child) => (child == null || (isValidElement(child) && ROWS.has(child.type))
        ? child : <View style={styles.inset}>{child}</View>))}
    </Group>
  );
}

/**
 * A task as a row, with a circle to check it off: it fills at once and the phone confirms under your finger. The row
 * opens the task's details (a hold does `onLongPress`, when given). `overdue` shows its due date in muted red; `end`
 * is what the row shows at its end (Timeline's day).
 */
export function TaskRow({ task, overdue, onToggle, onOpen, onLongPress, end, last }) {
  const due = task.due && (overdue ? `Due ${shortDate(task.due)}` : timeOf(task.due) ?? null);
  const when = due ?? task.plannedTime;
  function toggle() {
    if (!task.done) haptic.success();
    onToggle();
  }
  return (
    <Row label={task.title} title={task.title} muted={task.done} onPress={onOpen} onLongPress={onLongPress} end={end} last={last}
      start={<Pressable accessibilityRole="checkbox" accessibilityState={{ checked: task.done }} accessibilityLabel={`Done: ${task.title}`}
        onPress={toggle} hitSlop={14} style={[styles.circle, task.priority === 1 && !task.done && styles.urgent, task.done && styles.circleDone]}>
        {task.done && <Icon d={ICON.check} size={13} width={3} color={COLOR.bg} />}
      </Pressable>}>
      {task.project || when ? <View style={styles.meta}>
        {task.color ? <View style={[styles.dot, { backgroundColor: task.color }]} /> : null}
        <Text numberOfLines={1} style={styles.metaText}>
          {task.project}{task.project && when ? " · " : ""}
          {when ? <Text style={overdue && !task.done ? styles.danger : null}>{when}</Text> : null}
        </Text>
      </View> : null}
    </Row>
  );
}

/** A calendar entry as a row: its time (start over end, or All day), then its title. */
export function EventRow({ event, last, onPress }) {
  const start = timeOf(event.start);
  const end = timeOf(event.end);
  return (
    <Row title={event.title} label={event.title} muted={event.done} last={last} onPress={onPress}
      start={<View style={styles.times}>
        <Text style={styles.time}>{start ?? "All day"}</Text>
        {start && end ? <Text style={styles.timeEnd}>{end}</Text> : null}
      </View>} />
  );
}

/** A Group of placeholder rows, for a list that's on its way. */
export function LoadingGroup({ label, rows = 5 }) {
  return <Group label={label}><View style={styles.loading}><SkeletonRows rows={rows} /></View></Group>;
}

/** The rows a Section leaves at its surface's edges (they keep INSET themselves). */
const ROWS = new Set([TaskRow, EventRow, Row]);

/** Marks a task done or not in a list of sections, as `{ ...list, sections: [{ tasks }] }`. */
export const markDone = (list, id, done) => list && {
  ...list, sections: list.sections.map((s) => ({ ...s, tasks: s.tasks.map((t) => (t.id === id ? { ...t, done } : t)) })),
};

export const styles = StyleSheet.create({
  // Home's sections keep their distance from what's above them (the display, the cards).
  section: { marginTop: 28, marginBottom: 0 },
  first: { marginTop: 24 },
  inset: { paddingHorizontal: INSET },
  loading: { paddingHorizontal: INSET, paddingVertical: 4 },
  danger: { color: COLOR.danger },
  circle: { width: 22, height: 22, borderRadius: 11, borderWidth: 1.5, borderColor: COLOR.faint, alignItems: "center", justifyContent: "center" },
  urgent: { borderColor: COLOR.mut },
  circleDone: { backgroundColor: COLOR.mut2, borderColor: COLOR.mut2 },
  meta: { flexDirection: "row", alignItems: "center", gap: 6 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  metaText: { color: COLOR.dim, fontSize: TYPE.meta, flexShrink: 1 },
  times: { width: 56, alignItems: "flex-start" },
  time: { color: COLOR.fg2, fontSize: 14, lineHeight: 20, fontVariant: ["tabular-nums"] },
  timeEnd: { color: COLOR.dim, fontSize: TYPE.meta, fontVariant: ["tabular-nums"] },
});
