import { NO_STORE, guardMobileRead, guardMobileWrite } from "@/server/mobile";
import { phoneAskToPair, phonePairState, phoneWithdraw } from "@/server/execute/phone";

export const dynamic = "force-dynamic";

/**
 * The phone asks one of your computers for its Execute (src/server/execute/phone.ts): `deviceId`, the X25519 public key
 * the phone made for it (base64url), a two-factor code when one is needed, and what the phone calls itself.
 */
export async function POST(request: Request) {
  try {
    await guardMobileWrite(request);
    const body = (await request.json().catch(() => null)) as { deviceId?: unknown; publicKey?: unknown; code?: unknown; name?: unknown } | null;
    const r = await phoneAskToPair(body?.deviceId, body?.publicKey, body?.code, body?.name);
    if ("error" in r) return Response.json({ error: r.error, needCode: !!r.needCode }, { status: r.needCode ? 403 : 409, headers: NO_STORE });
    return Response.json(r, { status: 201, headers: NO_STORE });
  } catch (e) {
    if (e instanceof Response) return e;
    throw e;
  }
}

/** What became of the request (?id=): waiting, the sealed answer only the phone opens, or why not. */
export async function GET(request: Request) {
  try {
    await guardMobileRead();
    return Response.json(await phonePairState(new URL(request.url).searchParams.get("id") ?? ""), { headers: NO_STORE });
  } catch (e) {
    if (e instanceof Response) return e;
    throw e;
  }
}

/** Takes the request (?id=) back while it waits. */
export async function DELETE(request: Request) {
  try {
    await guardMobileWrite(request);
    await phoneWithdraw(new URL(request.url).searchParams.get("id") ?? "");
    return new Response(null, { status: 204, headers: NO_STORE });
  } catch (e) {
    if (e instanceof Response) return e;
    throw e;
  }
}
