/* eslint-disable @typescript-eslint/no-require-imports */
const test = require("node:test");
const assert = require("node:assert/strict");
const { parse, plain, setCheck } = require("../markdown-parse.cjs");

test("headings, paragraphs and rules", () => {
  const blocks = parse("# Title\n\nFirst line\nsecond line\n\n---\n\n### Smaller ##");
  assert.deepEqual(blocks, [
    { kind: "head", level: 1, text: "Title" },
    { kind: "text", text: "First line\nsecond line" },
    { kind: "rule" },
    { kind: "head", level: 3, text: "Smaller" },
  ]);
});

test("lists: bullets, numbers, nesting and check boxes", () => {
  const blocks = parse("- one\n  - inside\n1. first\n2) second\n- [ ] open\n- [x] done\n  goes on");
  assert.deepEqual(blocks.map((b) => [b.level, b.mark, b.checked, b.text, b.line]), [
    [0, null, null, "one", 0],
    [1, null, null, "inside", 1],
    [0, "1.", null, "first", 2],
    [0, "2.", null, "second", 3],
    [0, null, false, "open", 4],
    [0, null, true, "done goes on", 5],
  ]);
});

test("code blocks keep their text, Markdown and all", () => {
  const blocks = parse("```js\n# not a heading\n- not a list\n```\nafter");
  assert.deepEqual(blocks, [{ kind: "code", text: "# not a heading\n- not a list" }, { kind: "text", text: "after" }]);
});

test("a code block without its end takes the rest", () => {
  assert.deepEqual(parse("```\nleft open"), [{ kind: "code", text: "left open" }]);
});

test("quotes hold blocks of their own", () => {
  const [quote] = parse("> said\n> - twice");
  assert.equal(quote.kind, "quote");
  assert.deepEqual(quote.blocks.map((b) => b.kind), ["text", "item"]);
});

test("tables need their divider", () => {
  const [table, after] = parse("| a | b |\n|---|:-:|\n| 1 | 2 |\n| 3 |\n\nx | y");
  assert.deepEqual(table, { kind: "table", head: ["a", "b"], rows: [["1", "2"], ["3"]] });
  assert.deepEqual(after, { kind: "text", text: "x | y" });
});

test("a rule is not a list item, and a list item is not a rule", () => {
  assert.deepEqual(parse("* * *").map((b) => b.kind), ["rule"]);
  assert.deepEqual(parse("- - a").map((b) => b.kind), ["item"]);
});

test("setCheck changes only the box on its line", () => {
  const text = "- [ ] one\n- [x] two\nplain [ ] text";
  assert.equal(setCheck(text, 0, true), "- [x] one\n- [x] two\nplain [ ] text");
  assert.equal(setCheck(text, 1, false), "- [ ] one\n- [ ] two\nplain [ ] text");
  assert.equal(setCheck(text, 2, true), text);
  assert.equal(setCheck(text, 9, true), text);
});

test("plain takes the marks out for a card", () => {
  assert.equal(plain("# Title\n\n**Bold** and `code`, a [link](https://example.com).\n- [ ] item\n- other\n```\ncode\n```"),
    "Title\n\nBold and code, a link.\n• item\n• other\ncode");
});

test("strange input never throws", () => {
  for (const text of [null, undefined, "", "\n\n", "|", "|-|", "#", "- ", "> ", "```", "[x](", "**", "a\r\nb"]) {
    assert.ok(Array.isArray(parse(text)));
    assert.equal(typeof plain(text), "string");
  }
});
