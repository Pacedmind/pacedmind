import crypto from "node:crypto";
import * as repo from "@/server/repo";
import { MODE, authState } from "@/server/supabase";
import { accountVersion } from "@/server/account-version";
import { nextStep } from "@/server/auth-flow";
import { approvalItems } from "@/server/requests";
import { codeFreshUntil } from "@/server/step-up";
import { askedHere } from "@/server/asks";
import { readPlan } from "@/server/billing";
import { floatingTaskScope } from "@/server/floating-tasks";
import { executeHere } from "@/server/execute/here";
import { attentionOf } from "@/lib/dates";
import { LIVE_STATUSES, type AskView, type LaunchRequestView } from "@/lib/types";

export const dynamic = "force-dynamic";

/** Changes when this server process starts, so a restart also counts as "something changed". */
const boot = crypto.randomBytes(4).toString("hex");

/** How far back `requests` goes. */
const RECENT_MS = 30 * 60_000;

/**
 * What the answer is made of, read from the store once per data version. Open pages and the desktop app's main
 * process ask every few seconds, and reading every list each time is ~15 queries a poll: too much for the account's
 * database while nothing changed. A write anywhere in the account changes the version (bump_version in the cloud,
 * total_changes() locally), so each poll reads only the version (accountVersion: shared, at most a few seconds old)
 * until then. What can change without a write (the plan) waits at most SNAPSHOT_MS; what runs out (asks and requests)
 * is worked out for each answer.
 */
const SNAPSHOT_MS = 5 * 60_000;

async function readSnapshot() {
  const [finished, live, tasks, recent, plan] = await Promise.all([
    repo.listSessions({ status: ["finished"] }), repo.listSessions({ status: LIVE_STATUSES }), repo.listTasks(),
    repo.listLaunchRequests({ since: new Date(Date.now() - RECENT_MS).toISOString(), limit: 50 }), readPlan(),
  ]);
  const liveIds = live.map((s) => s.id);
  const [briefs, liveEvents, pending, devices, projects, areas] = await Promise.all([
    repo.reportBriefs(finished.map((s) => s.id)),
    liveIds.length ? repo.sessionEventsFor(liveIds) : ({} as Awaited<ReturnType<typeof repo.sessionEventsFor>>),
    liveIds.length ? repo.listAsks({ sessionIds: liveIds, status: ["pending"] }) : [],
    recent.length ? repo.listDevices() : [],
    MODE === "desktop" ? repo.listProjects() : [],
    MODE === "desktop" ? repo.listAreas() : [],
  ]);
  return { finished, live, tasks, recent, plan, briefs, liveEvents, pending, devices, projects, areas };
}

type Snapshot = Awaited<ReturnType<typeof readSnapshot>>;
type Kept = { version: number; at: number; read: Promise<Snapshot> };

// Per account (the web app serves many; the desktop app one, or this computer's own data), kept across hot reloads.
const g = globalThis as typeof globalThis & { __pacedmindStateSnapshots?: Map<string, Kept> };
const kept = (g.__pacedmindStateSnapshots ??= new Map());

/** The snapshot for this version: the one kept, or one read now (once, however many polls ask at the same time). */
function snapshot(scope: string, version: number): Promise<Snapshot> {
  const old = kept.get(scope);
  if (old && old.version === version && Date.now() - old.at < SNAPSHOT_MS) return old.read;
  const read = readSnapshot();
  const entry: Kept = { version, at: Date.now(), read };
  kept.delete(scope);
  kept.set(scope, entry);
  // A failed read isn't kept: the next poll tries again.
  read.catch(() => { if (kept.get(scope) === entry) kept.delete(scope); });
  // The web app's accounts come and go: keep the most recent few hundred.
  if (kept.size > 300) kept.delete(kept.keys().next().value!);
  return read;
}

/**
 * Polled by open pages (to refresh when an agent changed something over MCP) and by the desktop app (to
 * notify when a session finishes, waits for you in its terminal, or waits to be allowed). `version` changes after any write to the
 * account's data, and when someone signs in, verifies a code or signs out. In the desktop app only its own
 * window and main process can ask (proxy.ts); in the web app, only a signed-in browser.
 *
 * Besides that: `attention`, the running sessions whose agent waits for you (its turn ended in its terminal, it asks
 * for your permission or asked you a question: attentionOf), with the event that says so; `requests`, the account's requests to its computers from the last half hour, newest first (for
 * "Waiting for X", "Started on X", "Refused by X"; empty without an account), and `codeFreshUntil`, until when (ms
 * since the epoch) a request may skip asking for a two-factor code because one was entered in this session (a hint:
 * the database decides); `plan`, the account's PacedMind Cloud plan once billing is on (its state, whether it may still
 * write, when its trial ends), else null; `browserAsk` (desktop, with Execute), an agent waiting for your yes to work
 * in your own browser (computer use), else null; `executeTasks` (desktop, with Execute), tasks a request started that
 * the main process opens in Execute (execute/handoff.ts), each id once.
 */
export async function GET() {
  const noStore = { headers: { "Cache-Control": "no-store" } };
  const state = await authState();
  // Without an account, the desktop app shows this computer's own data; signing in counts as a change.
  const step = state || MODE === "web" ? nextStep(state) : null;
  if (step) {
    return Response.json({ version: `${boot}-${step}`, waiting: [], attention: [], asks: [], approvals: [], requests: [], codeFreshUntil: null, signedIn: false, plan: null, floatingScope: null }, noStore);
  }
  const { scope, version } = await accountVersion(state ? state.user.id : "local");
  const { finished, live, tasks, recent, plan, briefs, liveEvents, pending, devices, projects, areas } = await snapshot(scope, version);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const waiting = finished.map((s) => {
    const task = byId.get(s.taskId);
    const report = briefs.get(s.id);
    return {
      id: s.id, key: task?.key ?? null, title: task?.title ?? null, note: s.note, finishedAt: s.finishedAt,
      outcome: report?.outcome ?? null, questions: report?.questions ?? 0,
    };
  });
  const attention = live.flatMap((s) => {
    const e = attentionOf(liveEvents[s.id] ?? []);
    const task = byId.get(s.taskId);
    return e ? [{ id: s.id, eventId: e.id, kind: e.kind, text: e.text, at: e.at, agent: s.agent, key: task?.key ?? null, title: task?.title ?? null }] : [];
  });
  // What running sessions' agents wait for you to answer, with whether this page runs on their computer.
  const asks: AskView[] = [];
  for (const a of pending) {
    if (Date.parse(a.expiresAt) <= Date.now()) continue;
    asks.push({
      id: a.id, sessionId: a.sessionId, kind: a.kind, tool: a.tool, text: a.text, remoteOk: a.remoteOk, here: await askedHere(a),
      expiresAt: Date.parse(a.expiresAt),
    });
  }
  const names = new Map(devices.map((d) => [d.id, d.name]));
  const now = Date.now();
  const requests: LaunchRequestView[] = recent.filter((r) => byId.has(r.taskId)).map((r) => ({
    id: r.id, kind: r.kind, taskId: r.taskId, agent: r.agent, taskKey: byId.get(r.taskId)?.key ?? null, targetSessionId: r.targetSessionId, sessionId: r.sessionId,
    deviceId: r.deviceId, deviceName: names.get(r.deviceId) ?? null,
    // A computer that was off never answered: past its time, a waiting request is as good as expired.
    status: r.status === "pending" && Date.parse(r.expiresAt) <= now ? "expired" : r.status,
    note: r.note, createdAt: r.requestedAt, expiresAt: r.expiresAt, decidedAt: r.decidedAt,
  }));
  const approvals = MODE === "desktop" ? approvalItems(tasks, new Set(projects.map((p) => p.id)), new Set(areas.map((a) => a.id))) : [];
  const browserAsk = executeHere() ? (await import("@/server/execute/computer")).pendingBrowserAsk() : null;
  const executeTasks = executeHere() ? (await import("@/server/execute/handoff")).pendingHandoffs() : [];
  const approvalKey = [...approvals.map((a) => a.id), browserAsk?.id ?? ""].join(",");
  return Response.json(
    {
      version: `${boot}-${state ? state.user.id.slice(0, 8) : "local"}-${version}-${crypto.createHash("sha1").update(approvalKey).digest("hex").slice(0, 8)}`,
      waiting,
      attention,
      asks,
      approvals: approvals.map((a) => ({ id: a.id, kind: a.kind, key: a.key, title: a.title, agent: a.agent, from: a.from, ...(a.kind === "folder" ? { folder: a.folder } : {}) })),
      browserAsk,
      executeTasks,
      requests,
      codeFreshUntil: state ? codeFreshUntil(state) : null,
      signedIn: !!state,
      floatingScope: floatingTaskScope(state),
      plan: plan?.enforced ? { state: plan.state, writable: plan.writable, trialEndsAt: plan.trialEndsAt } : null,
    },
    noStore,
  );
}
