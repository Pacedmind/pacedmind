import "server-only";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { dataDir, deviceConfig, updateDevice } from "@/server/device";
import type { ComputerUseView } from "@/lib/execute";
import { CUA_SHIM_SOURCE } from "./cua-shim";

/**
 * Computer use for every agent in Execute: Cua Driver (MIT, github.com/trycua/cua), an MCP server that sees the
 * screen and uses the apps on this computer (Windows UI Automation, macOS Accessibility), which Execute's engine
 * gives T3's Claude and Codex threads as `cua-driver` (engine.ts, applyComputerUse) while this computer's setting is
 * on. It runs in Cua's `standard` mode: no prompts for looking, clicking, typing or opening apps; the system's own
 * security prompts (UAC, Gatekeeper) and a signed-in browser profile stay refused. The setting is this computer's
 * own (device.ts), changed only in its window.
 *
 * The driver isn't shipped with PacedMind: turning the setting on downloads the release pinned here from Cua's GitHub
 * releases into this computer's data folder, checks its size and SHA-256, and unpacks it. The same release and hashes
 * as T3's own Cua Driver work (pingdotgg/t3code#16527); to move to another, copy each size and SHA-256 from the
 * release's assets.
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
      const res = await fetch(releaseUrl(a), { redirect: "follow", signal: AbortSignal.timeout(10 * 60_000) });
      if (!res.ok || !res.body) throw new Error(`Couldn't download Cua Driver (${res.status}).`);
      const hash = crypto.createHash("sha256");
      let bytes = 0;
      const counted = Readable.fromWeb(res.body as never).on("data", (chunk: Buffer) => {
        bytes += chunk.length;
        hash.update(chunk);
      });
      await pipeline(counted, fs.createWriteStream(download));
      if (bytes !== a.bytes || hash.digest("hex") !== a.sha256) throw new Error("The downloaded Cua Driver isn't the release PacedMind expects, so it wasn't used.");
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

type Agent = "claude" | "codex";
export type ComputerMcp = { command: string; args: string[]; env: Record<string, string> };

/**
 * How T3's agents start the driver, while the setting is on and the driver is here; null otherwise. They start it
 * through PacedMind's shim (cua-shim.ts), run by this server's own Node (in the desktop app, Electron's, as Node). On
 * macOS the driver owns its runtime (`--direct`), so the system asks once to let PacedMind use Accessibility and Screen
 * Recording, instead of needing Cua's own app.
 */
export function computerMcp(agent: Agent): ComputerMcp | null {
  if (!deviceConfig().computerUse) return null;
  const driver = driverPath();
  if (!driver) return null;
  const mcp = process.platform === "darwin" ? ["mcp", "--direct"] : ["mcp"];
  const env: Record<string, string> = { ...DRIVER_ENV, ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}) };
  return { command: process.execPath, args: [shimPath(), "--agent", agent, "--active", activeDir(), "--", driver, ...mcp], env };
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
  if (!electron || !fs.existsSync(electron) || !fs.existsSync(script)) return;
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electron, [script, activeDir(), String(process.pid)], { env, stdio: "ignore", windowsHide: true });
  child.on("error", () => {});
  h.__pacedmindOverlayHost = child;
}
process.once("exit", () => { if (h.__pacedmindOverlayHost?.exitCode === null) h.__pacedmindOverlayHost.kill(); });

/** The server's name in every agent's config, as upstream T3's own Cua Driver calls it. */
const SERVER = "cua-driver";
const CLAUDE_CONFIG = "cua-driver-mcp.json";

// What withComputerArgs adds, to find it again: Codex's -c overrides of the server, Claude's --mcp-config of our file.
const CODEX_ARGS = /\s*-c\s+"mcp_servers\.cua-driver\.[^"]*"/g;
const CLAUDE_ARGS = /\s*--mcp-config\s+"[^"]*cua-driver-mcp\.json"/g;

/** A path as T3's launch-argument parser and both agents take it: forward slashes, no quotes. */
const argPath = (p: string) => {
  const s = p.replace(/\\/g, "/");
  if (/["'`$\r\n]/.test(s)) throw new Error("PacedMind's data folder has a character that can't go into an agent's arguments.");
  return s;
};

/**
 * `launchArgs` of a T3 Claude or Codex instance with the driver added (`mcp`) or taken out (null). What the user wrote
 * there stays; only the part this function adds changes.
 */
export function withComputerArgs(driver: Agent, launchArgs: string, mcp: ComputerMcp | null): string {
  const kept = launchArgs.replace(driver === "codex" ? CODEX_ARGS : CLAUDE_ARGS, "").trim();
  if (!mcp) return kept;
  let ours: string;
  if (driver === "codex") {
    const env = Object.entries(mcp.env).map(([k, v]) => `${k}='${v}'`).join(",");
    ours = [
      `command='${argPath(mcp.command)}'`, `args=[${mcp.args.map((a) => `'${argPath(a)}'`).join(",")}]`, `env={${env}}`,
      "startup_timeout_sec=30", "tool_timeout_sec=120",
    ].map((kv) => `-c "mcp_servers.${SERVER}.${kv}"`).join(" ");
  } else {
    // Claude takes a config file; it sits next to the driver and changes with it.
    const file = path.join(driverRoot(), CLAUDE_CONFIG);
    const config = { mcpServers: { [SERVER]: { type: "stdio", command: mcp.command, args: mcp.args, env: mcp.env } } };
    const text = `${JSON.stringify(config, null, 2)}\n`;
    if (!fs.existsSync(file) || fs.readFileSync(file, "utf8") !== text) fs.writeFileSync(file, text);
    ours = `--mcp-config "${argPath(file)}"`;
  }
  return [kept, ours].filter(Boolean).join(" ");
}

/** What Settings → General shows of computer use here. */
export function computerUseView(): ComputerUseView {
  return {
    available: archive() !== null,
    on: !!deviceConfig().computerUse,
    installed: driverPath() !== null,
    installing: !!g.__pacedmindCuaInstall,
    version: CUA_DRIVER_VERSION,
    platform: process.platform === "darwin" ? "mac" : "windows",
    problem: g.__pacedmindCuaProblem ?? null,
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
  }
  updateDevice({ computerUse: on });
  const { applyComputerUse } = await import("./engine");
  try {
    await applyComputerUse();
  } catch (e) {
    g.__pacedmindCuaProblem = `Execute's agents didn't take the change yet: ${e instanceof Error ? e.message : String(e)}`;
  }
  return computerUseView();
}
