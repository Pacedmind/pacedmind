import "server-only";
import fs from "node:fs";
import path from "node:path";
import { claudeComputerExtras, computerMcp, type ComputerMcp } from "./computer";
import { dataDir, executeToken } from "@/server/device";
import { claudeMcpEntry, codexMcpTable } from "@/server/devices";
import { mcpUrl } from "@/server/launcher";
import { MCP_NAME, OLD_MCP_NAME } from "@/lib/types";

/**
 * What PacedMind adds to the launch arguments of T3's Claude and Codex instances, so every thread in Execute starts
 * with it and nothing to set up by hand:
 *
 * - PacedMind's MCP server, this computer's own (`mcpUrl()`), with Execute's token (device.ts `executeToken`), whatever
 *   the agent's own config says: an entry for PacedMind Cloud there signs in with OAuth, which a thread can't do, and
 *   an expired sign-in would leave it without its tools. Codex reads the token from `PACEDMIND_EXECUTE_TOKEN`, which
 *   T3 gets from engine.ts; Claude takes a config file with it. The old name (`organizer`) stays off.
 * - Computer use (computer.ts) while it's on: Cua Driver as `cua-driver`, with Codex's own computer use switched off,
 *   since it works only inside the Codex app. Claude also gets Cua's skill (`--plugin-dir`) and Claude in Chrome
 *   (`--chrome`, unless your own arguments say `--no-chrome`), so websites open in tabs of its own; Codex keeps its own
 *   Chrome plugin, if you have it on.
 *
 * What you wrote there yourself stays; only the part this module adds changes, each time the engine starts, the
 * computer use setting changes or T3's settings do (an instance added or edited there gets it at once).
 */

export const EXECUTE_TOKEN_ENV = "PACEDMIND_EXECUTE_TOKEN";

type Agent = "claude" | "codex";

/** Cua Driver's name in every agent's config, as upstream T3's own Cua Driver calls it. */
const COMPUTER = "cua-driver";

/** Codex's own computer use: its bundled plugins, which drive apps through the Codex desktop app's helper. */
const CODEX_OWN_COMPUTER_USE = ["computer-use@openai-bundled", "unified-computer-use@openai-bundled"];

// What withAgentArgs adds, to find it again: Codex's -c overrides of these servers and of its own computer use, and
// Claude's --mcp-config of our file (cua-driver-mcp.json is the one an earlier version added), its --plugin-dir of
// Cua's skill and --chrome.
const CODEX_ARGS = new RegExp(
  `\\s*-c\\s+"(?:mcp_servers\\.(?:${COMPUTER}|${MCP_NAME}|${OLD_MCP_NAME})\\.|plugins\\.(?:unified-)?computer-use@openai-bundled\\.)[^"]*"`, "g",
);
const CLAUDE_ARGS = /\s*--mcp-config\s+"[^"]*(?:execute-mcp|cua-driver-mcp)\.json"|\s*--plugin-dir\s+"[^"]*\/execute\/claude-plugin"|\s*--chrome(?=\s|$)/g;

const CLAUDE_CONFIG = () => path.join(dataDir(), "execute", "execute-mcp.json");

/** A path as T3's launch-argument parser and both agents take it: forward slashes, no quotes. */
const argPath = (p: string) => {
  const s = p.replace(/\\/g, "/");
  if (/["'`$\r\n]/.test(s)) throw new Error("PacedMind's data folder has a character that can't go into an agent's arguments.");
  return s;
};

/** `launchArgs` of a T3 instance of `agent` with PacedMind's part as it should be now. */
export function withAgentArgs(agent: Agent, launchArgs: string): string {
  const kept = launchArgs.replace(agent === "codex" ? CODEX_ARGS : CLAUDE_ARGS, "").trim();
  const computer = computerMcp(agent);
  const ours = agent === "codex" ? codexArgs(computer) : claudeArgs(computer, kept);
  return [kept, ours].filter(Boolean).join(" ");
}

function codexArgs(computer: ComputerMcp | null): string {
  const set = (server: string, entries: string[]) => entries.map((kv) => `-c "mcp_servers.${server}.${kv}"`);
  const url = mcpUrl();
  if (/["'\s]/.test(url)) throw new Error("PacedMind's MCP address can't go into an agent's arguments.");
  return [
    // Headers cleared: Settings → Connect may have put the owner token there, and a thread sends Execute's own.
    ...set(MCP_NAME, [`url='${url}'`, `bearer_token_env_var='${EXECUTE_TOKEN_ENV}'`, "http_headers={}", "env_http_headers={}", "enabled=true"]),
    ...(codexMcpTable(OLD_MCP_NAME) ? set(OLD_MCP_NAME, ["enabled=false"]) : []),
    ...(computer ? [
      ...set(COMPUTER, [
        `command='${argPath(computer.command)}'`, `args=[${computer.args.map((a) => `'${argPath(a)}'`).join(",")}]`,
        `env={${Object.entries(computer.env).map(([k, v]) => `${k}='${argPath(v)}'`).join(",")}}`,
        "startup_timeout_sec=30", "tool_timeout_sec=120",
      ]),
      ...CODEX_OWN_COMPUTER_USE.map((plugin) => `-c "plugins.${plugin}.enabled=false"`),
    ] : []),
  ].join(" ");
}

/**
 * Claude takes one config file (T3 keeps one value per flag, so a second --mcp-config would replace the first); it
 * holds Execute's token, so it's rewritten on every start, when the token is new.
 */
function claudeArgs(computer: ComputerMcp | null, kept: string): string {
  const file = CLAUDE_CONFIG();
  const config = {
    mcpServers: {
      [MCP_NAME]: { type: "http", url: mcpUrl(), headers: { Authorization: `Bearer ${executeToken()}` } },
      // The old name in your ~/.claude.json, with the owner token, points nowhere in a thread (as in the launcher).
      ...(claudeMcpEntry(OLD_MCP_NAME) ? { [OLD_MCP_NAME]: { type: "http", url: "http://127.0.0.1:9/renamed" } } : {}),
      ...(computer ? { [COMPUTER]: { type: "stdio", command: computer.command, args: computer.args, env: computer.env } } : {}),
    },
  };
  const text = `${JSON.stringify(config, null, 2)}\n`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!fs.existsSync(file) || fs.readFileSync(file, "utf8") !== text) fs.writeFileSync(file, text, { mode: 0o600 });
  const extras = claudeComputerExtras();
  return [
    `--mcp-config "${argPath(file)}"`,
    extras?.pluginDir ? `--plugin-dir "${argPath(extras.pluginDir)}"` : "",
    // Last: a flag without a value, which T3's parser reads as one only before another flag or the end.
    extras?.chrome && !/(?:^|\s)--no-chrome(?=\s|$)/.test(kept) ? "--chrome" : "",
  ].filter(Boolean).join(" ");
}
