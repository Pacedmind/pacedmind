import { executeRefusal, findTasks } from "@/server/execute/plan";

export const dynamic = "force-dynamic";

/** Open tasks matching `q` (a key, a number or words of the title), for the composer's # and @ (ExecTask). */
export async function GET(request: Request) {
  const refusal = await executeRefusal();
  if (refusal) return refusal;
  const q = new URL(request.url).searchParams.get("q") ?? "";
  return Response.json({ tasks: await findTasks(q.slice(0, 200)) }, { headers: { "Cache-Control": "no-store" } });
}
