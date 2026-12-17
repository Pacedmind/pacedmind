import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import Reanimated, { Easing, useAnimatedStyle, useSharedValue, withDelay, withSpring, withTiming } from "react-native-reanimated";
import { COLOR, Icon, TAB_H } from "./theme";

/** How far the pill may thin while it's stretched between two tabs, and over what distance it gets there. */
const THIN = 0.24;
const THIN_OVER = 300;

/**
 * The tabs: bare icons, and under the one you're on a pill that's pulled to the next like a drop of water. Its front
 * edge leaves at once and gets there fast; its back edge lets go a moment later and catches up with a small settle;
 * while it's stretched between the two it thins. With reduced motion it's simply under the new tab.
 *
 * `tabs`: `{ id, label, icon, count?, hint?, onHold? }` (a dot on the icon while `count` is above zero); `tab`: the
 * one you're on; `full`: six tabs, which sit closer to the sides.
 */
export function TabBar({ tabs, tab, full, reduced, onSelect }) {
  // Where each tab sits in the row, from its own layout: { x, width } by id.
  const [spots, setSpots] = useState({});
  // The pill's two ends, as the middle of the tab each is at; null until the first tab is measured.
  const front = useSharedValue(null);
  const back = useSharedValue(null);
  const size = useSharedValue(0);
  const spot = spots[tab];
  const to = spot ? spot.x + spot.width / 2 : null;
  const width = spot?.width ?? 0;

  // Where the pill is headed. A tap sends it off at once, before the app has drawn the new tab (that takes a moment,
  // and the pill would wait for it); a tab chosen elsewhere (the menu) sends it from the effect.
  const aim = useRef({ x: null, w: 0 });
  const move = useCallback((x, w, jump) => {
    const first = aim.current.x == null;
    if (aim.current.x === x && aim.current.w === w) return;
    aim.current = { x, w };
    size.set(w);
    if (first || jump) {
      front.set(x);
      back.set(x);
      return;
    }
    front.set(withTiming(x, { duration: 220, easing: Easing.bezier(0.2, 0.9, 0.25, 1) }));
    back.set(withDelay(60, withSpring(x, { damping: 16, stiffness: 190, mass: 0.85 })));
  }, [front, back, size]);

  useEffect(() => {
    if (to != null) move(to, width, reduced);
  }, [to, width, reduced, move]);

  const pill = useAnimatedStyle(() => {
    const a = front.get();
    const b = back.get();
    if (a == null || b == null) return { opacity: 0 };
    const stretch = Math.abs(a - b);
    return {
      opacity: 1, left: Math.min(a, b) - size.get() / 2, width: size.get() + stretch,
      transform: [{ scaleY: 1 - THIN * Math.min(1, stretch / THIN_OVER) }],
    };
  });

  return (
    <View style={[styles.tabs, full && styles.full]} accessibilityRole="tablist">
      <Reanimated.View pointerEvents="none" style={[styles.pill, pill]} />
      {tabs.map(({ id, label, icon, count, hint, onHold }) => {
        const selected = tab === id;
        return (
          <Pressable key={id} accessibilityRole="tab" accessibilityLabel={label} accessibilityState={{ selected }} accessibilityHint={hint} hitSlop={6}
            onLayout={(e) => {
              const { x, width: w } = e.nativeEvent.layout;
              setSpots((all) => (all[id]?.x === x && all[id]?.width === w ? all : { ...all, [id]: { x, width: w } }));
            }}
            onPress={() => {
              const there = spots[id];
              if (there) move(there.x + there.width / 2, there.width, reduced);
              onSelect(id);
            }} onLongPress={onHold} style={({ pressed }) => [styles.tab, pressed && styles.pressed]}>
            <View>
              <Icon d={icon} size={22} color={selected ? COLOR.ink : "#9a9aa0"} width={selected ? 2 : 1.7} />
              {count > 0 && <View style={styles.badge} />}
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  tabs: { height: TAB_H, flexDirection: "row", justifyContent: "space-between", paddingHorizontal: 30, paddingTop: 5 },
  // With both pinned pages there are six: they come closer to the sides.
  full: { paddingHorizontal: 14 },
  tab: { flex: 1, maxWidth: 60, height: 38, borderRadius: 19, alignItems: "center", justifyContent: "center" },
  pill: { position: "absolute", top: 5, height: 38, borderRadius: 19, backgroundColor: "rgba(255,255,255,0.13)" },
  pressed: { opacity: 0.7, transform: [{ scale: 0.96 }] },
  badge: { position: "absolute", top: -2, right: -4, width: 9, height: 9, borderRadius: 5, backgroundColor: COLOR.accent, borderWidth: 1.5, borderColor: COLOR.bg },
});
