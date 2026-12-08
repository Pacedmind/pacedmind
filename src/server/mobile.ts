import "server-only";
import * as repo from "./repo";
import { guardAction } from "./guard";
import { MODE, readAuthState } from "./supabase";
import { codeFreshUntil } from "./step-up";
import { isOpen } from "./views";
import { projectColor } from "@/lib/colors";
import { attentionOf, attentionWords, dateOnly, todayStr } from "@/lib/dates";
import { LIVE_STATUSES, isLiveSession, taskHref, type Area, type Project, type Session, type Task } from "@/lib/types";

/**
 * The mobile app's native screens (mobile/): a few small JSON answers instead of the planner's pages. The phone's
 * WebView holds the sign-in (the same HttpOnly session cookies as the hosted app), and the app's native requests
 * carry them from the platform's cookie store; nothing here takes or returns a token. Reads and writes go through
 * the same store, row level security and guardAction() as the planner's own.
 */

/** A task as the phone shows it: no description, sub-tasks or agent settings. */
export interface MobileTask {
  id: number;
  key: string;
  title: string;
  done: boolean;
  priority: number;
  due: string | null;
  planned: string | null;
  plannedTime: string | null;
  project: string | null;
  color: string | null;
  agent: Task["agent"];
  /** The planner page that opens its details (taskHref). */
  href: string;
}

export function mobileTask(t: Task, projects: Map<string, Project>, areas: Area[]): MobileTask {
  const p = t.projectId ? projects.get(t.projectId) : undefined;
  const area = !p && t.areaId ? areas.find((a) => a.id === t.areaId) : undefined;
  return {
    id: t.id, key: t.key, title: t.title, done: t.status === "done", priority: t.priority, due: t.dueDate, planned: t.plannedDate,
    plannedTime: t.plannedTime, project: p?.name ?? area?.name ?? null, color: p ? projectColor(p, areas) : (area?.color ?? null), agent: t.agent,
    href: taskHref(t),
  };
}

/** Milliseconds since `start`, for the Server-Timing header the routes send (where the time of a slow answer went). */
export const timing = (marks: [string, number][]) => marks.map(([name, ms]) => `${name};dur=${Math.round(ms)}`).join(", ");

/**
 * Home: what's overdue, due or planned today, today's calendar, what the agents wait for you about (questions and
 * permissions to answer, sessions finished with a report, running sessions waiting in their terminal), and the
 * Inbox's size. Two rounds of queries, each at once.
 */
export async function mobileHome(marks: [string, number][] = []) {
  const today = todayStr();
  let at = performance.now();
  const [tasks, projects, areas, schedule, sessions, state] = await Promise.all([
    repo.listTasks(), repo.listProjects(), repo.listAreas(), repo.occurrences(today, today),
    repo.listSessions({ status: ["finished", ...LIVE_STATUSES] }), readAuthState(),
  ]);
  marks.push(["data", performance.now() - at]);
  at = performance.now();
  const finished = sessions.filter((s) => s.status === "finished");
  const live = sessions.filter(isLiveSession);
  const liveIds = live.map((s) => s.id);
  const [briefs, events, pending] = await Promise.all([
    finished.length ? repo.reportBriefs(finished.map((s) => s.id)) : new Map() as Awaited<ReturnType<typeof repo.reportBriefs>>,
    liveIds.length ? repo.sessionEventsFor(liveIds) : ({} as Awaited<ReturnType<typeof repo.sessionEventsFor>>),
    liveIds.length ? repo.listAsks({ sessionIds: liveIds, status: ["pending"] }) : [],
  ]);
  marks.push(["sessions", performance.now() - at]);
  const byProject = new Map(projects.map((p) => [p.id, p]));
  const urgency = (a: Task, b: Task) =>
    Number(a.status === "done") - Number(b.status === "done") || (a.priority || 5) - (b.priority || 5) || (a.dueDate ?? "").localeCompare(b.dueDate ?? "");
  const overdue = tasks.filter((t) => isOpen(t) && t.dueDate && dateOnly(t.dueDate) < today).sort((a, b) => a.dueDate!.localeCompare(b.dueDate!));
  const due = tasks.filter((t) => t.dueDate && dateOnly(t.dueDate) === today && (isOpen(t) || (t.completedAt && dateOnly(t.completedAt) === today))).sort(urgency);
  const planned = tasks.filter((t) => isOpen(t) && t.plannedDate === today && !overdue.includes(t) && !due.includes(t)).sort(urgency);
  const view = (list: Task[]) => list.map((t) => mobileTask(t, byProject, areas));
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const bySession = new Map(sessions.map((s) => [s.id, s]));
  const about = (s: Session) => {
    const task = byId.get(s.taskId);
    return { key: task?.key ?? null, title: task?.title ?? s.note ?? null, agent: s.agent, href: `/sessions?s=${encodeURIComponent(s.id)}` };
  };
  const now = Date.now();
  const asks = pending.filter((a) => Date.parse(a.expiresAt) > now).map((a) => ({
    id: a.id, sessionId: a.sessionId, kind: a.kind, tool: a.tool, text: a.text, remoteOk: a.remoteOk, expiresAt: Date.parse(a.expiresAt),
    ...about(bySession.get(a.sessionId)!),
  }));
  const asked = new Set(asks.map((a) => a.sessionId));
  return {
    today,
    sections: [
      { id: "overdue", title: "Overdue", tasks: view(overdue) },
      { id: "due", title: "Due today", tasks: view(due) },
      { id: "planned", title: "Planned for today", tasks: view(planned) },
    ].filter((s) => s.tasks.length),
    events: schedule.map((e) => ({ id: `${e.eventId}-${e.start}`, title: e.title, start: e.start, end: e.end, done: e.done })),
    asks,
    // Running sessions that wait for you in their terminal (an ask above says it better where there is one).
    attention: live.flatMap((s) => {
      const e = attentionOf(events[s.id] ?? []);
      return e && !asked.has(s.id) ? [{ id: s.id, kind: e.kind, words: attentionWords(e.kind), text: e.text, at: e.at, ...about(s) }] : [];
    }),
    waiting: finished.map((s) => {
      const brief = briefs.get(s.id);
      return { id: s.id, outcome: brief?.outcome ?? null, questions: brief?.questions ?? 0, finishedAt: s.finishedAt, ...about(s) };
    }),
    inbox: tasks.filter((t) => isOpen(t) && !t.areaId && !t.projectId).length,
    // Until when a code entered in this sign-in lets an answer go without another (a hint: the database decides).
    codeFreshUntil: codeFreshUntil(state),
  };
}

/** The day after `date` ("YYYY-MM-DD"), `n` days on. */
function plusDays(date: string, n: number) {
  const [y, m, d] = date.split("-").map(Number);
  const next = new Date(y, m - 1, d + n);
  return `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, "0")}-${String(next.getDate()).padStart(2, "0")}`;
}

const UPCOMING_DAYS = 14;

/**
 * A list the phone shows natively: `inbox` (open tasks without an area or project, newest first) or `upcoming` (the
 * next two weeks from tomorrow, a section per day with its tasks planned or due then and its calendar).
 */
export async function mobileList(which: string) {
  if (which === "inbox") {
    const [tasks, projects, areas] = await Promise.all([repo.listTasks(), repo.listProjects(), repo.listAreas()]);
    const byProject = new Map(projects.map((p) => [p.id, p]));
    const open = tasks.filter((t) => isOpen(t) && !t.areaId && !t.projectId)
      .sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? "") || b.id - a.id);
    return { id: "inbox", title: "Inbox", sections: [{ id: "inbox", title: null, tasks: open.map((t) => mobileTask(t, byProject, areas)), events: [] }] };
  }
  if (which !== "upcoming") return null;
  const today = todayStr();
  const from = plusDays(today, 1);
  const to = plusDays(today, UPCOMING_DAYS);
  const [tasks, projects, areas, schedule] = await Promise.all([repo.listTasks(), repo.listProjects(), repo.listAreas(), repo.occurrences(from, to)]);
  const byProject = new Map(projects.map((p) => [p.id, p]));
  const sections = [];
  for (let i = 1; i <= UPCOMING_DAYS; i++) {
    const day = plusDays(today, i);
    const list = tasks.filter((t) => isOpen(t) && ((t.dueDate && dateOnly(t.dueDate) === day) || t.plannedDate === day))
      .sort((a, b) => (a.plannedTime ?? a.dueDate ?? "").localeCompare(b.plannedTime ?? b.dueDate ?? "") || (a.priority || 5) - (b.priority || 5));
    const events = schedule.filter((e) => e.start.slice(0, 10) === day)
      .map((e) => ({ id: `${e.eventId}-${e.start}`, title: e.title, start: e.start, end: e.end, done: e.done }));
    if (list.length || events.length) sections.push({ id: day, title: day, tasks: list.map((t) => mobileTask(t, byProject, areas)), events });
  }
  return { id: "upcoming", title: "Upcoming", sections };
}

/**
 * Writes only from the app itself: the request must name the planner's own origin, which a page elsewhere can't
 * send (the same rule as /api/google-calendar/sync), and pass guardAction(). Throws a Response to return.
 */
export async function guardMobileWrite(request: Request) {
  const origin = request.headers.get("origin");
  const expected = MODE === "web" ? process.env.ORGANIZER_PUBLIC_ORIGIN : new URL(request.url).origin;
  if (!origin || !expected || origin !== new URL(expected).origin) throw new Response(null, { status: 403 });
  await guardMobileRead();
}

/** Reads need the planner's sign-in steps done; the answer is never cached. */
export async function guardMobileRead() {
  try {
    await guardAction();
  } catch {
    throw Response.json({ error: "Sign in first" }, { status: 401 });
  }
}

export const NO_STORE = { "Cache-Control": "no-store" };
