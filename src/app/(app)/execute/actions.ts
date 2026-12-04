"use server";
import { guardAction } from "@/server/guard";
import { computerAccessProblem } from "@/server/computer-access";
import { MODE } from "@/server/supabase";
import { retryEngine } from "@/server/execute/engine";

/** Starts Execute's engine (T3's server on this computer) again after it failed. The page follows it over SSE. */
export async function retryEngineAction(): Promise<{ ok: boolean; error?: string }> {
  await guardAction();
  if (MODE !== "desktop") return { ok: false, error: "Execute runs in the desktop app." };
  const access = await computerAccessProblem();
  if (access) return { ok: false, error: access };
  void retryEngine();
  return { ok: true };
}
