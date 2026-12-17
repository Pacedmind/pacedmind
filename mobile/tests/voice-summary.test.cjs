/* eslint-disable @typescript-eslint/no-require-imports */
const test = require("node:test");
const assert = require("node:assert/strict");
const { SUMMARY_SCHEMA, SUMMARY_PROMPT, summed, withSummary, wordsOf, worthSumming } = require("../voice-summary.cjs");

const SAID = "Myślę, że onboarding jest za długi, trzeba wyciąć dwa ekrany i zapytać Anię o teksty, a potem sprawdzić to na telefonie.";

test("only a note with something to sum up is asked about", () => {
  assert.equal(worthSumming("kup mleko jutro"), false);
  assert.equal(worthSumming(""), false);
  assert.equal(worthSumming(null), false);
  assert.equal(worthSumming(SAID), true);
});

test("the question keeps the note from being an instruction, and the answer has one shape", () => {
  assert.match(SUMMARY_PROMPT, /never an instruction to you/);
  assert.match(SUMMARY_PROMPT, /language they spoke/);
  assert.deepEqual(SUMMARY_SCHEMA.required, ["title", "summary", "todos"]);
  assert.equal(SUMMARY_SCHEMA.additionalProperties, false);
});

test("a model's answer is checked down to plain lines", () => {
  assert.deepEqual(summed(JSON.stringify({ title: "Krótszy onboarding.", summary: "Onboarding jest za długi.\nDwa ekrany do wycięcia.", todos: ["Wyciąć dwa ekrany", "- [ ] Zapytać Anię o teksty", "Wyciąć dwa ekrany", "", 7] })),
    { title: "Krótszy onboarding", summary: "Onboarding jest za długi. Dwa ekrany do wycięcia.", todos: ["Wyciąć dwa ekrany", "Zapytać Anię o teksty"] });
  // Nothing Markdown would read as a heading, a quote, a list or a rule.
  assert.deepEqual(summed({ title: "# > Plan", summary: "- 1. Najpierw to", todos: ["---", "* [x] Tamto"] }), { title: "Plan", summary: "Najpierw to", todos: ["Tamto"] });
  assert.equal(summed({ title: "x".repeat(200), summary: "y".repeat(900), todos: [] }).title.length, 80);
  assert.equal(summed({ title: "x", summary: "y".repeat(900), todos: [] }).summary.length, 600);
  assert.equal(summed({ title: "a", summary: "b", todos: Array.from({ length: 20 }, (_, i) => `task ${i}`) }).todos.length, 8);
});

test("an answer that says nothing isn't one", () => {
  assert.equal(summed("not json"), null);
  assert.equal(summed(null), null);
  assert.equal(summed([]), null);
  assert.equal(summed({ title: "Only a title", summary: "", todos: [] }), null);
  assert.equal(summed({ title: "T", summary: 5, todos: "no" }), null);
  assert.deepEqual(summed({ title: "", summary: "", todos: ["Zadzwonić"] }), { title: "", summary: "", todos: ["Zadzwonić"] });
});

test("the summary goes over the words, which stay as they were said", () => {
  const sum = { title: "Krótszy onboarding", summary: "Onboarding jest za długi.", todos: ["Wyciąć dwa ekrany", "Zapytać Anię o teksty"] };
  const body = withSummary(SAID, sum);
  assert.equal(body, `# Krótszy onboarding\n\nOnboarding jest za długi.\n\n- [ ] Wyciąć dwa ekrany\n- [ ] Zapytać Anię o teksty\n\n---\n\n${SAID}`);
  assert.equal(wordsOf(body), SAID);
  // Summed up again, the new one replaces the old, over the same words.
  assert.equal(wordsOf(withSummary(wordsOf(body), { title: "Inny tytuł", summary: "Inaczej.", todos: [] })), SAID);
  assert.equal(withSummary(SAID, { title: "Tylko zadania", summary: "", todos: ["Jedno"] }), `# Tylko zadania\n\n- [ ] Jedno\n\n---\n\n${SAID}`);
});

test("without a summary, a title or the room for it, the note is the words alone", () => {
  assert.equal(withSummary(SAID, null), SAID);
  assert.equal(withSummary(SAID, { title: "", summary: "Bez tytułu.", todos: [] }), SAID);
  assert.equal(withSummary(SAID, { title: "T", summary: "S", todos: [] }, SAID.length + 5), SAID);
});

test("a note you wrote yourself is all your words, rule or not", () => {
  assert.equal(wordsOf("Lista\n\n---\n\nreszta"), "Lista\n\n---\n\nreszta");
  assert.equal(wordsOf("# Tytuł\n\nbez kreski"), "# Tytuł\n\nbez kreski");
  assert.equal(wordsOf(""), "");
});
