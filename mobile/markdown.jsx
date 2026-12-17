import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { COLOR, HAIRLINE, ICON, Icon } from "./theme";
import { useOpenOutside } from "./sheet";
import { parse } from "./markdown-parse.cjs";

export { plain, setCheck } from "./markdown-parse.cjs";

/*
 * Markdown as the phone draws it (a note's text): headings, paragraphs with their line breaks, lists (bulleted,
 * numbered, nested, with check boxes), quotes, code blocks, rules and tables; inside a line bold, italic, struck
 * through, code and links. It only draws: nothing in a note runs, a link asks before it leaves the app, and only
 * http(s) links are links. The blocks come from markdown-parse.cjs.
 */

const INLINE = /(`+)([^`]+?)\1|\*\*([^*]+?)\*\*|__([^_]+?)__|~~([^~]+?)~~|\*([^*\s][^*]*?)\*|_([^_\s][^_]*?)_|\[([^\]]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>)\]]+)/g;
const WORD = /[A-Za-z0-9]/;

/** A line's pieces as nested Texts. */
function inline(text, onLink, key = "") {
  const out = [];
  let at = 0;
  let n = 0;
  const re = new RegExp(INLINE.source, "g");
  for (let m = re.exec(text); m; m = re.exec(text)) {
    // snake_case isn't italic: an underscore inside a word stays what it is.
    if (m[7] !== undefined && (WORD.test(text[m.index - 1] ?? "") || WORD.test(text[re.lastIndex] ?? ""))) continue;
    if (m.index > at) out.push(text.slice(at, m.index));
    const k = `${key}${n++}`;
    if (m[2] !== undefined) out.push(<Text key={k} style={styles.code}>{m[2]}</Text>);
    else if (m[3] !== undefined || m[4] !== undefined) out.push(<Text key={k} style={styles.bold}>{inline(m[3] ?? m[4], onLink, `${k}.`)}</Text>);
    else if (m[5] !== undefined) out.push(<Text key={k} style={styles.strike}>{inline(m[5], onLink, `${k}.`)}</Text>);
    else if (m[6] !== undefined || m[7] !== undefined) out.push(<Text key={k} style={styles.italic}>{inline(m[6] ?? m[7], onLink, `${k}.`)}</Text>);
    else {
      const url = m[9] ?? m[10];
      const label = m[8] ?? m[10];
      if (/^https?:\/\//i.test(url)) out.push(<Text key={k} accessibilityRole="link" onPress={() => onLink(url)} style={styles.link}>{label}</Text>);
      else out.push(label);
    }
    at = re.lastIndex;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

/** Heading sizes, # to ######. */
const HEADS = [[23, 30], [20, 27], [18, 25], [16.5, 24], [16, 24], [16, 24]].map(([fontSize, lineHeight]) => ({ fontSize, lineHeight }));

/**
 * Markdown drawn. `onCheck(line, checked)`, when given, makes the check boxes of its lists tappable: the line of the
 * text the box is on, and what it becomes.
 */
export function Markdown({ text, onCheck, quiet }) {
  const openOutside = useOpenOutside();
  return <Blocks blocks={parse(text)} onLink={openOutside} onCheck={onCheck} quiet={quiet} />;
}

function Blocks({ blocks, onLink, onCheck, quiet }) {
  const tone = quiet ? styles.quiet : null;
  return (
    <View>
      {blocks.map((b, i) => {
        const first = i === 0;
        if (b.kind === "head") {
          return <Text key={i} accessibilityRole="header" style={[styles.head, HEADS[b.level - 1], first && styles.first]}>{inline(b.text, onLink)}</Text>;
        }
        if (b.kind === "rule") return <View key={i} style={styles.rule} />;
        if (b.kind === "code") {
          return (
            <ScrollView key={i} horizontal showsHorizontalScrollIndicator={false} style={[styles.block, first && styles.first]} contentContainerStyle={styles.blockInside}>
              <Text style={styles.blockText}>{b.text}</Text>
            </ScrollView>
          );
        }
        if (b.kind === "quote") {
          return <View key={i} style={[styles.quote, first && styles.first]}><Blocks blocks={b.blocks} onLink={onLink} quiet /></View>;
        }
        if (b.kind === "table") return <Table key={i} table={b} onLink={onLink} first={first} />;
        if (b.kind === "item") {
          const after = blocks[i - 1]?.kind === "item";
          const box = b.checked !== null;
          const mark = box
            ? <View style={[styles.box, b.checked && styles.boxOn]}>{b.checked && <Icon d={ICON.check} size={12} width={3} color={COLOR.bg} />}</View>
            : <Text style={[styles.text, styles.mark, tone]}>{b.mark ?? "•"}</Text>;
          return (
            <View key={i} style={[styles.item, { marginLeft: b.level * 20 }, !after && !first && styles.listStart]}>
              {box && onCheck
                ? <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: b.checked }} accessibilityLabel={b.text} hitSlop={10}
                  onPress={() => onCheck(b.line, !b.checked)} style={styles.markSlot}>{mark}</Pressable>
                : <View style={styles.markSlot}>{mark}</View>}
              <Text style={[styles.text, styles.itemText, tone, b.checked && styles.done]}>{inline(b.text, onLink)}</Text>
            </View>
          );
        }
        return <Text key={i} style={[styles.text, styles.para, tone, first && styles.first]}>{inline(b.text, onLink)}</Text>;
      })}
    </View>
  );
}

/** A table: its columns as wide as their longest cell asks (within reason), scrolling sideways when they don't fit. */
function Table({ table, onLink, first }) {
  const columns = Math.max(table.head.length, ...table.rows.map((r) => r.length));
  const widths = Array.from({ length: columns }, (_, c) => {
    const longest = Math.max(table.head[c]?.length ?? 0, ...table.rows.map((r) => r[c]?.length ?? 0));
    return Math.min(240, Math.max(72, longest * 8.5 + 28));
  });
  const row = (list, head, key, last) => (
    <View key={key} style={[styles.tr, last && styles.trLast]}>
      {widths.map((w, c) => (
        <Text key={c} style={[styles.td, { width: w }, head && styles.th]}>{inline(list[c] ?? "", onLink)}</Text>
      ))}
    </View>
  );
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={[styles.table, first && styles.first]}>
      <View>
        {row(table.head, true, "h", !table.rows.length)}
        {table.rows.map((r, i) => row(r, false, i, i === table.rows.length - 1))}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  first: { marginTop: 0 },
  text: { color: COLOR.fg, fontSize: 16, lineHeight: 25 },
  quiet: { color: COLOR.mut },
  para: { marginTop: 14 },
  head: { color: COLOR.strong, fontWeight: "600", marginTop: 24, letterSpacing: -0.2 },
  bold: { fontWeight: "700", color: COLOR.strong },
  italic: { fontStyle: "italic" },
  strike: { textDecorationLine: "line-through", color: COLOR.mut },
  code: { fontFamily: "monospace", fontSize: 14.5, backgroundColor: "rgba(255,255,255,0.09)", color: COLOR.strong },
  link: { color: COLOR.strong, textDecorationLine: "underline" },
  rule: { height: 1, backgroundColor: "rgba(255,255,255,0.12)", marginTop: 22, marginBottom: 8 },
  listStart: { marginTop: 12 },
  item: { flexDirection: "row", alignItems: "flex-start", marginTop: 5 },
  markSlot: { width: 26, minHeight: 25, justifyContent: "center" },
  mark: { color: COLOR.mut },
  itemText: { flex: 1 },
  done: { color: COLOR.dim, textDecorationLine: "line-through" },
  box: { width: 18, height: 18, borderRadius: 6, borderWidth: 1.6, borderColor: COLOR.mut2, alignItems: "center", justifyContent: "center" },
  boxOn: { backgroundColor: COLOR.fg, borderColor: COLOR.fg },
  quote: { marginTop: 14, paddingLeft: 14, borderLeftWidth: 2, borderLeftColor: COLOR.lineStrong },
  block: { marginTop: 14, borderRadius: 14, backgroundColor: "#141416", borderWidth: 1, borderColor: HAIRLINE, flexGrow: 0 },
  blockInside: { paddingHorizontal: 14, paddingVertical: 12 },
  blockText: { fontFamily: "monospace", fontSize: 13.5, lineHeight: 20, color: COLOR.fg2 },
  table: { marginTop: 14, borderRadius: 14, borderWidth: 1, borderColor: HAIRLINE, flexGrow: 0 },
  tr: { flexDirection: "row", borderBottomWidth: 1, borderBottomColor: HAIRLINE },
  trLast: { borderBottomWidth: 0 },
  td: { color: COLOR.fg, fontSize: 14.5, lineHeight: 21, paddingHorizontal: 14, paddingVertical: 9 },
  th: { color: COLOR.mut, fontWeight: "600", backgroundColor: "rgba(255,255,255,0.04)" },
});
