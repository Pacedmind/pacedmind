import * as repo from "@/server/repo";
import { NO_STORE, guardMobileWrite, mobileTask } from "@/server/mobile";
import { parseQuickAdd } from "@/lib/parse";
import { timeOf, todayStr } from "@/lib/dates";

export const dynamic = "force-dynamic";

/**
 * Quick add from the mobile app's composer: the planner's own parser ("call Anna friday 10:00 !high #work"). Without
 * a day it's planned for today, as on the Today page; a project named with # that matches one is used.
 */
export async function POST(request: Request) {
  try {
    await guardMobileWrite(request);
    const body = (await request.json().catch(() => null)) as { text?: unknown } | null;
    const text = typeof body?.text === "string" ? body.text.trim().slice(0, 500) : "";
    if (!text) return Response.json({ error: "Write what to add" }, { status: 400 });
    const parsed = parseQuickAdd(text);
    if (!parsed.title.trim()) return Response.json({ error: "Give the task a title" }, { status: 400 });
    const today = todayStr();
    const [projects, areas] = await Promise.all([repo.listProjects(), repo.listAreas()]);
    const q = parsed.projectQuery;
    const project = q ? projects.find((p) => p.id.startsWith(q) || p.name.toLowerCase().startsWith(q)) : undefined;
    const due = parsed.date && parsed.timeOnly ? `${today}T${timeOf(parsed.date)}` : parsed.date;
    const task = await repo.createTask({
      title: parsed.title.trim(),
      priority: parsed.priority ?? undefined,
      labels: parsed.labels,
      dueDate: due,
      plannedDate: due ? null : today,
      projectId: project?.id ?? null,
      areaId: project?.areaId ?? null,
      estimateMin: parsed.durationMin ?? undefined,
    });
    return Response.json({ task: mobileTask(task, new Map(projects.map((p) => [p.id, p])), areas) }, { status: 201, headers: NO_STORE });
  } catch (e) {
    if (e instanceof Response) return e;
    throw e;
  }
}
