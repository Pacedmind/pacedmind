/**
 * Whose API key a text is, told by its shape alone: nothing is sent anywhere to find out. Voice notes take a key from
 * a service that writes speech down (`writes`): OpenAI, or Google's Gemini. The others are known so the phone can say
 * whose key it was handed and why it's no use here: Anthropic's API (Claude) takes text, pictures and documents, no
 * sound.
 */
const KNOWN = [
  // Before OpenAI's: these start with sk- too.
  { id: "anthropic", name: "Anthropic", shape: /^sk-ant-[A-Za-z0-9_-]{20,}$/, writes: false },
  { id: "openrouter", name: "OpenRouter", shape: /^sk-or-[A-Za-z0-9_-]{20,}$/, writes: false },
  { id: "openai", name: "OpenAI", shape: /^sk-[A-Za-z0-9_-]{16,}$/, writes: true },
  // Google's older keys (AIza…) and the ones AI Studio makes now (AQ.…).
  { id: "google", name: "Google Gemini", shape: /^(AIza[A-Za-z0-9_-]{30,}|AQ\.[A-Za-z0-9_.-]{20,})$/, writes: true },
];

/** { id, name, writes } for a key PacedMind knows by its shape, else null. */
function keyOf(text) {
  const key = typeof text === "string" ? text.trim() : "";
  const found = key ? KNOWN.find((k) => k.shape.test(key)) : null;
  return found ? { id: found.id, name: found.name, writes: found.writes } : null;
}

/** The names of the services whose keys work, for a sentence: "OpenAI or Google Gemini". */
const WRITERS = KNOWN.filter((k) => k.writes).map((k) => k.name).join(" or ");

/** What to say about a text that can't be the key: not a key PacedMind knows, or one that can't write speech down. */
function refusal(text) {
  const who = keyOf(text);
  if (!who) return "That doesn't look like a key PacedMind knows. OpenAI's start with sk-, Google Gemini's with AIza or AQ.";
  if (who.writes) return null;
  if (who.id === "anthropic") return `That's an Anthropic key. Claude takes no sound, so it can't write down what you say: use an ${WRITERS} key.`;
  return `That's an ${who.name} key. Voice notes take an ${WRITERS} key.`;
}

module.exports = { keyOf, refusal, WRITERS };
