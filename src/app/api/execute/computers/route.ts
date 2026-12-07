import { executeRefusal } from "@/server/execute/plan";
import { accountComputers } from "@/server/execute/pairing";

export const dynamic = "force-dynamic";

/** The account's other computers for Execute's Run on menu (ExecuteAccountComputer): where each shares its Execute. */
export async function GET() {
  const refusal = await executeRefusal();
  if (refusal) return refusal;
  try {
    return Response.json({ computers: await accountComputers() }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return new Response(e instanceof Error ? e.message : String(e), { status: 502 });
  }
}
