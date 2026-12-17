/*
 * A note's Markdown as blocks, without drawing anything (markdown.jsx draws them): headings, paragraphs with their
 * line breaks, list items (bulleted, numbered, nested, with check boxes), quotes, code blocks, rules and tables.
 */

const FENCE = /^\s*(```|~~~)/;
const HEAD = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^\s*>\s?(.*)$/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const CHECK = /^\[([ xX])\]\s+(.*)$/;
const DIVIDER = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;

const cells = (line) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());

/** A text's blocks. An item knows its line in the text (`line`), so a tap on its box can check it off there. */
function parse(text) {
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").split("\n");
  const blocks = [];
  let para = null;
  const flush = () => { para = null; };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (FENCE.test(line)) {
      const mark = FENCE.exec(line)[1];
      const code = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(mark); i++) code.push(lines[i]);
      blocks.push({ kind: "code", text: code.join("\n") });
      flush();
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    const head = HEAD.exec(line);
    if (head) {
      blocks.push({ kind: "head", level: head[1].length, text: head[2] });
      flush();
      continue;
    }
    if (RULE.test(line)) {
      blocks.push({ kind: "rule" });
      flush();
      continue;
    }
    if (QUOTE.test(line)) {
      const inner = [];
      for (; i < lines.length && QUOTE.test(lines[i]); i++) inner.push(QUOTE.exec(lines[i])[1]);
      i--;
      blocks.push({ kind: "quote", blocks: parse(inner.join("\n")) });
      flush();
      continue;
    }
    if (line.includes("|") && i + 1 < lines.length && lines[i + 1].includes("-") && DIVIDER.test(lines[i + 1])) {
      const headCells = cells(line);
      const rows = [];
      for (i += 2; i < lines.length && lines[i].includes("|") && lines[i].trim(); i++) rows.push(cells(lines[i]));
      i--;
      blocks.push({ kind: "table", head: headCells, rows });
      flush();
      continue;
    }
    const item = ITEM.exec(line);
    if (item) {
      const check = CHECK.exec(item[3]);
      blocks.push({
        kind: "item", line: i, level: Math.min(4, Math.floor(item[1].replace(/\t/g, "  ").length / 2)),
        mark: /\d/.test(item[2]) ? `${parseInt(item[2], 10)}.` : null,
        checked: check ? check[1] !== " " : null, text: check ? check[2] : item[3],
      });
      flush();
      continue;
    }
    // More of the item above it, when it's indented under it.
    const last = blocks.at(-1);
    if (!para && last?.kind === "item" && /^\s{2,}\S/.test(line)) {
      last.text += ` ${line.trim()}`;
      continue;
    }
    if (para) para.text += `\n${line.trim()}`;
    else {
      para = { kind: "text", text: line.trim() };
      blocks.push(para);
    }
  }
  return blocks;
}

/** The text with the box of the item on `line` checked or cleared. */
function setCheck(text, line, checked) {
  const lines = String(text).replace(/\r\n?/g, "\n").split("\n");
  if (lines[line] === undefined) return text;
  lines[line] = lines[line].replace(/^(\s*(?:[-*+]|\d{1,9}[.)])\s+)\[[ xX]\]/, `$1[${checked ? "x" : " "}]`);
  return lines.join("\n");
}

/** A text without Markdown's marks, for a card that shows its first lines. */
function plain(text) {
  return String(text ?? "").replace(/\r\n?/g, "\n").split("\n")
    .filter((l) => !FENCE.test(l) && !RULE.test(l) && !(l.includes("|") && DIVIDER.test(l)))
    .map((l) => l.replace(/^\s*#{1,6}\s+/, "").replace(/^\s*>\s?/, "").replace(/^(\s*)(?:[-*+])\s+\[[ xX]\]\s+/, "$1• ").replace(/^(\s*)[-*+]\s+/, "$1• ")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/(\*\*|__|~~|`)/g, "").replace(/(^|[\s(])[*_]([^*_\s][^*_]*)[*_](?=$|[\s).,;:!?])/g, "$1$2"))
    .join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

module.exports = { parse, plain, setCheck };
