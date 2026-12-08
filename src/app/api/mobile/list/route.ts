import { NO_STORE, guardMobileRead, mobileList } from "@/server/mobile";

export const dynamic = "force-dynamic";

/** A list the mobile app shows natively: ?which=inbox or ?which=upcoming (src/server/mobile.ts). */
export async function GET(request: Request) {
  try {
    await guardMobileRead();
    const list = await mobileList(new URL(request.url).searchParams.get("which") ?? "");
    if (!list) return Response.json({ error: "There's no such list" }, { status: 404, headers: NO_STORE });
    return Response.json(list, { headers: NO_STORE });
  } catch (e) {
    if (e instanceof Response) return e;
    throw e;
  }
}
