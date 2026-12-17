import { memo, useState } from "react";
import { ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import Reanimated, { useAnimatedStyle } from "react-native-reanimated";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { COLOR, COMPOSER_H, EDGE, GLASS, HAIRLINE, HEAD_H, ICON, INSET, Icon, LABEL, SUBTITLE, SURFACE, SWIPE_FAR, TAB_H, TITLE } from "./theme";

/**
 * The app's building blocks: every screen, sheet and popup is made of these, so they all look and behave alike.
 *
 * - One edge (EDGE) for every screen's content, one inner padding (INSET) for every surface.
 * - One surface (SURFACE): rows, cards, boxes, sheets' groups; grey on the black page.
 * - Titles light and large (TITLE), sections named small and grey (LABEL).
 * - What floats over a page is glass (GLASS): the round buttons at the top (RoundButton: the menu, back, more) and the
 *   bar at the foot. The page fades to black under them (Scrims).
 * - A card's or a task's actions (Tomorrow, Execute, Done): ActionButton, a quiet round button with its icon alone.
 *   Wide buttons: `primary` is white (the one main action on a sheet), `plain` is a surface, `quiet` is text.
 * - Details are Facts (icon, what it is, its value); progress is a Track; a life on a line is a LifeLine.
 * - Choices (`Choice`) are pills: chosen ones lighter, outlined in white.
 * - Motion only where something answers you: a press dims, nothing loops.
 */

/**
 * A page of the app, as every one of them looks: its content scrolls under a bar that floats at the top (the way back
 * in a round glass button, the page's name in the middle, its actions at the right) and fades to black under it. A
 * page that is a tab has no way back: the menu's button floats in that place (App.jsx). `foot` is what floats over
 * its end (a bar), `bottom` the room its last row leaves under it.
 */
export function Page({ title, onBack, backLabel = "Back", right, refreshControl, scroll, bottom = TAB_H + 40, style, foot, children }) {
  return (
    <View style={styles.page}>
      <ScrollView ref={scroll} contentContainerStyle={[styles.pageScroll, { paddingBottom: bottom }, style]} refreshControl={refreshControl}
        keyboardShouldPersistTaps="handled">
        {children}
      </ScrollView>
      <Scrims bottom={0} />
      <View pointerEvents="box-none" style={styles.pageBar}>
        {title ? <Text accessibilityRole="header" numberOfLines={1} style={styles.pageTitle}>{title}</Text> : null}
        {onBack ? <RoundButton icon={ICON.back} label={backLabel} size={46} onPress={onBack} /> : <View />}
        <View style={styles.barRight}>{right}</View>
      </View>
      {foot}
    </View>
  );
}

/** A colour as a see-through wash of itself ("#rrggbb" only; anything else comes back as it is). */
export function tint(color, alpha) {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color ?? "");
  return m ? `rgba(${parseInt(m[1], 16)},${parseInt(m[2], 16)},${parseInt(m[3], 16)},${alpha})` : color;
}

/**
 * An area's mark, as the planner draws it (AreaMark): its own picture, else its icon in its colour, else its first
 * letter, on a small rounded square washed in its colour. `area` is { id, name, color, icon, picture } from the
 * server (icon: one path in a 24 × 24 box; picture: its hash, the file is the hosted app's). A project's mark is the
 * same with its own colour and letter.
 */
export function AreaMark({ area, origin, size = 30 }) {
  // The picture's own state: `shown` once it drew (the icon or letter under it goes), `gone` when there is none.
  const [picture, setPicture] = useState(null);
  const color = area.color ?? COLOR.mut;
  const box = { width: size, height: size, borderRadius: Math.round(size * 0.3) };
  // A PacedMind from before it said which areas have a picture (`picture` missing, not null): ask for each one's,
  // which answers 404 where there's none.
  const file = `${origin}/api/areas/${encodeURIComponent(area.id)}/picture`;
  const uri = !origin || area.picture === null || picture === "gone" ? null : area.picture ? `${file}?v=${encodeURIComponent(area.picture)}` : file;
  const shown = uri && picture === "shown";
  return (
    <View style={[styles.mark, box, !shown && { backgroundColor: tint(color, 0.2) }]}>
      {shown ? null : area.icon ? <Icon d={area.icon} size={Math.round(size * 0.56)} width={1.9} color={color} />
        : <Text style={[styles.markLetter, { color, fontSize: Math.round(size * 0.46) }]}>{[...(area.name ?? "").trim()][0]?.toUpperCase() ?? ""}</Text>}
      {uri ? <Image alt="" accessibilityIgnoresInvertColors source={{ uri }} onLoad={() => setPicture("shown")} onError={() => setPicture("gone")}
        style={[StyleSheet.absoluteFill, box]} /> : null}
    </View>
  );
}

/**
 * A page's numbers, each on a small card: "7 projects", "1 lands this month". `tone` "accent" (white: what waits for
 * you) or "danger" (late) colours a number.
 */
export function Stats({ items }) {
  return (
    <View style={styles.stats}>
      {items.filter(Boolean).map((s) => (
        <View key={s.label} style={styles.stat} accessible accessibilityLabel={`${s.value} ${s.label}`}>
          <Text style={[styles.statValue, s.tone === "danger" && styles.danger]}>{s.value}</Text>
          <Text numberOfLines={1} style={styles.statLabel}>{s.label}</Text>
        </View>
      ))}
    </View>
  );
}

/**
 * A head inside a page: a round back button (when it can go back) and its actions, then its title and what's under it. A page
 * that is a tab has no way back: its head leaves that row empty, for the menu's button floating there (`bare`: no row,
 * for a page inside another).
 */
export function PageHead({ title, subtitle, onBack, backLabel = "Back", right, bare, children }) {
  return (
    <View style={styles.head}>
      {(onBack || right || !bare) && <View style={styles.bar}>
        {onBack ? <RoundButton icon={ICON.back} label={backLabel} onPress={onBack} /> : <View style={styles.barSpace} />}
        <View style={styles.barRight}>{right}</View>
      </View>}
      {title ? <Text accessibilityRole="header" numberOfLines={2} style={TITLE}>{title}</Text> : null}
      {subtitle ? <Text numberOfLines={2} style={SUBTITLE}>{subtitle}</Text> : null}
      {children}
    </View>
  );
}

/** A round glass button: the menu, back, close, more. */
export function RoundButton({ icon, label, onPress, onLongPress, size = 44, style }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} onLongPress={onLongPress} hitSlop={8}
      style={({ pressed }) => [styles.round, { width: size, height: size, borderRadius: size / 2 }, pressed && styles.roundPressed, style]}>
      <Icon d={icon} size={size * 0.46} width={1.9} color={COLOR.strong} />
    </Pressable>
  );
}

/**
 * The page fading to black under what floats over it: `top` points down from the top (under the round buttons), and
 * `bottom` up from the foot (under the tabs, and the bar over them where a screen has one). Rows scroll away softly
 * instead of running under the glass.
 */
export function Scrims({ top = HEAD_H + 26, bottom = TAB_H + 46 }) {
  return (
    <>
      {top > 0 && <View pointerEvents="none" style={[styles.scrim, { top: 0, height: top }]}>
        <Svg width="100%" height="100%" preserveAspectRatio="none">
          <Defs>
            <LinearGradient id="fade" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0.2" stopColor={COLOR.bg} stopOpacity="1" />
              <Stop offset="0.62" stopColor={COLOR.bg} stopOpacity="0.55" />
              <Stop offset="1" stopColor={COLOR.bg} stopOpacity="0" />
            </LinearGradient>
          </Defs>
          <Rect width="100%" height="100%" fill="url(#fade)" />
        </Svg>
      </View>}
      {bottom > 0 && <View pointerEvents="none" style={[styles.scrim, { bottom: 0, height: bottom }]}>
        <Svg width="100%" height="100%" preserveAspectRatio="none">
          <Defs>
            <LinearGradient id="fade" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor={COLOR.bg} stopOpacity="0" />
              <Stop offset="0.4" stopColor={COLOR.bg} stopOpacity="0.7" />
              <Stop offset="0.74" stopColor={COLOR.bg} stopOpacity="1" />
            </LinearGradient>
          </Defs>
          <Rect width="100%" height="100%" fill="url(#fade)" />
        </Svg>
      </View>}
    </>
  );
}
/** How far up the foot's fade reaches on a screen with the bar over its tabs. */
export const SCRIM_WITH_BAR = TAB_H + COMPOSER_H + 50;

/**
 * A section: its name (and a count) over its rows, which sit on one card (SURFACE), a hairline between them. The rows
 * keep INSET inside it.
 */
export function Group({ label, count, danger, style, children }) {
  return (
    <View style={[styles.group, style]}>
      {label ? <View style={styles.labelLine}>
        <Text style={[LABEL, styles.labelText, danger && styles.danger]}>{label}</Text>
        {count != null && <Text style={[LABEL, styles.labelText]}>{count}</Text>}
      </View> : null}
      <View style={styles.rows}>{children}</View>
    </View>
  );
}

/**
 * One row of a surface: what's at its start (a check, an icon, a dot), its text and what's under it, and what's at
 * its end (a value, a chevron). `last` leaves out the hairline under it.
 */
export function Row({ start, title, meta, end, chevron, onPress, onLongPress, last, danger, muted, label, children }) {
  const inside = (
    <>
      {start ? <View style={styles.rowStart}>{start}</View> : null}
      <View style={styles.rowMiddle}>
        {title != null && <Text numberOfLines={2} style={[styles.rowTitle, muted && styles.muted, danger && styles.danger]}>{title}</Text>}
        {meta ? <Text numberOfLines={1} style={styles.rowMeta}>{meta}</Text> : null}
        {children}
      </View>
      {end != null && (typeof end === "string" ? <Text numberOfLines={1} style={styles.rowEnd}>{end}</Text> : end)}
      {chevron && <Icon d={ICON.chevron} size={16} color={COLOR.dim} />}
    </>
  );
  const style = [styles.row];
  const rule = last ? null : <View pointerEvents="none" style={styles.rule} />;
  if (!onPress && !onLongPress) return <View style={style}>{inside}{rule}</View>;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} onLongPress={onLongPress} delayLongPress={380}
      android_ripple={{ color: PRESSED }} style={({ pressed }) => [...style, pressed && styles.rowPressed]}>
      {inside}{rule}
    </Pressable>
  );
}

/** A button. `kind`: "primary" (white, the one main action), "plain" (a surface) or "quiet" (text only). */
export function Button({ kind = "plain", label, onPress, disabled, busy, icon, style, small }) {
  const primary = kind === "primary";
  const quiet = kind === "quiet";
  const color = primary ? COLOR.onLight : quiet ? COLOR.mut : COLOR.fg;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!disabled, busy: !!busy }}
      disabled={disabled || busy} onPress={onPress}
      style={({ pressed }) => [styles.button, small && styles.buttonSmall, primary && styles.primary, quiet && styles.quiet,
        disabled && styles.disabled, pressed && styles.pressed, style]}>
      {busy ? <ActivityIndicator color={color} /> : <>
        {icon ? <Icon d={icon} size={small ? 16 : 18} width={1.9} color={color} /> : null}
        <Text numberOfLines={1} style={[styles.buttonText, small && styles.buttonTextSmall, { color }, primary && styles.primaryText]}>{label}</Text>
      </>}
    </Pressable>
  );
}

/** One choice of several (a computer, an agent, a model): a pill, lighter and outlined in white when chosen. */
export function Choice({ on, off, label, onPress, children, flex }) {
  return (
    <Pressable accessibilityRole="radio" accessibilityLabel={label} accessibilityState={{ selected: !!on, disabled: !!off }} disabled={off} onPress={onPress}
      style={({ pressed }) => [styles.choice, flex && styles.choiceFlex, on && styles.choiceOn, off && styles.disabled, pressed && styles.pressed]}>
      {children ?? <Text numberOfLines={1} style={[styles.choiceText, on && styles.choiceTextOn]}>{label}</Text>}
    </Pressable>
  );
}

/** The text of a choice drawn by hand (with a dot or an icon before it). */
export function ChoiceText({ on, children }) {
  return <Text numberOfLines={1} style={[styles.choiceText, on && styles.choiceTextOn]}>{children}</Text>;
}

/** A box to type in. */
export function Field({ style, code, multiline, ...props }) {
  return (
    <TextInput placeholderTextColor={COLOR.dim} multiline={multiline}
      style={[styles.field, code && styles.code, multiline && styles.multiline, style]} {...props} />
  );
}

/** What a screen shows when there's nothing (or it failed): a line, what to do, and a button for it. */
export function Empty({ title, text, action, onAction }) {
  return (
    <View style={styles.empty}>
      <Text style={styles.emptyTitle}>{title}</Text>
      {text ? <Text style={styles.emptyText}>{text}</Text> : null}
      {action ? <Button label={action} onPress={onAction} small style={styles.emptyButton} /> : null}
    </View>
  );
}

/** The sheet's frame: the handle, a small line over its title, the title, then what's in it. */
export function SheetHead({ kicker, title, message }) {
  return (
    <>
      <View style={styles.handle} />
      {kicker ? <Text style={styles.kicker}>{kicker}</Text> : null}
      {title ? <Text accessibilityRole="header" numberOfLines={3} style={styles.sheetTitle}>{title}</Text> : null}
      {message ? <Text style={styles.sheetMessage}>{message}</Text> : null}
    </>
  );
}

/** The panel a sheet sits on, its colour and corners (sheet.jsx and the Execute sheet both use it). */
export const SHEET = {
  backgroundColor: "#161618", borderTopLeftRadius: 30, borderTopRightRadius: 30,
  borderWidth: 1, borderBottomWidth: 0, borderColor: HAIRLINE, paddingHorizontal: EDGE, paddingTop: 10,
};
/** The dimmed screen behind a sheet. */
export const SCRIM = "rgba(0,0,0,0.66)";

/** What a row on a card turns while you press it: a little lighter. */
const PRESSED = "rgba(255,255,255,0.06)";

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: COLOR.bg },
  pageScroll: { paddingHorizontal: EDGE, paddingTop: HEAD_H + 6 },
  pageBar: { position: "absolute", top: 17, left: EDGE, right: EDGE, height: 46, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  pageTitle: { position: "absolute", left: 58, right: 58, textAlign: "center", color: COLOR.strong, fontSize: 17, fontWeight: "600" },
  mark: { alignItems: "center", justifyContent: "center", overflow: "hidden" },
  markLetter: { fontWeight: "700" },
  stats: { flexDirection: "row", gap: 10, marginBottom: 24 },
  stat: { ...SURFACE, borderRadius: 20, flex: 1, paddingHorizontal: 14, paddingVertical: 12, gap: 2 },
  statValue: { color: COLOR.strong, fontSize: 22, lineHeight: 27, fontWeight: "600", fontVariant: ["tabular-nums"] },
  statLabel: { color: COLOR.mut2, fontSize: 12.5 },
  head: { marginBottom: 24 },
  bar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 18 },
  barSpace: { height: 44 },
  barRight: { flexDirection: "row", alignItems: "center", gap: 10 },
  round: { ...GLASS, alignItems: "center", justifyContent: "center" },
  roundPressed: { opacity: 0.7, transform: [{ scale: 0.96 }] },
  scrim: { position: "absolute", left: 0, right: 0 },
  group: { marginBottom: 24 },
  labelLine: { flexDirection: "row", justifyContent: "space-between", marginHorizontal: 6 },
  labelText: { marginLeft: 0 },
  rows: { ...SURFACE, overflow: "hidden" },
  row: { minHeight: 56, flexDirection: "row", alignItems: "center", gap: 13, paddingHorizontal: INSET, paddingVertical: 12 },
  rowPressed: { backgroundColor: PRESSED },
  rule: { position: "absolute", left: INSET, right: 0, bottom: 0, height: StyleSheet.hairlineWidth, backgroundColor: "rgba(255,255,255,0.09)" },
  rowStart: { minWidth: 22, alignItems: "center" },
  rowMiddle: { flex: 1, gap: 3 },
  rowTitle: { color: COLOR.fg, fontSize: 16, lineHeight: 21 },
  rowMeta: { color: COLOR.dim, fontSize: 13 },
  rowEnd: { color: COLOR.mut2, fontSize: 14, maxWidth: "45%" },
  muted: { color: COLOR.dim, textDecorationLine: "line-through" },
  danger: { color: COLOR.danger },
  button: {
    minHeight: 52, borderRadius: 26, paddingHorizontal: 22, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8,
    backgroundColor: "#222224", borderWidth: 1, borderColor: HAIRLINE,
  },
  buttonSmall: { minHeight: 40, borderRadius: 20, paddingHorizontal: 16 },
  primary: { backgroundColor: COLOR.strong, borderColor: "transparent" },
  quiet: { backgroundColor: "transparent", borderColor: "transparent" },
  disabled: { opacity: 0.38 },
  pressed: { opacity: 0.7 },
  buttonText: { fontSize: 16, fontWeight: "500" },
  buttonTextSmall: { fontSize: 14.5 },
  primaryText: { fontWeight: "600" },
  choice: {
    height: 42, borderRadius: 21, paddingHorizontal: 16, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8,
    backgroundColor: "#222224", borderWidth: 1, borderColor: HAIRLINE, maxWidth: 260,
  },
  choiceFlex: { flex: 1, maxWidth: undefined, paddingHorizontal: 8 },
  choiceOn: { backgroundColor: "rgba(255,255,255,0.14)", borderColor: "rgba(255,255,255,0.6)" },
  choiceText: { color: COLOR.mut, fontSize: 15, fontWeight: "500" },
  choiceTextOn: { color: COLOR.strong },
  field: {
    ...SURFACE, backgroundColor: "#232325", borderRadius: 18, minHeight: 54, color: COLOR.strong, fontSize: 17, paddingHorizontal: INSET,
  },
  code: { fontSize: 26, letterSpacing: 8, textAlign: "center", fontVariant: ["tabular-nums"] },
  multiline: { minHeight: 110, maxHeight: 220, paddingTop: 16, textAlignVertical: "top" },
  empty: { alignItems: "flex-start", paddingVertical: 36, gap: 6 },
  emptyTitle: { color: COLOR.fg, fontSize: 17, fontWeight: "600" },
  emptyText: { color: COLOR.dim, fontSize: 14.5, lineHeight: 20 },
  emptyButton: { marginTop: 10 },
  handle: { alignSelf: "center", width: 36, height: 4, borderRadius: 2, backgroundColor: "#3a3a3f", marginBottom: 18 },
  kicker: { color: COLOR.dim, fontSize: 13, fontWeight: "500" },
  sheetTitle: { color: COLOR.strong, fontSize: 22, lineHeight: 28, fontWeight: "600", letterSpacing: -0.3, marginTop: 2 },
  sheetMessage: { color: COLOR.mut, fontSize: 15, lineHeight: 22, marginTop: 8 },
  actionWrap: { alignItems: "center", gap: 8 },
  action: { alignItems: "center", justifyContent: "center", backgroundColor: "rgba(255,255,255,0.07)", overflow: "hidden" },
  actionPressed: { backgroundColor: "rgba(255,255,255,0.18)" },
  actionLit: { backgroundColor: COLOR.strong, alignItems: "center", justifyContent: "center" },
  actionCaption: { color: COLOR.dim, fontSize: 12.5, fontWeight: "500" },
  track: { height: 3, borderRadius: 1.5, backgroundColor: "rgba(255,255,255,0.1)", overflow: "hidden" },
  trackDone: { height: 3, borderRadius: 1.5 },
  fact: { minHeight: 52, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: INSET, paddingVertical: 13 },
  factIcon: { width: 20, alignItems: "center" },
  factLabel: { color: COLOR.dim, fontSize: 14.5, minWidth: 84 },
  factValue: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 8 },
  factDot: { width: 7, height: 7, borderRadius: 4 },
  factText: { color: COLOR.fg, fontSize: 15, lineHeight: 20, textAlign: "right", flexShrink: 1 },
  accentText: { color: COLOR.accent },
  life: { paddingHorizontal: INSET, paddingTop: 16, paddingBottom: 4 },
  lifeRow: { flexDirection: "row", gap: 14, minHeight: 50 },
  lifeRail: { width: 14, alignItems: "center" },
  lifeDot: { width: 9, height: 9, borderRadius: 5, marginTop: 3 },
  lifeSpan: { width: 4, height: 18, borderRadius: 2, marginTop: 0 },
  lifeNow: { width: 11, height: 11, borderRadius: 6, marginTop: 2, backgroundColor: COLOR.bg, borderWidth: 2.5, borderColor: COLOR.accent },
  lifeRing: { width: 9, height: 9, borderRadius: 5, borderWidth: 1.5, marginTop: 3 },
  lifeLine: { flex: 1, width: 1.5, marginVertical: 4, backgroundColor: COLOR.lineStrong, borderRadius: 1 },
  lifeLineAhead: { backgroundColor: COLOR.line2 },
  lifeBody: { flex: 1, paddingBottom: 14, gap: 3 },
  lifeTitle: { color: COLOR.fg, fontSize: 15, lineHeight: 20 },
  lifeAhead: { color: COLOR.mut },
  lifeMeta: { color: COLOR.dim, fontSize: 13, lineHeight: 18 },
});

/** A plain button for what can't be taken back (forget a computer): a `plain` Button whose words are muted red. */
export function DangerButton({ label, onPress, disabled, style, small }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!disabled }} disabled={disabled}
      onPress={onPress} style={({ pressed }) => [styles.button, small && styles.buttonSmall, disabled && styles.disabled, pressed && styles.pressed, style]}>
      <Text numberOfLines={1} style={[styles.buttonText, small && styles.buttonTextSmall, styles.danger]}>{label}</Text>
    </Pressable>
  );
}

/** What's chosen or waits for you, as a chosen Choice is drawn: lighter, inside a white outline. */
export const SELECTED = { backgroundColor: "rgba(255,255,255,0.14)", borderColor: "rgba(255,255,255,0.6)" };

/** How far a drag has gone toward `direction` (right, left, up), 0 to 1: full where letting go acts. */
export function toward(direction, x, y) {
  "worklet";
  const up = -y > Math.abs(x);
  const d = direction === "up" ? (up ? -y : 0) : up ? 0 : direction === "right" ? x : -x;
  return Math.min(1, Math.max(0, (d - 16) / (SWIPE_FAR - 16)));
}

/**
 * One of a card's or a task's actions (Tomorrow, Execute, Done): a quiet round button with its icon alone, grey on
 * grey so the card stays what you look at. Its name is its label for a screen reader; `caption` writes a word under it
 * where its meaning changes (a task's page: "Reopen", "At work"). With a card dragged its way (`drag` and
 * `direction`) it lights up white, full where letting go acts. `main` is the one that hands the task on: a shade
 * brighter, nothing more.
 */
export const ActionButton = memo(function ActionButton({ icon, label, caption, main, size = 46, drag, direction, onPress, onLongPress, disabled, style }) {
  const lit = useAnimatedStyle(() => ({ opacity: drag ? toward(direction, drag.x.get(), drag.y.get()) : 0 }));
  const filled = icon === ICON.play;
  const s = Math.round(size * (filled ? 0.33 : 0.42));
  return (
    <View style={[styles.actionWrap, style]}>
      <Pressable accessibilityRole="button" accessibilityLabel={label ?? caption} accessibilityState={{ disabled: !!disabled }}
        disabled={disabled} onPress={onPress} onLongPress={onLongPress} hitSlop={10}
        style={({ pressed }) => [styles.action, { width: size, height: size, borderRadius: size / 2 }, pressed && styles.actionPressed, disabled && styles.disabled]}>
        <Icon d={icon} size={s} width={1.9} color={main ? COLOR.fg2 : COLOR.mut2} filled={filled} />
        {drag ? <Reanimated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.actionLit, lit]}>
          <Icon d={icon} size={s} width={2} color={COLOR.onLight} filled={filled} />
        </Reanimated.View> : null}
      </Pressable>
      {caption ? <Text numberOfLines={1} style={styles.actionCaption}>{caption}</Text> : null}
    </View>
  );
});

/** How far something got: a line in `color` (a project's; grey by default) on a dim track, `done` of `total`. */
export function Track({ done, total, color = COLOR.fg, style }) {
  const share = total > 0 ? Math.min(1, done / total) : 0;
  return (
    <View style={[styles.track, style]}>
      <View style={[styles.trackDone, { width: `${share * 100}%`, backgroundColor: color }]} />
    </View>
  );
}

/**
 * One fact about something, as every detail is drawn: its icon, what it is, and its value at the end (wrapping, never
 * cut). `dot` puts a colour dot before the value (a project's); `tone` "danger" or "accent" colours it.
 */
export function Fact({ icon, label, value, dot, mark, tone, onPress, last, children }) {
  const inside = (
    <>
      <View style={styles.factIcon}>{icon ? <Icon d={icon} size={17} width={1.7} color={COLOR.dim} /> : null}</View>
      <Text style={styles.factLabel}>{label}</Text>
      <View style={styles.factValue}>
        {mark ?? (dot ? <View style={[styles.factDot, { backgroundColor: dot }]} /> : null)}
        {children ?? <Text style={[styles.factText, tone === "danger" && styles.danger, tone === "accent" && styles.accentText]}>{value}</Text>}
      </View>
      {onPress ? <Icon d={ICON.chevron} size={15} color={COLOR.faint} /> : null}
    </>
  );
  const style = [styles.fact];
  const rule = last ? null : <View pointerEvents="none" style={styles.rule} />;
  if (!onPress) return <View style={style}>{inside}{rule}</View>;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${label}: ${value ?? ""}`} onPress={onPress}
      style={({ pressed }) => [...style, pressed && styles.rowPressed]}>{inside}{rule}</Pressable>
  );
}

/**
 * A life on a line, read top to bottom: each moment a node (`title`, `meta` under it) joined by a line, brighter up to
 * now and dim after it. `when` "past" (a filled dot), "now" (white) or "ahead" (a ring); `tone` "danger" for what's
 * late, `color` for an agent's or a project's mark; `span` draws the node as a bar (a session).
 */
export function LifeLine({ items }) {
  return (
    <View style={styles.life}>
      {items.map((item, i) => {
        const next = items[i + 1];
        const ahead = item.when === "ahead";
        const color = item.tone === "danger" ? COLOR.danger : item.when === "now" ? COLOR.accent : item.color ?? (ahead ? COLOR.dim : COLOR.fg);
        return (
          <View key={item.key ?? i} style={styles.lifeRow}>
            <View style={styles.lifeRail}>
              {item.when === "now" ? <View style={styles.lifeNow} />
                : ahead ? <View style={[styles.lifeRing, { borderColor: color }]} />
                  : item.span ? <View style={[styles.lifeSpan, { backgroundColor: color }]} />
                    : <View style={[styles.lifeDot, { backgroundColor: color }]} />}
              {next ? <View style={[styles.lifeLine, (next.when === "ahead" || ahead) && styles.lifeLineAhead]} /> : null}
            </View>
            <View style={styles.lifeBody}>
              <Text style={[styles.lifeTitle, ahead && styles.lifeAhead, item.tone === "danger" && styles.danger, item.when === "now" && styles.accentText]}>{item.title}</Text>
              {item.meta ? <Text style={styles.lifeMeta}>{item.meta}</Text> : null}
            </View>
          </View>
        );
      })}
    </View>
  );
}
