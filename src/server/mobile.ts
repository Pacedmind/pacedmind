import "server-only";
import * as repo from "./repo";
import { guardAction } from "./guard";
import { MODE } from "./supabase";
import { isOpen } from "./views";
import { projectColor } from "@/lib/colors";
import { dateOnly, todayStr } from "@/lib/dates";
import { taskHref, type Area, type Project, type Task } from "@/lib/types";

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

/** Home: what's overdue, due or planned today, today's calendar, sessions waiting for you, and the Inbox's size. */
export async function mobileHome() {
  const today = todayStr();
  const [tasks, projects, areas, schedule, finished] = await Promise.all([
    repo.listTasks(), repo.listProjects(), repo.listAreas(), repo.occurrences(today, today), repo.listSessions({ status: ["finished"] }),
  ]);
  const byProject = new Map(projects.map((p) => [p.id, p]));
  const urgency = (a: Task, b: Task) =>
    Number(a.status === "done") - Number(b.status === "done") || (a.priority || 5) - (b.priority || 5) || (a.dueDate ?? "").localeCompare(b.dueDate ?? "");
  const overdue = tasks.filter((t) => isOpen(t) && t.dueDate && dateOnly(t.dueDate) < today).sort((a, b) => a.dueDate!.localeCompare(b.dueDate!));
  const due = tasks.filter((t) => t.dueDate && dateOnly(t.dueDate) === today && (isOpen(t) || (t.completedAt && dateOnly(t.completedAt) === today))).sort(urgency);
  const planned = tasks.filter((t) => isOpen(t) && t.plannedDate === today && !overdue.includes(t) && !due.includes(t)).sort(urgency);
  const view = (list: Task[]) => list.map((t) => mobileTask(t, byProject, areas));
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const briefs = await repo.reportBriefs(finished.map((s) => s.id));
  return {
    today,
    sections: [
      { id: "overdue", title: "Overdue", tasks: view(overdue) },
      { id: "due", title: "Due today", tasks: view(due) },
      { id: "planned", title: "Planned for today", tasks: view(planned) },
    ].filter((s) => s.tasks.length),
    events: schedule.map((e) => ({ id: `${e.eventId}-${e.start}`, title: e.title, start: e.start, end: e.end, done: e.done })),
    waiting: finished.map((s) => {
      const task = byId.get(s.taskId);
      const brief = briefs.get(s.id);
      return { id: s.id, key: task?.key ?? null, title: task?.title ?? s.note ?? null, agent: s.agent, outcome: brief?.outcome ?? null, questions: brief?.questions ?? 0, href: task ? taskHref(task) : null };
    }),
    inbox: tasks.filter((t) => isOpen(t) && !t.areaId && !t.projectId).length,
  };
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
