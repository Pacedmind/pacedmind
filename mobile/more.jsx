import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Switch, Text, View, useWindowDimensions } from "react-native";
import { COLOR, EDGE, FRONT, HAIRLINE, HEAD_H, ICON, Icon, TAB_H, TYPE } from "./theme";
import { Group, Row } from "./ui";
import { useLock } from "./lock";
import { VoiceKeyRow } from "./voice";

/**
 * The planner's pages, as tiles. Up to two can be pinned to the tab bar. No Sessions (Execute is the agents' place,
 * as in the desktop app) and no Today (Home is today).
 */
export const PAGES = [
  { id: "inbox", label: "Inbox", path: "/inbox", icon: ICON.inbox },
  { id: "upcoming", label: "Upcoming", path: "/upcoming", icon: ICON.clock },
  { id: "calendar", label: "Calendar", path: "/calendar", icon: ICON.calendar },
  { id: "projects", label: "Projects", path: "/projects", icon: ICON.box },
  { id: "timeline", label: "Timeline", path: "/timeline", icon: ICON.timeline },
  { id: "settings", label: "Settings", path: "/settings", icon: ICON.settings },
];
export const MAX_PINS = 2;

const GAP = 14;

/**
 * Every page as a tile, two to a row: its name over its icon, and Inbox counts what's in it. Under them, what this
 * phone decides for itself: whether Home shows today in dots (`hero`, `onHero`), and the app lock. The tab's name
 * floats at the top with the app's round buttons (App.jsx).
 */
export function More({ inbox, pins, onOpen, onHold, hero, onHero }) {
  const { width } = useWindowDimensions();
  const tile = (width - EDGE * 2 - GAP) / 2;
  const counts = { inbox };
  const lock = useLock();
  return (
    <ScrollView contentContainerStyle={styles.scroll}>
      <View style={styles.grid}>
        {PAGES.map((p) => {
          const pinned = pins.includes(p.id);
          const count = counts[p.id];
          return (
            <Pressable key={p.id} accessibilityRole="button" accessibilityLabel={p.label}
              accessibilityHint={pinned ? "Pinned to the tab bar. Hold to unpin." : "Hold to pin it to the tab bar."}
              onPress={() => onOpen(p.path, p.label)} onLongPress={() => onHold(p)}
              android_ripple={{ color: "rgba(255,255,255,0.06)" }} style={({ pressed }) => [styles.tile, { width: tile }, pressed && styles.pressed]}>
              <View style={styles.tileLine}>
                <Text numberOfLines={1} style={styles.label}>{p.label}</Text>
                {pinned && <Icon d={ICON.pin} size={15} color={COLOR.dim} />}
              </View>
              <View style={styles.tileLine}>
                <Icon d={p.icon} color={COLOR.mut} />
                {count > 0 && <Text style={styles.count}>{count}</Text>}
              </View>
            </Pressable>
          );
        })}
      </View>
      <Text style={styles.hint}>Hold a tile to pin it to the tab bar.</Text>
      <Group style={styles.phone}>
        <SwitchRow icon={ICON.grid} title="Today in dots" meta="Home shows the dot display instead of the date." on={hero === "dots"}
          onPress={() => onHero(hero === "dots" ? "text" : "dots")} />
        <VoiceKeyRow last={!lock.available && !lock.on} />
        <LockRow />
      </Group>
    </ScrollView>
  );
}

/** A row that is a switch: the whole row takes the tap, the switch only shows the state. */
function SwitchRow({ icon, title, meta, on, busy, onPress, last }) {
  return (
    <Pressable accessibilityRole="switch" accessibilityLabel={title} accessibilityState={{ checked: on, busy: !!busy }}
      onPress={onPress} android_ripple={{ color: COLOR.sel }} style={({ pressed }) => pressed && styles.rowPressed}>
      <Row last={last} title={title} start={<Icon d={icon} color={COLOR.fg2} />}
        end={<View pointerEvents="none" importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
          <Switch value={on} trackColor={{ false: COLOR.lineStrong, true: COLOR.mut2 }} thumbColor={on ? COLOR.ink : COLOR.mut}
            ios_backgroundColor={COLOR.lineStrong} />
        </View>}>
        <Text style={styles.rowMeta}>{meta}</Text>
      </Row>
    </Pressable>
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

  return <SwitchRow last icon={ICON.lock} title={way.label} meta="PacedMind asks for it when you open the app." on={on} busy={busy} onPress={flip} />;
}

const styles = StyleSheet.create({
  scroll: { paddingHorizontal: EDGE, paddingTop: HEAD_H + 12, paddingBottom: TAB_H + 40 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: GAP },
  // A tile is the surface in front: its name over its icon.
  tile: { height: 104, borderRadius: 28, backgroundColor: FRONT, borderWidth: 1, borderColor: HAIRLINE, paddingVertical: 16, paddingHorizontal: 18, justifyContent: "space-between", overflow: "hidden" },
  pressed: { opacity: 0.75 },
  rowPressed: { backgroundColor: COLOR.sel },
  tileLine: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  label: { color: COLOR.strong, fontSize: 17, fontWeight: "500", flexShrink: 1 },
  count: { color: COLOR.mut, fontSize: TYPE.meta, fontVariant: ["tabular-nums"] },
  hint: { color: COLOR.dim, fontSize: TYPE.meta, marginTop: 12, marginLeft: 2 },
  phone: { marginTop: 28 },
  rowMeta: { color: COLOR.dim, fontSize: TYPE.meta, lineHeight: 18 },
});
