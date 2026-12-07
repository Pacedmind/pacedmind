import { readPairCode } from "@/lib/pair-code";
import { changeRefusal } from "@/server/execute/plan";
import { addExecuteRemote, remoteOrigin } from "@/server/execute/remotes";

export const dynamic = "force-dynamic";

/**
 * Lets Execute's frame reach another computer (execute/remotes.ts), before it pairs with it: `{ code }` is the code
 * that computer shows (pair-code.ts), `{ address }` a pairing link or "host:port". Answers the origin, T3's code
 * when a code came, and whether the frame has to load again to reach it.
 */
export async function POST(request: Request) {
  const refusal = await changeRefusal(request);
  if (refusal) return refusal;
  const body = (await request.json().catch(() => null)) as { address?: unknown; code?: unknown } | null;
  if (typeof body?.code === "string") {
    const read = readPairCode(body.code);
    const origin = read && remoteOrigin(`http://${read.address}:${read.port}`);
    if (!read || !origin) return new Response("That isn't a code from another computer. Check it and try again.", { status: 400 });
    return Response.json({ origin, pairingCode: read.secret, added: addExecuteRemote(origin) });
  }
  const origin = typeof body?.address === "string" ? remoteOrigin(body.address) : null;
  if (!origin) return new Response("That isn't another computer's address.", { status: 400 });
  return Response.json({ origin, added: addExecuteRemote(origin) });
}
