import { deviceConfig } from "@/server/device";
import { askComputerForFolder, changeRefusal, linkExecuteProject, saveFolder, setAreaComputer } from "@/server/execute/plan";

export const dynamic = "force-dynamic";

/**
 * Puts the T3 project a new thread starts in under an area (and one of its projects): ExecLink. With `save`, the folder
 * also becomes this computer's workspace of the area or folder of the project, as Settings would make it; with `save`
 * and `deviceId` of another computer, that computer is asked to use it (a folder request you allow there). With
 * `computer`, that computer (or null, none) becomes the area's computer.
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
  const save = body?.save as { kind?: unknown; folder?: unknown; deviceId?: unknown } | undefined;
  let asked = false;
  if (save) {
    const folder = text(save.folder);
    const kind = save.kind === "area" || save.kind === "project" ? save.kind : null;
    const id = kind === "project" ? planProjectId : areaId;
    if (!folder || !kind || !id) return new Response("Name the folder and what it's for.", { status: 400 });
    const elsewhere = text(save.deviceId);
    const problem = elsewhere ? await askComputerForFolder(elsewhere, kind, id, folder) : await saveFolder(kind, id, folder);
    if (problem) return new Response(problem, { status: 409 });
    asked = !!elsewhere && elsewhere !== deviceConfig().deviceId;
  }
  const problem = await linkExecuteProject({ environmentId, projectId, areaId, planProjectId });
  if (problem) return new Response(problem, { status: 409 });
  // The area's computer comes with the folder chosen for it: the thread starts whether or not that could be saved.
  let computerProblem: string | null = null;
  if (body && "computer" in body) {
    computerProblem = await setAreaComputer(areaId, text(body.computer)).catch((e: unknown) => (e instanceof Error ? e.message : String(e)));
    if (computerProblem) console.warn(`[execute] The area's computer wasn't saved: ${computerProblem}`);
  }
  return Response.json({ ok: true, asked, computerProblem });
}
