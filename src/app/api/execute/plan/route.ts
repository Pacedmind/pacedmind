import type { ExecLink } from "@/lib/execute";
import { accountExecuteLinks, executeAreas, executeLinks, executeRefusal } from "@/server/execute/plan";

export const dynamic = "force-dynamic";

/**
 * The areas Execute's thread list groups its threads by, in the plan's order (ExecArea), and the T3 projects linked to
 * them (ExecLink): one link per T3 project, this computer's own where it has one, else what the account's other
 * computers give for their threads. A thread started here on another computer is linked both here and there, and the
 * new-thread menu lists every link as a place, so without this it offered that folder twice.
 */
export async function GET() {
  const refusal = await executeRefusal();
  if (refusal) return refusal;
  const [areas, elsewhere] = await Promise.all([executeAreas(), accountExecuteLinks()]);
  const links = new Map<string, ExecLink>();
  for (const link of [...elsewhere, ...executeLinks()]) {
    const key = `${link.environmentId}\n${link.projectId}`;
    links.delete(key);
    links.set(key, link);
  }
  return Response.json({ areas, links: [...links.values()] }, { headers: { "Cache-Control": "no-store" } });
}
