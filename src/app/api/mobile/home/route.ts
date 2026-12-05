import { NO_STORE, guardMobileRead, mobileHome } from "@/server/mobile";

export const dynamic = "force-dynamic";

/** The mobile app's Home: today's tasks and calendar, sessions waiting for you, the Inbox's size (src/server/mobile.ts). */
export async function GET() {
  try {
    await guardMobileRead();
    return Response.json(await mobileHome(), { headers: NO_STORE });
  } catch (e) {
    if (e instanceof Response) return e;
    throw e;
  }
}
