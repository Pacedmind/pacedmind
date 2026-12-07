import { executeRefusal, taskBrief } from "@/server/execute/plan";

export const dynamic = "force-dynamic";

/** A mentioned task as its agent gets it: its key, title and everything get_task says. */
export async function GET(_request: Request, { params }: RouteContext<"/api/execute/tasks/[id]">) {
  const refusal = await executeRefusal();
  if (refusal) return refusal;
  const { id } = await params;
  const brief = /^\d{1,12}$/.test(id) ? await taskBrief(Number(id)) : null;
  if (!brief) return new Response("No such task.", { status: 404 });
  return Response.json(brief, { headers: { "Cache-Control": "no-store" } });
}
