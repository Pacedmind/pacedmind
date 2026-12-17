/* eslint-disable @typescript-eslint/no-require-imports */
const test = require("node:test");
const assert = require("node:assert/strict");
const { keyOf, refusal } = require("../voice-keys.cjs");
const { writeRequest, sortRequest, textOf, jsonOf, problemOf } = require("../voice-google.cjs");

// Made-up keys with the services' shapes: none of them is anyone's.
const made = (start, length = 40) => start + "a1B2".repeat(length / 4);

test("a key says whose it is by its shape", () => {
  assert.deepEqual(keyOf(made("sk-proj-")), { id: "openai", name: "OpenAI", writes: true });
  assert.equal(keyOf(`  ${made("sk-")}\n`).id, "openai");
  assert.deepEqual(keyOf(made("sk-ant-api03-")), { id: "anthropic", name: "Anthropic", writes: false });
  assert.equal(keyOf(made("sk-or-v1-")).id, "openrouter");
  assert.equal(keyOf(made("AIzaSy", 32)).id, "google");
  assert.equal(keyOf(`AQ.${made("Ab8", 48)}`).id, "google");
  assert.equal(keyOf("hello"), null);
  assert.equal(keyOf(""), null);
  assert.equal(keyOf(null), null);
});

test("only a key that can write speech down is taken", () => {
  assert.equal(refusal(made("sk-proj-")), null);
  assert.equal(refusal(made("AIzaSy", 32)), null);
  assert.match(refusal(made("sk-ant-api03-")), /Anthropic key\. Claude takes no sound/);
  assert.match(refusal(made("sk-or-v1-")), /OpenRouter key/);
  assert.match(refusal("my password"), /doesn't look like a key/);
});

test("Gemini is asked for the words, in your language", () => {
  const own = writeRequest("gemini-transcribe-1", { data: "AAAA", type: "audio/mp4", language: "pl" });
  assert.deepEqual(own.input, [{ type: "audio", data: "AAAA", mime_type: "audio/m4a" }]);
  assert.deepEqual(own.generation_config, { transcription_config: { language_codes: ["pl"] } });
  assert.equal(own.store, false);
  assert.equal(writeRequest("gemini-transcribe-1", { data: "AAAA", type: "audio/wav", language: "auto" }).generation_config, undefined);
  const everyday = writeRequest("gemini-4-hydrogen", { data: "AAAA", type: "audio/wav", language: "pl" });
  assert.equal(everyday.input[0].type, "text");
  assert.match(everyday.input[0].text, /speaker's language: pl/);
  assert.deepEqual(everyday.input[1], { type: "audio", data: "AAAA", mime_type: "audio/wav" });
  assert.match(sortRequest("What is it?", { type: "object" }, "kup mleko").input, /What is it\?[\s\S]*"type":"object"[\s\S]*kup mleko$/);
});

test("Gemini's answer is read whatever it's wrapped in", () => {
  assert.equal(textOf({ status: "completed", steps: [{ type: "model_output", content: [{ type: "text", text: " Kup mleko. " }] }] }), "Kup mleko.");
  assert.equal(textOf({ steps: [{ type: "user_input", content: [{ type: "text", text: "no" }] }, { type: "thought", content: [{ type: "text", text: "hm" }] },
    { content: [{ text: "one " }, { text: "two" }] }] }), "one two");
  assert.equal(textOf([{ output_text: "plain" }]), "plain");
  assert.equal(textOf(null), "");
  assert.equal(jsonOf('```json\n{"kind":"note","tasks":[]}\n```'), '{"kind":"note","tasks":[]}');
  assert.equal(jsonOf("no"), "");
});

test("Gemini's refusals are told apart", () => {
  const invalid = [{ error: { code: 400, status: "INVALID_ARGUMENT", details: [{ reason: "API_KEY_INVALID" }] } }];
  assert.equal(problemOf(400, invalid), "key");
  assert.equal(problemOf(401, [{ error: { status: "UNAUTHENTICATED" } }]), "key");
  assert.equal(problemOf(429, { error: { status: "RESOURCE_EXHAUSTED" } }), "limit");
  assert.equal(problemOf(400, { error: { status: "INVALID_ARGUMENT" } }), "model");
  assert.equal(problemOf(404, null), "model");
  assert.equal(problemOf(500, null), "refused");
});
