import { deviceConfig } from "@/server/device";
import { askComputerForFolder, changeRefusal, saveFolder } from "@/server/execute/plan";

export const dynamic = "force-dynamic";

/**
 * Makes folders the folders of an area's projects (Execute's suggestion of the area's subfolders that match them): this
 * computer's setting, as Settings makes it, or, with `deviceId` of another of your computers, asked of that computer (a
 * folder request each, which you allow there). At most 50 at once.
 */
export async function POST(request: Request) {
  const refusal = await changeRefusal(request);
  if (refusal) return refusal;
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const list = Array.isArray(body?.folders) ? (body.folders as unknown[]) : null;
  if (!list || list.length === 0 || list.length > 50) return new Response("Name up to 50 folders.", { status: 400 });
  const elsewhere = typeof body?.deviceId === "string" ? body.deviceId : null;
  const problems: string[] = [];
  for (const item of list) {
    const entry = item as { projectId?: unknown; folder?: unknown } | null;
    const id = typeof entry?.projectId === "string" ? entry.projectId : null;
    const folder = typeof entry?.folder === "string" ? entry.folder : null;
    if (!id || !folder) return new Response("Name each project and its folder.", { status: 400 });
    const problem = elsewhere ? await askComputerForFolder(elsewhere, "project", id, folder) : await saveFolder("project", id, folder);
    if (problem) problems.push(problem);
  }
  if (problems.length === list.length) return new Response(problems[0], { status: 409 });
  return Response.json({ ok: true, asked: !!elsewhere && elsewhere !== deviceConfig().deviceId, problems });
}
