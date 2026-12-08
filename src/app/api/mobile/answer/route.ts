import { NO_STORE, guardMobileWrite } from "@/server/mobile";
import { answerAsk } from "@/server/asks";

export const dynamic = "force-dynamic";

/**
 * Your answer, from the phone, to what a running session's agent asks (a permission or a question): `{ id, answer,
 * code? }`. As from the web app, only where its computer takes answers from elsewhere, and with a current two-factor
 * code (answerAsk).
 */
export async function POST(request: Request) {
  try {
    await guardMobileWrite(request);
    const body = (await request.json().catch(() => null)) as { id?: unknown; answer?: unknown; code?: unknown } | null;
    const id = typeof body?.id === "string" ? body.id : "";
    const answer = typeof body?.answer === "string" ? body.answer : "";
    const code = typeof body?.code === "string" ? body.code.slice(0, 20) : "";
    const r = await answerAsk(id, answer, code);
    if (!r.ok) return Response.json({ error: r.error, needCode: !!r.needCode }, { status: r.needCode ? 403 : 409, headers: NO_STORE });
    return Response.json({ message: r.message ?? null }, { headers: NO_STORE });
  } catch (e) {
    if (e instanceof Response) return e;
    throw e;
  }
}
