import "server-only";
import * as repo from "./repo";
import { guardAction } from "./guard";
import { MODE, readAuthState, supabase } from "./supabase";
import { STEP_UP_REFUSED, codeFreshUntil, refusedStepUp, verifyCode } from "./step-up";
import { usesCloud } from "./scope";
import { computerAccessProblem } from "./computer-access";
import { offeredDevice } from "./devices";
import { isOpen } from "./views";
import { projectColor } from "@/lib/colors";
import { attentionOf, attentionWords, dateOnly, eventLine, isNeutralEvent, parseLocal, timeOf, todayStr } from "@/lib/dates";
import {
  AGENT_LABEL, LIVE_STATUSES, agentOf, deviceOnline, isLiveSession, taskHref,
  type AgentId, type Area, type Device, type Doer, type EventOccurrence, type Priority, type Project, type Repeat, type Session, type Task,
} from "@/lib/types";
import { parseQuickAdd } from "@/lib/parse";
import { changeEvent, isStamp, saveProject } from "./ops";
import { EXECUTE_ACCOUNT_ID, modelSelectionOf, type ModelSelection } from "@/lib/agent-models";
import { AREA_ICON_PATHS } from "@/components/area-icon-paths";

/**
 * The mobile app's native screens (mobile/): a few small JSON answers instead of the planner's pages. The phone's
 * WebView holds the sign-in (the same HttpOnly session cookies as the hosted app), and the app's native requests
 * carry them from the platform's cookie store; nothing here takes or returns a token. Reads and writes go through
 * the same store, row level security and guardAction() as the planner's own.
 */

/**
 * An area's mark for the phone, as AreaMark draws it in the planner: its icon as one path in a 24 × 24 box (drawn in
 * the area's colour), or its own picture's hash (the picture is /api/areas/<id>/picture); both null means its dot.
 */
const markOf = (a: Area) => ({ icon: a.icon ? AREA_ICON_PATHS[a.icon] ?? null : null, picture: a.picture });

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
  doer: AgentId | "human";
  /** The planner page that opens its details (taskHref). */
  href: string;
}

export function mobileTask(t: Task, projects: Map<string, Project>, areas: Area[]): MobileTask {
  const p = t.projectId ? projects.get(t.projectId) : undefined;
  const area = !p && t.areaId ? areas.find((a) => a.id === t.areaId) : undefined;
  return {
    id: t.id, key: t.key, title: t.title, done: t.status === "done", priority: t.priority, due: t.dueDate, planned: t.plannedDate,
    plannedTime: t.plannedTime, project: p?.name ?? area?.name ?? null, color: p ? projectColor(p, areas) : (area?.color ?? null), agent: t.agent,
    // Who does it, the project's default resolved: "claude", "codex" or "human".
    doer: agentOf(t, p?.agent) ?? "human",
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
  // The computer creates the session before settling the request. Read requests first so a handoff can't fall between the two reads.
  const launches = (async () => {
    const requests = await repo.listLaunchRequests({ kind: "start", status: ["pending"], expiresAfter: new Date().toISOString() });
    return { requests, sessions: await repo.listSessions({ status: ["finished", ...LIVE_STATUSES] }) };
  })();
  const [tasks, projects, areas, schedule, { requests, sessions }, state] = await Promise.all([
    repo.listTasks(), repo.listProjects(), repo.listAreas(), repo.occurrences(today, today), launches, readAuthState(),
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
  // A task an agent is at (a running session) is out of your cards until it hands back.
  const busy = new Set(live.map((s) => s.taskId));
  const pendingStarts = new Map<number, number>();
  for (const r of requests) {
    const expires = Date.parse(r.expiresAt);
    if (!busy.has(r.taskId)) pendingStarts.set(r.taskId, Math.max(expires, pendingStarts.get(r.taskId) ?? 0));
  }
  const view = (list: Task[]) => list.map((t) => ({
    ...mobileTask(t, byProject, areas), running: busy.has(t.id), launchPendingUntil: pendingStarts.get(t.id),
  }));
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
    events: schedule.map(mobileEvent),
    asks,
    // Running sessions that wait for you in their terminal (an ask above says it better where there is one).
    attention: live.flatMap((s) => {
      const e = attentionOf(events[s.id] ?? []);
      return e && !asked.has(s.id) ? [{ id: s.id, kind: e.kind, words: attentionWords(e.kind), text: e.text, at: e.at, ...about(s) }] : [];
    }),
    // Every running session: the agent at work, since when (ms, for the phone's clock), and whether it waits for you.
    live: live.map((s) => ({
      id: s.id, since: s.startedAt ? parseLocal(s.startedAt).getTime() : null,
      waiting: asked.has(s.id) || !!attentionOf(events[s.id] ?? []), ...about(s),
    })),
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
    const events = schedule.filter((e) => e.start.slice(0, 10) === day).map(mobileEvent);
    if (list.length || events.length) sections.push({ id: day, title: day, tasks: list.map((t) => mobileTask(t, byProject, areas)), events });
  }
  return { id: "upcoming", title: "Upcoming", sections };
}

/**
 * An area's to-dos on the phone: its open tasks in no project (most urgent first, then by due date, then newest), as
 * the planner's area To-dos page lists them. Null for an area that isn't there or is hidden.
 */
export async function mobileAreaTodos(id: string) {
  if (!id || id.length > 100) return null;
  const [tasks, projects, areas] = await Promise.all([repo.listTasks(), repo.listProjects(), repo.listAreas()]);
  const area = areas.find((a) => a.id === id);
  if (!area) return null;
  const byProject = new Map(projects.map((p) => [p.id, p]));
  const open = tasks.filter((t) => isOpen(t) && t.areaId === id && !t.projectId)
    .sort((a, b) => (a.priority || 5) - (b.priority || 5) || (a.dueDate ?? "9").localeCompare(b.dueDate ?? "9")
      || (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
  return {
    id: `todos-${id}`, title: `${area.name} to-dos`,
    sections: [{ id: "todos", title: null, tasks: open.map((t) => mobileTask(t, byProject, areas)), events: [] }],
  };
}

/**
 * Puts a project or an area aside from the phone, or back (`hidden`), as the planner's menus do (Hide project, Hide
 * area): it leaves every list until Settings → Hidden areas and projects brings it back. Null for one that isn't there.
 */
export async function mobileHide(kind: "project" | "area", id: string, hidden: boolean) {
  if (!id || id.length > 100) return null;
  if (kind === "project") {
    if (!(await repo.listAllProjects()).some((p) => p.id === id)) return null;
    await saveProject(id, { hidden });
  } else {
    if (!(await repo.listAllAreas()).some((a) => a.id === id)) return null;
    await repo.updateArea(id, { hidden });
  }
  return { ok: true };
}

/**
 * A task's details as the phone shows them: what it's about for you (notes, sub-tasks, when, where), with what's
 * there for its agent (done-when items, what it needs, its latest session) kept apart for the phone to fold away.
 * Null for a task that doesn't exist or is hidden (its area or project put aside), as the planner's pages do.
 */
/** A local stamp as milliseconds since the epoch (the server's time zone), for the phone's clocks. */
const msOf = (stamp: string | null | undefined) => (stamp ? parseLocal(stamp).getTime() : null);

export async function mobileTaskDetail(id: number) {
  const [task, projects, areas] = await Promise.all([repo.getTask(id), repo.listProjects(), repo.listAreas()]);
  if (!task) return null;
  const byProject = new Map(projects.map((p) => [p.id, p]));
  const project = task.projectId ? byProject.get(task.projectId) : undefined;
  if (task.projectId && !project) return null;
  if (task.areaId && !areas.some((a) => a.id === task.areaId)) return null;
  const [sessions, reports] = await Promise.all([repo.listSessions({ taskId: id }), repo.reportsForTasks([id], 12)]);
  const latest = sessions.sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
  return {
    ...mobileTask(task, byProject, areas),
    // Its project's landing, for the task's timeline.
    target: project?.targetDate ?? null,
    /**
     * The task's life for its timeline: when it was made and done (ms), the days it's planned and due (local dates,
     * as the rows have them), each session's span (ms; `end` null while it runs) and each hand-back (ms).
     */
    timeline: {
      created: msOf(task.createdAt),
      done: msOf(task.completedAt),
      sessions: [...sessions].reverse().map((s) => ({
        id: s.id, agent: s.agent, status: s.status, start: msOf(s.startedAt),
        end: isLiveSession(s) ? null : msOf(s.endedAt ?? s.finishedAt ?? s.startedAt),
      })),
      reports: (reports.get(id) ?? []).map((r) => ({ at: msOf(r.createdAt), outcome: r.outcome, summary: firstLine(r.summary) })),
    },
    description: task.description,
    estimateMin: task.estimateMin,
    repeat: task.repeat,
    labels: task.labels,
    subtasks: [...task.subtasks].sort((a, b) => a.sort - b.sort).map((s) => ({ id: s.id, title: s.title, done: s.done })),
    forAgent: {
      // Who does it: null for your own task.
      agent: agentOf(task, project?.agent),
      doneWhen: task.doneWhen,
      needs: task.needs,
      session: latest
        ? { status: latest.status, agent: latest.agent, startedAt: latest.startedAt, finishedAt: latest.finishedAt, href: `/sessions?s=${encodeURIComponent(latest.id)}` }
        : null,
    },
  };
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** An occurrence whose day and time the phone leaves to the planner: all day, or kept in another time zone or over several days. */
const eventFixed = (e: EventOccurrence) => !!e.calendar?.allDay
  || (e.originalStart !== undefined && e.originalStart !== e.start) || (e.originalEnd !== undefined && e.originalEnd !== e.end);

/**
 * An activity on one of its days, for the phone: what it shows, and what a change to it names (`eventId`, and
 * `occurrence`: the start it has there in the calendar's own terms). `repeats`: a change or a delete is for every
 * time it comes. `fixed`: the phone changes its title only (eventFixed).
 */
function mobileEvent(e: EventOccurrence) {
  return {
    id: `${e.eventId}-${e.start}`, title: e.title, start: e.start, end: e.end, done: e.done,
    eventId: e.eventId, occurrence: e.originalStart ?? e.start, repeats: e.weekly || !!e.series, fixed: eventFixed(e),
  };
}

/** The occurrence of an activity that starts at `occurrence` (its own terms), among the ones you see; null when it's gone. */
async function occurrenceOf(eventId: number, occurrence: string) {
  if (!Number.isSafeInteger(eventId) || eventId < 1 || !isStamp(occurrence)) return null;
  const day = occurrence.slice(0, 10);
  // A day either side: one kept in another time zone can show on the day before or after its own.
  return (await repo.occurrences(plusDays(day, -1), plusDays(day, 1))).find((o) => o.eventId === eventId && (o.originalStart ?? o.start) === occurrence) ?? null;
}

/**
 * Changes an activity from the phone, from one of its days: its title, and for one that isn't `fixed` its start and
 * end ("YYYY-MM-DDTHH:mm", the same day). Everything else it has stays (its area, how it repeats, its calendar's
 * details), and the change goes through changeEvent as the planner's editor's does, so a weekly one changes every
 * week. Null when it's gone.
 */
export async function mobileEventChange(eventId: number, occurrence: string, change: { title?: string; start?: string; end?: string }) {
  const found = await occurrenceOf(eventId, occurrence);
  if (!found) return null;
  const moves = change.start !== undefined || change.end !== undefined;
  if (moves && eventFixed(found)) return { ok: false, error: "Change this one's day and time in the planner." };
  const c = found.calendar;
  const rules = c?.recurrence ?? (found.weekly ? ["RRULE:FREQ=WEEKLY"] : []);
  const simple = rules.length === 1 ? /^RRULE:FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)$/.exec(rules[0]) : null;
  const repeat = rules.length === 0 ? "none" as const : simple ? simple[1].toLowerCase() as "daily" | "weekly" | "monthly" | "yearly" : "custom" as const;
  return changeEvent(eventId, occurrence, {
    title: change.title ?? found.title, areaId: found.areaId,
    start: change.start ?? found.originalStart ?? found.start, end: change.end ?? found.originalEnd ?? found.end, weekly: found.weekly,
    ...(c ? { details: { description: c.description ?? "", location: c.location ?? "", timeZone: c.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone, allDay: !!c.allDay, repeat } } : {}),
  });
}

/** Deletes an activity from the phone: all of it, every time it comes, as the planner's editor does. Null when it's gone. */
export async function mobileEventDelete(eventId: number, occurrence: string) {
  if (!(await occurrenceOf(eventId, occurrence))) return null;
  await repo.deleteEvent(eventId);
  return { ok: true };
}

/**
 * Deletes a project from the phone, as the planner does: its tasks stay, in its area (`kept` says how many). Null
 * when it's gone or put aside.
 */
export async function mobileDeleteProject(id: string) {
  if (!id || id.length > 100 || !(await repo.listProjects()).some((p) => p.id === id)) return null;
  const kept = (await repo.listTasks({ projectId: id })).length;
  await repo.deleteProject(id);
  return { ok: true, kept };
}

/**
 * Calendar on the phone: `count` days from `from` ("YYYY-MM-DD"), each with its calendar and the tasks planned or due
 * then (open ones, and those done that day), days without either included, for a week strip and a day's agenda.
 */
export async function mobileDays(from: string, count: number) {
  if (!DATE.test(from) || !Number.isInteger(count) || count < 1 || count > 42) return null;
  const to = plusDays(from, count - 1);
  const [tasks, projects, areas, schedule] = await Promise.all([repo.listTasks(), repo.listProjects(), repo.listAreas(), repo.occurrences(from, to)]);
  const byProject = new Map(projects.map((p) => [p.id, p]));
  const days = [];
  for (let i = 0; i < count; i++) {
    const day = plusDays(from, i);
    const on = (t: Task) => (t.dueDate && dateOnly(t.dueDate) === day) || t.plannedDate === day;
    const list = tasks.filter((t) => on(t) && (isOpen(t) || (t.completedAt && dateOnly(t.completedAt) === day)))
      .sort((a, b) => Number(a.status === "done") - Number(b.status === "done")
        || (a.plannedTime ?? timeOf(a.dueDate ?? "") ?? "99").localeCompare(b.plannedTime ?? timeOf(b.dueDate ?? "") ?? "99")
        || (a.priority || 5) - (b.priority || 5));
    const events = schedule.filter((e) => e.start.slice(0, 10) === day).map(mobileEvent);
    days.push({ date: day, tasks: list.map((t) => mobileTask(t, byProject, areas)), events });
  }
  return { from, today: todayStr(), days };
}

const TIMELINE_WEEKS = 8;

/**
 * Timeline on the phone: the next eight weeks from this week's Monday, read top to bottom. Each week has the
 * projects due to land then (their target date) and the dated tasks (planned or due); before them, what's overdue,
 * and the projects under way with how far along they are.
 */
export async function mobileTimeline() {
  const today = todayStr();
  const weekday = (parseLocal(today).getDay() + 6) % 7;
  const monday = plusDays(today, -weekday);
  const end = plusDays(monday, TIMELINE_WEEKS * 7 - 1);
  const [tasks, projects, areas] = await Promise.all([repo.listTasks(), repo.listProjects(), repo.listAreas()]);
  const byProject = new Map(projects.map((p) => [p.id, p]));
  const when = (t: Task) => t.plannedDate ?? (t.dueDate ? dateOnly(t.dueDate) : null);
  const open = tasks.filter(isOpen);
  const project = (p: Project) => {
    const own = tasks.filter((t) => t.projectId === p.id);
    return { id: p.id, name: p.name, color: projectColor(p, areas), target: p.targetDate, done: own.filter((t) => t.status === "done").length, total: own.length };
  };
  const weeks = [];
  for (let w = 0; w < TIMELINE_WEEKS; w++) {
    const start = plusDays(monday, w * 7);
    const last = plusDays(start, 6);
    const inWeek = (d: string | null) => !!d && d >= start && d <= last && d >= today;
    weeks.push({
      start,
      projects: projects.filter((p) => p.targetDate && inWeek(dateOnly(p.targetDate))).map(project),
      tasks: open.filter((t) => inWeek(when(t)))
        .sort((a, b) => when(a)!.localeCompare(when(b)!) || (a.plannedTime ?? "").localeCompare(b.plannedTime ?? ""))
        .map((t) => mobileTask(t, byProject, areas)),
    });
  }
  const dated = (p: Project) => p.targetDate && dateOnly(p.targetDate) <= end;
  return {
    today,
    overdue: open.filter((t) => t.dueDate && dateOnly(t.dueDate) < today).length,
    underway: projects.filter((p) => open.some((t) => t.projectId === p.id) && (dated(p) || tasks.some((t) => t.projectId === p.id && t.status === "done")))
      .map(project).sort((a, b) => (a.target ?? "9999").localeCompare(b.target ?? "9999")).slice(0, 8),
    weeks,
  };
}

const EARLIER_SESSIONS = 20;
const LINE_MAX = 160;


/** The first line of a text, its Markdown marks taken off, cut to a line's length. */
function firstLine(text: string) {
  const line = (text.split("\n").map((l) => l.trim()).find(Boolean) ?? "").replace(/^(#{1,6}|[-*+>]|\d+\.)\s+/, "").replace(/(\*\*|__|`)/g, "");
  return line.length > LINE_MAX ? `${line.slice(0, LINE_MAX - 1).trimEnd()}…` : line;
}

/**
 * Sessions on the phone: the finished ones waiting for your review (newest first, with their report's outcome and its
 * summary's first line), the running ones (oldest first, with what each waits for you about, else its latest line),
 * and the last twenty that ended. Each with its task as the phone's rows show one. No events, reports' details or
 * usage: the planner's Sessions page (`href`) has those.
 */
export async function mobileSessions() {
  const [sessions, tasks, projects, areas, devices] = await Promise.all([
    repo.listSessions(), repo.listTasks(), repo.listProjects(), repo.listAreas(), repo.listDevices().catch(() => [] as Device[]),
  ]);
  const byTask = new Map(tasks.map((t) => [t.id, t]));
  const byProject = new Map(projects.map((p) => [p.id, p]));
  const computers = new Map(devices.map((d) => [d.id, d.name]));
  // When a session stopped needing anything: its terminal closed, it handed back, or its task was marked done.
  const endAt = (s: Session) => s.endedAt ?? s.finishedAt ?? (s.status === "done" ? byTask.get(s.taskId)?.completedAt : null) ?? s.startedAt;
  const live = sessions.filter(isLiveSession).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const finished = sessions.filter((s) => s.status === "finished")
    .sort((a, b) => (b.finishedAt ?? b.startedAt).localeCompare(a.finishedAt ?? a.startedAt));
  const earlier = sessions.filter((s) => !isLiveSession(s) && s.status !== "finished")
    .sort((a, b) => endAt(b).localeCompare(endAt(a))).slice(0, EARLIER_SESSIONS);
  const liveIds = live.map((s) => s.id);
  const reported = [...finished, ...earlier].map((s) => s.id);
  const [reports, events, pending] = await Promise.all([
    reported.length ? repo.reportsForSessions(reported) : new Map() as Awaited<ReturnType<typeof repo.reportsForSessions>>,
    liveIds.length ? repo.sessionEventsFor(liveIds) : ({} as Awaited<ReturnType<typeof repo.sessionEventsFor>>),
    liveIds.length ? repo.listAsks({ sessionIds: liveIds, status: ["pending"] }) : [],
  ]);
  const item = (s: Session) => {
    const task = byTask.get(s.taskId);
    // Newest first: the last hand-back.
    const report = reports.get(s.id)?.[0];
    return {
      id: s.id, agent: s.agent, surface: s.surface, status: s.status,
      computer: s.deviceId ? computers.get(s.deviceId) ?? null : null,
      startedAt: msOf(s.startedAt), endedAt: isLiveSession(s) ? null : msOf(endAt(s)),
      title: task?.title ?? s.note ?? null,
      task: task ? mobileTask(task, byProject, areas) : null,
      report: report ? { outcome: report.outcome, summary: firstLine(report.summary), questions: report.questions.length } : null,
      // The planner's Sessions page, on this session.
      href: `/sessions?s=${encodeURIComponent(s.id)}`,
    };
  };
  const now = Date.now();
  const asked = new Map<string, (typeof pending)[number]["kind"]>();
  for (const a of pending) if (Date.parse(a.expiresAt) > now && !asked.has(a.sessionId)) asked.set(a.sessionId, a.kind);
  return {
    waiting: finished.map(item),
    running: live.map((s) => {
      const list = events[s.id] ?? [];
      const attention = attentionOf(list);
      const waits = asked.get(s.id) ?? attention?.kind ?? null;
      const last = list.findLast((e) => !isNeutralEvent(e.kind));
      return {
        ...item(s),
        // What it waits for you about ("Has a question", "Paused: usage limit"…), else what it said last.
        waits: waits ? attentionWords(waits) : null,
        latest: !waits && last ? firstLine(eventLine(last)) || null : null,
      };
    }),
    earlier: earlier.map(item),
  };
}

/** How far along a project is: its tasks done of those not canceled, as the planner counts them, and the open ones. */
function progressOf(id: string, tasks: Task[]) {
  const own = tasks.filter((t) => t.projectId === id && t.status !== "canceled");
  return { done: own.filter((t) => t.status === "done").length, total: own.length, open: own.filter(isOpen).length };
}

/**
 * Projects on the phone: your areas in their order, each with its projects in theirs (colour, how far along, the open
 * tasks, the target date) and how many open to-dos it has outside them. Hidden areas and projects are left out.
 */
export async function mobileProjects() {
  const [areas, projects, tasks] = await Promise.all([repo.listAreas(), repo.listProjects(), repo.listTasks()]);
  const bySort = <T extends { sort: number; name: string }>(a: T, b: T) => a.sort - b.sort || a.name.localeCompare(b.name);
  return {
    count: projects.length,
    areas: [...areas].sort(bySort).map((a) => ({
      id: a.id, name: a.name, color: a.color, ...markOf(a),
      // Its open to-dos (in the area, in no project), and their planner page.
      todos: tasks.filter((t) => t.areaId === a.id && !t.projectId && isOpen(t)).length,
      todosHref: `/area/${encodeURIComponent(a.id)}/todos`,
      projects: projects.filter((p) => p.areaId === a.id).sort(bySort).map((p) => ({
        id: p.id, name: p.name, color: projectColor(p, areas), target: p.targetDate, ...progressOf(p.id, tasks),
        href: `/project/${encodeURIComponent(p.id)}`,
      })),
    })),
  };
}

/**
 * One project on the phone: what its page's header says (area, dates, its default agent, how far along), its open
 * tasks in the roadmap's order, and the open tasks about it that live in its area's to-dos (`related`). Null for a
 * project that doesn't exist or is hidden, as its planner page does.
 */
export async function mobileProject(id: string) {
  if (!id || id.length > 100) return null;
  const [projects, areas, tasks] = await Promise.all([repo.listProjects(), repo.listAreas(), repo.listTasks()]);
  const project = projects.find((p) => p.id === id);
  if (!project) return null;
  const byProject = new Map(projects.map((p) => [p.id, p]));
  const order = (a: Task, b: Task) => a.sortOrder - b.sortOrder || a.id - b.id;
  const area = areas.find((a) => a.id === project.areaId);
  return {
    id: project.id, name: project.name, color: projectColor(project, areas),
    area: area ? { id: area.id, name: area.name, color: area.color, ...markOf(area) } : null,
    start: project.startDate, target: project.targetDate,
    // Who does its tasks unless a task says otherwise.
    agent: project.agent,
    ...progressOf(project.id, tasks),
    // For its progress chart: when each of its tasks (not canceled) was made and done, ms, oldest first.
    burn: {
      created: tasks.filter((t) => t.projectId === id && t.status !== "canceled").map((t) => msOf(t.createdAt)).filter((n) => n != null).sort(),
      done: tasks.filter((t) => t.projectId === id && t.status === "done").map((t) => msOf(t.completedAt)).filter((n) => n != null).sort(),
    },
    tasks: tasks.filter((t) => t.projectId === id && isOpen(t)).sort(order).map((t) => mobileTask(t, byProject, areas)),
    related: tasks.filter((t) => t.relatedProjectId === id && !t.projectId && isOpen(t)).sort(order).map((t) => mobileTask(t, byProject, areas)),
    href: `/project/${encodeURIComponent(project.id)}`,
  };
}

/**
 * Puts a task off to tomorrow from the phone (Home's left swipe): the dates that put it on today's list move a day past
 * today, a due date passed or today (keeping its time) and a planned day passed or today. Other dates stay.
 */
export async function mobileTomorrow(id: number): Promise<{ ok: true; tomorrow: string } | null> {
  const task = await repo.getTask(id);
  if (!task || !isOpen(task)) return null;
  const today = todayStr();
  const tomorrow = plusDays(today, 1);
  const time = task.dueDate ? timeOf(task.dueDate) : null;
  const patch: Parameters<typeof repo.updateTask>[1] = {};
  if (task.dueDate && dateOnly(task.dueDate) <= today) patch.dueDate = time ? `${tomorrow}T${time}` : tomorrow;
  if (!task.plannedDate || task.plannedDate <= today) patch.plannedDate = tomorrow;
  await repo.updateTask(id, patch);
  return { ok: true, tomorrow };
}

export type MobileStart =
  | { ok: true; message: string; launchPendingUntil: number }
  | { ok: false; error: string; needCode?: boolean; needAgent?: boolean };

/** The models a computer's agent runs with there: Execute's where Execute runs its sessions, else its CLI's. */
const modelsOn = (d: Device, agent: AgentId) => {
  const tools = d.agents[agent];
  const catalog = tools?.execute?.available ? tools.execute : tools?.models;
  return catalog?.available ? catalog.models : null;
};

/** The account's computers a session can be asked of: signed in, one entry per computer (its latest sign-in). */
function computersOf(devices: Device[]) {
  const latest = new Map<string, Device>();
  for (const d of devices) {
    if (d.revokedAt) continue;
    const key = `${d.name}\u0000${d.platform}`;
    const seen = latest.get(key);
    if (!seen || (d.lastSeenAt ?? "") > (seen.lastSeenAt ?? "")) latest.set(key, d);
  }
  return [...latest.values()];
}

/**
 * What the phone's Execute sheet offers for a task: your computers (online first) with each one's agents and their
 * models and thinking levels, and what it would pick (the task's or project's computer, else one whose agent has what
 * the task needs, else the account's default; the task's own model settings, else the agent's default). A task or
 * project pinned to a computer offers only that one.
 */
export async function mobileRunOptions(id: number) {
  const task = await repo.getTask(id);
  if (!task || !isOpen(task)) return null;
  const project = task.projectId ? await repo.getProject(task.projectId) : null;
  const all = await repo.listDevices();
  const agent = task.modelSettings?.agent ?? agentOf(task, project?.agent) ?? "claude";
  const { deviceId, pinned } = offeredDevice(task, project, all, agent);
  const computers = computersOf(all).filter((d) => !pinned || d.id === deviceId).sort(byOnline);
  return {
    task: { id: task.id, key: task.key, title: task.title },
    pinned,
    chosen: {
      deviceId: computers.some((d) => d.id === deviceId) ? deviceId : computers[0]?.id ?? null,
      agent,
      model: task.modelSettings?.agent === agent ? task.modelSettings.model : null,
      effort: task.modelSettings?.agent === agent ? task.modelSettings.effort : null,
    },
    computers: computers.map((d) => computerChoice(d, task.runIn !== "cloud")),
  };
}

/** Online first, then the account's default, then by name. */
const byOnline = (a: Device, b: Device) =>
  Number(deviceOnline(b)) - Number(deviceOnline(a)) || Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name);

/** A computer as the phone's sheets offer it: whether it's online and takes sessions from elsewhere, its agents' models. */
function computerChoice(d: Device, offerAccounts = false) {
  return {
    id: d.id, name: d.name, platform: d.platform, online: deviceOnline(d), takes: d.remoteStart !== "off",
    // Whether it starts at once or asks you there first, and whether it wants a current two-factor code.
    starts: d.remoteStart === "auto", code: !!d.remoteCode,
    agents: Object.fromEntries((["claude", "codex"] as const).map((a) => {
      const tools = d.agents[a];
      const models = modelsOn(d, a);
      return [a, {
        has: !!(tools?.cli || tools?.app || tools?.execute?.available),
        // Its sessions start in Execute there, which has no signed-in account of the agent: one would fail at once.
        signedOut: !!(tools?.execute?.available && tools.execute.signedOut),
        models: models?.map(({ id, name, efforts }) => ({ id, name, efforts })) ?? [],
        ...(offerAccounts && tools?.execute?.accounts ? {
          accounts: tools.execute.accounts.map(({ id, name, models }) => ({
            id, name, models: models.map(({ id, name, efforts }) => ({ id, name, efforts })),
          })),
        } : {}),
      }];
    })),
  };
}

/**
 * What the phone's new task offers under Advanced, as the planner's quick add does: where it goes (your areas, each
 * with its projects and their default agent), the labels your open tasks use most, and your computers with their
 * agents' models (for who does it, on which computer and model).
 */
export async function mobileNewTaskOptions() {
  const [areas, projects, tasks, devices] = await Promise.all([repo.listAreas(), repo.listProjects(), repo.listTasks(), repo.listDevices()]);
  const bySort = <T extends { sort: number; name: string }>(a: T, b: T) => a.sort - b.sort || a.name.localeCompare(b.name);
  const project = (p: Project) => ({ id: p.id, name: p.name, color: projectColor(p, areas), agent: p.agent ?? null });
  const counts = new Map<string, number>();
  for (const t of tasks) if (isOpen(t)) for (const l of t.labels) counts.set(l, (counts.get(l) ?? 0) + 1);
  return {
    areas: [...areas].sort(bySort).map((a) => ({
      id: a.id, name: a.name, color: a.color, ...markOf(a),
      projects: projects.filter((p) => p.areaId === a.id).sort(bySort).map(project),
    })),
    // Projects in no area.
    projects: projects.filter((p) => !p.areaId).sort(bySort).map(project),
    labels: [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 24).map(([l]) => l),
    computers: computersOf(devices).sort(byOnline).map((d) => computerChoice(d)),
  };
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_TIME = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/;
const DOERS = new Set<Doer>(["claude", "codex", "human"]);
const REPEATS = new Set<Repeat>(["day", "weekday", "week", "month"]);

/** A short piece of text, or null; `max` cuts it. */
const plain = (value: unknown, max: number) => (typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null);
/** Lines of text: a list of strings, each cut to `each`, at most `count` of them. */
const lines = (value: unknown, count: number, each: number) =>
  Array.isArray(value) ? value.flatMap((v) => plain(v, each) ?? []).slice(0, count) : [];

/**
 * A new task from the phone: the quick add's text ("call Anna friday 10:00 !high #work", the planner's own parser),
 * and what Advanced set, which wins over what the text says: `description`, `projectId` or `areaId` (null for the
 * Inbox), `due` and `planned` (days, `due` with a time; `planned` null for no day), `priority` 0–4, `labels`,
 * `estimate` (minutes), `repeat`, `agent` (claude, codex or human; null for the project's), `deviceId` (one of your
 * computers, which its sessions then run on), `model` and `effort` (checked against that computer's list) and
 * `doneWhen`. Without a day it's planned for today, as on the Today page.
 */
export async function mobileCreate(body: Record<string, unknown>): Promise<{ ok: true; task: MobileTask } | { ok: false; error: string }> {
  const text = plain(body.text, 500);
  if (!text) return { ok: false, error: "Write what to add" };
  const parsed = parseQuickAdd(text);
  const title = parsed.title.trim();
  if (!title) return { ok: false, error: "Give the task a title" };
  const today = todayStr();
  const [projects, areas] = await Promise.all([repo.listProjects(), repo.listAreas()]);
  const has = (key: string) => key in body && body[key] !== undefined;

  // Where it goes: Advanced's place, else a project the text names with #.
  let project: Project | undefined;
  let areaId: string | null = null;
  if (has("projectId") || has("areaId")) {
    const pid = plain(body.projectId, 100);
    const aid = plain(body.areaId, 100);
    project = pid ? projects.find((p) => p.id === pid) : undefined;
    if (pid && !project) return { ok: false, error: "That project isn't there anymore. Pick it again." };
    if (!project && aid && !areas.some((a) => a.id === aid)) return { ok: false, error: "That area isn't there anymore. Pick it again." };
    areaId = project?.areaId ?? aid ?? null;
  } else {
    const q = parsed.projectQuery;
    project = q ? projects.find((p) => p.id.startsWith(q) || p.name.toLowerCase().startsWith(q)) : undefined;
    areaId = project?.areaId ?? null;
  }

  const typedDue = parsed.date && parsed.timeOnly ? `${today}T${timeOf(parsed.date)}` : parsed.date;
  let due = typedDue;
  if (has("due")) {
    if (body.due !== null && (typeof body.due !== "string" || !DAY_TIME.test(body.due))) return { ok: false, error: "That due date can't be read." };
    due = (body.due as string | null) ?? null;
  }
  let planned: string | null = due ? null : today;
  if (has("planned")) {
    if (body.planned !== null && (typeof body.planned !== "string" || !DAY.test(body.planned))) return { ok: false, error: "That day can't be read." };
    planned = (body.planned as string | null) ?? null;
  }
  const priority = has("priority") ? body.priority : parsed.priority;
  if (priority != null && !(Number.isInteger(priority) && (priority as number) >= 0 && (priority as number) <= 4)) {
    return { ok: false, error: "Pick a priority from the list." };
  }
  const estimate = has("estimate") ? body.estimate : parsed.durationMin;
  if (estimate != null && !(Number.isInteger(estimate) && (estimate as number) > 0 && (estimate as number) <= 24 * 60)) {
    return { ok: false, error: "An estimate is up to a day, in minutes." };
  }
  const repeat = has("repeat") ? body.repeat : null;
  if (repeat != null && !REPEATS.has(repeat as Repeat)) return { ok: false, error: "Pick how it repeats from the list." };
  const labels = [...new Set([...parsed.labels, ...lines(body.labels, 20, 40).map((l) => l.replace(/^#/, ""))])].filter(Boolean);

  // Who does it: you, an agent, or the project's default; for an agent, the computer and model.
  const doer = has("agent") ? body.agent : null;
  if (doer != null && !DOERS.has(doer as Doer)) return { ok: false, error: "Pick who does it from the list." };
  const agent = agentOf({ agent: (doer as Doer | null) ?? null }, project?.agent);
  let deviceId: string | null = null;
  let device: Device | undefined;
  if (agent && has("deviceId") && body.deviceId != null) {
    device = computersOf(await repo.listDevices()).find((d) => d.id === body.deviceId);
    if (!device) return { ok: false, error: "That computer isn't signed in anymore. Pick it again." };
    deviceId = device.id;
  }
  let modelSettings: ModelSelection | null = null;
  const model = plain(body.model, 100);
  if (agent && model) {
    const models = device ? modelsOn(device, agent) : null;
    const m = models?.find((x) => x.id === model);
    if (models && !m) return { ok: false, error: `${AGENT_LABEL[agent]} on ${device!.name} has no model ${model}.` };
    const effort = plain(body.effort, 40);
    modelSettings = modelSelectionOf({ agent, model, effort: effort && (!m || m.efforts.includes(effort)) ? effort : null, speed: null });
    if (!modelSettings) return { ok: false, error: "That model's name can't be used. Pick it again." };
  }

  const task = await repo.createTask({
    title,
    description: plain(body.description, 20000) ?? undefined,
    priority: (priority as Priority | null) ?? undefined,
    labels,
    dueDate: due,
    plannedDate: planned,
    projectId: project?.id ?? null,
    areaId,
    estimateMin: (estimate as number | null) ?? undefined,
    repeat: (repeat as Repeat | null) ?? null,
    agent: (doer as Doer | null) ?? null,
    deviceId,
    modelSettings,
    doneWhen: lines(body.doneWhen, 30, 500),
  });
  return { ok: true, task: mobileTask(task, new Map(projects.map((p) => [p.id, p])), areas) };
}

export interface MobileRun {
  agent: AgentId | null;
  deviceId: string | null;
  executeAccountId?: string | null;
  model: string | null;
  effort: string | null;
}

/**
 * Hands a task to an agent on one of your computers, from the phone (Home's swipe up, the task's Execute): a launch
 * request of kind `start`, as the web app's Run on a computer sends (requestSessionAction in src/app/actions.ts), to the
 * computer the phone picked (else the one it would offer, mobileRunOptions), with the agent, model and thinking level
 * picked there, which the task keeps (its agent and model settings, as start_session saves them). Needs a current
 * two-factor code unless that computer takes requests without one: `code`, or one entered in this sign-in in the last
 * four minutes.
 */
export async function mobileStart(id: number, run: MobileRun, code: string): Promise<MobileStart> {
  if (!(await usesCloud())) return { ok: false, error: "Sign in to PacedMind Cloud to use your computers." };
  const access = await computerAccessProblem();
  if (access) return { ok: false, error: access };
  const task = await repo.getTask(id);
  if (!task || !isOpen(task)) return { ok: false, error: "That task isn't open anymore." };
  const project = task.projectId ? await repo.getProject(task.projectId) : null;
  const own = agentOf(task, project?.agent);
  const agent = run.agent ?? own;
  const wanted = run.agent;
  if (!agent) return { ok: false, needAgent: true, error: `${task.key} is yours. Pick the agent that does it.` };
  const pending = await repo.listLaunchRequests({ taskId: id, kind: "start", status: ["pending"], expiresAfter: new Date().toISOString(), limit: 1 });
  if (pending.length) return { ok: false, error: `${task.key} already has a start request waiting.` };
  if ((await repo.listSessions({ taskId: id, status: LIVE_STATUSES })).length) return { ok: false, error: `${task.key} already has a running session.` };
  const devices = computersOf(await repo.listDevices());
  const offered = offeredDevice(task, project, devices, agent);
  if (offered.pinned && run.deviceId && run.deviceId !== offered.deviceId) {
    return { ok: false, error: `${task.key} runs only on its own computer. Change that in its details on the computer.` };
  }
  const device = devices.find((d) => d.id === (run.deviceId ?? offered.deviceId));
  if (!device) return { ok: false, error: "No computer to send it to. Sign in to PacedMind on one, and make it the default in Settings → Computers." };
  if (device.remoteStart === "off") return { ok: false, error: `${device.name} doesn't take sessions from elsewhere. Change that in its Settings.` };
  const execute = task.runIn === "cloud" ? undefined : device.agents[agent]?.execute;
  const accountId = run.executeAccountId;
  const account = accountId && EXECUTE_ACCOUNT_ID.test(accountId) ? execute?.accounts?.find((a) => a.id === accountId) : undefined;
  if (accountId && !account) return { ok: false, error: "That Execute account is unavailable on this computer. Pick an account again." };
  if (execute?.available && execute.signedOut) {
    return { ok: false, error: `${AGENT_LABEL[agent]} isn't signed in on ${device.name}. Sign in there, then send it again.` };
  }
  // The model and thinking level, checked against what that computer said its agent has (left out: the agent's default).
  let settings: ModelSelection | null = null;
  if (run.model) {
    const models = account?.models ?? modelsOn(device, agent);
    const m = models?.find((x) => x.id === run.model);
    if (models && !m) return { ok: false, error: `${AGENT_LABEL[agent]} on ${device.name} has no model ${run.model}.` };
    const effort = run.effort && (!m || m.efforts.includes(run.effort)) ? run.effort : null;
    settings = modelSelectionOf({ agent, model: run.model, effort, speed: null });
    if (!settings) return { ok: false, error: "That model's name can't be used. Pick it again." };
  }
  const given = !!code.trim();
  if (device.remoteCode || given) {
    if (given) {
      const wrong = await verifyCode(await supabase(), code);
      if (wrong) return { ok: false, error: wrong, needCode: true };
    } else {
      const until = codeFreshUntil(await readAuthState());
      if (!until || until <= Date.now()) return { ok: false, error: "Enter a current two-factor code.", needCode: true };
    }
  }
  const patch: Parameters<typeof repo.updateTask>[1] = {};
  if (wanted && own !== wanted) patch.agent = wanted;
  if (JSON.stringify(settings) !== JSON.stringify(task.modelSettings ?? null)) patch.modelSettings = settings;
  if (Object.keys(patch).length) await repo.updateTask(id, patch);
  let launchPendingUntil: number;
  try {
    const request = await repo.createLaunchRequest({
      deviceId: device.id, taskId: id, agent, via: "web", kind: "start", surface: null, executeAccountId: account?.id,
    });
    launchPendingUntil = Date.parse(request.expiresAt);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (!refusedStepUp(message)) return { ok: false, error: message };
    return { ok: false, needCode: true, error: given ? STEP_UP_REFUSED : `${device.name} asks for a two-factor code now. Enter a current one.` };
  }
  // A session in the agent's cloud always waits for you there, whatever the computer's setting.
  const asks = device.remoteStart !== "auto" || task.runIn === "cloud";
  const away = deviceOnline(device) ? "" : " It hasn't been online lately; the request waits there for 10 minutes.";
  const who = AGENT_LABEL[agent];
  return { ok: true, launchPendingUntil, message: `Sent to ${who} on ${device.name}: ${asks ? "allow it there to start" : "it starts within seconds"}.${away}` };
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
