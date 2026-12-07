import { changeRefusal } from "@/server/execute/plan";
import { askToPair, pairAnswer, withdrawPair } from "@/server/execute/pairing";

export const dynamic = "force-dynamic";

const ID = /^[0-9a-f-]{36}$/i;

/**
 * Pairing with another of your computers' Execute through the account (execute/pairing.ts), from Execute's frame only:
 * - `{ ask, code? }`: asks that computer (its id), with a two-factor code when it needs one. Answers `{ id }`, or
 *   `{ error, needCode }`.
 * - `{ answer }`: what became of that request (ExecutePairAnswer); once it's sent, the pairing link to pair with.
 * - `{ withdraw }`: takes back a request still waiting.
 * POST throughout, since an answer carries a one-time pairing code.
 */
export async function POST(request: Request) {
  const refusal = await changeRefusal(request);
  if (refusal) return refusal;
  const body = (await request.json().catch(() => null)) as { ask?: unknown; code?: unknown; answer?: unknown; withdraw?: unknown } | null;
  const id = (v: unknown) => (typeof v === "string" && ID.test(v) ? v : null);
  const headers = { "Cache-Control": "no-store" };
  try {
    if (id(body?.ask)) {
      const code = typeof body?.code === "string" ? body.code.slice(0, 32) : null;
      return Response.json(await askToPair(id(body?.ask)!, code), { headers });
    }
    if (id(body?.answer)) return Response.json(await pairAnswer(id(body?.answer)!), { headers });
    if (id(body?.withdraw)) {
      await withdrawPair(id(body?.withdraw)!);
      return Response.json({ ok: true }, { headers });
    }
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 502, headers });
  }
  return new Response("Say which computer or request.", { status: 400 });
}
