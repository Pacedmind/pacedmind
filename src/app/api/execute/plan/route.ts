import { executeAreas, executeLinks, executeRefusal } from "@/server/execute/plan";

export const dynamic = "force-dynamic";

/** The areas Execute's thread list groups its threads by, in the plan's order (ExecArea), and the T3 projects linked to them (ExecLink). */
export async function GET() {
  const refusal = await executeRefusal();
  if (refusal) return refusal;
  return Response.json({ areas: await executeAreas(), links: executeLinks() }, { headers: { "Cache-Control": "no-store" } });
}
