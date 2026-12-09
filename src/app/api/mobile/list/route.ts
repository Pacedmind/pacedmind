import {
  NO_STORE, guardMobileRead, mobileAreaTodos, mobileDays, mobileList, mobileProject, mobileProjects, mobileSessions, mobileTimeline,
} from "@/server/mobile";

export const dynamic = "force-dynamic";

/**
 * A list the mobile app shows natively (src/server/mobile.ts): ?which=inbox, ?which=upcoming, ?which=timeline,
 * ?which=days&from=YYYY-MM-DD&count=7 for Calendar, ?which=sessions, ?which=projects, ?which=project&id=<id>, or
 * ?which=todos&id=<area id> for an area's to-dos.
 * An unknown list is a 404 (what an older server says about the newer ones, so the phone shows the planner's page);
 * a project that isn't there (deleted or hidden) is a 410.
 */
export async function GET(request: Request) {
  try {
    await guardMobileRead();
    const params = new URL(request.url).searchParams;
    const which = params.get("which") ?? "";
    if (which === "todos") {
      const todos = await mobileAreaTodos(params.get("id") ?? "");
      if (!todos) return Response.json({ error: "That area isn't here anymore." }, { status: 410, headers: NO_STORE });
      return Response.json(todos, { headers: NO_STORE });
    }
    if (which === "project") {
      const project = await mobileProject(params.get("id") ?? "");
      if (!project) return Response.json({ error: "That project isn't here anymore." }, { status: 410, headers: NO_STORE });
      return Response.json(project, { headers: NO_STORE });
    }
    const list = which === "days" ? await mobileDays(params.get("from") ?? "", Number(params.get("count") ?? 7))
      : which === "timeline" ? await mobileTimeline()
        : which === "sessions" ? await mobileSessions()
          : which === "projects" ? await mobileProjects()
            : await mobileList(which);
    if (!list) return Response.json({ error: "There's no such list" }, { status: 404, headers: NO_STORE });
    return Response.json(list, { headers: NO_STORE });
  } catch (e) {
    if (e instanceof Response) return e;
    throw e;
  }
}
