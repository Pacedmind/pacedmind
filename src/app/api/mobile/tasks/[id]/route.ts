import * as repo from "@/server/repo";
import { afterTaskDone, repeatTask } from "@/server/ops";
import { NO_STORE, guardMobileWrite } from "@/server/mobile";

export const dynamic = "force-dynamic";

/** Check a task off from the mobile app, or back on: `{ "done": true }`. A repeating task comes back, as everywhere. */
export async function POST(request: Request, ctx: RouteContext<"/api/mobile/tasks/[id]">) {
  try {
    await guardMobileWrite(request);
    const id = Number((await ctx.params).id);
    if (!Number.isSafeInteger(id) || id <= 0) return Response.json({ error: "No such task" }, { status: 404 });
    const body = (await request.json().catch(() => null)) as { done?: unknown } | null;
    if (typeof body?.done !== "boolean") return Response.json({ error: "Say done: true or false" }, { status: 400 });
    const before = await repo.getTask(id);
    if (!before) return Response.json({ error: "No such task" }, { status: 404 });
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
