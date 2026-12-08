import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { COLOR, ICON, Icon, TAB_H } from "./theme";

/** The planner's pages, as tiles. Up to two can be pinned to the tab bar. */
export const PAGES = [
  { id: "inbox", label: "Inbox", path: "/inbox", icon: ICON.inbox },
  { id: "upcoming", label: "Upcoming", path: "/upcoming", icon: ICON.clock },
  { id: "calendar", label: "Calendar", path: "/calendar", icon: ICON.calendar },
  { id: "projects", label: "Projects", path: "/projects", icon: ICON.box },
  { id: "timeline", label: "Timeline", path: "/timeline", icon: ICON.timeline },
  { id: "today", label: "Today in full", path: "/today", icon: ICON.sun },
  { id: "settings", label: "Settings", path: "/settings", icon: ICON.settings },
];
export const MAX_PINS = 2;

export function More({ inbox, pins, onOpen, onHold }) {
  return (
    <ScrollView contentContainerStyle={styles.scroll}>
      <Text accessibilityRole="header" style={styles.heading}>More</Text>
      <View style={styles.grid}>
        {PAGES.map((p) => {
          const pinned = pins.includes(p.id);
          return (
            <Pressable key={p.id} accessibilityRole="button" accessibilityLabel={p.label}
              accessibilityHint={pinned ? "Pinned to the tab bar. Hold to unpin." : "Hold to pin it to the tab bar."}
              onPress={() => onOpen(p.path, p.label)} onLongPress={() => onHold(p)}
              android_ripple={{ color: COLOR.ctl }} style={styles.tile}>
              <View style={styles.tileTop}>
                <Icon d={p.icon} color={COLOR.fg2} />
                {pinned && <Icon d={ICON.pin} size={15} color={COLOR.dim} />}
              </View>
              <View style={styles.tileBottom}>
                <Text numberOfLines={1} style={styles.label}>{p.label}</Text>
                {p.id === "inbox" && inbox > 0 && <Text style={styles.count}>{inbox}</Text>}
              </View>
            </Pressable>
          );
        })}
      </View>
      <Text style={styles.hint}>Hold a tile to pin it to the tab bar.</Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { paddingHorizontal: 16, paddingTop: 28, paddingBottom: TAB_H + 24 },
  heading: { color: COLOR.strong, fontSize: 30, fontWeight: "600", letterSpacing: -0.3, marginBottom: 20, marginLeft: 4 },
  grid: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", rowGap: 12 },
  tile: { width: "48.5%", height: 104, borderRadius: 18, backgroundColor: COLOR.raised, borderWidth: StyleSheet.hairlineWidth, borderColor: COLOR.line2, padding: 14, justifyContent: "space-between", overflow: "hidden" },
  tileTop: { flexDirection: "row", justifyContent: "space-between" },
  tileBottom: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 8 },
  label: { color: COLOR.fg, fontSize: 16, fontWeight: "500", flexShrink: 1 },
  count: { color: COLOR.mut2, fontSize: 14, fontVariant: ["tabular-nums"] },
  hint: { color: COLOR.dim, fontSize: 13, textAlign: "center", marginTop: 24 },
});
