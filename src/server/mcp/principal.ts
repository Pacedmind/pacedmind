import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import type { Principal } from "../device";
import type { AgentScope } from "@/lib/types";

/*
 * Who the current MCP request acts for (src/server/auth.ts decides): you, through your own Claude Code or
 * Codex (the owner token), or one session PacedMind started (its own token). The route runs each request
 * inside runAs, so tools can ask without passing it around.
 */

const store = new AsyncLocalStorage<{ who: Principal; name: string | null; scope: AgentScope | null }>();

/**
 * Runs a request for `who`; `name` is what the calling agent calls itself (agent-names.ts), when it says; `scope` what
 * an agent signed in to PacedMind Cloud may do (its connection's access), which decides the tools it gets.
 */
export const runAs = <T>(who: Principal, fn: () => T, name: string | null = null, scope: AgentScope | null = null): T =>
  store.run({ who, name, scope }, fn);

export function caller(): Principal {
  const at = store.getStore();
  if (!at) throw new Error("MCP tool called outside a request");
  return at.who;
}

/**
 * The calling agent's name, for the marker on the sessions it asks for ("Claude Code", "ChatGPT", "Execute"); "An
 * agent" when it didn't say. Agents signed in to PacedMind Cloud are named by the database from their sign-in instead.
 */
export const callerName = (): string => store.getStore()?.name ?? "An agent";

/** The session a session token belongs to, or null for your own agents. */
export function callerSession(): { sessionId: string; taskId: number } | null {
  const who = caller();
  return who.kind === "session" ? { sessionId: who.sessionId, taskId: who.taskId } : null;
}

/** What the calling agent's connection to PacedMind Cloud may do; null for everyone else (this computer's tokens). */
export const callerScope = (): AgentScope | null => store.getStore()?.scope ?? null;
