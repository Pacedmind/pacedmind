import "server-only";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { routineComputerAccessProblem } from "@/server/computer-access";
import { dataDir } from "@/server/device";
import * as repo from "@/server/repo";
import { usesCloud } from "@/server/scope";
import { MODE } from "@/server/supabase";

/**
 * Coming back to the thread that updated PacedMind (scripts/desktop-continue.mjs). `npm run desktop -- --continue`
 * from an agent in Execute hands the build to a process outside the app and leaves a note in `updates/`: the thread,
 * the agent's text for afterwards, and once the build is done, its result. The app closes while it installs, which
 * ends the agent's turn; restarted, it writes to that thread once, so the agent carries on. The notes come only from
 * this computer's own build, in this computer's data folder, and the message goes only to a thread of this computer's
 * engine, once this sign-in may control computers (as the Execute page asks). A note whose build never reports back
 * is delivered once its time is up, saying so; one still not delivered a day later is dropped.
 *
 * An update another computer asked for (updates.ts) leaves a note with that request instead of a thread: once the
 * build is over, the account hears how it went (done or failed, the commit, a short note without paths), and the
 * computer that asked shows it in Settings → Computers.
 */

interface Result {
  exitCode: number;
  finishedAt: string;
  commit: string | null;
  executeBuilt: boolean;
  tail: string[];
}

interface Note {
  id: string;
  thread: string | null;
  /** The update request another computer sent (update_requests), for an update it asked for. */
  request: string | null;
  message: string;
  log: string;
  requestedAt: string;
  until: string;
  result: Result | null;
  attempts: number;
}

const ID = /^[0-9a-f]{12}$/;
const THREAD = /^[\w.:-]{1,128}$/;
const REQUEST = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Tries before a note that can't be delivered (its thread is gone, say) is dropped. */
const TRIES = 5;
/** Logs of earlier updates kept this long. */
const KEEP_LOGS_MS = 14 * 24 * 3600_000;
/** A note not delivered by then is no news any more. */
const STALE_MS = 24 * 3600_000;

const dir = () => path.join(dataDir(), "updates");
const str = (v: unknown, max: number) => (typeof v === "string" && v.length <= max ? v : null);
const date = (v: unknown) => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? v : null);

/** A note as the build wrote it, checked; null for anything else. */
function noteOf(v: unknown): Note | null {
  if (!v || typeof v !== "object") return null;
  const n = v as Record<string, unknown>;
  const id = str(n.id, 12);
  const thread = n.thread === null ? null : str(n.thread, 128);
  const request = n.request == null ? null : str(n.request, 36);
  const message = str(n.message, 4000);
  const log = str(n.log, 1000);
  const requestedAt = date(n.requestedAt);
  const until = date(n.until);
  if (!id || !ID.test(id) || (thread !== null && !THREAD.test(thread)) || message === null || !log || !requestedAt || !until) return null;
  if (n.request != null && (!request || !REQUEST.test(request))) return null;
  let result: Result | null = null;
  if (n.result) {
    const r = n.result as Record<string, unknown>;
    const finishedAt = date(r.finishedAt);
    if (typeof r.exitCode !== "number" || !Number.isInteger(r.exitCode) || !finishedAt) return null;
    result = {
      exitCode: r.exitCode, finishedAt,
      commit: typeof r.commit === "string" && /^[0-9a-f]{4,40}$/.test(r.commit) ? r.commit : null,
      executeBuilt: r.executeBuilt !== false,
      tail: Array.isArray(r.tail) ? r.tail.filter((l): l is string => typeof l === "string").slice(-20).map((l) => l.slice(0, 400)) : [],
    };
  }
  const attempts = typeof n.attempts === "number" && Number.isInteger(n.attempts) ? n.attempts : 0;
  return { id, thread, request, message, log, requestedAt, until, result, attempts };
}

const time = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

/** What the thread hears: how the update went, then the agent's own text. */
export function afterUpdateText(note: Pick<Note, "message" | "log" | "requestedAt" | "result">): string {
  const r = note.result;
  const lines = [`PacedMind restarted after the update you handed off at ${time(note.requestedAt)} (npm run desktop -- --continue).`];
  if (!r) {
    lines.push(`The build didn't report back in time, so it may have stopped halfway. Log: ${note.log}`);
  } else if (r.exitCode === 0) {
    lines.push(`The build finished at ${time(r.finishedAt)}${r.commit ? ` on commit ${r.commit}` : ""}, exit code 0; ` +
      `${r.executeBuilt ? "Execute was built" : "Execute wasn't built (the log says why)"}. Log: ${note.log}`);
  } else {
    lines.push(`The build failed at ${time(r.finishedAt)}${r.commit ? ` on commit ${r.commit}` : ""} with exit code ${r.exitCode}, ` +
      `so this may still be the version from before. Log: ${note.log}`);
    if (r.tail.length) lines.push("", "Its last lines:", "```", ...r.tail, "```");
  }
  if (note.message) lines.push("", `Your note for after the restart: ${note.message}`);
  return lines.join("\n");
}

/** A line of the build's log for the account: no home folder or other path of this computer's, and short. */
function plain(line: string): string {
  const home = os.homedir();
  let out = home ? line.split(home).join("~") : line;
  out = out.replace(/(?:[A-Za-z]:)?[\\/](?:[^\s"'`\\/]+[\\/])+[^\s"'`]*/g, "…");
  return out.replace(/\s+/g, " ").trim().slice(0, 200);
}

/** What the computer that asked hears: what was pulled, and how the build went. */
export function requestNoteText(note: Pick<Note, "message" | "result">): string {
  const r = note.result;
  const pulled = note.message.trim().replace(/[.\s]+$/, "");
  const lead = pulled ? `${pulled}. ` : "";
  if (!r) return `${lead}The build didn't report back in time, so it may have stopped halfway; its log is on that computer.`;
  if (r.exitCode === 0) {
    return `${lead}Built and installed${r.executeBuilt ? "" : ", without Execute (the log on that computer says why)"}.`;
  }
  const last = [...r.tail].reverse().map(plain).find((l) => l.length > 3);
  return `${lead}The build failed (exit code ${r.exitCode}), so it may still run the version from before${last ? `: ${last}` : "."}`.slice(0, 500);
}

function remove(note: Pick<Note, "id">) {
  for (const ext of [".json", ".cmd"]) fs.rmSync(path.join(dir(), `${note.id}${ext}`), { force: true });
}

function cleanLogs() {
  const now = Date.now();
  for (const name of fs.readdirSync(dir()).filter((n) => n.endsWith(".log"))) {
    const file = path.join(dir(), name);
    try {
      if (now - fs.statSync(file).mtimeMs > KEEP_LOGS_MS) fs.rmSync(file, { force: true });
    } catch { /* gone already */ }
  }
}

let busy = false;

/** Writes to the threads whose update is over. From the background loop, often: mostly it finds no folder. */
export async function deliverAfterUpdate(): Promise<void> {
  if (MODE !== "desktop" || busy || !fs.existsSync(dir())) return;
  busy = true;
  try {
    for (const name of fs.readdirSync(dir()).filter((n) => n.endsWith(".json"))) {
      const file = path.join(dir(), name);
      let note: Note | null = null;
      try {
        note = noteOf(JSON.parse(fs.readFileSync(file, "utf8")));
      } catch { /* half written: next time */ }
      if (!note) {
        if (Date.now() - fs.statSync(file).mtimeMs > 60_000) fs.rmSync(file, { force: true });
        continue;
      }
      if (!note.thread && !note.request) {
        if (note.result) remove(note);
        continue;
      }
      if (Date.now() - Date.parse(note.requestedAt) > STALE_MS) {
        remove(note);
        continue;
      }
      if (!note.result && Date.now() < Date.parse(note.until)) continue; // Still building.
      if (await routineComputerAccessProblem()) continue; // Signing in: once it's done.
      if (note.request) await settle(note, file);
      else await deliver(note, file);
    }
    cleanLogs();
  } catch (e) {
    console.error("[organizer] after-update delivery failed", e);
  } finally {
    busy = false;
  }
}

/** Tells the account how an update another computer asked for went. */
async function settle(note: Note, file: string) {
  if (!(await usesCloud())) return; // Signed out for now: the account hears once it's back (or the note goes stale).
  const r = note.result;
  try {
    await repo.answerUpdateRequest(note.request!, r?.exitCode === 0 ? "done" : "failed", {
      note: requestNoteText(note), commit: r?.commit ?? null,
    });
    remove(note);
  } catch (e) {
    console.error(`[organizer] couldn't report update ${note.id} to request ${note.request}`, e);
    retryLater(note, file);
  }
}

/** One more try used up; after the last one the note goes. */
function retryLater(note: Note, file: string) {
  const attempts = note.attempts + 1;
  if (attempts >= TRIES) {
    remove(note);
    return;
  }
  const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
  fs.writeFileSync(`${file}.tmp`, JSON.stringify({ ...raw, attempts }, null, 2));
  fs.renameSync(`${file}.tmp`, file);
}

async function deliver(note: Note, file: string) {
  const engine = await import("./engine");
  if (!engine.engineAvailable()) {
    remove(note); // No Execute here any more: nobody to tell.
    return;
  }
  await engine.ensureEngine();
  if (!engine.engineConnection()) return; // Starting, or failed: the next round tries again.
  try {
    await engine.messageThread(note.thread!, afterUpdateText(note), `update-${note.id}`);
    remove(note);
  } catch (e) {
    console.error(`[organizer] couldn't write to thread ${note.thread} after update ${note.id} (try ${note.attempts + 1})`, e);
    retryLater(note, file);
  }
}
