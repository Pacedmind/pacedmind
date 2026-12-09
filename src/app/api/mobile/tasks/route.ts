import { NO_STORE, guardMobileRead, guardMobileWrite, mobileCreate, mobileNewTaskOptions } from "@/server/mobile";

export const dynamic = "force-dynamic";

/** What the phone's new task offers under Advanced: places, labels, computers and their models (mobileNewTaskOptions). */
export async function GET() {
  try {
    await guardMobileRead();
    return Response.json(await mobileNewTaskOptions(), { headers: NO_STORE });
  } catch (e) {
    if (e instanceof Response) return e;
    throw e;
  }
}

/**
 * A new task from the phone: the quick add's text ("call Anna friday 10:00 !high #work", the planner's own parser),
 * with what Advanced set (mobileCreate). Without a day it's planned for today, as on the Today page.
 */
export async function POST(request: Request) {
  try {
    await guardMobileWrite(request);
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== "object" || Array.isArray(body)) return Response.json({ error: "Write what to add" }, { status: 400 });
    const made = await mobileCreate(body);
    if (!made.ok) return Response.json({ error: made.error }, { status: 400, headers: NO_STORE });
    return Response.json({ task: made.task }, { status: 201, headers: NO_STORE });
  } catch (e) {
    if (e instanceof Response) return e;
    throw e;
  }
}
