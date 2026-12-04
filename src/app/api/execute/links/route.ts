import { changeRefusal, linkExecuteProject, saveFolder } from "@/server/execute/plan";

export const dynamic = "force-dynamic";

/**
 * Puts the T3 project a new thread starts in under an area (and one of its projects): ExecLink. With `save`, the folder
 * also becomes this computer's workspace of the area or folder of the project, as Settings would make it.
 */
export async function POST(request: Request) {
  const refusal = await changeRefusal(request);
  if (refusal) return refusal;
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const text = (v: unknown) => (typeof v === "string" ? v : null);
  const environmentId = text(body?.environmentId);
  const projectId = text(body?.projectId);
  const areaId = text(body?.areaId);
  const planProjectId = text(body?.planProjectId);
  if (!environmentId || !projectId || !areaId) return new Response("Name the project and the area.", { status: 400 });
  const save = body?.save as { kind?: unknown; folder?: unknown } | undefined;
  if (save) {
    const folder = text(save.folder);
    const kind = save.kind === "area" || save.kind === "project" ? save.kind : null;
    const id = kind === "project" ? planProjectId : areaId;
    if (!folder || !kind || !id) return new Response("Name the folder and what it's for.", { status: 400 });
    const problem = await saveFolder(kind, id, folder);
    if (problem) return new Response(problem, { status: 409 });
  }
  const problem = await linkExecuteProject({ environmentId, projectId, areaId, planProjectId });
  return problem ? new Response(problem, { status: 409 }) : Response.json({ ok: true });
}
