import { AGENT_ACCESS, AGENT_IDLE_DAYS, type AgentAccess, type AgentScopeChoice, type Device } from "./types";

/*
 * What an agent connected to PacedMind Cloud may do, as the consent page and Settings choose it. The database decides
 * (agent_logins, supabase/migrations/*_agent_scopes.sql); this only checks the shape before it gets there.
 */

const ID = /^[0-9a-f-]{36}$/i;

/** A choice from a form, checked: a known access, its computers (ids, at most 20; null for all) only with computers, and the days. */
export function agentScopeChoice(value: unknown): AgentScopeChoice | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (!AGENT_ACCESS.includes(v.access as AgentAccess)) return null;
  const access = v.access as AgentAccess;
  let computers: string[] | null = null;
  if (access === "computers" && v.computers != null) {
    if (!Array.isArray(v.computers) || !v.computers.length || v.computers.length > 20 || !v.computers.every((c) => typeof c === "string" && ID.test(c))) return null;
    computers = [...new Set(v.computers as string[])];
  }
  const idleDays = v.idleDays == null ? null : (AGENT_IDLE_DAYS as readonly number[]).includes(v.idleDays as number) ? v.idleDays as number : undefined;
  if (idleDays === undefined) return null;
  return { access, computers, idleDays };
}

/** The choice a new connection starts with: the most it may have, as before, unused for 90 days. */
export const defaultAgentScope = (computers: boolean): AgentScopeChoice => ({ access: computers ? "computers" : "plan", computers: null, idleDays: 90 });

/** One of your computers as a connection's choice: each sign-in is an entry of its own, folded by name and system. */
export interface AgentComputer {
  /** The entry a choice names: the latest one still signed in. */
  id: string;
  /** All its entries, to find a choice made with an earlier one. */
  ids: string[];
  name: string;
  platform: Device["platform"];
  /** Every entry is signed out: shown only while a connection still names it. */
  signedOut: boolean;
}

/** The account's computers, one per name and system (as Settings → Computers folds them). */
export function agentComputers(devices: Device[]): AgentComputer[] {
  const seen = (d: Device) => Date.parse(d.lastSeenAt ?? d.createdAt) || 0;
  const groups = new Map<string, Device[]>();
  for (const d of devices) {
    const key = `${d.name.trim().toLowerCase()}|${d.platform}`;
    groups.set(key, [...(groups.get(key) ?? []), d]);
  }
  return [...groups.values()].map((entries) => {
    const sorted = [...entries].sort((x, y) => Number(!x.revokedAt) - Number(!y.revokedAt) || seen(x) - seen(y)).reverse();
    const best = sorted[0]!;
    return { id: best.id, ids: entries.map((d) => d.id), name: best.name.trim(), platform: best.platform, signedOut: !!best.revokedAt };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

/** The computers a choice names, as the list shows them. */
export const pickedComputers = (computers: AgentComputer[], picked: string[] | null): AgentComputer[] =>
  picked ? computers.filter((c) => c.ids.some((id) => picked.includes(id))) : computers.filter((c) => !c.signedOut);
