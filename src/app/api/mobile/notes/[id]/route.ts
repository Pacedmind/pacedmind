import * as repo from "@/server/repo";
import { NO_STORE, guardMobileRead, guardMobileWrite } from "@/server/mobile";
import { noteView, visibleNote } from "@/server/notes";
import { Refused } from "@/server/store/shared";
import { CloudReadOnly } from "@/lib/billing";
import { NOTE_BODY_MAX } from "@/lib/types";

export const dynamic = "force-dynamic";

const noteId = async (ctx: RouteContext<"/api/mobile/notes/[id]">) => {
  const id = Number((await ctx.params).id);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};
const GONE = { error: "No such note" };

/** One note for the phone's note screen. */
export async function GET(_request: Request, ctx: RouteContext<"/api/mobile/notes/[id]">) {
  try {
    await guardMobileRead();
    const id = await noteId(ctx);
    const note = id ? await noteView(id) : null;
    if (!note) return Response.json(GONE, { status: 404, headers: NO_STORE });
    return Response.json({ note }, { headers: NO_STORE });
  } catch (e) {
    if (e instanceof Response) return e;
    throw e;
  }
}

/**
 * Changes a note from the phone: `{ "body": "…" }` rewrites it; `{ "projectId": "…" }`, `{ "areaId": "…" }` or both
 * null sort it (a project wins, and brings its area).
 */
export async function POST(request: Request, ctx: RouteContext<"/api/mobile/notes/[id]">) {
  try {
    await guardMobileWrite(request);
    const id = await noteId(ctx);
    if (!id || !(await visibleNote(id))) return Response.json(GONE, { status: 404, headers: NO_STORE });
    const input = (await request.json().catch(() => null)) as { body?: unknown; projectId?: unknown; areaId?: unknown } | null;
    const text = (v: unknown) => v === null || typeof v === "string";
    if (!input || (input.body !== undefined && (typeof input.body !== "string" || input.body.length > NOTE_BODY_MAX))
      || (input.projectId !== undefined && !text(input.projectId)) || (input.areaId !== undefined && !text(input.areaId))) {
      return Response.json({ error: "Say body, projectId or areaId" }, { status: 400, headers: NO_STORE });
    }
    const saved = await repo.updateNote(id, {
      ...(typeof input.body === "string" ? { body: input.body } : {}),
      ...(input.projectId !== undefined || input.areaId !== undefined
        ? { projectId: (input.projectId as string | null | undefined) ?? null, areaId: (input.areaId as string | null | undefined) ?? null } : {}),
    });
    if (!saved) return Response.json(GONE, { status: 404, headers: NO_STORE });
    return Response.json({ note: await noteView(id) }, { headers: NO_STORE });
  } catch (e) {
    if (e instanceof Response) return e;
    if (e instanceof Refused || e instanceof CloudReadOnly) return Response.json({ error: e.message }, { status: 400, headers: NO_STORE });
    throw e;
  }
}

/** Deletes a note; the tasks made from it stay. */
export async function DELETE(request: Request, ctx: RouteContext<"/api/mobile/notes/[id]">) {
  try {
    await guardMobileWrite(request);
    const id = await noteId(ctx);
    if (!id || !(await visibleNote(id)) || !(await repo.deleteNote(id))) return Response.json(GONE, { status: 404, headers: NO_STORE });
    return Response.json({ ok: true }, { headers: NO_STORE });
  } catch (e) {
    if (e instanceof Response) return e;
    if (e instanceof Refused || e instanceof CloudReadOnly) return Response.json({ error: e.message }, { status: 400, headers: NO_STORE });
    throw e;
  }
}
