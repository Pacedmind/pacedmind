import "server-only";
import * as repo from "./repo";
import { authState } from "./supabase";

/**
 * The data version of the data in use (repo.stateVersion: user_state.version in the cloud, which a trigger raises on
 * every write anywhere in the account; total_changes() locally), read once for everyone who asks within FRESH_MS.
 * Open pages, the desktop app's main process and the background loop all want to know whether anything changed;
 * one person's account shouldn't cost a database read for each of them every few seconds.
 */
const FRESH_MS = 5_000;

type Read = { at: number; version: Promise<number> };
const g = globalThis as typeof globalThis & {
  __pacedmindVersions?: Map<string, Read>;
  __pacedmindRan?: Map<string, { version: number; at: number; busy: boolean }>;
};
const reads = (g.__pacedmindVersions ??= new Map());
const ran = (g.__pacedmindRan ??= new Map());

/** Whose data is in use: the signed-in account's, or this computer's own. */
export async function dataScope(): Promise<string> {
  return (await authState())?.user.id ?? "local";
}

/** The version of the data in use, at most FRESH_MS old. */
export async function accountVersion(scope?: string): Promise<{ scope: string; version: number }> {
  const key = scope ?? (await dataScope());
  const kept = reads.get(key);
  if (kept && Date.now() - kept.at < FRESH_MS) return { scope: key, version: await kept.version };
  const entry: Read = { at: Date.now(), version: repo.stateVersion() };
  reads.delete(key);
  reads.set(key, entry);
  // A failed read isn't kept: the next caller asks again.
  entry.version.catch(() => { if (reads.get(key) === entry) reads.delete(key); });
  // The web app's accounts come and go: keep the most recent few hundred.
  if (reads.size > 300) reads.delete(reads.keys().next().value!);
  return { scope: key, version: await entry.version };
}

/**
 * Runs background work that only matters after a change: when the data's version changed since it last ran, when
 * `quietMs` passed anyway (for what changes without a write, or elsewhere than the database), or every time while the
 * work said it's busy (it returned true: say, sessions running here to watch).
 */
export async function whenChanged(name: string, quietMs: number, work: () => Promise<unknown>): Promise<void> {
  const { scope, version } = await accountVersion();
  const key = `${scope}:${name}`;
  const last = ran.get(key);
  if (last && !last.busy && last.version === version && Date.now() - last.at < quietMs) return;
  const busy = (await work()) === true;
  ran.set(key, { version, at: Date.now(), busy });
}
