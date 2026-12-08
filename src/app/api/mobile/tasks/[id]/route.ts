import * as repo from "@/server/repo";
import { afterTaskDone, repeatTask } from "@/server/ops";
import { NO_STORE, guardMobileRead, guardMobileWrite, mobileTaskDetail, mobileTomorrow } from "@/server/mobile";

export const dynamic = "force-dynamic";

const taskId = async (ctx: RouteContext<"/api/mobile/tasks/[id]">) => {
  const id = Number((await ctx.params).id);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};

/** A task's details for the mobile app's own task screen (mobileTaskDetail). */
export async function GET(_request: Request, ctx: RouteContext<"/api/mobile/tasks/[id]">) {
  try {
    await guardMobileRead();
    const id = await taskId(ctx);
    const task = id ? await mobileTaskDetail(id) : null;
    if (!task) return Response.json({ error: "No such task" }, { status: 404, headers: NO_STORE });
    return Response.json(task, { headers: NO_STORE });
  } catch (e) {
    if (e instanceof Response) return e;
    throw e;
  }
}

/**
 * Check a task off from the mobile app, or back on: `{ "done": true }`. A repeating task comes back, as everywhere.
 * With `subtask` (one of its sub-tasks' ids) it checks that sub-task instead; `{ "tomorrow": true }` puts it off a day
 * (mobileTomorrow).
 */
export async function POST(request: Request, ctx: RouteContext<"/api/mobile/tasks/[id]">) {
  try {
    await guardMobileWrite(request);
    const id = await taskId(ctx);
    if (!id) return Response.json({ error: "No such task" }, { status: 404 });
    const body = (await request.json().catch(() => null)) as { done?: unknown; subtask?: unknown; tomorrow?: unknown } | null;
    if (body?.tomorrow === true) {
      const moved = await mobileTomorrow(id);
      if (!moved) return Response.json({ error: "That task isn't open anymore." }, { status: 409, headers: NO_STORE });
      return Response.json(moved, { headers: NO_STORE });
    }
    if (typeof body?.done !== "boolean") return Response.json({ error: "Say done: true or false" }, { status: 400 });
    const before = await repo.getTask(id);
    if (!before) return Response.json({ error: "No such task" }, { status: 404 });
    if (body.subtask !== undefined) {
      const subtask = before.subtasks.find((s) => s.id === body.subtask);
      if (!subtask) return Response.json({ error: "No such sub-task" }, { status: 404 });
      await repo.setSubtaskDone(subtask.id, body.done);
      return Response.json({ ok: true }, { headers: NO_STORE });
    }
    await repo.updateTask(id, { status: body.done ? "done" : "todo" });
    let again: string | null = null;
    if (body.done && before.status !== "done") {
      again = (await repeatTask(id))?.key ?? null;
      await afterTaskDone(id);
    }
    return Response.json({ ok: true, again }, { headers: NO_STORE });
  } catch (e) {
    if (e instanceof Response) return e;
    throw e;
  }
}
