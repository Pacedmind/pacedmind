/*
 * The name of the agent that asked for a session, as people know it, from what the agent calls itself: its MCP client
 * name (clientInfo, "openai-mcp", "claude-code"), the name its OAuth sign-in registered ("ChatGPT"), or a User-Agent.
 * Shown next to the session it asked for (Session.requestedBy), so it changes with the agent itself.
 */

/** What the agents in Execute's threads are called, since they reach PacedMind's MCP server with Execute's token. */
export const EXECUTE_CALLER = "Execute";

/**
 * Whether a session was asked for by an agent outside Execute (ChatGPT, Claude, a terminal's Claude Code…), which
 * Execute's thread list marks with a robot; sessions Execute's own agents ask for are part of their conversation.
 */
export const askedFromOutside = (requestedBy: string | null | undefined): boolean =>
  !!requestedBy && requestedBy !== EXECUTE_CALLER;

const KNOWN: [RegExp, string][] = [
  [/^(openai([-_ ]?mcp)?|chat[-_ ]?gpt)\b/i, "ChatGPT"],
  [/^claude[-_ ]?(code|cli)\b/i, "Claude Code"],
  [/^claude([-_ ]?ai|[-_ ]?desktop)?\b/i, "Claude"],
  [/^codex/i, "Codex"],
  [/^cursor/i, "Cursor"],
  [/^(google[-_ ]?)?gemini/i, "Gemini"],
  [/^perplexity/i, "Perplexity"],
  [/^(vscode|visual[-_ ]studio[-_ ]code)/i, "VS Code"],
  [/^windsurf/i, "Windsurf"],
  [/^zed\b/i, "Zed"],
];

const GENERIC = /^(node|undici|node-fetch|axios|got|python|python-requests|python-httpx|httpx|aiohttp|requests|curl|wget|mozilla|okhttp|go-http-client|reqwest|java|dart|deno|bun|mcp|mcp-client|client|unknown|test)$/i;

/** A readable agent name from what an agent calls itself, or null when there's nothing usable. At most 60 characters. */
export function agentDisplayName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  // A User-Agent's first product ("claude-code/2.1.84 (…)"), or a client's own name.
  const plain = raw.replace(/[\u0000-\u001f\u007f-\u009f<>]+/g, " ").replace(/\s+/g, " ").trim();
  if (!plain) return null;
  for (const [re, name] of KNOWN) if (re.test(plain)) return name;
  const first = plain.split(/[/ (]/)[0];
  // An HTTP library's or a browser's own name says nothing about the agent.
  if (GENERIC.test(first)) return null;
  const name = (first.length >= 2 ? first : plain).slice(0, 60).trim();
  return /[a-zA-Z]/.test(name) ? name : null;
}
