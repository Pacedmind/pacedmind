import "server-only";
import * as repo from "./repo";
import { deviceFor, principalFor, revokeSessionTokens, type Principal } from "./device";
import { MODE, authState, readAuthState, runAsAgent, supabase } from "./supabase";
import { cloudOrigin } from "./supabase-config";
import { canUsePlanner } from "@/lib/auth-access";
import { AGENT_ACCESS, type AgentAccess, type AgentScope } from "@/lib/types";

/*
 * Who may use MCP.
 *
 * In the desktop app, agents on this computer, with a token: the owner token (Settings, for Claude Code and Codex
 * you start yourself) or the token of one session PacedMind started, which works for that session's tools until its
 * terminal closes. They use the signed-in account's data once it passed its second factor, or without an account
 * this computer's own.
 *
 * In the hosted app (PacedMind Cloud's MCP server), agents signed in to the account with OAuth: Supabase Auth issues
 * their tokens, and the database answers one only once you approved that very sign-in on the consent page from a
 * two-factor session (supabase/migrations/*_agent_logins.sql). They act as you, as far as their connection goes:
 * read only, the plan, or also asking your computers, all or some (*_agent_scopes.sql, chosen when you allow them).
 */

const bearer = (req: Request) => {
  const header = req.headers.get("authorization") ?? "";
  return header.startsWith("Bearer ") ? header.slice(7).trim() : "";
};

/**
 * Who an MCP request acts for: a principal, and in the hosted app the agent's own token its queries run with and what
 * its connection may do.
 */
export type McpCaller = { who: Principal; agentToken?: string; scope?: AgentScope };

/** The hosted MCP server's metadata (RFC 9728), which tells an agent where to sign in. */
export const resourceMetadataUrl = () => `${cloudOrigin()}/.well-known/oauth-protected-resource/api/mcp`;

/** A 401 that starts an MCP client's OAuth sign-in (MCP authorization, RFC 9728). */
function signInFirst(error?: string, description?: string): Response {
  const parts = [`resource_metadata="${resourceMetadataUrl()}"`];
  if (error) parts.push(`error="${error}"`);
  if (description) parts.push(`error_description="${description.replace(/"/g, "'")}"`);
  return new Response(description ?? "Sign in to PacedMind first.", {
    status: 401,
    headers: { "WWW-Authenticate": `Bearer ${parts.join(", ")}`, "Content-Type": "text/plain; charset=utf-8" },
  });
}

// Agent sign-ins this server saw approved, with what each may do: asked again after a minute, so a change in Settings
// soon reaches the tools it lists (the database checks every query at once, whatever this says).
const g = globalThis as unknown as { __pacedmindAgentScopes?: Map<string, { until: number; scope: AgentScope }> };
const claimed = (g.__pacedmindAgentScopes ??= new Map());

/** What claim_agent_scope answered, if it's an approved sign-in's. */
function scopeOf(data: unknown): AgentScope | null {
  const v = data && typeof data === "object" ? data as Record<string, unknown> : null;
  if (!v || !AGENT_ACCESS.includes(v.access as AgentAccess)) return null;
  const computers = v.computers === "all" || v.computers === "some" ? v.computers : "none";
  return { access: v.access as AgentAccess, computers };
}

/** An agent's OAuth token for the hosted MCP server: valid, an agent's (not a browser's), and approved. */
async function authorizeAgent(token: string): Promise<McpCaller | Response> {
  if (!token) return signInFirst();
  return runAsAgent(token, async () => {
    const state = await readAuthState().catch(() => null);
    if (!state) return signInFirst("invalid_token", "That sign-in has ended. Sign in to PacedMind again.");
    if (!state.clientId || !state.sessionId) {
      return signInFirst("invalid_token", "Agents sign in to PacedMind with their own sign-in, not a browser's.");
    }
    let seen = claimed.get(state.sessionId);
    if (!seen || seen.until < Date.now()) {
      const db = await supabase();
      const { data, error } = await db.rpc("claim_agent_scope");
      const scope = error ? null : scopeOf(data);
      if (!scope) {
        claimed.delete(state.sessionId);
        return signInFirst("invalid_token",
          "PacedMind doesn't allow this sign-in: it wasn't approved, was disconnected, or went unused longer than its limit. " +
          "Connect the agent again and allow it on the page that opens. " +
          "(If another sign-in of this agent started at the same moment, neither counts.)");
      }
      if (claimed.size > 10_000) claimed.clear();
      seen = { until: Date.now() + 60_000, scope };
      claimed.set(state.sessionId, seen);
    }
    return { who: { kind: "owner" }, agentToken: token, scope: seen.scope };
  });
}

/** Who the request acts for, or the response that refuses it. */
export async function authorizeMcp(req: Request): Promise<McpCaller | Response> {
  // Browsers send Origin with every cross-origin and every POST request; MCP clients (Claude Code, Codex)
  // don't. Refusing it keeps web pages out even if one learned a token.
  if (req.headers.get("origin")) return new Response("Forbidden", { status: 403 });
  if (MODE === "web") return authorizeAgent(bearer(req));
  const state = await authState();
  if (state && !canUsePlanner(state)) {
    return new Response("PacedMind is signing in. Enter your two-factor code in the desktop app first.", { status: 503 });
  }
  if (state) deviceFor(state.user.id);
  const who = principalFor(bearer(req));
  if (!who) return new Response("Unauthorized", { status: 401 });
  if (who.kind === "session") {
    const s = await repo.getSession(who.sessionId);
    if (!s || s.endedAt || s.status === "closed" || s.status === "failed") {
      revokeSessionTokens([who.sessionId]);
      return new Response("This session has ended, so its token no longer works.", { status: 401 });
    }
  }
  return { who };
}

/**
 * Who calls a session's SessionEnd hook: its own token (which moves along a "same session" chain) or yours.
 * The route checks that the token belongs to that terminal's chain.
 */
export async function authorizeHook(req: Request): Promise<Principal | null> {
  if (MODE !== "desktop" || req.headers.get("origin")) return null;
  const state = await authState();
  if (state && state.aal !== "aal2") return null;
  if (state) deviceFor(state.user.id);
  return principalFor(bearer(req));
}
