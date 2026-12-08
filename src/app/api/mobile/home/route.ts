import { NO_STORE, guardMobileRead, mobileHome, timing } from "@/server/mobile";

export const dynamic = "force-dynamic";

/**
 * The mobile app's Home: today's tasks and calendar, what the agents wait for you about, the Inbox's size
 * (src/server/mobile.ts). Server-Timing says where the time went: the sign-in check, then each round of queries.
 */
export async function GET() {
  try {
    const start = performance.now();
    await guardMobileRead();
    const marks: [string, number][] = [["auth", performance.now() - start]];
    const home = await mobileHome(marks);
    return Response.json(home, { headers: { ...NO_STORE, "Server-Timing": timing(marks) } });
  } catch (e) {
    if (e instanceof Response) return e;
    throw e;
  }
}
