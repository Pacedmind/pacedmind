/* eslint-disable @typescript-eslint/no-require-imports */
const test = require("node:test");
const assert = require("node:assert/strict");
const { cardOf } = require("../note-card.cjs");

test("a note with a summary shows its title, the sentences and its boxes, never the rule", () => {
  const body = "# Krótszy onboarding\n\nOnboarding jest za długi.\n\n- [ ] Wyciąć dwa ekrany\n- [x] Zapytać Anię\n\n---\n\nMyślę o onboardingu w aplikacji.";
  assert.deepEqual(cardOf(body), {
    title: "Krótszy onboarding",
    rows: [
      { kind: "text", text: "Onboarding jest za długi." },
      { kind: "check", text: "Wyciąć dwa ekrany", checked: false },
      { kind: "check", text: "Zapytać Anię", checked: true },
      { kind: "text", text: "Myślę o onboardingu w aplikacji." },
    ],
  });
});

test("a short first line is the title, and a list under it keeps its kind", () => {
  assert.deepEqual(cardOf("Pricing page\n- [ ] Yearly switch\n- Compare **table**\n1. FAQ about the [trial](https://example.com)"), {
    title: "Pricing page",
    rows: [{ kind: "check", text: "Yearly switch", checked: false }, { kind: "item", text: "Compare table" }, { kind: "item", text: "FAQ about the trial" }],
  });
  assert.deepEqual(cardOf("Call the accountant about the invoices for November"), { title: "Call the accountant about the invoices for November", rows: [] });
});

test("a long first paragraph gives its first sentence, or its first words, and the rest goes under it", () => {
  const said = "Onboarding feels too long. Skip pairing a computer until the first task exists, and show the agent card later.";
  assert.deepEqual(cardOf(said), { title: "Onboarding feels too long.", rows: [{ kind: "text", text: "Skip pairing a computer until the first task exists, and show the agent card later." }] });
  const run = "the thing about the calendar is that every week view I open shows the sessions but never the notes I took that day and I want them there";
  const card = cardOf(run);
  assert.match(card.title, /…$/);
  assert.ok(card.title.length <= 61);
  assert.match(card.rows[0].text, /^…/);
  // Nothing is lost or said twice between the two.
  assert.equal(`${card.title.slice(0, -1)} ${card.rows[0].text.slice(1)}`, run);
});

test("paragraph lines join, quotes, code and tables read as text, and only the first rows are kept", () => {
  assert.deepEqual(cardOf("Title\n\nline one\nline two\n\n> quoted\n\n```\ncode here\n```\n\n| A | B |\n|---|---|\n| 1 | 2 |").rows, [
    { kind: "text", text: "line one line two" }, { kind: "text", text: "quoted" }, { kind: "text", text: "code here" }, { kind: "text", text: "A · B 1 · 2" },
  ]);
  assert.equal(cardOf(`T\n${Array.from({ length: 30 }, (_, i) => `- item ${i}`).join("\n")}`).rows.length, 8);
  assert.deepEqual(cardOf("## Plan\n\n### Later\n\ntext").rows, [{ kind: "head", text: "Later" }, { kind: "text", text: "text" }]);
});

test("an empty note has an empty card", () => {
  assert.deepEqual(cardOf(""), { title: "", rows: [] });
  assert.deepEqual(cardOf("---\n\n"), { title: "", rows: [] });
  assert.deepEqual(cardOf(null), { title: "", rows: [] });
});
