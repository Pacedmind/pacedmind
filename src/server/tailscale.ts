import "server-only";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { TailscaleDevice, TailscaleState, TailscaleView } from "@/lib/tailscale";
import { agentEnv } from "./shell";

/**
 * Tailscale on this computer, through its own command-line tool: its status (`tailscale status --json`), Connect
 * (`tailscale up` with no flags, which only turns it on and keeps every setting) and Disconnect (`tailscale down`).
 * Signing in, when Tailscale asks for it, happens in the browser, at the link `tailscale up` prints. PacedMind never
 * changes Tailscale's settings: the tailnet, its devices and their access stay Tailscale's.
 */

const WINDOWS = process.platform === "win32";

function candidates(): string[] {
  if (WINDOWS) {
    const roots = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], "C:\\Program Files"].filter(Boolean) as string[];
    return roots.map((root) => path.join(/* turbopackIgnore: true */ root, "Tailscale", "tailscale.exe"));
  }
  if (process.platform === "darwin") {
    // The Mac app's own binary is the command-line tool too; Homebrew's and the standalone package's are in the PATH folders.
    return ["/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/opt/homebrew/bin/tailscale", "/usr/local/bin/tailscale"];
  }
  return ["/usr/bin/tailscale", "/usr/local/bin/tailscale", "/usr/sbin/tailscale"];
}

/** The command-line tool, or null when Tailscale isn't installed here. */
function cli(): string | null {
  return candidates().find((file) => {
    try {
      return fs.statSync(/* turbopackIgnore: true */ file).isFile();
    } catch {
      return false;
    }
  }) ?? null;
}

/** Its windowed app, which signs in and lets you change Tailscale's settings. */
function app(): string | null {
  if (WINDOWS) {
    const tool = cli();
    const gui = tool && path.join(/* turbopackIgnore: true */ path.dirname(tool), "tailscale-ipn.exe");
    return gui && fs.existsSync(/* turbopackIgnore: true */ gui) ? gui : null;
  }
  return process.platform === "darwin" && fs.existsSync("/Applications/Tailscale.app") ? "/Applications/Tailscale.app" : null;
}

/**
 * The command-line tool's environment. The Mac app's binary acts as the command-line tool only in a terminal or with
 * TAILSCALE_BE_CLI set; started from PacedMind (opened from the Dock or Finder, so no terminal) it tries to start a
 * second copy of the app instead, which fails, and Tailscale looked off while it was connected.
 */
const cliEnv = (): NodeJS.ProcessEnv => ({ ...agentEnv(), TAILSCALE_BE_CLI: "1" });

function run(args: string[], timeout = 8_000): Promise<{ code: number; stdout: string; stderr: string }> {
  const file = cli();
  if (!file) return Promise.resolve({ code: -1, stdout: "", stderr: "Tailscale isn't installed on this computer." });
  return new Promise((resolve) => {
    execFile(/* turbopackIgnore: true */ file, args, { timeout, windowsHide: true, env: cliEnv(), encoding: "utf8", maxBuffer: 4 << 20 },
      (err, stdout, stderr) => resolve({
        code: err ? (typeof err.code === "number" ? err.code : -1) : 0, stdout: String(stdout), stderr: String(stderr || (err?.message ?? "")),
      }));
  });
}

interface RawDevice {
  HostName?: string;
  DNSName?: string;
  OS?: string;
  Online?: boolean;
  TailscaleIPs?: string[];
  LastSeen?: string;
}

interface RawStatus {
  BackendState?: string;
  Self?: RawDevice;
  Peer?: Record<string, RawDevice>;
  CurrentTailnet?: { Name?: string } | null;
}

const text = (value: unknown, max = 120) => (typeof value === "string" ? value.trim().slice(0, max) : "");

function deviceOf(raw: RawDevice): TailscaleDevice {
  const seen = text(raw.LastSeen, 40);
  return {
    name: text(raw.HostName, 80) || text(raw.DNSName, 80).split(".")[0] || "?",
    dnsName: text(raw.DNSName, 253).replace(/\.$/, "") || null,
    os: text(raw.OS, 20),
    online: raw.Online === true,
    address: (raw.TailscaleIPs ?? []).find((ip) => typeof ip === "string" && /^\d+\.\d+\.\d+\.\d+$/.test(ip)) ?? null,
    // Go's zero time ("0001-01-01T00:00:00Z") means never, or online now.
    lastSeen: raw.Online || !seen || seen.startsWith("0001-") ? null : seen,
  };
}

const STATES: Record<string, TailscaleState> = {
  Running: "running", Starting: "starting", Stopped: "stopped", NeedsLogin: "needs-login", NeedsMachineAuth: "needs-login", NoState: "starting",
};

const empty = (state: TailscaleState, problem: string | null = null): TailscaleView => ({ state, tailnet: null, self: null, peers: [], problem });

// Asked again at most every few seconds: the header asks now and then, and a panel and Settings may ask at once.
const g = globalThis as typeof globalThis & { __pacedmindTailscale?: { at: number; view: Promise<TailscaleView> } };
const FRESH_MS = 3_000;

async function readStatus(): Promise<TailscaleView> {
  if (!cli()) return empty("missing");
  const { code, stdout, stderr } = await run(["status", "--json"]);
  let raw: RawStatus | null = null;
  try {
    raw = stdout.trim() ? (JSON.parse(stdout) as RawStatus) : null;
  } catch {
    raw = null;
  }
  // Without its service the tool says it can't reach tailscaled, and prints no status.
  if (!raw?.BackendState) return empty("off", code === 0 ? null : stderr.trim().split(/\r?\n/)[0]?.slice(0, 200) || null);
  const state = STATES[raw.BackendState] ?? "stopped";
  const signedIn = state === "running" || state === "stopped" || state === "starting";
  const peers = Object.values(raw.Peer ?? {}).map(deviceOf)
    .sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
  return {
    state,
    tailnet: signedIn ? text(raw.CurrentTailnet?.Name, 120) || null : null,
    self: signedIn && raw.Self ? deviceOf(raw.Self) : null,
    peers: signedIn ? peers : [],
    problem: null,
  };
}

/** Tailscale here now (a few seconds old at most). */
export function tailscaleStatus(): Promise<TailscaleView> {
  const now = Date.now();
  const cached = g.__pacedmindTailscale;
  if (cached && now - cached.at < FRESH_MS) return cached.view;
  const view = readStatus().catch((e) => empty("off", e instanceof Error ? e.message : String(e)));
  g.__pacedmindTailscale = { at: now, view };
  return view;
}

const forget = () => {
  g.__pacedmindTailscale = undefined;
};

// A sign-in `tailscale up` waits for, so it isn't asked twice; it gives up after a while.
const LOGIN_WAIT_MS = 10 * 60_000;
let waitingForLogin: { url: string; until: number } | null = null;

/**
 * Connects: `tailscale up` turns Tailscale on as it was set up. When it needs you to sign in (or the tailnet's admin
 * to approve this device) it prints a link, which comes back for the window to open in the browser; the command
 * keeps waiting for the sign-in in the background.
 */
export async function tailscaleUp(): Promise<{ ok: true; signIn: string | null } | { ok: false; error: string }> {
  const file = cli();
  if (!file) return { ok: false, error: "Tailscale isn't installed on this computer." };
  if (waitingForLogin && waitingForLogin.until > Date.now()) return { ok: true, signIn: waitingForLogin.url };
  forget();
  return new Promise((resolve) => {
    let output = "";
    let settled = false;
    const settle = (result: { ok: true; signIn: string | null } | { ok: false; error: string }) => {
      if (settled) return;
      settled = true;
      forget();
      resolve(result);
    };
    let child;
    try {
      child = spawn(/* turbopackIgnore: true */ file, ["up"], { windowsHide: true, env: cliEnv(), stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      settle({ ok: false, error: e instanceof Error ? e.message : String(e) });
      return;
    }
    const killer = setTimeout(() => child.kill(), LOGIN_WAIT_MS);
    // Already signed in, it's done in a moment; a sign-in link shows up within seconds.
    const quiet = setTimeout(() => settle({ ok: true, signIn: null }), 20_000);
    const read = (chunk: string) => {
      if (output.length < 1 << 16) output += chunk;
      const url = /https:\/\/login\.tailscale\.com\/\S+/.exec(output)?.[0] ?? /https:\/\/\S+\/a\/[\w-]+/.exec(output)?.[0];
      if (url && !settled) {
        waitingForLogin = { url, until: Date.now() + LOGIN_WAIT_MS };
        clearTimeout(quiet);
        settle({ ok: true, signIn: url });
      }
    };
    child.stdout.setEncoding("utf8").on("data", read);
    child.stderr.setEncoding("utf8").on("data", read);
    child.on("error", (e) => {
      clearTimeout(killer);
      clearTimeout(quiet);
      settle({ ok: false, error: e.message });
    });
    child.on("close", (code) => {
      clearTimeout(killer);
      clearTimeout(quiet);
      waitingForLogin = null;
      forget();
      const said = output.trim().split(/\r?\n/).filter(Boolean).slice(-2).join(" ").slice(0, 300);
      settle(code === 0 ? { ok: true, signIn: null } : { ok: false, error: said || `tailscale up stopped (${code}).` });
    });
  });
}

/** Disconnects (`tailscale down`): Tailscale stays signed in, and Connect brings it back. */
export async function tailscaleDown(): Promise<{ ok: true } | { ok: false; error: string }> {
  forget();
  const { code, stderr } = await run(["down"], 15_000);
  forget();
  return code === 0 ? { ok: true } : { ok: false, error: stderr.trim().split(/\r?\n/)[0]?.slice(0, 300) || "Tailscale couldn't disconnect." };
}

/** Opens Tailscale's own app (which starts its service and signs in); false when there's none. */
export function openTailscaleApp(): boolean {
  const gui = app();
  if (!gui) return false;
  try {
    const [file, args] = process.platform === "darwin" ? ["open", [gui]] : [gui, []];
    const child = spawn(/* turbopackIgnore: true */ file, args as string[], { detached: true, stdio: "ignore", env: agentEnv() });
    child.on("error", () => {});
    child.unref();
    forget();
    return true;
  } catch {
    return false;
  }
}

/** When PacedMind starts and the computer's setting says so: connects Tailscale if it's installed and disconnected. */
export async function connectAtStart(): Promise<void> {
  const view = await tailscaleStatus();
  if (view.state !== "stopped") return;
  const result = await tailscaleUp();
  if (!result.ok) console.error("[organizer] Tailscale didn't connect:", result.error);
}
