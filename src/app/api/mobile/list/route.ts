import { NO_STORE, guardMobileRead, mobileDays, mobileList, mobileTimeline } from "@/server/mobile";

export const dynamic = "force-dynamic";

/**
 * A list the mobile app shows natively (src/server/mobile.ts): ?which=inbox, ?which=upcoming, ?which=timeline, or
 * ?which=days&from=YYYY-MM-DD&count=7 for Calendar.
 */
export async function GET(request: Request) {
  try {
    await guardMobileRead();
    const params = new URL(request.url).searchParams;
    const which = params.get("which") ?? "";
    const list = which === "days" ? await mobileDays(params.get("from") ?? "", Number(params.get("count") ?? 7))
      : which === "timeline" ? await mobileTimeline()
        : await mobileList(which);
    if (!list) return Response.json({ error: "There's no such list" }, { status: 404, headers: NO_STORE });
    return Response.json(list, { headers: NO_STORE });
  } catch (e) {
    if (e instanceof Response) return e;
    throw e;
  }
}
