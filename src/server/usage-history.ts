import "server-only";
import fs from "node:fs";
import path from "node:path";
import { dataDir } from "./device";
import type { AgentId } from "@/lib/types";
import type { UsageLimits } from "@/lib/usage-limits";

/*
 * How fast each agent's usage limits fill on this computer: a sample of Execute's windows when they move (at most one
 * every ten minutes, and one an hour while they don't), kept two weeks in the data folder (execute/usage-history.json).
 * Numbers, labels and times only. From them each window gets its pace over up to the last day of its current period,
 * and when it would be used up at that pace if that comes before it resets, which this computer reports with the limits
 * (devices.ts) so agents can tell whether to start more work now or pace it.
 */

interface Sample {
  at: number;
  agent: AgentId;
  /** Kind, label, used percent, reset time. */
  w: [string, string, number, string | null][];
}

const KEEP_MS = 14 * 24 * 3_600_000;
const MAX_SAMPLES = 4000;
const EVERY_MS = 10 * 60_000;
const QUIET_MS = 60 * 60_000;
/** The pace looks back this far at most, within the window's current period. */
const PACE_MS = 24 * 3_600_000;
/** And needs samples at least this far apart. */
const PACE_MIN_MS = 60 * 60_000;

const file = () => path.join(dataDir(), "execute", "usage-history.json");
const g = globalThis as unknown as { __pacedmindUsageHistory?: Sample[] };

function samples(): Sample[] {
  if (g.__pacedmindUsageHistory) return g.__pacedmindUsageHistory;
  try {
    const raw = JSON.parse(fs.readFileSync(file(), "utf8")) as unknown;
    g.__pacedmindUsageHistory = Array.isArray(raw)
      ? raw.filter((s): s is Sample => !!s && typeof s === "object" && typeof s.at === "number" && (s.agent === "claude" || s.agent === "codex") && Array.isArray(s.w))
      : [];
  } catch {
    g.__pacedmindUsageHistory = [];
  }
  return g.__pacedmindUsageHistory;
}

function save(all: Sample[]) {
  try {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    fs.writeFileSync(`${file()}.tmp`, JSON.stringify(all));
    fs.renameSync(`${file()}.tmp`, file());
  } catch (e) {
    console.error("[organizer] usage history", e);
  }
}

/** A reset time to ten minutes: agents' accounts report the same reset a little differently from one look to the next. */
const period = (resetsAt: string | null | undefined) => (resetsAt ? Math.round(Date.parse(resetsAt) / 600_000) : null);

/** Records an agent's limits as Execute reports them now, when they moved or an hour went by. */
export function recordLimits(agent: AgentId, limits: UsageLimits, now = Date.now()) {
  if (!limits.windows.length) return;
  const all = samples();
  const w = limits.windows.map((x) => [x.kind, x.label, x.usedPercent, x.resetsAt ?? null] as Sample["w"][number]);
  const last = all.findLast((s) => s.agent === agent);
  if (last) {
    const moved = JSON.stringify(last.w) !== JSON.stringify(w);
    if (now - last.at < (moved ? EVERY_MS : QUIET_MS)) return;
  }
  all.push({ at: now, agent, w });
  const kept = all.filter((s) => now - s.at <= KEEP_MS).slice(-MAX_SAMPLES);
  g.__pacedmindUsageHistory = kept;
  save(kept);
}

/** An agent's limits with each window's recent pace and, when it comes before the reset, when it would be used up. */
export function withPace(agent: AgentId, limits: UsageLimits, now = Date.now()): UsageLimits {
  const mine = samples().filter((s) => s.agent === agent && now - s.at <= PACE_MS);
  return {
    ...limits,
    windows: limits.windows.map((w) => {
      const { perHour: _p, fullAt: _f, ...plain } = w;
      void _p; void _f;
      const p = period(w.resetsAt);
      // The earliest sample of this window in its current period (the same reset), within the last day.
      const first = mine.map((s) => ({ at: s.at, x: s.w.find((x) => x[0] === w.kind && x[1] === w.label && period(x[3]) === p) }))
        .find((s) => s.x);
      if (!first?.x || now - first.at < PACE_MIN_MS) return plain;
      const perHour = (w.usedPercent - first.x[2]) / ((now - first.at) / 3_600_000);
      if (!(perHour > 0)) return plain;
      const fullMs = now + ((100 - w.usedPercent) / perHour) * 3_600_000;
      const beforeReset = !w.resetsAt || fullMs < Date.parse(w.resetsAt);
      return { ...plain, perHour: Math.round(perHour * 10) / 10, ...(beforeReset && w.usedPercent < 100 ? { fullAt: new Date(fullMs).toISOString() } : {}) };
    }),
  };
}

/** An agent's samples over the last `days` (newest last), for get_usage: one per hour at most. */
export function limitHistory(agent: AgentId, days: number, now = Date.now()): { at: string; windows: { label: string; usedPercent: number }[] }[] {
  const out: { at: string; windows: { label: string; usedPercent: number }[] }[] = [];
  let lastHour = -1;
  for (const s of samples()) {
    if (s.agent !== agent || now - s.at > days * 24 * 3_600_000) continue;
    const hour = Math.floor(s.at / 3_600_000);
    const entry = { at: new Date(s.at).toISOString(), windows: s.w.map((x) => ({ label: x[1], usedPercent: x[2] })) };
    if (hour === lastHour) out[out.length - 1] = entry;
    else out.push(entry);
    lastHour = hour;
  }
  return out;
}
