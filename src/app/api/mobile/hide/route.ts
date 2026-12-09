import { NO_STORE, guardMobileWrite, mobileHide } from "@/server/mobile";

export const dynamic = "force-dynamic";

/**
 * Puts a project or an area aside from the phone, or back: `{ kind: "project" | "area", id, hidden }` (mobileHide).
 * Settings → Hidden areas and projects brings it back on any computer.
 */
export async function POST(request: Request) {
  try {
    await guardMobileWrite(request);
    const body = (await request.json().catch(() => null)) as { kind?: unknown; id?: unknown; hidden?: unknown } | null;
    if (!body || (body.kind !== "project" && body.kind !== "area") || typeof body.id !== "string" || typeof body.hidden !== "boolean") {
      return Response.json({ error: "Say what to hide." }, { status: 400, headers: NO_STORE });
    }
    const done = await mobileHide(body.kind, body.id, body.hidden);
    if (!done) return Response.json({ error: `That ${body.kind} isn't here anymore.` }, { status: 410, headers: NO_STORE });
    return Response.json(done, { headers: NO_STORE });
  } catch (e) {
    if (e instanceof Response) return e;
    throw e;
  }
}
