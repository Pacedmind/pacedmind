import { memo, useMemo } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { Canvas, ClipOp, PaintStyle, Picture, Skia, StrokeCap, StrokeJoin, createPicture } from "@shopify/react-native-skia";
import { useDerivedValue, useSharedValue, withDelay, withTiming } from "react-native-reanimated";
import { COLOR, EDGE, ICON, INSET, Icon, LABEL, SUBTITLE, SURFACE, SWIPE_FAR, TITLE } from "./theme";

/**
 * The app's building blocks: every screen, sheet and popup is made of these, so they all look and behave alike.
 *
 * - One edge (EDGE) for every screen's content, one inner padding (INSET) for every surface.
 * - One surface (SURFACE): rows, cards, boxes, sheets' groups.
 * - Titles light and large (TITLE), sections named small and grey (LABEL).
 * - Round buttons: RoundButton (back, open), ActionButton (a page's main actions, with their word under them; the
 *   one main action navy). Home's cards have their own (DotButton). Wide buttons: `primary` is navy (the one main
 *   action on a sheet), `plain` is a surface, `quiet` is text.
 * - Details are Facts (icon, what it is, its value); progress is a Track; a life on a line is a LifeLine.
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

/**
 * One of a page's main actions (Tomorrow, Execute, Done): a round button on a surface, as the back button is, with its
 * word under it. `primary` is the one main action: navy.
 */
export function ActionButton({ icon, caption, label, primary, disabled, onPress }) {
  return (
    <View style={styles.action}>
      <Pressable accessibilityRole="button" accessibilityLabel={label ?? caption} accessibilityState={{ disabled: !!disabled }}
        disabled={disabled} onPress={onPress} hitSlop={8}
        style={({ pressed }) => [styles.actionRound, primary && styles.primary, disabled && styles.disabled, pressed && styles.pressed]}>
        <Icon d={icon} size={22} width={1.9} color={primary ? COLOR.ink : COLOR.fg} />
      </Pressable>
      <Text numberOfLines={1} style={[styles.actionCaption, disabled && styles.disabled]}>{caption}</Text>
    </View>
  );
}

/**
 * A section: its name (and a count) over its rows, on the page itself (no card around them). The rows keep INSET
 * inside them and run out to the screen's edges, so their text lines up with the page's and a press fills the width.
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
      android_ripple={{ color: COLOR.sel }} style={({ pressed }) => [...style, pressed && styles.rowPressed]}>
      {inside}{rule}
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
  rows: { marginHorizontal: -INSET },
  row: { minHeight: 54, flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: INSET, paddingVertical: 12 },
  rowPressed: { backgroundColor: COLOR.sel },
  rule: { position: "absolute", left: INSET, right: INSET, bottom: 0, height: StyleSheet.hairlineWidth, backgroundColor: COLOR.line2 },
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
  dotButton: { alignItems: "center", gap: 9 },
  action: { alignItems: "center", gap: 8, minWidth: 72 },
  actionRound: {
    width: 56, height: 56, borderRadius: 28, alignItems: "center", justifyContent: "center",
    backgroundColor: "#141417", borderWidth: 1, borderColor: "#1f1f23",
  },
  actionCaption: { color: COLOR.mut2, fontSize: 12.5, fontWeight: "500" },
  dotCaption: { color: COLOR.dim, fontSize: 12.5, fontWeight: "500" },
  dotCaptionPrimary: { color: COLOR.accentFg },
  track: { height: 3, borderRadius: 1.5, backgroundColor: COLOR.ctl, overflow: "hidden" },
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
  lifeNow: { width: 11, height: 11, borderRadius: 6, marginTop: 2, backgroundColor: COLOR.accentStrong, borderWidth: 2, borderColor: COLOR.accent },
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

/** What's chosen or waits for you, as a chosen Choice is drawn: a navy wash inside a navy outline. */
export const SELECTED = { backgroundColor: "rgba(46,75,145,0.28)", borderColor: COLOR.accent };

/* Home's buttons: rings of dots that turn solid and fill as a card is dragged their way. */

/** Where the dots of a button's ring sit: `n` round a circle of radius `r` in a button `size` across. */
function ringDots(size, r, n) {
  return Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2 - Math.PI / 2;
    return { x: size / 2 + r * Math.cos(a), y: size / 2 + r * Math.sin(a) };
  });
}

/** A dot icon's dots, centred in a button `size` across, `pitch` apart. */
function iconDots(rows, size, pitch) {
  const w = rows[0].length;
  const out = [];
  rows.forEach((row, r) => [...row].forEach((bit, c) => {
    if (bit !== "1") return;
    out.push({ x: size / 2 + (c - (w - 1) / 2) * pitch, y: size / 2 + (r - (rows.length - 1) / 2) * pitch });
  }));
  return out;
}

/** How far a drag has gone toward `direction` (right, left, up), 0 to 1: full where letting go acts. */
export function toward(direction, x, y) {
  "worklet";
  const up = -y > Math.abs(x);
  const d = direction === "up" ? (up ? -y : 0) : up ? 0 : direction === "right" ? x : -x;
  return Math.min(1, Math.max(0, (d - 16) / (SWIPE_FAR - 16)));
}

/**
 * The app's one round button. At rest a ring of dots with its icon in dots (`rows`, else its line icon, dimmed).
 * Pressed, or with a card dragged its way (`drag` and `direction`), it turns solid: the dots join into a line, the icon
 * into its line drawing (`icon`), and a fill rises from the bottom like a glass filling, full where letting go acts;
 * the icon stays in sight, dark under the fill (white on navy). `primary` is the one main action: navy and larger.
 * `caption` is the word under it.
 */
export const DotButton = memo(function DotButton({ rows, icon, label, caption, primary, size: given, fill, drag, direction, onPress, onLongPress, disabled, style }) {
  const size = given ?? (primary ? 72 : 58);
  const r = size / 2 - 2;
  const small = size < 50;
  const shape = useMemo(() => ({
    ring: ringDots(size, r, Math.round(size * (primary ? 0.42 : 0.41))),
    icon: rows ? iconDots(rows, size, small ? 2.6 : primary ? 3.6 : 3.2) : [],
  }), [size, r, primary, rows, small]);
  const idle = primary ? COLOR.accent : small ? "#4a4a4f" : "#3a3a3f";
  const ink = primary ? COLOR.accentFg : COLOR.fg;
  const dark = primary ? COLOR.ink : COLOR.bg;
  const tint = fill ?? (primary ? COLOR.accentStrong : small ? "#2c2c31" : COLOR.strong);
  const under = fill || primary || !small ? dark : COLOR.strong;
  const filled = icon === ICON.play;
  const s = small ? 18 : primary ? 28 : 24;
  const dotR = small ? 1.05 : primary ? 1.6 : 1.4;
  const iconR = small ? 0.95 : primary ? 1.25 : 1.1;
  const pressed = useSharedValue(0);
  const picture = useDerivedValue(() => createPicture((canvas) => {
    const p = Math.max(pressed.get(), drag ? toward(direction, drag.x.get(), drag.y.get()) : 0);
    // How far the dots have turned into lines: done within the first third of the way.
    const m = Math.min(1, p * 3);
    const c = size / 2;
    const level = size - 2 - p * (size - 4);
    const paint = Skia.Paint();
    paint.setAntiAlias(true);
    const path = icon ? Skia.Path.MakeFromSVGString(icon) : null;
    const drawIcon = (top, height, color, alpha) => {
      if (!path || height <= 0 || alpha <= 0) return;
      canvas.save();
      canvas.clipRect(Skia.XYWHRect(0, top, size, height), ClipOp.Intersect, true);
      canvas.translate(c - s / 2, c - s / 2);
      canvas.scale(s / 24, s / 24);
      paint.setStyle(filled ? PaintStyle.Fill : PaintStyle.Stroke);
      paint.setStrokeWidth(small ? 2.1 : 2);
      paint.setStrokeCap(StrokeCap.Round);
      paint.setStrokeJoin(StrokeJoin.Round);
      paint.setColor(Skia.Color(color));
      paint.setAlphaf(alpha);
      canvas.drawPath(path, paint);
      canvas.restore();
      paint.setStyle(PaintStyle.Fill);
    };

    // At rest: the ring and the icon in dots, fading as they turn into lines.
    if (m < 1) {
      paint.setColor(Skia.Color(idle));
      paint.setAlphaf(1 - m);
      for (const d of shape.ring) canvas.drawCircle(d.x, d.y, dotR, paint);
      if (shape.icon.length) {
        paint.setColor(Skia.Color(ink));
        paint.setAlphaf(1 - m);
        for (const d of shape.icon) canvas.drawCircle(d.x, d.y, iconR, paint);
      } else drawIcon(0, size, small ? COLOR.mut : ink, (1 - m) * (small ? 1 : 0.8));
    }
    if (m <= 0) return;

    // The fill: a glass filling from the bottom, its surface rippling, calm when empty and when full.
    const amp = (small ? 1 : 1.8) * Math.sin(p * Math.PI);
    const water = Skia.Path.Make();
    water.moveTo(0, level);
    for (let x = 0; x <= size; x += 2) water.lineTo(x, level + amp * Math.sin(x / 6 + p * 11));
    water.lineTo(size, size);
    water.lineTo(0, size);
    water.close();
    const glass = Skia.Path.Make();
    glass.addCircle(c, c, r);
    canvas.save();
    canvas.clipPath(glass, ClipOp.Intersect, true);
    paint.setColor(Skia.Color(tint));
    paint.setAlphaf(1);
    canvas.drawPath(water, paint);
    canvas.restore();

    // The ring as a line, in the fill's colour.
    paint.setStyle(PaintStyle.Stroke);
    paint.setStrokeWidth(small ? 1.3 : 1.6);
    paint.setColor(Skia.Color(fill || primary ? tint : COLOR.fg));
    paint.setAlphaf(m);
    canvas.drawCircle(c, c, r, paint);
    paint.setStyle(PaintStyle.Fill);

    // The icon as a line drawing: its own colour above the fill's surface, dark under it.
    drawIcon(0, level, ink, m);
    drawIcon(level, size - level, under, m);
  }, { width: size, height: size }));

  const press = () => {
    pressed.set(withTiming(1, { duration: 200 }));
  };
  const release = () => {
    pressed.set(withDelay(140, withTiming(0, { duration: 280 })));
  };
  return (
    <View style={[styles.dotButton, style]}>
      <Pressable accessibilityRole="button" accessibilityLabel={label ?? caption} accessibilityState={{ disabled: !!disabled }}
        disabled={disabled} onPress={onPress} onLongPress={onLongPress} onPressIn={press} onPressOut={release} hitSlop={10}
        style={[{ width: size, height: size }, disabled && styles.disabled]}>
        <Canvas style={{ width: size, height: size }} pointerEvents="none">
          <Picture picture={picture} />
        </Canvas>
      </Pressable>
      {caption ? <Text numberOfLines={1} style={[styles.dotCaption, primary && styles.dotCaptionPrimary]}>{caption}</Text> : null}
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
export function Fact({ icon, label, value, dot, tone, onPress, last, children }) {
  const inside = (
    <>
      <View style={styles.factIcon}>{icon ? <Icon d={icon} size={17} width={1.7} color={COLOR.dim} /> : null}</View>
      <Text style={styles.factLabel}>{label}</Text>
      <View style={styles.factValue}>
        {dot ? <View style={[styles.factDot, { backgroundColor: dot }]} /> : null}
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
 * now and dim after it. `when` "past" (a filled dot), "now" (navy) or "ahead" (a ring); `tone` "danger" for what's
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
