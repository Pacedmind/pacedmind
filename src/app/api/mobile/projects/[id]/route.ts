import { NO_STORE, guardMobileWrite, mobileDeleteProject } from "@/server/mobile";
import { Refused } from "@/server/store/shared";
import { CloudReadOnly } from "@/lib/billing";

export const dynamic = "force-dynamic";

/** Deletes a project from the phone (mobileDeleteProject): its tasks stay in its area, and the answer says how many. */
export async function DELETE(request: Request, ctx: RouteContext<"/api/mobile/projects/[id]">) {
  try {
    await guardMobileWrite(request);
    const done = await mobileDeleteProject((await ctx.params).id);
    if (!done) return Response.json({ error: "That project isn't here anymore." }, { status: 410, headers: NO_STORE });
    return Response.json(done, { headers: NO_STORE });
  } catch (e) {
    if (e instanceof Response) return e;
    if (e instanceof Refused || e instanceof CloudReadOnly) return Response.json({ error: e.message }, { status: 400, headers: NO_STORE });
    throw e;
  }
}
