import "server-only";
import { cache } from "react";
import { COMPUTER_MFA_REQUIRED } from "@/lib/auth-access";
import { MODE, authState, supabase } from "./supabase";

const CANT_VERIFY = "Couldn't verify access to computers. Try again in a moment.";

/** Authoritative check, including revoked sessions and factors added after this sign-in. */
export const computerAccessProblem = cache(async (): Promise<string | null> => {
  const state = await authState();
  if (!state) return MODE === "desktop" ? null : "Sign in to PacedMind first.";
  if (!state.clientId && !state.mfaEnabled) return COMPUTER_MFA_REQUIRED;
  if (!state.clientId && state.aal !== "aal2") return "Finish signing in with your two-factor code first.";
  const { data, error } = await (await supabase()).rpc("can_control_computers");
  if (error) return CANT_VERIFY;
  if (data === true) return null;
  return state.clientId
    ? "This connection can't use your computers. Let it in PacedMind: Settings → MCP server → Connected agents (a connection allowed without two-factor sign-in has to be connected again from a sign-in with your code)."
    : "To control computers after setting up two-factor sign-in, sign out and sign in again with your code.";
});

const ROUTINE_FOR_MS = 60_000;
const g = globalThis as typeof globalThis & { __pacedmindComputerAccess?: { key: string; at: number; problem: Promise<string | null> } };

/**
 * The same check for the background loop, which asks every few seconds: the database's answer for this sign-in,
 * asked again at most once a minute (and at once after a sign-in or a new code). What you start yourself still asks
 * computerAccessProblem, and the database checks every write.
 */
export async function routineComputerAccessProblem(): Promise<string | null> {
  const state = await authState();
  if (!state) return computerAccessProblem();
  const key = `${state.user.id}:${state.sessionId}:${state.aal}:${state.amr[0]?.timestamp ?? 0}:${state.factors.length}`;
  const kept = g.__pacedmindComputerAccess;
  if (kept && kept.key === key && Date.now() - kept.at < ROUTINE_FOR_MS) return kept.problem;
  const entry = { key, at: Date.now(), problem: computerAccessProblem() };
  g.__pacedmindComputerAccess = entry;
  // A failed check isn't kept.
  const forget = () => { if (g.__pacedmindComputerAccess === entry) g.__pacedmindComputerAccess = undefined; };
  entry.problem.then((p) => { if (p === CANT_VERIFY) forget(); }, forget);
  return entry.problem;
}
