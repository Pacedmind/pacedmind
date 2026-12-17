import { NO_STORE, guardMobileWrite, mobileEventChange, mobileEventDelete } from "@/server/mobile";
import { Refused } from "@/server/store/shared";
import { CloudReadOnly } from "@/lib/billing";

export const dynamic = "force-dynamic";

const GONE = { error: "That activity is no longer in the calendar" };
const eventId = async (ctx: RouteContext<"/api/mobile/events/[id]">) => Number((await ctx.params).id);

/**
 * Changes an activity from the phone's calendar: `{ occurrence, title?, start?, end? }`, where `occurrence` is the
 * start the phone was given for the day it shows (mobileEventChange). A weekly one changes every week.
 */
export async function POST(request: Request, ctx: RouteContext<"/api/mobile/events/[id]">) {
  try {
    await guardMobileWrite(request);
    const input = (await request.json().catch(() => null)) as { occurrence?: unknown; title?: unknown; start?: unknown; end?: unknown } | null;
    const text = (v: unknown) => v === undefined || typeof v === "string";
    if (!input || typeof input.occurrence !== "string" || !text(input.title) || !text(input.start) || !text(input.end)
      || (input.title === undefined && input.start === undefined && input.end === undefined)) {
      return Response.json({ error: "Say occurrence and what to change: title, start or end" }, { status: 400, headers: NO_STORE });
    }
    const done = await mobileEventChange(await eventId(ctx), input.occurrence, {
      ...(typeof input.title === "string" ? { title: input.title } : {}),
      ...(typeof input.start === "string" ? { start: input.start } : {}),
      ...(typeof input.end === "string" ? { end: input.end } : {}),
    });
    if (!done) return Response.json(GONE, { status: 410, headers: NO_STORE });
    if (!done.ok) return Response.json({ error: done.error }, { status: 400, headers: NO_STORE });
    return Response.json({ ok: true }, { headers: NO_STORE });
  } catch (e) {
    if (e instanceof Response) return e;
    if (e instanceof Refused || e instanceof CloudReadOnly) return Response.json({ error: e.message }, { status: 400, headers: NO_STORE });
    throw e;
  }
}

/** Deletes an activity, every time it comes: `{ occurrence }` names the day the phone showed it on. */
export async function DELETE(request: Request, ctx: RouteContext<"/api/mobile/events/[id]">) {
  try {
    await guardMobileWrite(request);
    const input = (await request.json().catch(() => null)) as { occurrence?: unknown } | null;
    if (!input || typeof input.occurrence !== "string") return Response.json({ error: "Say occurrence" }, { status: 400, headers: NO_STORE });
    const done = await mobileEventDelete(await eventId(ctx), input.occurrence);
    if (!done) return Response.json(GONE, { status: 410, headers: NO_STORE });
    return Response.json(done, { headers: NO_STORE });
  } catch (e) {
    if (e instanceof Response) return e;
    if (e instanceof Refused || e instanceof CloudReadOnly) return Response.json({ error: e.message }, { status: 400, headers: NO_STORE });
    throw e;
  }
}
