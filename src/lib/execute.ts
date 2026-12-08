import type { AreaIcon } from "./area-icons";
import type { Status } from "./types";

/** Where Execute's engine (T3's server on this computer) stands. */
export type ExecEngine =
  | { state: "missing" }
  | { state: "starting" }
  | { state: "ready"; version: string }
  | { state: "failed"; detail: string; log: string[] };

/**
 * An area as Execute's thread list shows it (/api/execute/plan): its threads are those of a T3 project linked to it
 * (ExecLink), else those whose folder is one of `folders` (its workspace, its projects' folders, and the folder
 * PacedMind used to keep for its threads) or inside one. A new thread starts in its folder on its computer
 * (`deviceId`, ExecPlan.computers), which you choose: PacedMind never picks one by itself.
 */
export interface ExecArea {
  id: string;
  name: string;
  color: string;
  icon: AreaIcon | null;
  /** The hash of its picture (/api/areas/[id]/picture), or null. */
  picture: string | null;
  /** Its workspace (folder) on this computer, or null. */
  workspace: string | null;
  /** Its computer (Area.deviceId): where its threads start by default; null when none is chosen, or without an account. */
  deviceId: string | null;
  folders: string[];
  /** Its projects, with their folder on this computer (null when they have none here: they work in the area's). */
  projects: { id: string; name: string; folder: string | null }[];
}

/**
 * One of the account's computers as Execute's new-thread menu knows it (ExecPlan): its engine, when it said, and which
 * of its T3 projects are its folders for areas and their projects (`homes`, ExecuteThreadAreas). Ids only, no paths:
 * the menu reads a folder's path from that computer's engine once it's paired here.
 */
export interface ExecComputer {
  deviceId: string;
  /** Its earlier entries too (each sign-in on a computer is an entry of its own), so an area naming one still finds it. */
  deviceIds: string[];
  name: string;
  /** This computer. */
  here: boolean;
  online: boolean;
  /** Its engine (T3's environment id), as it said; null when it hasn't (this computer: the page's own). */
  environmentId: string | null;
  homes: { projectId: string; areaId: string; planProjectId: string | null }[];
}

/**
 * A T3 project (a folder on one of the machines Execute reaches) that belongs to an area, and maybe to one of its
 * projects: picked when a thread started there, so its threads stay under the area wherever the folder is.
 */
export interface ExecLink {
  environmentId: string;
  projectId: string;
  areaId: string;
  planProjectId: string | null;
}

/**
 * Execute on your other computers, as Settings → General shows it (src/server/execute/share.ts): whether they may
 * use this computer's engine, the port they reach it on, and the computers paired with this one.
 */
export interface ExecuteShareView {
  on: boolean;
  /** The port kept for it, once the switch was first turned on. */
  port: number | null;
  /** This computer's private addresses: the LAN's, then a tailnet's (Tailscale). */
  addresses: { address: string; kind: "lan" | "tailnet" }[];
  engine: ExecEngine["state"];
  /** Whether the port is open now. */
  listening: boolean;
  problem: string | null;
  paired: { sessionId: string; label: string; connected: boolean; lastConnectedAt: string | null; issuedAt: string; expiresAt: string }[];
  /** Pairing codes handed out and not used yet. */
  codes: { id: string; expiresAt: string }[];
  /**
   * Your computers' network (execute/pairing.ts), with an account: whether this computer takes part (its switch),
   * whether it's in it yet (one pairing through the account brings it in), and the others in it, by name.
   */
  network: { on: boolean; member: boolean; others: string[] } | null;
}

/**
 * Computer use for Execute's agents, as Settings → General shows it (src/server/execute/computer.ts): Cua Driver,
 * which every Claude and Codex thread there gets to see the screen and use this computer's apps.
 */
export interface ComputerUseView {
  /** Whether there's a driver for this system (Windows on x64 or Arm, macOS). */
  available: boolean;
  on: boolean;
  /** Whether the driver is downloaded and unpacked here. */
  installed: boolean;
  installing: boolean;
  version: string;
  /** On a Mac the system asks once to let PacedMind use Accessibility and Screen Recording. */
  platform: "windows" | "mac";
  problem: string | null;
  /** Whether it may work in your own browser here: allowed, refused, or not asked yet (an agent asks the first time). */
  browser: "allowed" | "refused" | "ask";
}

/** An agent in Execute waiting for you to let computer use work in your own browser (computer.ts). */
export interface BrowserAsk {
  id: string;
  agent: "claude" | "codex" | null;
  /** The browser window it wants, as Cua Driver named it: the app and its title (the page). */
  app: string | null;
  title: string | null;
  at: number;
}

/** A pairing code for another computer, with the link to paste there for each of this computer's addresses. */
export interface ExecutePairing {
  /** The code's id in T3 (ExecuteShareView.codes), gone once it's used. */
  id: string;
  /** T3's own code, which goes with an address. */
  code: string;
  /** The one code the other computer types (pair-code.ts), or null when this computer has no private address. */
  pairCode: string | null;
  expiresAt: string;
  links: { address: string; kind: "lan" | "tailnet"; url: string }[];
}

/** A task for Execute (/api/execute/tasks/[id]): attached in a mention, or started from its Execute button. */
export interface ExecTaskBrief {
  key: string;
  title: string;
  /** The task as a mention attaches it. */
  text: string;
  start: {
    /** Its area (its own, else its project's), or null for an Inbox task. */
    areaId: string | null;
    planProjectId: string | null;
    /** Its own folder on this computer, or null (its project's, then its area's). */
    folder: string | null;
    /** The new thread's first message, which you can still change before sending it. */
    prompt: string;
  };
}

/** A task the composer's # and @ offer (/api/execute/tasks). */
export interface ExecTask {
  id: number;
  key: string;
  title: string;
  /** Its project, else its area, else the Inbox. */
  place: string;
  status: Status;
  /** Its area (its own, else its project's), whose mark the menu shows; null in the Inbox. */
  areaId: string | null;
}

/**
 * Where a computer of the account shares its Execute, as that computer said (devices.execute_share): its private
 * addresses and the port, nothing else. The database takes only private IPv4 addresses and a port, from that computer.
 */
export interface ExecuteShareReport {
  port: number;
  addresses: string[];
}

/** RFC 1918 or a tailnet's 100.64.0.0/10, as the database checks it (private.execute_share_ok). */
function privateV4(a: string): boolean {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(a)) return false;
  const [x, y, ...rest] = a.split(".").map(Number);
  if ([x, y, ...rest].some((o) => o > 255)) return false;
  return x === 10 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168) || (x === 100 && y >= 64 && y <= 127);
}

/** A share as the account holds it, checked again; null for anything else. */
export function executeShareOf(v: unknown): ExecuteShareReport | null {
  if (!v || typeof v !== "object") return null;
  const { port, addresses } = v as { port?: unknown; addresses?: unknown };
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1024 || port > 65535) return null;
  if (!Array.isArray(addresses) || !addresses.length || addresses.length > 8) return null;
  const ok = addresses.filter((a): a is string => typeof a === "string" && privateV4(a));
  return ok.length === addresses.length ? { port, addresses: ok } : null;
}

export type ExecutePairStatus = "pending" | "sent" | "refused" | "expired" | "withdrawn";

/**
 * One computer asking another for its Execute (execute_pair_requests): answered once by the computer asked, with T3's
 * pairing sealed to the key the asking computer made for it (src/server/execute/pairing.ts).
 */
export interface ExecutePairRequest {
  id: string;
  deviceId: string;
  /** The computer asking, or null for the PacedMind app on your phone (its sign-in, not a computer). */
  fromDeviceId: string | null;
  /** What the phone app calls itself (its model), when the phone asks. */
  fromName: string | null;
  publicKey: string;
  freshCode: boolean;
  /** Whether both computers were in the account's network when it was asked: then it's answered without asking you. */
  network: boolean;
  requestedAt: string;
  expiresAt: string;
  status: ExecutePairStatus;
  sealed: string | null;
  note: string | null;
}

/** Another computer of the account, as Execute's Run on menu offers it (/api/execute/computers). */
export interface ExecuteAccountComputer {
  id: string;
  name: string;
  platform: "windows" | "macos" | "linux";
  online: boolean;
  /** The addresses its Execute is reached at ("http://192.168.1.5:41234"), or null when it doesn't share it. */
  origins: string[] | null;
  /** Whether asking it takes a two-factor code you haven't entered in the last few minutes. */
  needsCode: boolean;
  /** Whether it and this computer are both in your computers' network: Execute pairs with it by itself. */
  network: boolean;
}

/** One computer in the account's network for Execute (execute_network): whether it takes part, by its own switch. */
export interface ExecuteNetworkMember {
  deviceId: string;
  active: boolean;
}

/** What became of asking a computer for its Execute (GET /api/execute/pair?id=). */
export type ExecutePairAnswer =
  | { state: "waiting"; asks: boolean }
  | { state: "sent"; url: string; name: string }
  | { state: "refused" | "expired" | "failed"; note: string };

/**
 * Which area (and plan project) each of a computer's T3 projects is under, as that computer says in its entry
 * (devices.execute_links), for the account's other computers to group its threads the same way. Ids only.
 */
export interface ExecuteThreadAreas {
  /** That computer's engine (T3's environment id). */
  environment: string;
  links: { project: string; area: string; planProject: string | null }[];
  /** Its T3 projects that are its folders for areas (planProject null) and their projects. */
  homes?: { project: string; area: string; planProject: string | null }[];
}

const EXEC_ID = /^[\w.:-]{1,128}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** What the account holds, checked again; null for anything else. */
export function executeThreadAreasOf(v: unknown): ExecuteThreadAreas | null {
  if (!v || typeof v !== "object") return null;
  const { environment, links, homes } = v as { environment?: unknown; links?: unknown; homes?: unknown };
  if (typeof environment !== "string" || !EXEC_ID.test(environment) || !Array.isArray(links) || links.length > 500) return null;
  const linksOf = (list: unknown[]) => list.slice(0, 500).flatMap((l) => {
    const { project, area, planProject } = (l ?? {}) as { project?: unknown; area?: unknown; planProject?: unknown };
    if (typeof project !== "string" || !EXEC_ID.test(project) || typeof area !== "string" || !UUID.test(area)) return [];
    if (planProject !== null && (typeof planProject !== "string" || !UUID.test(planProject))) return [];
    return [{ project, area, planProject }];
  });
  return { environment, links: linksOf(links), ...(Array.isArray(homes) ? { homes: linksOf(homes) } : {}) };
}
