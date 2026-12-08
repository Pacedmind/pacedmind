import { toDateStr, toDateTimeStr } from "./dates";

/*
 * How much of an agent's usage limits its account has used on a computer, as Execute (T3 Code's server) last saw them
 * there: the session window (Claude's five hours, Codex's primary), the weekly ones, and any per-model window. The
 * computer reports them in its entry (devices.agents, src/server/devices.ts), so agents can tell over MCP whether to
 * start more sessions, use another agent or computer, or wait for a reset. Numbers and short labels only.
 */

export interface UsageWindow {
  kind: "session" | "weekly" | "monthly" | "other";
  /** As the agent's account names it: "Session", "Weekly", "Weekly (Opus)"… */
  label: string;
  /** Used, 0 to 100, in whole percent. */
  usedPercent: number;
  /** When it starts over (ISO). */
  resetsAt?: string;
  /** The model ids it applies to, when only to some. */
  models?: string[];
  /**
   * How fast it filled lately on this computer: percentage points an hour over up to the last day of its current
   * period (src/server/usage-history.ts). Missing until there's an hour of samples, or when it didn't move.
   */
  perHour?: number;
  /** When it would be used up at that pace, if that comes before it resets (ISO). */
  fullAt?: string;
}

export interface UsageLimits {
  /** When the agent's account last said (ISO). */
  checkedAt: string;
  windows: UsageWindow[];
  /** Resets the account has banked (Claude), which the user can spend in Execute. */
  resets?: number;
  /** Why they aren't known: the account doesn't say (an API key, say), or asking failed. */
  unavailable?: string;
}

const KINDS = new Set(["session", "weekly", "monthly", "other"]);
const LABEL = /^[^\u0000-\u001f\u007f]{1,60}$/;
const MODEL = /^[a-zA-Z0-9][a-zA-Z0-9._:/\[\]-]{0,119}$/;
const ISO = (v: unknown): string | undefined => (typeof v === "string" && v.length <= 40 && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : undefined);

/** Usage limits in the shape above, from anything (a computer's entry in the cloud, T3's report); undefined if not. */
export function usageLimitsOf(v: unknown): UsageLimits | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  const checkedAt = ISO(o.checkedAt);
  if (!checkedAt || !Array.isArray(o.windows)) return undefined;
  const windows: UsageWindow[] = [];
  for (const w of o.windows.slice(0, 12)) {
    if (!w || typeof w !== "object") continue;
    const x = w as Record<string, unknown>;
    const used = Number(x.usedPercent);
    if (!KINDS.has(String(x.kind)) || typeof x.label !== "string" || !LABEL.test(x.label.trim()) || !Number.isFinite(used)) continue;
    const models = Array.isArray(x.models) ? x.models.filter((m): m is string => typeof m === "string" && MODEL.test(m)).slice(0, 10) : [];
    const resetsAt = ISO(x.resetsAt);
    const perHour = Number(x.perHour);
    const fullAt = ISO(x.fullAt);
    windows.push({
      kind: String(x.kind) as UsageWindow["kind"], label: x.label.trim(), usedPercent: Math.max(0, Math.min(100, Math.round(used))),
      ...(resetsAt ? { resetsAt } : {}), ...(models.length ? { models } : {}),
      ...(Number.isFinite(perHour) && perHour > 0 && perHour <= 100 ? { perHour: Math.round(perHour * 10) / 10 } : {}),
      ...(fullAt ? { fullAt } : {}),
    });
  }
  const resets = Number(o.resets);
  const unavailable = typeof o.unavailable === "string" && LABEL.test(o.unavailable.slice(0, 60)) ? o.unavailable.slice(0, 60) : undefined;
  return { checkedAt, windows, ...(Number.isInteger(resets) && resets > 0 && resets < 100 ? { resets } : {}), ...(unavailable ? { unavailable } : {}) };
}

/**
 * The same limits a computer reports less often: percentages to 5, so its entry changes when they move, not with every
 * call the agent makes. Equal keys need no new report.
 */
export function limitsKey(l: UsageLimits | undefined): string {
  if (!l) return "";
  return JSON.stringify([l.unavailable ?? null, l.resets ?? 0, l.windows.map((w) => [w.kind, w.label, Math.round(w.usedPercent / 5) * 5, w.resetsAt ?? null, w.models ?? null])]);
}

/** When a window resets, as the server's clock reads it: "17:00" today, "Thu 12 Dec 09:00" later. */
function resetText(iso: string, now: Date): string {
  const at = new Date(iso);
  const time = toDateTimeStr(at).slice(11, 16);
  if (toDateStr(at) === toDateStr(now)) return time;
  return `${at.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })} ${time}`;
}

/**
 * A window in words: "Session 72% used (resets 17:00)", with its pace when known: "Weekly 62% used (resets Thu 12 Dec
 * 09:00), +1.5%/h lately: used up around Wed 11 Dec 20:00 at that pace".
 */
export function windowText(w: UsageWindow, now = new Date()): string {
  const reset = w.resetsAt && Date.parse(w.resetsAt) > now.getTime() ? ` (resets ${resetText(w.resetsAt, now)})` : "";
  const only = w.models?.length ? ` for ${w.models.join(", ")}` : "";
  const pace = w.perHour && w.usedPercent < 100
    ? `, +${w.perHour}%/h lately${w.fullAt && Date.parse(w.fullAt) > now.getTime() ? `: used up around ${resetText(w.fullAt, now)} at that pace` : ": lasts until it resets at that pace"}`
    : "";
  return `${w.label}${only} ${w.usedPercent}% used${reset}${pace}`;
}

/** The window that runs out soonest at its recent pace, before it resets and within `hours`, or null. */
export function runningOut(l: UsageLimits | undefined, hours = 6, now = Date.now()): UsageWindow | null {
  if (!l) return null;
  const soon = l.windows.filter((w) => w.fullAt && w.usedPercent < 100 && Date.parse(w.fullAt) - now <= hours * 3_600_000);
  return soon.sort((a, b) => Date.parse(a.fullAt!) - Date.parse(b.fullAt!))[0] ?? null;
}

/** All of an agent's limits in a line, for MCP: "Session 72% used (resets 17:00) · Weekly 40% used (resets Thu 12 Dec 09:00)". */
export function limitsText(l: UsageLimits | undefined, now = new Date()): string | null {
  if (!l) return null;
  if (l.unavailable && !l.windows.length) return `usage limits not known (${l.unavailable})`;
  if (!l.windows.length) return null;
  const banked = l.resets ? ` · ${l.resets} banked reset${l.resets === 1 ? "" : "s"}` : "";
  return `${l.windows.map((w) => windowText(w, now)).join(" · ")}${banked}`;
}

/**
 * The window that stops a session of `model` now (used up, not reset yet), or null. Windows for other models don't
 * count; a model left out counts every window.
 */
export function usedUp(l: UsageLimits | undefined, model?: string | null, now = Date.now()): UsageWindow | null {
  if (!l) return null;
  return l.windows.find((w) => w.usedPercent >= 100 && (!w.resetsAt || Date.parse(w.resetsAt) > now)
    && (!w.models?.length || !model || w.models.some((m) => m.toLowerCase() === model.toLowerCase()))) ?? null;
}

/** The fullest window still open, when it's at `atLeast` percent or more (a heads-up before starting more work). */
export function nearlyUsed(l: UsageLimits | undefined, atLeast = 85, now = Date.now()): UsageWindow | null {
  if (!l) return null;
  const open = l.windows.filter((w) => w.usedPercent >= atLeast && w.usedPercent < 100 && (!w.resetsAt || Date.parse(w.resetsAt) > now));
  return open.sort((a, b) => b.usedPercent - a.usedPercent)[0] ?? null;
}
