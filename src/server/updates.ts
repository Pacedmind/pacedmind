import "server-only";
import { spawn } from "node:child_process";
import os from "node:os";
import * as repo from "./repo";
import { buildRecord, type BuildRecord } from "./build-record";
import { cmdQuote, agentEnv, shQuote } from "./shell";
import { MODE } from "./supabase";
import { handledUpdateRequests, updateApprovals, type UpdateApproval } from "./approval-store";
import type { RemoteStart, UpdateRequest } from "@/lib/types";

/*
 * Updating PacedMind on this computer when another computer of the account (or the web app) asks: Settings → Computers
 * → Update there sends a request through the account (update_requests), which the database takes only from a person's
 * two-factor session with computer access, with a fresh code unless this computer takes requests without one. This
 * computer decides by its own setting for requests from elsewhere, as for sessions (requests.ts): refuse, ask you here,
 * or do it; and it refuses one without a code while its own setting asks for one. A request names nothing but the
 * computer. What runs is this computer's own record of its build (build-record.ts): `git pull --ff-only` in the checkout
 * the app was built from, then `npm run desktop -- --continue … --request <id>` there, which hands the build to a
 * process outside the app (scripts/desktop-continue.mjs) and returns. The app closes while it installs, and with it
 * Execute's engine: with "Start" an update waits while Execute's agents are at work; asked here, you see how many are.
 * Restarted, the app tells the account how it went (execute/after-update.ts), which the asking computer shows.
 */

type Settings = { remoteStart: RemoteStart; remoteCode: boolean };

const g = globalThis as typeof globalThis & {
  __pacedmindUpdateSyncFailed?: boolean;
  /** Requests waiting here because Execute's agents were at work ("Start"): tried again at each look. */
  __pacedmindUpdatesWaiting?: Set<string>;
  __pacedmindUpdating?: boolean;
};
const waiting = () => (g.__pacedmindUpdatesWaiting ??= new Set());

/** Why PacedMind here can't update itself when asked, for the computer asking; null when it can. */
export function updateProblem(): string | null {
  if (MODE !== "desktop") return "Only the desktop app updates itself.";
  if (process.platform !== "win32" && process.platform !== "darwin") return "PacedMind updates itself this way on Windows and macOS only.";
  if (!buildRecord()) {
    return "PacedMind there wasn't built from a checkout on that computer (npm run desktop), so it can't update itself.";
  }
  return null;
}

/** How many of Execute's threads here have an agent at work (0 where Execute doesn't run). */
async function workingThreads(): Promise<number> {
  try {
    const engine = await import("./execute/engine");
    return engine.engineAvailable() ? engine.workingThreads() : 0;
  } catch {
    return 0;
  }
}

/* ---------- the requests sent to this computer ---------- */

/** The update requests for this computer, every few seconds while it's signed in (requests.ts): each decided once. */
export async function syncUpdateRequests(here: string, settings: Settings, now: number) {
  let pending: UpdateRequest[];
  try {
    pending = await repo.listUpdateRequests({ deviceId: here, status: ["pending"] });
    g.__pacedmindUpdateSyncFailed = false;
  } catch (e) {
    // An account's database from before update_requests: said once in the log.
    if (!g.__pacedmindUpdateSyncFailed) console.error("[organizer] update requests", e);
    g.__pacedmindUpdateSyncFailed = true;
    return;
  }
  const open = new Set(pending.map((r) => r.id));
  for (const id of updateApprovals().keys()) if (!open.has(id)) updateApprovals().delete(id);
  for (const id of waiting()) if (!open.has(id)) waiting().delete(id);
  const working = await workingThreads();
  for (const a of updateApprovals().values()) a.working = working;
  for (const r of pending) {
    if (Date.parse(r.expiresAt) <= now) {
      updateApprovals().delete(r.id);
      const busy = waiting().delete(r.id);
      await repo.answerUpdateRequest(r.id, "expired", {
        note: busy ? "Execute's agents there were at work the whole time. Ask again once they're done." : null,
      }).catch(() => {});
      continue;
    }
    if (handledUpdateRequests().has(r.id)) continue;
    try {
      if (await handle(r, settings, working)) handledUpdateRequests().add(r.id);
    } catch (e) {
      handledUpdateRequests().add(r.id);
      console.error("[organizer] update request", e);
    }
  }
}

/**
 * Decides one request by this computer's settings. False when it waits to be tried again: "Start" while Execute's
 * agents are at work here, which updating would cut off.
 */
async function handle(r: UpdateRequest, settings: Settings, working: number): Promise<boolean> {
  const refuse = async (note: string) => {
    await repo.answerUpdateRequest(r.id, "refused", { note });
    return true;
  };
  if (settings.remoteStart === "off") return refuse("Taking requests from elsewhere is off there");
  if (!r.freshCode && settings.remoteCode !== false) {
    return refuse("That computer takes requests from elsewhere only with a two-factor code");
  }
  const problem = updateProblem();
  if (problem) return refuse(problem);
  let name = "the web app";
  if (r.fromDeviceId) {
    const from = await repo.getDevice(r.fromDeviceId);
    if (!from || from.revokedAt) return refuse("The computer asking isn't signed in to PacedMind anymore");
    name = from.name;
  }
  if (settings.remoteStart === "auto") {
    if (working > 0) {
      waiting().add(r.id);
      return false;
    }
    waiting().delete(r.id);
    // In the background: pulling and handing off take seconds to minutes, and the loop that asked goes on meanwhile.
    void startUpdate(r.id).catch((e) => console.error("[organizer] update", e));
    return true;
  }
  updateApprovals().set(r.id, {
    id: r.id, name, checkout: buildRecord()!.checkout, working,
    requestedAt: Date.parse(r.requestedAt), expiresAt: Date.parse(r.expiresAt),
  } satisfies UpdateApproval);
  return true;
}

export function pendingUpdateApprovals(): UpdateApproval[] {
  const now = Date.now();
  for (const [id, a] of updateApprovals()) if (a.expiresAt <= now) updateApprovals().delete(id);
  return [...updateApprovals().values()];
}

export const isUpdateApproval = (id: string) => updateApprovals().has(id);

/** You allowed it in this window: PacedMind pulls and builds, then closes to install. */
export async function approveUpdate(id: string): Promise<{ ok: boolean; error?: string; message?: string }> {
  const a = updateApprovals().get(id);
  updateApprovals().delete(id);
  if (!a || a.expiresAt <= Date.now()) return { ok: false, error: "That request expired. Ask again from the other computer." };
  const [r] = await repo.listUpdateRequests({ ids: [id] });
  if (!r || r.status !== "pending") return { ok: false, error: "That request was withdrawn." };
  const problem = await startUpdate(id);
  return problem ? { ok: false, error: problem } : { ok: true, message: "Updating PacedMind: it closes while it installs, then opens again" };
}

export async function refuseUpdate(id: string) {
  updateApprovals().delete(id);
  await repo.answerUpdateRequest(id, "refused", { note: "Refused on the computer" }).catch(() => {});
}

/* ---------- updating ---------- */

/** A command line in the checkout, through the user's own shell, so git and npm are the ones a terminal finds. */
function run(line: string, cwd: string, env: NodeJS.ProcessEnv, timeout: number): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    const [file, args, verbatim] = process.platform === "win32"
      ? ["cmd.exe", ["/d", "/s", "/c", `"${line}"`], true]
      // An interactive login shell reads the user's .zshrc too, where Node's version managers set up npm.
      : [process.env.SHELL || "/bin/zsh", ["-ilc", line], false] as const;
    let out = "";
    let child;
    try {
      child = spawn(/* turbopackIgnore: true */ file, args, { cwd, env, windowsHide: true, windowsVerbatimArguments: verbatim, stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      resolve({ code: -1, out: e instanceof Error ? e.message : String(e) });
      return;
    }
    const timer = setTimeout(() => child.kill(), timeout);
    const take = (d: string) => { if (out.length < 1 << 16) out += d; };
    child.stdout.setEncoding("utf8").on("data", take);
    child.stderr.setEncoding("utf8").on("data", take);
    child.on("error", (e) => { clearTimeout(timer); resolve({ code: -1, out: out || e.message }); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code: code ?? -1, out }); });
  });
}

/** A line of a command's output for the account: without terminal colours, this computer's paths or its home folder. */
function plain(line: string, record: BuildRecord): string {
  let out = line.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
  out = out.split(record.checkout).join("the checkout");
  const home = os.homedir();
  if (home) out = out.split(home).join("~");
  out = out.replace(/(?:[A-Za-z]:)?[\\/](?:[^\s"'`\\/]+[\\/])+[^\s"'`]*/g, "…");
  return out.replace(/\s+/g, " ").trim().slice(0, 240);
}

/** What a failed command said, in one line: its error if it names one, else its last line. */
function said(out: string, record: BuildRecord): string {
  const lines = out.split(/\r?\n/).map((l) => plain(l, record)).filter((l) => l && !/^(at |Node\.js v|> )/.test(l));
  return lines.find((l) => /error|fatal|refuse|not possible|doesn't|isn't|already/i.test(l)) ?? lines.at(-1) ?? "no output";
}

const short = (commit: string) => commit.slice(0, 7);
const commitIn = (out: string) => out.match(/\b[0-9a-f]{40}\b/)?.[0] ?? null;

/**
 * Pulls the checkout this app was built from and hands the build to a process outside the app, for request `id`, which
 * it marks as updating first (so it's done once). Why not, or null once the build is on its way; anything that fails
 * after the request was taken is reported on it as failed.
 */
async function startUpdate(id: string): Promise<string | null> {
  const record = buildRecord();
  const problem = updateProblem();
  if (problem || !record) {
    await repo.answerUpdateRequest(id, "refused", { note: problem }).catch(() => {});
    return problem ?? "PacedMind here wasn't built from a checkout on this computer.";
  }
  if (g.__pacedmindUpdating) {
    await repo.answerUpdateRequest(id, "refused", { note: "An update is already running there" }).catch(() => {});
    return "An update is already running here.";
  }
  g.__pacedmindUpdating = true;
  const fail = async (note: string) => {
    await repo.answerUpdateRequest(id, "failed", { note: note.slice(0, 500) }).catch(() => {});
    return note;
  };
  try {
    if (!(await repo.answerUpdateRequest(id, "updating"))) return "That request was withdrawn or expired.";
    const cwd = record.checkout;
    // The user's environment, not this server's (agentEnv), with what the last build took from its own: Execute's
    // engine and the calendar's credentials stay as they were built. Git never stops to ask for a password.
    const env = { ...agentEnv(), ...record.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" };
    const head = async () => commitIn((await run("git rev-parse HEAD", cwd, env, 30_000)).out);
    const before = await head();
    if (!before) return fail("git couldn't read the checkout there");
    const branch = (await run("git rev-parse --abbrev-ref HEAD", cwd, env, 30_000)).out.match(/^[\w./-]{1,100}$/m)?.[0] ?? "HEAD";
    const pull = await run("git pull --ff-only", cwd, env, 5 * 60_000);
    if (pull.code !== 0) return fail(`git pull --ff-only failed there: ${said(pull.out, record)}`);
    const after = await head();
    if (!after) return fail("git couldn't read the checkout there after pulling");
    // A few fixed sentences, which the window that asked translates (UpdateStatusLine).
    let pulled = `Already up to date on ${branch} at ${short(after)}`;
    if (after !== before) {
      const count = Number((await run(`git rev-list --count ${before}..${after}`, cwd, env, 30_000)).out.match(/^\d+$/m)?.[0] ?? NaN);
      const commits = count === 1 ? "1 commit" : Number.isFinite(count) ? `${count} commits` : "new commits";
      pulled = `Pulled ${commits} on ${branch}, ${short(before)} to ${short(after)}`;
    }
    // Only words, hex and digits: safe in either shell's quotes.
    const text = process.platform === "win32" ? cmdQuote(pulled) : shQuote(pulled);
    const handOff = await run(`npm run desktop -- --continue ${text} --request ${id}`, cwd, env, 5 * 60_000);
    if (handOff.code !== 0) return fail(`${pulled}. The build couldn't start there: ${said(handOff.out, record)}`);
    // The build runs outside the app now, and closes it to install: nothing more to do here.
    return null;
  } catch (e) {
    return fail(`The update failed there: ${plain(e instanceof Error ? e.message : String(e), record)}`);
  } finally {
    // Once handed off, the build's own note keeps a second one from starting (desktop-continue.mjs).
    g.__pacedmindUpdating = false;
  }
}
