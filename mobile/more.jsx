import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Switch, Text, View, useWindowDimensions } from "react-native";
import { COLOR, EDGE, ICON, INSET, Icon, SURFACE, TAB_H, TYPE } from "./theme";
import { Group, PageHead, Row } from "./ui";
import { useLock } from "./lock";

/** The planner's pages, as tiles. Up to two can be pinned to the tab bar. */
export const PAGES = [
  { id: "inbox", label: "Inbox", path: "/inbox", icon: ICON.inbox },
  { id: "sessions", label: "Sessions", path: "/sessions", icon: ICON.terminal },
  { id: "upcoming", label: "Upcoming", path: "/upcoming", icon: ICON.clock },
  { id: "calendar", label: "Calendar", path: "/calendar", icon: ICON.calendar },
  { id: "projects", label: "Projects", path: "/projects", icon: ICON.box },
  { id: "timeline", label: "Timeline", path: "/timeline", icon: ICON.timeline },
  { id: "today", label: "Today in full", path: "/today", icon: ICON.sun },
  { id: "settings", label: "Settings", path: "/settings", icon: ICON.settings },
];
export const MAX_PINS = 2;

const GAP = 12;

/** Every page as a tile, two to a row; Inbox counts what's in it and Sessions the ones waiting for your review. */
export function More({ inbox, review, pins, onOpen, onHold }) {
  const { width } = useWindowDimensions();
  const tile = (width - EDGE * 2 - GAP) / 2;
  const counts = { inbox, sessions: review };
  return (
    <ScrollView contentContainerStyle={styles.scroll}>
      <PageHead title="More" />
      <View style={styles.grid}>
        {PAGES.map((p) => {
          const pinned = pins.includes(p.id);
          const count = counts[p.id];
          return (
            <Pressable key={p.id} accessibilityRole="button" accessibilityLabel={p.label}
              accessibilityHint={pinned ? "Pinned to the tab bar. Hold to unpin." : "Hold to pin it to the tab bar."}
              onPress={() => onOpen(p.path, p.label)} onLongPress={() => onHold(p)}
              android_ripple={{ color: COLOR.sel }} style={({ pressed }) => [styles.tile, { width: tile }, pressed && styles.pressed]}>
              {({ pressed }) => <>
                {/* Its icon in dots at rest, solid under your finger: the app's buttons all do that. */}
                <View style={styles.tileTop}>
                  <Icon d={p.icon} color={pressed ? COLOR.strong : COLOR.fg2} dotted={!pressed} />
                  {pinned && <Icon d={ICON.pin} size={15} color={COLOR.dim} />}
                </View>
                <View style={styles.tileBottom}>
                  <Text numberOfLines={1} style={styles.label}>{p.label}</Text>
                  {count > 0 && <Text style={styles.count}>{count}</Text>}
                </View>
              </>}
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
    <Group style={styles.lock}>
      {/* The whole row is the switch: a Row inside it for the look, the press and its state here. */}
      <Pressable accessibilityRole="switch" accessibilityLabel={way.label} accessibilityState={{ checked: on, busy }}
        onPress={flip} android_ripple={{ color: COLOR.sel }} style={({ pressed }) => pressed && styles.pressed}>
        <Row last title={way.label} start={<Icon d={ICON.lock} color={COLOR.fg2} />}
          end={/* Shows the state only: the row takes the tap. */
            <View pointerEvents="none" importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
              <Switch value={on} trackColor={{ false: COLOR.lineStrong, true: COLOR.mut2 }} thumbColor={on ? COLOR.ink : COLOR.mut}
                ios_backgroundColor={COLOR.lineStrong} />
            </View>}>
          <Text style={styles.lockMeta}>PacedMind asks for it when you open the app.</Text>
        </Row>
      </Pressable>
    </Group>
  );
}

const styles = StyleSheet.create({
  scroll: { paddingHorizontal: EDGE, paddingTop: 18, paddingBottom: TAB_H + 40 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: GAP },
  // A tile is a surface as a Group is, its name in a row's type.
  tile: { ...SURFACE, height: 116, padding: INSET, justifyContent: "space-between", overflow: "hidden" },
  pressed: { backgroundColor: COLOR.sel },
  tileTop: { flexDirection: "row", justifyContent: "space-between" },
  tileBottom: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 8 },
  label: { color: COLOR.fg, fontSize: TYPE.row, flexShrink: 1 },
  count: { color: COLOR.dim, fontSize: TYPE.meta, fontVariant: ["tabular-nums"] },
  hint: { color: COLOR.dim, fontSize: TYPE.meta, marginTop: 12, marginLeft: 2 },
  lock: { marginTop: 28 },
  lockMeta: { color: COLOR.dim, fontSize: TYPE.meta, lineHeight: 18 },
});
