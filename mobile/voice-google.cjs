/**
 * Google's Gemini writing a recording down and sorting a voice note (its Interactions API), as plain shapes: what is
 * asked, and what an answer says. The requests themselves are in voice-write.js and voice-agent.js.
 */

/** The models to ask, in turn: Google's own for writing speech down, then its everyday model, which hears sound too. */
const TRANSCRIBERS = ["gemini-transcribe-1", "gemini-4-hydrogen"];
/** The small model that says what a voice note is. */
const SORTER = "gemini-4-hydrogen";
/** The most sound that goes in a request: Google takes 20 MB a request, and base64 makes the sound a third larger. */
const SOUND_MAX = 14 * 1024 * 1024;

/** What Google calls a recording's kind: an m4a is "audio/m4a" there. */
const typeFor = (type) => (type === "audio/mp4" ? "audio/m4a" : type);

/** The request that has `model` write a recording down: `data` is the sound in base64, `language` its two letters or "auto". */
function writeRequest(model, { data, type, language }) {
  const told = language && language !== "auto" ? language : null;
  const audio = { type: "audio", data, mime_type: typeFor(type) };
  if (model.includes("transcribe")) {
    return { model, store: false, input: [audio], ...(told ? { generation_config: { transcription_config: { language_codes: [told] } } } : {}) };
  }
  const ask = `Write down exactly what is said in this recording${told ? ` (the speaker's language: ${told})` : ""}. `
    + "Answer with the words alone: no title, no comment, no quotation marks. If nothing is said, answer with nothing.";
  return { model, store: false, generation_config: { thinking_level: "minimal" }, input: [{ type: "text", text: ask }, audio] };
}

/** The request that has the small model say what a voice note is, as JSON after `schema`. */
function sortRequest(question, schema, text) {
  return {
    model: SORTER, store: false, generation_config: { thinking_level: "minimal" },
    input: `${question}\n\nAnswer with one JSON object and nothing else, after this JSON schema:\n${JSON.stringify(schema)}\n\nThe voice note:\n${text}`,
  };
}

/** Google wraps some answers in a list of one. */
const body = (data) => (Array.isArray(data) ? data[0] : data);

/** The model's own words in an answer: the text of what it put out, in order. */
function textOf(data) {
  const answer = body(data);
  if (!answer || typeof answer !== "object") return "";
  const steps = (Array.isArray(answer.steps) ? answer.steps : []).filter((s) => s && typeof s === "object");
  // Its output alone where the answer says which steps are; else everything that isn't what was sent or thought.
  const said = steps.some((s) => s.type === "model_output") ? steps.filter((s) => s.type === "model_output")
    : steps.filter((s) => s.type !== "user_input" && !/thought|thinking/.test(String(s.type ?? "")));
  const parts = [];
  for (const step of said) {
    for (const block of Array.isArray(step.content) ? step.content : []) {
      if (block && typeof block.text === "string" && (block.type === undefined || block.type === "text")) parts.push(block.text);
    }
  }
  if (!parts.length && typeof answer.output_text === "string") parts.push(answer.output_text);
  return parts.join("").trim();
}

/** The JSON object in a model's words, without the fence it may put around it. */
function jsonOf(text) {
  const found = /\{[\s\S]*\}/.exec(typeof text === "string" ? text : "");
  return found ? found[0] : "";
}

/**
 * Why Google refused: "key" (it didn't take the key), "limit" (the key's quota is used up), "model" (not this model
 * or not this way: the next one is worth asking), or "refused".
 */
function problemOf(status, data) {
  const error = body(data)?.error;
  const state = String(error?.status ?? "");
  const reasons = (Array.isArray(error?.details) ? error.details : []).map((d) => String(d?.reason ?? "")).join(" ");
  if (status === 401 || state === "UNAUTHENTICATED" || /API_KEY|ACCESS_TOKEN/.test(reasons)) return "key";
  if (status === 429 || state === "RESOURCE_EXHAUSTED") return "limit";
  if (status === 400 || status === 403 || status === 404) return "model";
  return "refused";
}

module.exports = { TRANSCRIBERS, SORTER, SOUND_MAX, writeRequest, sortRequest, textOf, jsonOf, problemOf };
