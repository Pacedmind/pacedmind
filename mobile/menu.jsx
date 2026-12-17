import { useEffect, useRef, useState } from "react";
import { Animated, PanResponder, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { BlurView } from "expo-blur";
import { cache, cached } from "./api";
import { COLOR, GLASS, ICON, Icon } from "./theme";
import { AreaMark, RoundButton } from "./ui";
import { areaPath } from "./projects";

/** The planner's lists the menu names (the rest are More's tiles). */
const LISTS = [
  { label: "Inbox", path: "/inbox" },
  { label: "Upcoming", path: "/upcoming" },
  { label: "Calendar", path: "/calendar" },
  { label: "Projects", path: "/projects" },
  { label: "Timeline", path: "/timeline" },
];

/**
 * The menu: the whole screen frosted over, sliding in from the left. The app's places in large type (`tabs`, the one
 * you're on brighter), the planner's lists, then your areas, each with its mark (its picture, icon or letter) and how
 * many tasks it has open (the phone's last copy first, then what the server says now); an area opens its page, with
 * its projects and to-dos. At the foot a white New task and Settings. It closes when you pick something, swipe it
 * back to the left, tap an empty place or press Android's back (App.jsx). `progress` (0 to 1) is how far it's open;
 * `blurTarget` is the page it frosts.
 */
export function Menu({ progress, blurTarget, origin, api, tabs, tab, inbox, top = 0, onTab, onOpen, onNewTask, onClose }) {
  const [projects, setProjects] = useState(() => cached(origin, "projects")?.data ?? null);
  useEffect(() => {
    let live = true;
    api.projects().then((next) => {
      if (!live) return;
      setProjects(next);
      cache(origin, "projects", next);
    }, () => {
      // Offline, or a server without the list: the last copy stays.
    });
    return () => { live = false; };
  }, [api, origin]);

  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; });
  // The ref is read in the gesture's callbacks only, never while rendering.
  // eslint-disable-next-line react-hooks/refs
  const [responder] = useState(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => g.dx < -14 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
    onPanResponderRelease: (_, g) => { if (g.dx < -40 || g.vx < -0.4) close.current(); },
  }));

  const areas = projects?.areas ?? [];
  const counts = { "/inbox": inbox };

  return (
    <Animated.View accessibilityViewIsModal style={[StyleSheet.absoluteFill, { opacity: progress }]} {...responder.panHandlers}>
      <BlurView blurTarget={blurTarget} intensity={26} tint="dark" blurMethod="dimezisBlurViewSdk31Plus" style={StyleSheet.absoluteFill} />
      <View style={[StyleSheet.absoluteFill, styles.tint]} />
      <Animated.View style={[styles.inner, { transform: [{ translateX: progress.interpolate({ inputRange: [0, 1], outputRange: [-56, 0] }) }] }]}>
        <ScrollView contentContainerStyle={[styles.scroll, { paddingTop: 44 + top }]} showsVerticalScrollIndicator={false}>
          {/* An empty place closes it. */}
          <Pressable accessible={false} onPress={onClose} style={styles.fill}>
            {tabs.map((t) => (
              <Pressable key={t.id} accessibilityRole="button" accessibilityLabel={t.label} accessibilityState={{ selected: t.id === tab }}
                onPress={() => onTab(t.id)} style={({ pressed }) => [styles.big, pressed && styles.pressed]}>
                <Icon d={t.icon} size={27} width={1.8} color={t.id === tab ? COLOR.ink : COLOR.fg2} />
                <Text numberOfLines={1} style={[styles.bigText, t.id === tab && styles.bigOn]}>{t.label}</Text>
              </Pressable>
            ))}

            <Text style={styles.label}>Lists</Text>
            {LISTS.map((l) => (
              <Pressable key={l.path} accessibilityRole="button" accessibilityLabel={l.label} onPress={() => onOpen(l.path, l.label)}
                style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
                <Text numberOfLines={1} style={styles.rowText}>{l.label}</Text>
                {counts[l.path] > 0 && <Text style={styles.count}>{counts[l.path]}</Text>}
              </Pressable>
            ))}

            {areas.length > 0 && <>
              <Text style={styles.label}>Areas</Text>
              {areas.map((a) => {
                // What's open in it: its projects' tasks and its own to-dos.
                const open = a.projects.reduce((n, p) => n + Math.max(0, (p.total ?? 0) - (p.done ?? 0)), 0) + (a.todos ?? 0);
                return (
                  <Pressable key={a.id} accessibilityRole="button" accessibilityLabel={a.name} onPress={() => onOpen(areaPath(a.id), a.name)}
                    style={({ pressed }) => [styles.row, styles.areaRow, pressed && styles.pressed]}>
                    <AreaMark area={a} origin={origin} size={30} />
                    <Text numberOfLines={1} style={styles.rowText}>{a.name}</Text>
                    {open > 0 && <Text style={styles.count}>{open}</Text>}
                  </Pressable>
                );
              })}
            </>}
          </Pressable>
        </ScrollView>
      </Animated.View>
      <Pressable accessibilityRole="button" accessibilityLabel="New task" onPress={onNewTask} style={({ pressed }) => [styles.newTask, pressed && styles.pressed]}>
        <Icon d={ICON.edit} size={19} width={1.9} color={COLOR.onLight} />
        <Text style={styles.newTaskText}>New task</Text>
      </Pressable>
      <RoundButton icon={ICON.settings} label="Settings" size={46} onPress={() => onOpen("/settings", "Settings")} style={styles.settings} />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  // Over the frost: the page's shapes stay, its words don't.
  tint: { backgroundColor: "rgba(16,16,18,0.8)" },
  inner: { flex: 1 },
  scroll: { flexGrow: 1, paddingTop: 44, paddingBottom: 110 },
  fill: { flexGrow: 1 },
  pressed: { opacity: 0.6 },
  big: { flexDirection: "row", alignItems: "center", gap: 18, paddingHorizontal: 27, paddingVertical: 11 },
  bigText: { color: COLOR.fg2, fontSize: 27, lineHeight: 34, flexShrink: 1 },
  bigOn: { color: COLOR.ink },
  label: { color: COLOR.strong, fontSize: 14.5, fontWeight: "600", marginTop: 22, marginBottom: 6, marginHorizontal: 27 },
  row: { minHeight: 46, flexDirection: "row", alignItems: "center", paddingHorizontal: 27 },
  areaRow: { minHeight: 48, gap: 13 },
  rowText: { color: COLOR.fg, fontSize: 17, flex: 1 },
  count: { color: COLOR.mut2, fontSize: 14.5, fontVariant: ["tabular-nums"], marginLeft: 12 },
  newTask: {
    position: "absolute", left: 16, bottom: 14, height: 48, borderRadius: 24, paddingLeft: 17, paddingRight: 20, flexDirection: "row", alignItems: "center", gap: 10,
    backgroundColor: COLOR.strong, elevation: 6,
  },
  newTaskText: { color: COLOR.onLight, fontSize: 15.5, fontWeight: "600" },
  settings: { position: "absolute", right: 16, bottom: 15, ...GLASS },
});
