/* eslint-disable @typescript-eslint/no-require-imports */
"use strict";

/*
 * A note as its card in the list shows it: a title and, under it, the first of what follows, without drawing
 * anything (notes.jsx draws it). Every card is the same height, so this only says what there is to show; the card
 * lets it fade out at its foot.
 */

const { parse, plain } = require("./markdown-parse.cjs");

/** A title of this many characters or fewer is taken whole. */
const TITLE_MAX = 70;
/** A longer first paragraph is cut here, at a word. */
const TITLE_CUT = 60;
/** More rows than a card has room for are never looked at. */
const ROWS_MAX = 8;

/** A block's words on one line, without Markdown's marks. */
const words = (text) => plain(String(text ?? "").replace(/\n+/g, " ")).replace(/\s+/g, " ").trim();

/** A paragraph as a title and what's left of it: its first sentence when that's short, else its first words. */
function titleOf(text) {
  if (text.length <= TITLE_MAX) return { title: text, rest: "" };
  const sentence = /^.{8,}?[.!?…](?=\s)/.exec(text)?.[0];
  if (sentence && sentence.length <= TITLE_MAX) return { title: sentence, rest: text.slice(sentence.length).trim() };
  const cut = text.lastIndexOf(" ", TITLE_CUT);
  const at = cut > TITLE_CUT / 2 ? cut : TITLE_CUT;
  return { title: `${text.slice(0, at).trimEnd()}…`, rest: `…${text.slice(at).trim()}` };
}

/** Blocks in reading order, a quote's own among them; rules and empty blocks left out. */
function flat(blocks, out = []) {
  for (const b of blocks) {
    if (b.kind === "quote") flat(b.blocks, out);
    else if (b.kind === "table") out.push({ kind: "text", text: [b.head, ...b.rows].map((r) => r.join(" · ")).join("\n") });
    else if (b.kind === "code") out.push({ kind: "text", text: b.text.split("\n").filter((l) => l.trim()).slice(0, 3).join(" ") });
    else if (b.kind !== "rule") out.push(b);
  }
  return out;
}

/**
 * { title, rows }: the note's title (its heading, its short first line, or the start of its first paragraph) and the
 * rows under it, each { kind: "text" | "head" | "item" | "check", text, checked? }: paragraphs, headings, list
 * items, and list items with a box (`checked`).
 */
function cardOf(body) {
  const blocks = flat(parse(body)).map((b) => ({ ...b, text: words(b.text) })).filter((b) => b.text);
  if (!blocks.length) return { title: "", rows: [] };
  const [first, ...others] = blocks;
  let title = first.text;
  const rows = [];
  if (first.kind === "text") {
    const split = titleOf(first.text);
    title = split.title;
    if (split.rest) rows.push({ kind: "text", text: split.rest });
  } else if (title.length > TITLE_MAX + 20) {
    title = `${title.slice(0, TITLE_MAX + 19).trimEnd()}…`;
  }
  for (const b of others) {
    if (rows.length === ROWS_MAX) break;
    if (b.kind === "item") rows.push(b.checked === null ? { kind: "item", text: b.text } : { kind: "check", text: b.text, checked: b.checked });
    else rows.push({ kind: b.kind === "head" ? "head" : "text", text: b.text });
  }
  return { title, rows };
}

module.exports = { cardOf };
