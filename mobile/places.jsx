import { useEffect, useState } from "react";
import { Animated, Easing, Modal, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { COLOR, ICON, Icon, haptic, useReducedMotion } from "./theme";
import { AreaMark, SCRIM, SHEET, SheetHead } from "./ui";
import { useLock } from "./lock";

/** The area a place is in: its own, else the one its project belongs to. Null in no area, or before the areas came. */
export function areaOf(places, { areaId, projectId }) {
  const areas = places?.areas ?? [];
  return areas.find((a) => a.id === areaId) ?? (projectId ? areas.find((a) => a.projects.some((p) => p.id === projectId)) : null) ?? null;
}

/**
 * Where something goes, on a sheet from the bottom: nowhere yet (`none` names that: "Not sorted"), an area, or one of
 * its projects. An area is a line with its own mark (its picture, icon or letter, as the menu draws it), and its
 * projects hang under it on a thin line; projects in no area come last, each with its letter. The one chosen is
 * lit and checked. `places` is GET /api/mobile/tasks' answer ({ areas: [{ …, projects }], projects }), null while it
 * loads; `value` is { areaId, projectId }. A tap calls `onChoose` with the next one and closes the sheet.
 */
export function PlaceSheet({ open, title = "Where", none = "Not sorted", places, value, origin, onChoose, onClose }) {
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const { locked } = useLock();
  const reduced = useReducedMotion();
  const [rise] = useState(() => new Animated.Value(0));

  useEffect(() => {
    if (!open) return;
    rise.setValue(reduced ? 1 : 0);
    if (!reduced) Animated.timing(rise, { toValue: 1, duration: 240, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [open, rise, reduced]);

  const areas = places?.areas ?? [];
  const loose = places?.projects ?? [];
  const areaId = value?.areaId ?? null;
  const projectId = value?.projectId ?? null;
  const choose = (next) => {
    haptic.select();
    onClose();
    if (next.areaId !== areaId || next.projectId !== projectId) onChoose(next);
  };

  return (
    <Modal visible={open && !locked} transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      <View style={styles.modal}>
        <Pressable style={StyleSheet.absoluteFill} accessibilityRole="button" accessibilityLabel="Cancel" onPress={onClose} />
        <Animated.View accessibilityViewIsModal
          style={[SHEET, { maxHeight: Math.round(height * 0.76), paddingBottom: insets.bottom + 8, transform: [{ translateY: rise.interpolate({ inputRange: [0, 1], outputRange: [48, 0] }) }] }]}>
          <SheetHead title={title} />
          <ScrollView style={styles.list} contentContainerStyle={styles.listInside} showsVerticalScrollIndicator={false} accessibilityRole="radiogroup">
            <Line label={none} on={!areaId && !projectId} onPress={() => choose({ areaId: null, projectId: null })}
              start={<View style={styles.none}><Icon d={ICON.inbox} size={17} width={1.8} color={COLOR.mut} /></View>} />
            {!places && <Text style={styles.wait}>Loading your areas…</Text>}
            {areas.map((a) => (
              <View key={a.id}>
                <Line label={a.name} on={areaId === a.id && !projectId} onPress={() => choose({ areaId: a.id, projectId: null })}
                  start={<AreaMark area={a} origin={origin} size={MARK} />} />
                {a.projects.length > 0 && <View>
                  <View pointerEvents="none" style={styles.branch} />
                  {a.projects.map((p) => <Line key={p.id} inner label={p.name} on={projectId === p.id} onPress={() => choose({ areaId: a.id, projectId: p.id })} />)}
                </View>}
              </View>
            ))}
            {loose.length > 0 && <>
              <Text style={styles.label}>In no area</Text>
              {loose.map((p) => <Line key={p.id} label={p.name} on={projectId === p.id} onPress={() => choose({ areaId: null, projectId: p.id })}
                start={<AreaMark area={p} size={MARK} />} />)}
            </>}
          </ScrollView>
        </Animated.View>
      </View>
    </Modal>
  );
}

/** A line of the sheet: an area with its mark, or (`inner`) one of its projects under it. Lit and checked when chosen. */
function Line({ label, start, on, inner, onPress }) {
  return (
    <Pressable accessibilityRole="radio" accessibilityLabel={label} accessibilityState={{ selected: !!on }} onPress={onPress}
      style={({ pressed }) => [styles.line, inner && styles.inner, on && styles.on, pressed && styles.pressed]}>
      {start}
      <Text numberOfLines={1} style={[styles.name, inner && styles.innerName, on && styles.nameOn]}>{label}</Text>
      {on ? <Icon d={ICON.check} size={18} width={2.2} color={COLOR.strong} /> : null}
    </Pressable>
  );
}

const MARK = 32;
// A line's own inset inside the sheet: what lights up reaches a little past the marks.
const PAD = 10;

const styles = StyleSheet.create({
  modal: { flex: 1, justifyContent: "flex-end", backgroundColor: SCRIM },
  list: { flexGrow: 0, marginTop: 14, marginHorizontal: -PAD },
  listInside: { paddingBottom: 8, gap: 2 },
  line: { minHeight: 54, borderRadius: 16, flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: PAD },
  // Under its area's name.
  inner: { minHeight: 44, paddingLeft: PAD + MARK + 14 },
  on: { backgroundColor: "rgba(255,255,255,0.08)" },
  pressed: { backgroundColor: "rgba(255,255,255,0.05)" },
  name: { flex: 1, color: COLOR.fg, fontSize: 17 },
  innerName: { color: COLOR.fg2, fontSize: 15.5 },
  nameOn: { color: COLOR.strong, fontWeight: "500" },
  // Nowhere yet: the same square as an area's mark, with nothing of its own.
  none: { width: MARK, height: MARK, borderRadius: Math.round(MARK * 0.3), backgroundColor: "rgba(255,255,255,0.07)", alignItems: "center", justifyContent: "center" },
  // The line an area's projects hang on, down from the middle of its mark.
  branch: { position: "absolute", left: PAD + MARK / 2, top: 2, bottom: 10, width: StyleSheet.hairlineWidth * 2, backgroundColor: "rgba(255,255,255,0.11)" },
  label: { color: COLOR.dim, fontSize: 13.5, fontWeight: "500", marginTop: 14, marginBottom: 4, marginLeft: PAD },
  wait: { color: COLOR.mut2, fontSize: 14.5, paddingHorizontal: PAD, paddingVertical: 12 },
});
