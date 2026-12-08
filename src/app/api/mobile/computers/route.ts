import { NO_STORE, guardMobileRead } from "@/server/mobile";
import { phoneComputers } from "@/server/execute/phone";

export const dynamic = "force-dynamic";

/** Your computers for the mobile app's Agents tab: which share their Execute, where, and whether asking takes a code. */
export async function GET() {
  try {
    await guardMobileRead();
    return Response.json({ computers: await phoneComputers() }, { headers: NO_STORE });
  } catch (e) {
    if (e instanceof Response) return e;
    throw e;
  }
}
