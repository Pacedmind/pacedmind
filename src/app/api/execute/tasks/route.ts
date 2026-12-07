import { executeRefusal, findTasks } from "@/server/execute/plan";

export const dynamic = "force-dynamic";

/**
 * Open tasks matching `q` (a key, a number or words of the title), for the composer's # (ExecTask); `area`, the area of
 * the thread's folder, puts its tasks first.
 */
export async function GET(request: Request) {
  const refusal = await executeRefusal();
  if (refusal) return refusal;
  const params = new URL(request.url).searchParams;
  const q = params.get("q") ?? "";
  const area = params.get("area")?.slice(0, 100) || null;
  return Response.json({ tasks: await findTasks(q.slice(0, 200), area) }, { headers: { "Cache-Control": "no-store" } });
}
