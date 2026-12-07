import { changeRefusal, publishThreadAreas } from "@/server/execute/plan";

export const dynamic = "force-dynamic";

/**
 * Which areas this computer's own threads are under, from Execute's thread list (`{ environmentId, links }`, links as
 * ExecLink without the environment), for the account's other computers to group them the same way (devices.execute_links).
 */
export async function POST(request: Request) {
  const refusal = await changeRefusal(request);
  if (refusal) return refusal;
  const body = (await request.json().catch(() => null)) as { environmentId?: unknown; links?: unknown } | null;
  if (typeof body?.environmentId !== "string" || !Array.isArray(body.links)) {
    return new Response("Say which engine and which links.", { status: 400 });
  }
  const links = body.links.slice(0, 1000).flatMap((l) => {
    const { projectId, areaId, planProjectId } = (l ?? {}) as Record<string, unknown>;
    return typeof projectId === "string" && typeof areaId === "string" && (planProjectId === null || typeof planProjectId === "string")
      ? [{ projectId, areaId, planProjectId }] : [];
  });
  try {
    const problem = await publishThreadAreas(body.environmentId, links);
    return problem ? new Response(problem, { status: 400 }) : Response.json({ ok: true });
  } catch (e) {
    return new Response(e instanceof Error ? e.message : String(e), { status: 502 });
  }
}
