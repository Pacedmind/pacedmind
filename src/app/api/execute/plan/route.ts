import { accountExecuteLinks, executeAreas, executeLinks, executeRefusal } from "@/server/execute/plan";

export const dynamic = "force-dynamic";

/**
 * The areas Execute's thread list groups its threads by, in the plan's order (ExecArea), and the T3 projects linked to
 * them (ExecLink): this computer's own links, after those the account's other computers give for their threads.
 */
export async function GET() {
  const refusal = await executeRefusal();
  if (refusal) return refusal;
  const [areas, elsewhere] = await Promise.all([executeAreas(), accountExecuteLinks()]);
  return Response.json({ areas, links: [...elsewhere, ...executeLinks()] }, { headers: { "Cache-Control": "no-store" } });
}
