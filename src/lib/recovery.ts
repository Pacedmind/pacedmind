/*
 * What the computer running a task's session in Execute does by itself when the session gets stuck, as the task says
 * (Task.recovery, set by you or your agents over MCP). The computer acts only on that session, which was already
 * allowed, and only in fixed ways: it never writes its own instructions or starts anything new.
 * - limit "wait": the session stopped at its agent's usage limit, and goes on by itself once the limit resets (T3's own
 *   resume after a limit, armed for its thread).
 * - stall "nudge": the agent's turn ended (or failed) without handing the task back; PacedMind reminds it once to go
 *   on and hand the task back with finish_task, or say why it can't. A second stop waits for you as before.
 * Unset, both only tell you (the session's events and notifications), as for every session.
 */

export interface Recovery {
  limit?: "wait";
  stall?: "nudge";
}

/** A task's recovery in the shape above, from anything (a row in either store, MCP input); null when it does nothing. */
export function recoveryOf(v: unknown): Recovery | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const r: Recovery = {
    ...(o.limit === "wait" ? { limit: "wait" as const } : {}),
    ...(o.stall === "nudge" ? { stall: "nudge" as const } : {}),
  };
  return r.limit || r.stall ? r : null;
}

/** A task's recovery after MCP's on_limit and on_stall (each left out keeps what `now` has). */
export function recoveryFrom(now: Recovery | null, onLimit?: "wait" | "tell" | null, onStall?: "nudge" | "tell" | null): Recovery | null {
  return recoveryOf({
    limit: onLimit === undefined ? now?.limit : onLimit === "wait" ? "wait" : undefined,
    stall: onStall === undefined ? now?.stall : onStall === "nudge" ? "nudge" : undefined,
  });
}

/** A task's recovery in words, for MCP and the task's details; null when it does nothing. */
export function recoveryWords(r: Recovery | null | undefined): string | null {
  if (!r) return null;
  const parts = [
    r.limit === "wait" ? "goes on by itself after a usage limit resets" : null,
    r.stall === "nudge" ? "is reminded once to go on when its turn ends without a hand-back" : null,
  ].filter(Boolean);
  return parts.length ? parts.join("; ") : null;
}

/** The text a stalled session's agent gets (fixed: nothing from the task or the cloud goes into it). */
export function nudgeText(key: string, sessionId: string, mcp: string): string {
  return `PacedMind task ${key}, session ${sessionId}: your turn ended without handing the task back. ` +
    `Go on with the task. When it's ready, call the ${mcp} MCP tool finish_task with task ${key} and session ${sessionId}; ` +
    "if you can't go on, call finish_task with outcome partial or blocked and say why.";
}
