import "server-only";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { dataDir, deviceConfig, updateDevice } from "@/server/device";
import type { BrowserAsk, ComputerUseView } from "@/lib/execute";
import { COMPUTER_RULES } from "./computer-rules";
import { CUA_SHIM_SOURCE } from "./cua-shim";
import { CURSOR_THEMES } from "./cursor-themes";

/**
 * Computer use for every agent in Execute: Cua Driver (MIT, github.com/trycua/cua), an MCP server that sees the
 * screen and uses the apps on this computer (Windows UI Automation, macOS Accessibility), which Execute's engine
 * gives T3's Claude and Codex threads as `cua-driver` (agent-args.ts) while this computer's setting is on, as it is
 * unless switched off. It runs in Cua's `standard` mode: no prompts for looking, clicking, typing or opening apps; the
 * system's own security prompts (UAC, Gatekeeper) stay refused, and your own browser waits for your yes (below). The
 * setting is this computer's own (device.ts), changed only in its window.
 *
 * The driver isn't shipped with PacedMind: where Execute runs, the server downloads the release pinned here from Cua's
 * GitHub releases into this computer's data folder the first time (`prepareComputerUse`, unless the setting is off),
 * checks its size and SHA-256, and unpacks it. The same release and hashes as T3's own Cua Driver work
 * (pingdotgg/t3code#16527); to move to another, copy each size and SHA-256 from the release's assets.
 *
 * With it comes the release's skill pack (SKILLS), which Execute's Claude threads load as a plugin of their own
 * (`claudeComputerExtras`); Codex threads read the same guidance through the driver's get_guide. PacedMind's own rules
 * (computer-rules.ts) reach every agent in the driver's instructions.
 */

export const CUA_DRIVER_VERSION = "0.38.0";

interface Archive {
  name: string;
  bytes: number;
  sha256: string;
  /** What the archive must hold, the driver first. */
  files: string[];
}

const WINDOWS_FILES = ["cua-driver.exe", "cua-driver-uia.exe", "cua-cursor-theme.exe"];

const ARCHIVES: Record<string, Archive> = {
  "win32-x64": {
    name: `cua-driver-rs-${CUA_DRIVER_VERSION}-windows-x86_64-binary.zip`,
    bytes: 35_890_999,
    sha256: "5edaa74d0afa1b55a9668dbc4f32736507bd2bd4d75b18ca1dc8881bb12402b5",
    files: WINDOWS_FILES,
  },
  "win32-arm64": {
    name: `cua-driver-rs-${CUA_DRIVER_VERSION}-windows-arm64-binary.zip`,
    bytes: 33_682_556,
    sha256: "d25c8ebfffb34e4c095ea170baf47b87c35dc0d1116f42e46b39df2bcbff8700",
    files: WINDOWS_FILES,
  },
  // One universal build for Apple silicon and Intel.
  darwin: {
    name: `cua-driver-rs-${CUA_DRIVER_VERSION}-darwin-universal-binary.tar.gz`,
    bytes: 53_208_248,
    sha256: "2bb8dc4a7e69185ffd04c4a9c0eab590bd2c54b72c2c1be13ab675be4f487732",
    files: ["cua-driver", "cua-cursor-theme"],
  },
};

/** Cua's skill pack of the same release: SKILL.md and its guides, in one folder. */
const SKILLS: Archive = {
  name: `cua-driver-rs-v${CUA_DRIVER_VERSION}-skills.tar.gz`,
  bytes: 94_636,
  sha256: "0fe3d607e7212d6c58072a2419163342061dcf5cb89ba1243dea593d7e33be0f",
  files: ["SKILL.md", "WORKFLOW.md", "BROWSER.md", "RUNTIME.md"],
};

/** The archive for this computer, or null where PacedMind's desktop app has none (it runs on Windows and macOS). */
function archive(): Archive | null {
  if (process.platform === "darwin") return ARCHIVES.darwin;
  if (process.platform === "win32") return ARCHIVES[`win32-${process.arch}`] ?? null;
  return null;
}

const releaseUrl = (a: Archive) => `https://github.com/trycua/cua/releases/download/cua-driver-rs-v${CUA_DRIVER_VERSION}/${a.name}`;

const driverRoot = () => path.join(dataDir(), "cua-driver");
const driverDir = () => path.join(driverRoot(), CUA_DRIVER_VERSION);

/** The driver, once it's unpacked here whole; null before. */
export function driverPath(): string | null {
  const a = archive();
  if (!a) return null;
  const dir = driverDir();
  return a.files.every((f) => fs.existsSync(path.join(dir, f))) ? path.join(dir, a.files[0]) : null;
}

const g = globalThis as typeof globalThis & { __pacedmindCuaInstall?: Promise<string> | null; __pacedmindCuaProblem?: string | null };

/** Downloads, checks and unpacks the pinned driver once; calls while one runs share it. */
function install(): Promise<string> {
  const ready = driverPath();
  if (ready) return Promise.resolve(ready);
  g.__pacedmindCuaInstall ??= (async () => {
    const a = archive();
    if (!a) throw new Error("Computer use isn't available on this system.");
    fs.mkdirSync(driverRoot(), { recursive: true });
    const stamp = `${process.pid}-${Date.now()}`;
    const download = path.join(driverRoot(), `${a.name}.${stamp}.part`);
    const unpacked = path.join(driverRoot(), `${CUA_DRIVER_VERSION}.${stamp}.part`);
    try {
      await fetchChecked(a, download, "Cua Driver");
      fs.mkdirSync(unpacked, { recursive: true });
      await untar(download, unpacked);
      const missing = a.files.filter((f) => !fs.existsSync(path.join(unpacked, f)));
      if (missing.length) throw new Error(`The Cua Driver archive lacks ${missing.join(", ")}.`);
      fs.rmSync(driverDir(), { recursive: true, force: true });
      fs.renameSync(unpacked, driverDir());
      // Older versions go once this one is in place.
      for (const entry of fs.readdirSync(driverRoot())) {
        if (entry !== CUA_DRIVER_VERSION && /^\d+\.\d+\.\d+$/.test(entry)) fs.rmSync(path.join(driverRoot(), entry), { recursive: true, force: true });
      }
      return path.join(driverDir(), a.files[0]);
    } finally {
      fs.rmSync(download, { force: true });
      fs.rmSync(unpacked, { recursive: true, force: true });
      g.__pacedmindCuaInstall = null;
    }
  })();
  return g.__pacedmindCuaInstall;
}

/** Downloads a release asset to `to`, keeping it only when its size and SHA-256 are the pinned ones. */
async function fetchChecked(a: Archive, to: string, what: string) {
  const res = await fetch(releaseUrl(a), { redirect: "follow", signal: AbortSignal.timeout(10 * 60_000) });
  if (!res.ok || !res.body) throw new Error(`Couldn't download ${what} (${res.status}).`);
  const hash = crypto.createHash("sha256");
  let bytes = 0;
  const counted = Readable.fromWeb(res.body as never).on("data", (chunk: Buffer) => {
    bytes += chunk.length;
    hash.update(chunk);
  });
  await pipeline(counted, fs.createWriteStream(to));
  if (bytes !== a.bytes || hash.digest("hex") !== a.sha256) throw new Error(`The downloaded ${what} isn't the release PacedMind expects, so it wasn't used.`);
}

const skillsDir = () => path.join(driverRoot(), `skills-${CUA_DRIVER_VERSION}`);
const skillsReady = () => SKILLS.files.every((f) => fs.existsSync(path.join(skillsDir(), f)));

/** Downloads, checks and unpacks the release's skill pack once (it's small, and optional: a failure only logs). */
async function installSkills(): Promise<void> {
  if (skillsReady()) return;
  fs.mkdirSync(driverRoot(), { recursive: true });
  const stamp = `${process.pid}-${Date.now()}`;
  const download = path.join(driverRoot(), `${SKILLS.name}.${stamp}.part`);
  const unpacked = path.join(driverRoot(), `skills.${stamp}.part`);
  try {
    await fetchChecked(SKILLS, download, "Cua's skill pack");
    fs.mkdirSync(unpacked, { recursive: true });
    await untar(download, unpacked);
    // One folder named after the release holds the files.
    const inner = path.join(unpacked, `cua-driver-rs-v${CUA_DRIVER_VERSION}-skills`);
    if (!SKILLS.files.every((f) => fs.existsSync(path.join(inner, f)))) throw new Error("Cua's skill pack lacks its SKILL.md and guides.");
    fs.rmSync(skillsDir(), { recursive: true, force: true });
    fs.renameSync(inner, skillsDir());
    for (const entry of fs.readdirSync(driverRoot())) {
      if (entry !== path.basename(skillsDir()) && /^skills-\d+\.\d+\.\d+$/.test(entry)) fs.rmSync(path.join(driverRoot(), entry), { recursive: true, force: true });
    }
  } catch (e) {
    console.error("[organizer] Cua's skill pack:", e instanceof Error ? e.message : e);
  } finally {
    fs.rmSync(download, { force: true });
    fs.rmSync(unpacked, { recursive: true, force: true });
  }
}

/**
 * The skill pack as a Claude Code plugin for Execute's threads (`--plugin-dir`), rewritten when the release changes.
 * Its SKILL.md says to drive apps through the cua-driver CLI by default; here the description points to the MCP tools,
 * which keep PacedMind's shim in between (the CLI would go around it). Null before the pack is here.
 */
function claudePlugin(): string | null {
  if (!skillsReady()) return null;
  const dir = path.join(dataDir(), "execute", "claude-plugin");
  const source = `${CUA_DRIVER_VERSION} ${SKILLS.sha256}`;
  const stamp = path.join(dir, ".source");
  try {
    if (fs.readFileSync(stamp, "utf8") === source) return dir;
  } catch { /* not made yet */ }
  const skill = path.join(dir, "skills", "cua-driver");
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(skill, { recursive: true });
  fs.mkdirSync(path.join(dir, ".claude-plugin"));
  fs.writeFileSync(path.join(dir, ".claude-plugin", "plugin.json"), `${JSON.stringify({
    name: "pacedmind-computer", version: CUA_DRIVER_VERSION,
    description: "Computer use in PacedMind's Execute: Cua Driver's own skill for its MCP tools (MIT, github.com/trycua/cua).",
  }, null, 2)}\n`);
  for (const file of fs.readdirSync(skillsDir())) {
    if (!/^[A-Z]+\.md$/.test(file)) continue;
    let text = fs.readFileSync(path.join(skillsDir(), file), "utf8");
    if (file === "SKILL.md") text = text.replace("via the cua-driver CLI (default) or MCP server", "through the cua-driver MCP server's tools (never its command line, which would go around PacedMind)");
    fs.writeFileSync(path.join(skill, file), text);
  }
  fs.writeFileSync(stamp, source);
  return dir;
}

/**
 * What Execute's Claude threads get besides the driver while computer use is on: Cua's skill (a plugin folder, once the
 * pack is here) and Claude in Chrome (`--chrome`), which works on websites in tabs of its own in your browser, unless
 * you refused agents your browser. Null while computer use is off.
 */
export function claudeComputerExtras(): { pluginDir: string | null; chrome: boolean } | null {
  if (!computerUseOn()) return null;
  return { pluginDir: claudePlugin(), chrome: deviceConfig().browserUse !== false };
}

/** PacedMind's rules for agents (computer-rules.ts), in a file next to the shim, which adds them to the driver's. */
function rulesPath(): string {
  const file = path.join(driverRoot(), "pacedmind-rules.md");
  if (!fs.existsSync(file) || fs.readFileSync(file, "utf8") !== COMPUTER_RULES) fs.writeFileSync(file, COMPUTER_RULES);
  return file;
}

/** Unpacks with the system's own tar (bsdtar, which reads zip too, on Windows 10 and later and on macOS). */
function untar(file: string, into: string) {
  const tar = process.platform === "win32" ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "/usr/bin/tar";
  return new Promise<void>((resolve, reject) => {
    execFile(tar, ["-xf", file, "-C", into], { windowsHide: true, timeout: 120_000 }, (err, _out, stderr) => {
      if (err) reject(new Error(`Couldn't unpack Cua Driver: ${stderr.trim() || err.message}`));
      else resolve();
    });
  });
}

/**
 * The driver's environment: Cua's promptless `standard` mode, no usage data sent to Cua, and no update checks (PacedMind
 * pins the release).
 */
const DRIVER_ENV = { CUA_DRIVER_PERMISSION_MODE: "standard", CUA_DRIVER_RS_TELEMETRY_ENABLED: "0", CUA_DRIVER_RS_UPDATE_CHECK: "0" };

/** Where the shims say an agent is using the computer (cua-shim.ts), for the screen glow. */
export const activeDir = () => path.join(driverRoot(), "active");

/** PacedMind's shim between the agent and the driver (cua-shim.ts), written next to the driver when it changes. */
function shimPath(): string {
  const file = path.join(driverRoot(), "pacedmind-cua-shim.cjs");
  if (!fs.existsSync(file) || fs.readFileSync(file, "utf8") !== CUA_SHIM_SOURCE) fs.writeFileSync(file, CUA_SHIM_SOURCE);
  return file;
}

/**
 * PacedMind's agent cursors (cursor-themes.ts, `npm run cursor-themes`), written next to the driver when they change,
 * into the folder the driver is told to read its cursor themes from (`CUA_DRIVER_CURSOR_THEME_DIR`) instead of Cua's own
 * in the user's local app data. The shim picks the agent's for each of its sessions.
 */
function cursorThemes(): string {
  const dir = path.join(driverRoot(), "cursor-themes");
  fs.mkdirSync(dir, { recursive: true });
  for (const theme of Object.values(CURSOR_THEMES)) {
    const file = path.join(dir, `${theme.id}.cua-theme`);
    const bytes = Buffer.from(theme.data, "base64");
    if (fs.existsSync(file) && fs.readFileSync(file).equals(bytes)) continue;
    const partial = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(partial, bytes);
    fs.renameSync(partial, file);
  }
  return dir;
}

/** This computer's setting: on unless switched off here. */
const computerUseOn = () => deviceConfig().computerUse !== false;

/*
 * Computer use in your own browser (device.ts `browserUse`): Chrome, Edge or Brave with the accounts signed in to it,
 * which Cua Driver attaches to through the browser's remote debugging. Cua's standard mode allows that only with a
 * launch grant (`--grant existing-profile`), which the driver gets unless you switched it off here. Whether an agent
 * goes ahead is asked in the shim (cua-shim.ts), through files in `consent/`: `browser.json` holds your answer
 * ({"allowed": true | false}; none before you gave one), which only this server writes, and a shim whose agent wants to
 * attach while there's none writes `ask-<its pid>.json` ({agent, app, title, at}) and waits. The window shows the ask
 * (pendingBrowserAsk, in the app's frame and /api/state) until you answer, it's ASK_MS old or its shim is gone; "Not
 * now" removes the asks, which their shims take as a no. It keeps to what you said, but it isn't a wall: an agent with
 * a shell on this computer could reach the browser other ways.
 */
const consentDir = () => path.join(driverRoot(), "consent");
const ASK_MS = 5 * 60_000;
const ASK_FILE = /^ask-(\d+)\.json$/;

function browserSetting(): ComputerUseView["browser"] {
  const v = deviceConfig().browserUse;
  return v === true ? "allowed" : v === false ? "refused" : "ask";
}

/** Writes your answer where the shims read it, when it changed; gives the folder. */
function writeBrowserConsent(): string {
  const dir = consentDir();
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "browser.json");
  const v = deviceConfig().browserUse;
  if (v === undefined) {
    fs.rmSync(file, { force: true });
    return dir;
  }
  const text = JSON.stringify({ allowed: v });
  if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === text) return dir;
  const partial = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(partial, text);
  fs.renameSync(partial, file);
  return dir;
}

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

const asks = () => {
  try {
    return fs.readdirSync(consentDir()).filter((name) => ASK_FILE.test(name));
  } catch {
    return [];
  }
};

/** The newest agent waiting for you to let it into your browser, while you haven't answered; null otherwise. */
export function pendingBrowserAsk(): BrowserAsk | null {
  if (!archive() || browserSetting() !== "ask") return null;
  const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 200) : null);
  let latest: BrowserAsk | null = null;
  for (const name of asks()) {
    const pid = Number(ASK_FILE.exec(name)![1]);
    const file = path.join(consentDir(), name);
    if (!alive(pid)) {
      fs.rmSync(file, { force: true });
      continue;
    }
    let ask: Record<string, unknown> | null = null;
    try {
      ask = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch { /* being written */ }
    const at = typeof ask?.at === "number" ? ask.at : 0;
    if (!ask || Date.now() - at > ASK_MS || (latest && latest.at >= at)) continue;
    latest = { id: `browser-${pid}-${at}`, agent: ask.agent === "claude" || ask.agent === "codex" ? ask.agent : null, app: text(ask.app), title: text(ask.title), at };
  }
  return latest;
}

/**
 * Your answer: "always" lets every agent here work in your browser from now on, "never" (Settings) refuses without
 * asking, "not-now" refuses the agents waiting now and asks again later. The driver's grant follows (new threads).
 */
export async function setBrowserUse(answer: "always" | "not-now" | "never"): Promise<ComputerUseView> {
  const granted = deviceConfig().browserUse !== false;
  if (answer !== "not-now") updateDevice({ browserUse: answer === "always" });
  writeBrowserConsent();
  // Written after the answer, which the shims read first.
  for (const name of asks()) fs.rmSync(path.join(consentDir(), name), { force: true });
  if (granted !== (deviceConfig().browserUse !== false)) await tellEngine();
  return computerUseView();
}

type Agent = "claude" | "codex";
export type ComputerMcp = { command: string; args: string[]; env: Record<string, string> };

/**
 * How T3's agents start the driver, while the setting is on and the driver is here; null otherwise. They start it
 * through PacedMind's shim (cua-shim.ts), run by this server's own Node (in the desktop app, Electron's, as Node). On
 * macOS the driver owns its runtime (`--direct`), so the system asks once to let PacedMind use Accessibility and Screen
 * Recording, instead of needing Cua's own app.
 */
export function computerMcp(agent: Agent): ComputerMcp | null {
  if (!computerUseOn()) return null;
  const driver = driverPath();
  if (!driver) return null;
  // The agent's cursor from its first move (a theme that isn't there leaves Cua's); your browser unless you refused it.
  const mcp = [
    ...(process.platform === "darwin" ? ["mcp", "--direct"] : ["mcp"]), "--cursor-theme", CURSOR_THEMES[agent].id,
    ...(deviceConfig().browserUse !== false ? ["--grant", "existing-profile"] : []),
  ];
  const env: Record<string, string> = {
    ...DRIVER_ENV, CUA_DRIVER_CURSOR_THEME_DIR: cursorThemes(), ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
  };
  const shim = [
    shimPath(), "--agent", agent, "--active", activeDir(), "--theme", CURSOR_THEMES[agent].id, "--consent", writeBrowserConsent(),
    "--instructions", rulesPath(),
  ];
  return { command: process.execPath, args: [...shim, "--", driver, ...mcp], env };
}

const h = globalThis as typeof globalThis & { __pacedmindOverlayHost?: ChildProcess | null };

/**
 * The screen glow while an agent uses the computer. The desktop app draws it itself (desktop/computer-overlay.mjs);
 * `npm run dev` has no desktop app, so there a small Electron process of its own draws it (scripts/computer-overlay.mjs),
 * from this checkout's Electron or `ORGANIZER_ELECTRON`, while computer use is on.
 */
export function syncOverlayHost(on: boolean) {
  if (process.versions.electron) return;
  const running = h.__pacedmindOverlayHost;
  if (!on) {
    if (running && running.exitCode === null) running.kill();
    h.__pacedmindOverlayHost = null;
    return;
  }
  if (running && running.exitCode === null) return;
  const root = /*turbopackIgnore: true*/ process.cwd();
  const script = path.join(root, "scripts", "computer-overlay.mjs");
  let electron = process.env.ORGANIZER_ELECTRON?.trim() || "";
  if (!electron) {
    try {
      electron = path.join(root, "node_modules", "electron", "dist", fs.readFileSync(path.join(root, "node_modules", "electron", "path.txt"), "utf8").trim());
    } catch { /* no Electron here */ }
  }
  if (!electron || !fs.existsSync(/*turbopackIgnore: true*/ electron) || !fs.existsSync(/*turbopackIgnore: true*/ script)) return;
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  // Run-time paths: without the comment, Turbopack copies the whole project into the build (file tracing).
  const child = spawn(/*turbopackIgnore: true*/ electron, [script, activeDir(), String(process.pid)], { env, stdio: "ignore", windowsHide: true });
  child.on("error", () => {});
  h.__pacedmindOverlayHost = child;
}
process.once("exit", () => { if (h.__pacedmindOverlayHost?.exitCode === null) h.__pacedmindOverlayHost.kill(); });

/** What Settings → General shows of computer use here. */
export function computerUseView(): ComputerUseView {
  return {
    available: archive() !== null,
    on: computerUseOn(),
    installed: driverPath() !== null,
    installing: !!g.__pacedmindCuaInstall,
    version: CUA_DRIVER_VERSION,
    platform: process.platform === "darwin" ? "mac" : "windows",
    problem: g.__pacedmindCuaProblem ?? null,
    browser: browserSetting(),
  };
}

/**
 * Turns computer use on (downloading the driver the first time) or off, and tells Execute's engine, which adds the
 * driver to its agents or takes it out. Threads running now keep what they started with; new ones follow.
 */
export async function setComputerUse(on: boolean): Promise<ComputerUseView> {
  g.__pacedmindCuaProblem = null;
  if (on) {
    try {
      await install();
    } catch (e) {
      g.__pacedmindCuaProblem = e instanceof Error ? e.message : String(e);
      return computerUseView();
    }
    await installSkills();
  }
  updateDevice({ computerUse: on });
  await tellEngine();
  return computerUseView();
}

/**
 * Sets computer use up by itself where Execute runs: downloads the driver the first time unless the setting is off,
 * then gives it to the engine's agents. Called when the server starts and when the engine does; a failure waits in
 * Settings (and the next start tries again).
 */
export async function prepareComputerUse(): Promise<void> {
  if (!computerUseOn() || !archive() || (driverPath() && skillsReady())) return;
  g.__pacedmindCuaProblem = null;
  try {
    await install();
  } catch (e) {
    g.__pacedmindCuaProblem = e instanceof Error ? e.message : String(e);
    return;
  }
  await installSkills();
  await tellEngine();
}

async function tellEngine() {
  const { applyAgentArgs } = await import("./engine");
  try {
    await applyAgentArgs();
  } catch (e) {
    g.__pacedmindCuaProblem = `Execute's agents didn't take the change yet: ${e instanceof Error ? e.message : String(e)}`;
  }
}
