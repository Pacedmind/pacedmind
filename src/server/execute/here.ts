import "server-only";
import fs from "node:fs";
import { MODE } from "@/server/supabase";

/** Where T3 Code's server is on this computer (`ORGANIZER_T3_SERVER`, engine.ts), or null when it has none. */
export function t3ServerPath(): string | null {
  const where = process.env.ORGANIZER_T3_SERVER?.trim();
  return where && fs.existsSync(where) ? where : null;
}

/**
 * Whether this window has Execute: the desktop app on a computer with T3's server. There Execute's threads are the
 * sessions (its switch replaces Sessions, and a task's Execute button its session controls); everywhere else,
 * including the desktop app without T3, sessions start from the planner as they always did.
 */
export const executeHere = () => MODE === "desktop" && t3ServerPath() !== null;
