import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { COLOR, EDGE, ICON, INSET, Icon, LABEL, SUBTITLE, SURFACE, TITLE } from "./theme";

/**
 * The app's building blocks: every screen, sheet and popup is made of these, so they all look and behave alike.
 *
 * - One edge (EDGE) for every screen's content, one inner padding (INSET) for every surface.
 * - One surface (SURFACE): rows, cards, boxes, sheets' groups.
 * - Titles light and large (TITLE), sections named small and grey (LABEL).
 * - Buttons: `primary` is navy (the one main action on a screen or sheet), `plain` is a surface, `quiet` is text.
 * - Choices (`Choice`) are pills: chosen ones outlined in navy, the planner's selection colour.
 * - Motion only where something answers you: a press dims, nothing loops.
 */

/** A page's head: a round back button (when it can go back) and its actions, then its title and what's under it. */
export function PageHead({ title, subtitle, onBack, backLabel = "Back", right, children }) {
  return (
    <View style={styles.head}>
      {(onBack || right) && <View style={styles.bar}>
        {onBack ? <RoundButton icon={ICON.back} label={backLabel} onPress={onBack} /> : <View />}
        <View style={styles.barRight}>{right}</View>
      </View>}
      {title ? <Text accessibilityRole="header" numberOfLines={2} style={TITLE}>{title}</Text> : null}
      {subtitle ? <Text numberOfLines={2} style={SUBTITLE}>{subtitle}</Text> : null}
      {children}
    </View>
  );
}

/** A round icon button on a surface: back, close, more. */
export function RoundButton({ icon, label, onPress, size = 40 }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} hitSlop={8}
      style={({ pressed }) => [styles.round, { width: size, height: size, borderRadius: size / 2 }, pressed && styles.pressed]}>
      <Icon d={icon} size={size * 0.48} width={1.9} color={COLOR.fg} />
    </Pressable>
  );
}

/** A section: its name (and a count) over one surface holding its rows. */
export function Group({ label, count, danger, style, children }) {
  return (
    <View style={[styles.group, style]}>
      {label ? <View style={styles.labelLine}>
        <Text style={[LABEL, styles.labelText, danger && styles.danger]}>{label}</Text>
        {count != null && <Text style={[LABEL, styles.labelText]}>{count}</Text>}
      </View> : null}
      <View style={styles.surface}>{children}</View>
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
  const style = [styles.row, !last && styles.divider];
  if (!onPress && !onLongPress) return <View style={style}>{inside}</View>;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} onLongPress={onLongPress} delayLongPress={380}
      android_ripple={{ color: COLOR.sel }} style={({ pressed }) => [...style, pressed && styles.rowPressed]}>
      {inside}
    </Pressable>
  );
}

/** A button. `kind`: "primary" (navy, the one main action), "plain" (a surface) or "quiet" (text only). */
export function Button({ kind = "plain", label, onPress, disabled, busy, icon, style, small }) {
  const primary = kind === "primary";
  const quiet = kind === "quiet";
  const color = primary ? COLOR.ink : quiet ? COLOR.mut : COLOR.fg;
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

/** One choice of several (a computer, an agent, a model): a pill, outlined in navy when chosen. */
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
  backgroundColor: "#0c0c0e", borderTopLeftRadius: 30, borderTopRightRadius: 30,
  borderWidth: 1, borderBottomWidth: 0, borderColor: "#1c1c1f", paddingHorizontal: EDGE, paddingTop: 10,
};
/** The dimmed screen behind a sheet. */
export const SCRIM = "rgba(0,0,0,0.66)";

const styles = StyleSheet.create({
  head: { marginBottom: 24 },
  bar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 18 },
  barRight: { flexDirection: "row", alignItems: "center", gap: 10 },
  round: { ...SURFACE, borderRadius: 20, alignItems: "center", justifyContent: "center" },
  group: { marginBottom: 28 },
  labelLine: { flexDirection: "row", justifyContent: "space-between" },
  labelText: { marginLeft: 0 },
  surface: { ...SURFACE, overflow: "hidden" },
  row: { minHeight: 54, flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: INSET, paddingVertical: 12 },
  rowPressed: { backgroundColor: COLOR.sel },
  divider: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: COLOR.line2 },
  rowStart: { minWidth: 22, alignItems: "center" },
  rowMiddle: { flex: 1, gap: 3 },
  rowTitle: { color: COLOR.fg, fontSize: 16, lineHeight: 21 },
  rowMeta: { color: COLOR.dim, fontSize: 13 },
  rowEnd: { color: COLOR.mut2, fontSize: 14, maxWidth: "45%" },
  muted: { color: COLOR.dim, textDecorationLine: "line-through" },
  danger: { color: COLOR.danger },
  button: {
    minHeight: 52, borderRadius: 26, paddingHorizontal: 22, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8,
    backgroundColor: "#141417", borderWidth: 1, borderColor: "#1f1f23",
  },
  buttonSmall: { minHeight: 40, borderRadius: 20, paddingHorizontal: 16 },
  primary: { backgroundColor: COLOR.accentStrong, borderColor: "rgba(149,171,217,0.35)" },
  quiet: { backgroundColor: "transparent", borderColor: "transparent" },
  disabled: { opacity: 0.38 },
  pressed: { opacity: 0.7 },
  buttonText: { fontSize: 16, fontWeight: "500" },
  buttonTextSmall: { fontSize: 14.5 },
  primaryText: { fontWeight: "600" },
  choice: {
    height: 42, borderRadius: 21, paddingHorizontal: 16, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8,
    backgroundColor: "#141417", borderWidth: 1, borderColor: "#1f1f23", maxWidth: 260,
  },
  choiceFlex: { flex: 1, maxWidth: undefined, paddingHorizontal: 8 },
  choiceOn: { backgroundColor: "rgba(46,75,145,0.28)", borderColor: COLOR.accent },
  choiceText: { color: COLOR.mut, fontSize: 15, fontWeight: "500" },
  choiceTextOn: { color: COLOR.strong },
  field: {
    ...SURFACE, borderRadius: 18, minHeight: 54, color: COLOR.strong, fontSize: 17, paddingHorizontal: INSET,
  },
  code: { fontSize: 26, letterSpacing: 8, textAlign: "center", fontVariant: ["tabular-nums"] },
  multiline: { minHeight: 110, maxHeight: 220, paddingTop: 16, textAlignVertical: "top" },
  empty: { alignItems: "flex-start", paddingVertical: 36, gap: 6 },
  emptyTitle: { color: COLOR.fg, fontSize: 18, fontWeight: "300" },
  emptyText: { color: COLOR.dim, fontSize: 14.5, lineHeight: 20 },
  emptyButton: { marginTop: 10 },
  handle: { alignSelf: "center", width: 36, height: 4, borderRadius: 2, backgroundColor: "#2a2a2e", marginBottom: 18 },
  kicker: { color: COLOR.dim, fontSize: 13, fontWeight: "500" },
  sheetTitle: { color: COLOR.strong, fontSize: 26, lineHeight: 32, fontWeight: "300", letterSpacing: -0.5, marginTop: 2 },
  sheetMessage: { color: COLOR.mut, fontSize: 15, lineHeight: 22, marginTop: 8 },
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

/** What's chosen or waits for you, as a chosen Choice is drawn: a navy wash inside a navy outline. */
export const SELECTED = { backgroundColor: "rgba(46,75,145,0.28)", borderColor: COLOR.accent };
