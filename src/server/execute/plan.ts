import "server-only";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import * as repo from "@/server/repo";
import { dataDir, deviceConfig } from "@/server/device";
import { usesCloud } from "@/server/scope";
import { describeTask, isOpen, names } from "@/server/mcp/common";
import { MODE, authState } from "@/server/supabase";
import { nextStep } from "@/server/auth-flow";
import { computerAccessProblem } from "@/server/computer-access";
import { folderProblem } from "@/server/folders";
import { linkFolder, linkWorkspace } from "@/server/project-links";
import { deviceOnline } from "@/lib/types";
import type { ExecArea, ExecComputer, ExecLink, ExecTask, ExecTaskBrief, ExecuteThreadAreas } from "@/lib/execute";

/**
 * What Execute's UI (the fork of T3's web app) reads from the plan: the areas, which group its threads, and the
 * tasks it mentions. Only the desktop app's window, signed in, with computer access: as /api/execute/events.
 */
export async function executeRefusal(): Promise<Response | null> {
  if (MODE !== "desktop") return new Response("Execute runs in the desktop app.", { status: 404 });
  const state = await authState();
  if (state && nextStep(state)) return new Response("Sign in first.", { status: 401 });
  const access = await computerAccessProblem();
  return access ? new Response(access, { status: 403 }) : null;
}

/**
 * For what changes something: as executeRefusal, and only from PacedMind's own pages (Execute's frame). The page's
 * origin is checked against the Host it asked (which the proxy holds to 127.0.0.1 or localhost), not `request.url`,
 * whose origin the development server builds its own way and refused Execute's own frame.
 */
export async function changeRefusal(request: Request): Promise<Response | null> {
  const origin = request.headers.get("origin");
  let from: string | null = null;
  try {
    from = origin ? new URL(origin).host : null;
  } catch {
    from = null;
  }
  const site = request.headers.get("sec-fetch-site");
  if (!from || from !== request.headers.get("host") || (site && site !== "same-origin")) {
    return new Response("Not from PacedMind's window.", { status: 403 });
  }
  return executeRefusal();
}

/**
 * The folder PacedMind used to keep for an area's threads when the area had no workspace on this computer, in its data
 * folder. It's no longer offered (you choose the area's folder); threads started there still go under the area.
 */
function threadsFolder(areaId: string): string {
  const name = /^[\w-]{1,80}$/.test(areaId) ? areaId : createHash("sha256").update(areaId).digest("hex").slice(0, 32);
  return path.join(dataDir(), "execute", "areas", name);
}

/** The areas in the plan's order, each with its projects, its computer and the folders on this computer whose threads are its own. */
export async function executeAreas(): Promise<ExecArea[]> {
  const [areas, projects] = await Promise.all([repo.listAreas(), repo.listProjects()]);
  return [...areas].sort((a, b) => a.sort - b.sort).map((a) => {
    const mine = projects.filter((p) => p.areaId === a.id).sort((x, y) => x.sort - y.sort);
    const folders = [...new Set([...(a.folder ? [a.folder] : []), threadsFolder(a.id), ...mine.flatMap((p) => (p.folder ? [p.folder] : []))])];
    return {
      id: a.id, name: a.name, color: a.color, icon: a.icon, picture: a.picture, workspace: a.folder, deviceId: a.deviceId, folders,
      projects: mine.map((p) => ({ id: p.id, name: p.name, folder: p.folder })),
    };
  });
}

/**
 * Makes `deviceId` an area's computer, where Execute starts its threads by default (null: none). Only one of the
 * account's computers; without an account there's only this one, and the area names none.
 */
export async function setAreaComputer(areaId: string, deviceId: string | null): Promise<string | null> {
  const area = (await repo.listAreas()).find((a) => a.id === areaId);
  if (!area) return "That area is gone.";
  if (area.workspaceId) return "A team workspace's area runs on each member's own computers.";
  if (!(await usesCloud())) return null;
  if (deviceId && !(await repo.listDevices()).some((d) => d.id === deviceId && !d.revokedAt)) return "That computer isn't signed in to your account.";
  await repo.updateArea(area.id, { deviceId });
  return null;
}

/**
 * Asks another of your computers to use a folder for an area (its workspace) or one of its projects: a folder request,
 * which that computer shows in its window and sets once you allow it there, as set_folder's. Why it couldn't, or null.
 */
export async function askComputerForFolder(deviceId: string, kind: "area" | "project", id: string, folder: string): Promise<string | null> {
  if (!(await usesCloud())) return "Without an account there's only this computer.";
  if (deviceId === deviceConfig().deviceId) return saveFolder(kind, id, folder);
  if (!folder.trim() || folder.length > 1000) return "Name the folder.";
  const device = (await repo.listDevices()).find((d) => d.id === deviceId && !d.revokedAt);
  if (!device) return "That computer isn't signed in to your account.";
  await repo.createFolderRequest({ deviceId, target: { kind, id }, folder: folder.trim(), via: "desktop" });
  return null;
}

/** Makes `folder` this computer's workspace of an area or folder of a project, as Settings does. Why it couldn't, or null. */
export async function saveFolder(kind: "area" | "project", id: string, folder: string): Promise<string | null> {
  const problem = folderProblem(folder);
  if (problem) return `Can't use ${folder}: ${problem}`;
  if (kind === "area") {
    const area = (await repo.listAreas()).find((a) => a.id === id);
    return area ? linkWorkspace(area, folder) : "That area is gone.";
  }
  const project = await repo.getProject(id);
  if (!project) return "That project is gone.";
  await linkFolder(project, folder);
  return null;
}

// Which area (and project) each T3 project belongs to: a file in Execute's part of the data folder, as T3's projects
// are this computer's view of its machines.
const LINKS_LIMIT = 1000;
const ID = /^[\w.:-]{1,128}$/;
const linksFile = () => path.join(dataDir(), "execute", "links.json");

export function executeLinks(): ExecLink[] {
  try {
    const raw = JSON.parse(fs.readFileSync(linksFile(), "utf8")) as unknown;
    return Array.isArray(raw) ? raw.filter((l): l is ExecLink =>
      !!l && typeof l === "object" && ID.test(l.environmentId) && ID.test(l.projectId) && typeof l.areaId === "string"
      && (l.planProjectId === null || typeof l.planProjectId === "string")) : [];
  } catch {
    return [];
  }
}

const g = globalThis as typeof globalThis & {
  __pacedmindAccountLinks?: { device: string | null; at: number; rows: { deviceId: string; areas: ExecuteThreadAreas }[] };
  __pacedmindThreadAreasSent?: { device: string; key: string; at: number };
};

/** What the account's computers say about their threads and folders (devices.execute_links), read at most every 20 seconds. */
async function accountThreadAreas(): Promise<{ deviceId: string; areas: ExecuteThreadAreas }[]> {
  if (!(await usesCloud())) return [];
  const me = deviceConfig().deviceId;
  const cached = g.__pacedmindAccountLinks;
  if (cached && cached.device === me && Date.now() - cached.at < 20_000) return cached.rows;
  const rows = await repo.listExecuteThreadAreas().catch(() => []);
  g.__pacedmindAccountLinks = { device: me, at: Date.now(), rows };
  return rows;
}

/**
 * Where the account's other computers say their own threads are (devices.execute_links), as links: a thread on another
 * computer then goes under the same area here. Nothing without an account.
 */
export async function accountExecuteLinks(): Promise<ExecLink[]> {
  const me = deviceConfig().deviceId;
  return (await accountThreadAreas()).filter((r) => r.deviceId !== me).flatMap((r) => r.areas.links.map((l) => ({
    environmentId: r.areas.environment, projectId: l.project, areaId: l.area, planProjectId: l.planProject,
  })));
}

/**
 * The account's computers for Execute's new-thread menu: each one's engine and its folders for areas and their
 * projects, as it says (ids only). Nothing without an account: there's only this computer.
 */
export async function executeComputers(): Promise<ExecComputer[]> {
  if (!(await usesCloud())) return [];
  const me = deviceConfig().deviceId;
  const [devices, rows] = await Promise.all([repo.listDevices().catch(() => []), accountThreadAreas()]);
  const said = new Map(rows.map((r) => [r.deviceId, r.areas]));
  // One per computer, as Settings → Computers folds them: each sign-in is an entry of its own, so a computer signed in
  // again has earlier ones under the same name and system. This computer's entry, else the one whose Execute said
  // where its folders are, else the latest seen.
  const seen = (d: (typeof devices)[number]) => Date.parse(d.lastSeenAt ?? d.createdAt) || 0;
  const groups = new Map<string, (typeof devices)[number][]>();
  for (const d of devices) {
    if (d.revokedAt) continue;
    const key = `${d.name.trim().toLowerCase()}|${d.platform}`;
    groups.set(key, [...(groups.get(key) ?? []), d]);
  }
  return [...groups.values()].map((entries) => {
    const best = [...entries].sort((x, y) =>
      Number(y.id === me) - Number(x.id === me) || Number(said.has(y.id)) - Number(said.has(x.id)) || seen(y) - seen(x))[0]!;
    const here = best.id === me;
    const a = here ? null : said.get(best.id);
    return {
      deviceId: best.id, deviceIds: entries.map((d) => d.id), name: best.name, here, online: here || deviceOnline(best),
      environmentId: a?.environment ?? null,
      homes: (a?.homes ?? []).map((h) => ({ projectId: h.project, areaId: h.area, planProjectId: h.planProject })),
    };
  });
}

/**
 * This computer says which areas its own threads are under (its engine's projects, as Execute's thread list placed them
 * here: by link or by folder), for the account's other computers. Ids only, of areas and projects it can see. Written
 * when it changes, and every half hour.
 */
export async function publishThreadAreas(
  environmentId: string, given: { projectId: string; areaId: string; planProjectId: string | null }[],
): Promise<string | null> {
  if (!ID.test(environmentId)) return "That isn't Execute's engine.";
  if (!(await usesCloud())) return null;
  const device = deviceConfig().deviceId;
  if (!device) return null;
  const [areas, projects] = await Promise.all([repo.listAreas(), repo.listProjects()]);
  const areaIds = new Set(areas.map((a) => a.id));
  const projectArea = new Map(projects.map((p) => [p.id, p.areaId]));
  const links = given.filter((l) => ID.test(l.projectId) && areaIds.has(l.areaId)).slice(0, 500).map((l) => ({
    project: l.projectId, area: l.areaId,
    planProject: l.planProjectId && projectArea.get(l.planProjectId) === l.areaId ? l.planProjectId : null,
  }));
  // Its folders for areas and their projects, as its engine's projects, so the others start a thread there by them. An
  // area whose computer this is gets its folder's T3 project made, if it has none yet.
  const homes: { project: string; area: string; planProject: string | null }[] = [];
  const { engineProjectOf, projectFor } = await import("./engine");
  for (const a of areas) {
    if (!a.folder || a.workspaceId) continue;
    const id = engineProjectOf(a.folder) ?? (a.deviceId === device ? await projectFor(a.folder, a.name).catch(() => null) : null);
    if (id && ID.test(id)) homes.push({ project: id, area: a.id, planProject: null });
  }
  for (const p of projects) {
    if (!p.folder || !p.areaId || !areaIds.has(p.areaId)) continue;
    const id = engineProjectOf(p.folder);
    if (id && ID.test(id)) homes.push({ project: id, area: p.areaId, planProject: p.id });
  }
  const said = { environment: environmentId, links, homes: homes.slice(0, 500) };
  const key = JSON.stringify(said);
  const sent = g.__pacedmindThreadAreasSent;
  if (sent && sent.device === device && sent.key === key && Date.now() - sent.at < 30 * 60_000) return null;
  try {
    await repo.saveExecuteThreadAreas(device, said);
  } catch {
    // An account database from before homes (20261208130000_area_computer.sql) takes the links alone.
    await repo.saveExecuteThreadAreas(device, { environment: environmentId, links });
  }
  g.__pacedmindThreadAreasSent = { device, key, at: Date.now() };
  return null;
}

/** Puts a T3 project under an area (and one of its projects), replacing what it was under. Why it couldn't, or null. */
export async function linkExecuteProject(link: ExecLink): Promise<string | null> {
  if (!ID.test(link.environmentId) || !ID.test(link.projectId)) return "That isn't a project of Execute's.";
  const area = (await repo.listAreas()).find((a) => a.id === link.areaId);
  if (!area) return "That area is gone.";
  if (link.planProjectId !== null) {
    const project = await repo.getProject(link.planProjectId);
    if (!project || project.areaId !== area.id) return "That project isn't in the area.";
  }
  const links = executeLinks().filter((l) => l.environmentId !== link.environmentId || l.projectId !== link.projectId);
  const next = [...links, { environmentId: link.environmentId, projectId: link.projectId, areaId: area.id, planProjectId: link.planProjectId }];
  fs.mkdirSync(path.dirname(linksFile()), { recursive: true });
  fs.writeFileSync(linksFile(), JSON.stringify(next.slice(-LINKS_LIMIT)));
  return null;
}

/**
 * Open tasks for the composer's #: by key (WRK-12), number (12) or words of the title. With `areaId` (the area of the
 * thread's folder), that area's tasks come first, after an exact key.
 */
export async function findTasks(query: string, areaId: string | null = null): Promise<ExecTask[]> {
  const [tasks, n] = await Promise.all([repo.listTasks(), names()]);
  const q = query.trim().toLowerCase();
  const number = /^\d+$/.test(q) ? q : null;
  const rank = (t: (typeof tasks)[number]): number => {
    if (!q) return 0;
    const key = t.key.toLowerCase();
    const title = t.title.toLowerCase();
    if (key === q || (number && key.endsWith(`-${number}`))) return 4;
    if (key.startsWith(q)) return 3;
    if (title.startsWith(q)) return 2;
    if (q.split(/\s+/).every((word) => title.includes(word) || key.includes(word))) return 1;
    return -1;
  };
  const areaOf = (t: (typeof tasks)[number]) => t.areaId ?? (t.projectId ? n.projects.get(t.projectId)?.areaId ?? null : null);
  const here = (t: (typeof tasks)[number]) => Number(!!areaId && areaOf(t) === areaId);
  return tasks.filter(isOpen)
    .map((t) => ({ t, r: rank(t) }))
    .filter(({ r }) => r >= 0)
    .sort((a, b) => Number(b.r === 4) - Number(a.r === 4) || here(b.t) - here(a.t) || b.r - a.r
      || Number(b.t.status === "progress") - Number(a.t.status === "progress") || b.t.updatedAt.localeCompare(a.t.updatedAt))
    .slice(0, 20)
    .map(({ t }) => ({ id: t.id, key: t.key, title: t.title, place: n.place(t), status: t.status, areaId: areaOf(t) }));
}

/**
 * A task as its agent gets it: in a mention (`text`, everything get_task says), and for a thread started from the
 * task's Execute button (`start`: where it belongs, its own folder on this computer, and the first message).
 */
export async function taskBrief(id: number): Promise<ExecTaskBrief | null> {
  const task = await repo.getTask(id);
  if (!task || !(await repo.isTaskVisible(task))) return null;
  const project = task.projectId ? await repo.getProject(task.projectId) : null;
  const details = await describeTask(task);
  const text = [
    `PacedMind task ${task.key}, mentioned in this message. You can read and update it with PacedMind's MCP tools.`,
    "",
    details,
  ].join("\n");
  const prompt = [
    `Work on PacedMind task ${task.key}: ${task.title}`,
    "",
    "Its details are below. Keep the task current with PacedMind's MCP tools as you go (sub-tasks, progress), and tell me what you did when it's done.",
    "",
    details,
  ].join("\n");
  return {
    key: task.key, title: task.title, text,
    start: { areaId: task.areaId ?? project?.areaId ?? null, planProjectId: task.projectId, folder: task.folder, prompt },
  };
}
