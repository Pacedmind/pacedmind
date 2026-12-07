import "server-only";
import crypto from "node:crypto";

/**
 * Tasks to start as threads in Execute rather than in a terminal: with Execute here, a new session on this computer is
 * a T3 thread (launcher.startSession). One from a request (an agent's, one from elsewhere or one you allowed) waits
 * here until the desktop app's main process sees it in /api/state (`executeTasks`) and opens its window on Execute with
 * the task, as the task's Execute button does; the fork's PacedMindTaskStart starts the thread, or asks where.
 */
export interface ExecuteHandoff {
  id: string;
  taskId: number;
  at: number;
}

/** Long enough for the main process to see it (it asks every five seconds), short enough not to open it late. */
const KEEP_MS = 2 * 60_000;
const g = globalThis as unknown as { __pacedmindExecuteHandoffs?: ExecuteHandoff[] };

/** The handoffs still waiting, oldest first. The main process opens each id once. */
export function pendingHandoffs(): ExecuteHandoff[] {
  const now = Date.now();
  g.__pacedmindExecuteHandoffs = (g.__pacedmindExecuteHandoffs ?? []).filter((h) => now - h.at < KEEP_MS);
  return [...g.__pacedmindExecuteHandoffs];
}

/** Asks the window to start `taskId` in Execute. */
export function handToExecute(taskId: number): ExecuteHandoff {
  const handoff = { id: crypto.randomUUID(), taskId, at: Date.now() };
  g.__pacedmindExecuteHandoffs = [...pendingHandoffs(), handoff];
  return handoff;
}
