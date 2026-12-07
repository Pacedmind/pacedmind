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
 * (ExecLink), else those whose folder is one of `folders` (its workspace, the folder PacedMind keeps for it, its
 * projects' folders) or inside one. New threads run in `folder` unless you pick another.
 */
export interface ExecArea {
  id: string;
  name: string;
  color: string;
  icon: AreaIcon | null;
  /** The hash of its picture (/api/areas/[id]/picture), or null. */
  picture: string | null;
  /** Its workspace on this computer, else `own`. */
  folder: string;
  /** Its workspace on this computer, or null. */
  workspace: string | null;
  /** The folder PacedMind keeps for its threads when it has no workspace here, made the first time it's used. */
  own: string;
  folders: string[];
  /** Its projects, with their folder on this computer (null when they have none here). */
  projects: { id: string; name: string; folder: string | null }[];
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
