import { changeRefusal } from "@/server/execute/plan";
import { addExecuteRemote, remoteOrigin } from "@/server/execute/remotes";

export const dynamic = "force-dynamic";

/**
 * Lets Execute's frame reach another computer (execute/remotes.ts), before it pairs with it: `{ address }` is the
 * pairing link or "host:port". Answers the origin, and whether the frame has to load again to reach it.
 */
export async function POST(request: Request) {
  const refusal = await changeRefusal(request);
  if (refusal) return refusal;
  const body = (await request.json().catch(() => null)) as { address?: unknown } | null;
  const origin = typeof body?.address === "string" ? remoteOrigin(body.address) : null;
  if (!origin) return new Response("That isn't another computer's address.", { status: 400 });
  return Response.json({ origin, added: addExecuteRemote(origin) });
}
