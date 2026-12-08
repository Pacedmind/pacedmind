import { changeRefusal, setAreaComputer } from "@/server/execute/plan";

export const dynamic = "force-dynamic";

/** Makes one of the account's computers an area's computer, where Execute starts its threads by default (Area.deviceId). */
export async function POST(request: Request) {
  const refusal = await changeRefusal(request);
  if (refusal) return refusal;
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const areaId = typeof body?.areaId === "string" ? body.areaId : null;
  const deviceId = typeof body?.deviceId === "string" ? body.deviceId : body?.deviceId === null ? null : undefined;
  if (!areaId || deviceId === undefined) return new Response("Name the area and the computer.", { status: 400 });
  const problem = await setAreaComputer(areaId, deviceId).catch((e: unknown) => (e instanceof Error ? e.message : String(e)));
  return problem ? new Response(problem, { status: 409 }) : Response.json({ ok: true });
}
