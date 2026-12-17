import { NO_STORE, guardMobileWrite } from "@/server/mobile";
import { NoteProblem, noteView, tasksFromNote } from "@/server/notes";
import { Refused } from "@/server/store/shared";
import { CloudReadOnly } from "@/lib/billing";

export const dynamic = "force-dynamic";

/** Makes tasks from a note (tasksFromNote): one per open list item, else one from the whole note. Answers the note with them. */
export async function POST(request: Request, ctx: RouteContext<"/api/mobile/notes/[id]/tasks">) {
  try {
    await guardMobileWrite(request);
    const id = Number((await ctx.params).id);
    if (!Number.isSafeInteger(id) || id <= 0) return Response.json({ error: "No such note" }, { status: 404, headers: NO_STORE });
    const made = await tasksFromNote(id);
    return Response.json({ made: made.length, note: await noteView(id) }, { status: 201, headers: NO_STORE });
  } catch (e) {
    if (e instanceof Response) return e;
    if (e instanceof NoteProblem || e instanceof Refused || e instanceof CloudReadOnly) return Response.json({ error: e.message }, { status: 400, headers: NO_STORE });
    throw e;
  }
}
