import { Fragment } from "react";
import { Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import Reanimated, { FadeIn, FadeInDown } from "react-native-reanimated";
import { AGENT, COLOR, HAIRLINE, ICON, Icon, SURFACE, TYPE, haptic } from "./theme";
import { Doer } from "./deck";
import { shortDate, timeOf } from "./tasks";
import { useSheet } from "./sheet";
import { taskTime } from "./home-queue.cjs";

export function DayEvents({ events, onOpen }) {
  if (!events.length) return null;
  return (
    <Pressable accessibilityRole="button" accessibilityHint="Open calendar" onPress={onOpen} style={styles.events}>
      {events.map((event, i) => {
        const start = timeOf(event.start);
        const end = timeOf(event.end);
        return (
          <View key={event.id} style={[styles.event, i > 0 && styles.divider]}>
            <Icon d={ICON.calendar} size={16} color={COLOR.mut} />
            <Text style={styles.detail}>{start ? [start, end].filter(Boolean).join("–") : "All day"}</Text>
            <Text style={[styles.title, event.done && styles.detail]} numberOfLines={2}>{event.title}</Text>
          </View>
        );
      })}
    </Pressable>
  );
}

const orders = { planner: "Planner", priority: "Priority", time: "Time" };
/** How many the queue shows until you ask for all. */
const SHORT = 7;

/** A later day, short: "Tomorrow", then "Fri 18". */
function dayOf(value, today = new Date()) {
  const [y, m, d] = value.split("-").map(Number);
  const day = new Date(y, m - 1, d);
  const days = Math.round((day - new Date(today.getFullYear(), today.getMonth(), today.getDate())) / 86_400_000);
  return days === 1 ? "Tomorrow" : day.toLocaleDateString("en-GB", days < 7 ? { weekday: "short", day: "numeric" } : { day: "numeric", month: "short" });
}

/**
 * What's after the task in focus: today's in the order you chose, then the coming days' (`later`, their day), the
 * first few as rows. **Show all** brings the rest in, one after another, as a grid of tiles (rows on a narrow screen or
 * with large text); a tap brings a task into focus.
 */
export function Queue({ tasks, order, expanded, onExpand, onOrder, onPick, onHold }) {
  const { ask } = useSheet();
  const { width, fontScale } = useWindowDimensions();
  const grid = expanded && width >= 360 && fontScale < 1.35;
  const shown = expanded ? tasks : tasks.slice(0, SHORT);

  function chooseOrder() {
    ask({
      title: "Order today’s tasks",
      message: "The first task in this order will come into focus.",
      actions: Object.entries(orders).map(([key, text]) => ({
        text, primary: key === order, onPress: () => onOrder(key),
      })),
    });
  }

  return (
    <View>
      <View style={styles.head}>
        <Text style={styles.label}>Up next · {tasks.length}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={"Order tasks by " + orders[order]} onPress={chooseOrder} style={styles.control}>
          <Text style={styles.detail}>{orders[order]}</Text>
          <Icon d={ICON.down} size={15} />
        </Pressable>
        {tasks.length > 1 && <Pressable accessibilityRole="button" accessibilityState={{ expanded }}
          onPress={() => { haptic.select(); onExpand(!expanded); }} style={styles.control}>
          <Icon d={grid ? ICON.list : ICON.grid} size={15} />
          <Text style={styles.detail}>{expanded ? "Compact" : "Show all"}</Text>
        </Pressable>}
      </View>
      <View style={grid && styles.grid}>
        {shown.map((task, i) => {
          const when = task.later ? dayOf(task.later) : task.overdue ? shortDate(task.due) : taskTime(task) || (task.dueToday ? "Due today" : "");
          const dot = <View style={[styles.dot, { backgroundColor: task.color ?? COLOR.dim }]} />;
          // What Show all brings in comes one after another: every tile of the grid, or the rows past the short list.
          const nth = Math.max(0, Math.min(16, grid ? i : i - SHORT));
          const entering = expanded ? FadeInDown.delay(nth * 32).duration(280) : FadeIn.duration(180);
          return (
            <Fragment key={`${grid ? "tile" : "row"}-${task.id}`}>
              {task.later && !shown[i - 1]?.later && <Reanimated.Text entering={entering} style={[styles.label, styles.later]}>Later</Reanimated.Text>}
              <Reanimated.View entering={entering} style={grid && styles.tileBox}>
                <Pressable accessibilityRole="button" accessibilityHint="Bring into focus"
                  accessibilityLabel={[task.title, task.project, task.overdue && "Overdue", when, AGENT[task.doer]].filter(Boolean).join(", ")}
                  onPress={() => onPick(task.id)} onLongPress={() => onHold(task)}
                  style={({ pressed }) => [grid ? styles.tile : styles.row, !grid && i > 0 && !(task.later && !shown[i - 1]?.later) && styles.divider, pressed && styles.pressed]}>
                  {grid ? <View style={styles.place}>
                    {dot}<Text numberOfLines={1} style={[styles.detail, styles.fill]}>{task.project ?? "Inbox"}</Text><Doer task={task} />
                  </View> : dot}
                  <Text numberOfLines={2} style={[styles.title, grid && styles.tileTitle]}>{task.title}</Text>
                  {!!when && <Text style={[styles.detail, task.overdue && styles.late]}>{grid && task.overdue ? "Overdue · " : ""}{when}</Text>}
                  {!grid && <Doer task={task} />}
                </Pressable>
              </Reanimated.View>
            </Fragment>
          );
        })}
      </View>
      {shown.length < tasks.length && <Pressable accessibilityRole="button" style={styles.more} onPress={() => { haptic.select(); onExpand(true); }}>
        <Text style={styles.detail}>Show all {tasks.length} tasks</Text><Icon d={ICON.down} size={16} />
      </Pressable>}
    </View>
  );
}

const styles = StyleSheet.create({
  events: { ...SURFACE, paddingHorizontal: 16, paddingVertical: 6, marginBottom: 8 },
  event: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 38, paddingVertical: 6 },
  head: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 16 },
  label: { color: COLOR.mut, flexGrow: 1, fontSize: TYPE.section, fontWeight: "600" },
  control: { flexDirection: "row", gap: 5, alignItems: "center", minHeight: 46 },
  more: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, minHeight: 48 },
  row: { flexDirection: "row", alignItems: "center", gap: 11, minHeight: 48, paddingVertical: 8 },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: HAIRLINE },
  grid: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", rowGap: 10 },
  tileBox: { width: "48.7%" },
  tile: { ...SURFACE, padding: 14, gap: 9, minHeight: 132 },
  // The coming days' tasks start under their own word, across the grid.
  later: { width: "100%", flexGrow: 0, marginTop: 16, marginBottom: 4 },
  place: { flexDirection: "row", alignItems: "center", gap: 6 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  fill: { flex: 1 },
  title: { color: COLOR.fg, fontSize: TYPE.row, flex: 1 },
  tileTitle: { flex: 0, flexGrow: 1, fontWeight: "500" },
  detail: { color: COLOR.mut, fontSize: TYPE.meta, fontVariant: ["tabular-nums"] },
  late: { color: COLOR.danger },
  pressed: { opacity: 0.6 },
});
