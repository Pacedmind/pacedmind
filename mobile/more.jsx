import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Switch, Text, View } from "react-native";
import { COLOR, ICON, Icon, TAB_H } from "./theme";
import { useLock } from "./lock";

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
      <LockRow />
    </ScrollView>
  );
}

/**
 * The app lock's switch (lock.jsx), on a phone with a fingerprint (or face) set up, or while it's on. Either way the
 * phone asks for it first; the switch moves once it said yes.
 */
function LockRow() {
  const { available, on, way, turnOn, turnOff } = useLock();
  const [busy, setBusy] = useState(false);
  if (!available && !on) return null;

  async function flip() {
    if (busy) return;
    setBusy(true);
    await (on ? turnOff() : turnOn());
    setBusy(false);
  }

  return (
    <Pressable accessibilityRole="switch" accessibilityLabel={way.label} accessibilityState={{ checked: on, busy }}
      onPress={flip} android_ripple={{ color: COLOR.ctl }} style={styles.lock}>
      <Icon d={ICON.lock} color={COLOR.fg2} />
      <View style={styles.lockText}>
        <Text numberOfLines={1} style={styles.label}>{way.label}</Text>
        <Text style={styles.lockMeta}>PacedMind asks for it when you open the app.</Text>
      </View>
      {/* Shows the state only: the row takes the tap. */}
      <View pointerEvents="none" importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        <Switch value={on} trackColor={{ false: COLOR.lineStrong, true: COLOR.mut2 }} thumbColor={on ? COLOR.ink : COLOR.mut}
          ios_backgroundColor={COLOR.lineStrong} />
      </View>
    </Pressable>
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
  lock: { flexDirection: "row", alignItems: "center", gap: 14, marginTop: 28, minHeight: 68, paddingVertical: 12, paddingLeft: 16, paddingRight: 12, borderRadius: 18, backgroundColor: COLOR.raised, borderWidth: StyleSheet.hairlineWidth, borderColor: COLOR.line2, overflow: "hidden" },
  lockText: { flex: 1, gap: 3 },
  lockMeta: { color: COLOR.mut2, fontSize: 13 },
});
