// Updates the installed app from inside one of its own Execute threads, and comes back to that thread afterwards.
//
//   npm run desktop -- --continue ["what to do once it's back"] [--thread <id>]
//
// `npm run desktop` closes the running app to replace it, and with it Execute's engine and every agent turn in it,
// including the one that ran the build. With --continue the build doesn't run in that turn: this hands it to a process
// outside PacedMind (on Windows a one-time Task Scheduler task, which nothing in the app's process tree can take down;
// on macOS a process of its own) and returns at once. That process builds and installs as `npm run desktop` does,
// writes the result into a note in the app's data folder (`updates/<id>.json`, the log next to it), and starts the
// app. Restarted, PacedMind writes to the thread once (src/server/execute/after-update.ts): the build's result and the
// text given here, so its agent carries on where the restart cut it off. The thread is the agent's own
// (T3CODE_THREAD_ID, which Execute gives Claude's and Codex's shells), unless --thread names another of this
// computer's.
//
// PacedMind itself runs it with --request <id> when another of your computers asked this one to update
// (src/server/updates.ts): then there's no thread, and the restarted app tells the account how it went instead, with
// the text given here (what was pulled) in front.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertLanded } from "./landed.mjs";

const root = path.resolve(import.meta.dirname, "..");
const self = fileURLToPath(import.meta.url);

const THREAD = /^[\w.:-]{1,128}$/;
const REQUEST = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ID = /^[0-9a-f]{12}$/;
const MAX_MESSAGE = 4000;
/** How long the thread waits for the build to report back before it hears that it didn't. */
const WAIT_MS = 45 * 60_000;
/** The options of `npm run desktop` an update may pass on; the others make no sense here. */
const PASSED = new Set(["--allow-unlanded", "--no-execute"]);
/** What the build needs from the environment that a Task Scheduler task wouldn't have. */
const KEEP_ENV = ["PATH", "EXECUTE_UI_DIR", "ORGANIZER_T3_SERVER", "GOOGLE_CALENDAR_DESKTOP_CREDENTIALS", "PNPM_HOME"];
/** The app's own variables, which an agent's shell in Execute may still have: the build and the app it starts get none. */
const APP_ENV = /^(PORT|HOSTNAME|NODE_ENV|ELECTRON_RUN_AS_NODE|NEXT_.*|__NEXT_.*|TURBOPACK.*|ORGANIZER_(?!T3_SERVER$).*|SUPABASE_.*|T3CODE_.*)$/i;

/** `base` with `extra` over it, names compared as Windows does (Path and PATH are one). */
function withEnv(base, extra) {
  const env = {};
  for (const [k, v] of Object.entries(base)) {
    if (!APP_ENV.test(k) && !Object.keys(extra).some((e) => e.toUpperCase() === k.toUpperCase())) env[k] = v;
  }
  return { ...env, ...extra };
}

const windows = process.platform === "win32";
const mac = process.platform === "darwin";
const installedExe = path.join(process.env.LOCALAPPDATA ?? "", "Programs", "Organizer", "Organizer.exe");
const installedApp = path.join(os.homedir(), "Applications", "PacedMind.app");

/** The installed app's data folder (desktop/main.mjs: its userData, then data). */
function appData() {
  if (windows) return path.join(process.env.APPDATA ?? "", "Organizer", "data");
  if (mac) return path.join(os.homedir(), "Library", "Application Support", "Organizer", "data");
  throw new Error("Updating the installed app works on Windows and macOS.");
}
const updatesDir = () => path.join(appData(), "updates");
const taskName = (id) => `PacedMind update ${id}`;

function writeNote(file, note) {
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(note, null, 2));
  fs.renameSync(`${file}.tmp`, file);
}

/** The value after `name` in `args`, unless it's another option. */
function valueOf(args, name) {
  const i = args.indexOf(name);
  const v = i >= 0 ? args[i + 1] : undefined;
  return v !== undefined && !v.startsWith("--") ? v : undefined;
}

/** `npm run desktop -- --continue …`: leaves the note, starts the build outside PacedMind, and returns. */
export function handOff(args) {
  if (!windows && !mac) throw new Error("Updating the installed app works on Windows and macOS.");
  const message = (valueOf(args, "--continue") ?? "").trim();
  if (message.length > MAX_MESSAGE) throw new Error(`Keep the text for after the restart under ${MAX_MESSAGE} characters.`);
  const request = valueOf(args, "--request") ?? null;
  if (request !== null && !REQUEST.test(request)) throw new Error(`That isn't an update request's id: ${request}`);
  // An update another computer asked for answers there, never to a thread the app happened to be started from.
  const thread = valueOf(args, "--thread") ?? (request ? null : process.env.T3CODE_THREAD_ID ?? null);
  if (thread !== null && !THREAD.test(thread)) throw new Error(`That isn't a thread id: ${thread}`);
  const flags = args.filter((a) => PASSED.has(a));
  if (!flags.includes("--allow-unlanded")) assertLanded(root, { skip: "--allow-unlanded" });

  const dir = updatesDir();
  fs.mkdirSync(dir, { recursive: true });
  // One at a time: two would fight over the installation.
  for (const name of fs.readdirSync(dir).filter((n) => n.endsWith(".json"))) {
    try {
      const other = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
      if (!other.result && Date.parse(other.until) > Date.now()) {
        throw new Error(`An update is already running (started ${other.requestedAt}; log: ${other.log}).`);
      }
    } catch (e) {
      if (e instanceof Error && e.message.startsWith("An update")) throw e;
    }
  }

  const id = crypto.randomBytes(6).toString("hex");
  const file = path.join(dir, `${id}.json`);
  const log = path.join(dir, `${id}.log`);
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (v && KEEP_ENV.includes(k.toUpperCase())) env[k] = v;
  const now = new Date();
  writeNote(file, {
    version: 1, id, thread, request, message, checkout: root, flags, env, log,
    requestedAt: now.toISOString(), until: new Date(now.getTime() + WAIT_MS).toISOString(), result: null,
  });
  fs.writeFileSync(log, `PacedMind update ${id}, handed off ${now.toISOString()} from ${root}\n`);

  if (windows) {
    // A task of Task Scheduler runs outside the app's process tree (and its job objects), as the signed-in user.
    const cmd = path.join(dir, `${id}.cmd`);
    fs.writeFileSync(cmd, `@echo off\r\nchcp 65001 >nul\r\n"${process.execPath}" "${self}" --run "${file}"\r\n`);
    execFileSync("schtasks", ["/Create", "/TN", taskName(id), "/SC", "ONCE", "/ST", "23:59", "/IT", "/F", "/TR", `"${cmd}"`], { stdio: "ignore", windowsHide: true });
    execFileSync("schtasks", ["/Run", "/TN", taskName(id)], { stdio: "ignore", windowsHide: true });
  } else {
    // A session of its own, so closing the app (and the agent's shell) doesn't take it along.
    const out = fs.openSync(log, "a");
    spawn(process.execPath, [self, "--run", file], { cwd: root, env: withEnv(process.env, {}), detached: true, stdio: ["ignore", out, out] }).unref();
  }

  console.log(`Handed off update ${id}: it builds and installs PacedMind outside this thread, then starts it again.`);
  console.log(`Log: ${log}`);
  if (thread) {
    console.log(`Once PacedMind is back, it writes to this thread (${thread}) with the result${message ? " and your text" : ""}.`);
    console.log("End this turn now: PacedMind closes while it installs, and this turn with it.");
  } else if (request) {
    console.log(`Once PacedMind is back, it tells the computer that asked (request ${request}) how it went.`);
  } else {
    console.log("No thread to come back to (no T3CODE_THREAD_ID, no --thread): the log says how it went.");
  }
}

/** The last lines of the log that say something, without terminal colours. */
function tail(log, n = 12) {
  try {
    const lines = fs.readFileSync(log, "utf8").replace(/\x1b\[[0-9;]*m/g, "").split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean);
    return { text: lines.join("\n"), last: lines.slice(-n) };
  } catch {
    return { text: "", last: [] };
  }
}

/** Whether the installed app runs. */
function appRuns() {
  try {
    if (mac) return !!execFileSync("pgrep", ["-f", `${installedApp}/Contents/MacOS/PacedMind`], { encoding: "utf8" }).trim();
    const dir = path.dirname(installedExe).replace(/'/g, "''");
    const out = execFileSync("powershell.exe", ["-NoProfile", "-Command",
      `@(Get-Process -Name Organizer -ErrorAction SilentlyContinue | Where-Object { $_.Path -like '${dir}\\*' }).Count`,
    ], { encoding: "utf8", windowsHide: true });
    return Number(out.trim()) > 0;
  } catch {
    return false; // pgrep exits with 1 when nothing matches.
  }
}

/** `--run <note>`: the handed-off part, outside PacedMind. Builds, notes the result, starts the app. */
function runUpdate(file) {
  const note = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!ID.test(note.id) || path.resolve(note.checkout) !== root) throw new Error(`${file} isn't an update of this checkout.`);
  // Task Scheduler starts its tasks below normal priority, which the app would inherit from here.
  try { os.setPriority(0, os.constants.priority.PRIORITY_NORMAL); } catch { /* stays as it is */ }
  const say = (line) => fs.appendFileSync(note.log, `\n[update] ${line}\n`);
  const out = fs.openSync(note.log, "a");
  say(`Building in ${root} (${new Date().toISOString()})`);
  const build = spawnSync(process.execPath, [path.join(root, "scripts", "build-desktop.mjs"), "--no-launch", ...note.flags], {
    cwd: root, env: withEnv(process.env, note.env ?? {}), stdio: ["ignore", out, out], windowsHide: true,
  });
  fs.closeSync(out);
  const exitCode = build.status ?? 1;
  let commit = null;
  try {
    commit = execFileSync("git", ["-C", root, "rev-parse", "--short", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch { /* not a git checkout */ }
  const { text, last } = tail(note.log);
  note.result = {
    exitCode, finishedAt: new Date().toISOString(), commit,
    executeBuilt: !text.includes("Execute wasn't built"), tail: exitCode === 0 ? [] : last,
  };
  writeNote(file, note);
  say(`Build finished with exit code ${exitCode}${build.error ? ` (${build.error.message})` : ""}`);

  // The app reads the note once it runs: the new one, or the one still installed when the build stopped early.
  if (!appRuns()) {
    say("Starting PacedMind");
    if (mac) spawnSync("open", [installedApp]);
    else if (fs.existsSync(installedExe)) spawn(installedExe, [], { detached: true, stdio: "ignore" }).unref();
  }
  if (windows) {
    spawnSync("schtasks", ["/Delete", "/TN", taskName(note.id), "/F"], { stdio: "ignore", windowsHide: true });
    fs.rmSync(path.join(path.dirname(file), `${note.id}.cmd`), { force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === self && process.argv[2] === "--run") {
  try {
    runUpdate(process.argv[3]);
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }
}
