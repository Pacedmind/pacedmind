import "server-only";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import * as repo from "../repo";
import { thisDevice } from "../devices";
import { askForFolder, type FolderTarget } from "../folder-requests";
import { usesCloud } from "../scope";
import { MODE } from "../supabase";
import { deviceConfig } from "../device";
import { executeHere } from "../execute/here";
import { REMOTE_START_LABEL } from "@/lib/from-elsewhere";
import type { ModelCatalog } from "@/lib/agent-models";
import { limitsText } from "@/lib/usage-limits";
import { AGENT_LABEL, APP_LABEL, deviceOnline, type AgentId, type AgentTools, type Device } from "@/lib/types";
import { areaRef, fail, findArea, findProject, findTask, plural, projectRef, taskRef, tool } from "./common";

/*
 * The user's computers over MCP: what each has and does (list_computers), and folders on them (set_folder). Sessions on
 * them are start_session's (agents.ts). Nothing here changes a computer by itself: a folder is only asked for, and the
 * computer sets it once the user allows it there (folder-requests.ts).
 */

/** PacedMind Cloud's MCP server (the hosted app) knows no computer of its own: every one is elsewhere. */
const HOSTED = MODE === "web";

/**
 * The account's signed-in computers, this one first with what it found itself (fresher than its entry's copy); without
 * an account, this one alone (its id is ""). `hereId` is this computer's, or null in the hosted app and before this
 * computer joined the account's list.
 */
export async function computers(): Promise<{ list: Device[]; hereId: string | null }> {
  if (HOSTED) return { list: (await repo.listDevices()).filter((d) => !d.revokedAt), hereId: null };
  const me = await thisDevice();
  if (!(await usesCloud())) return { list: [me], hereId: me.id };
  const all = (await repo.listDevices()).filter((d) => !d.revokedAt);
  return me.id ? { list: [me, ...all.filter((d) => d.id !== me.id)], hereId: me.id } : { list: all, hereId: null };
}

/**
 * A computer by its id or name (whatever the case, or the start of one name), or a failure that lists them. A computer
 * signed in again is a new entry with the same name: of those, one online, else the one seen last.
 */
export function findComputer(query: string, list: Device[]): Device {
  const q = query.trim().toLowerCase();
  const byId = list.find((d) => d.id === query.trim());
  if (byId) return byId;
  const now = Date.now();
  const best = (named: Device[]) => [...named].sort((a, b) => Number(deviceOnline(b, now)) - Number(deviceOnline(a, now))
    || (b.lastSeenAt ?? "").localeCompare(a.lastSeenAt ?? ""))[0];
  const exact = list.filter((d) => d.name.toLowerCase() === q);
  if (exact.length) return best(exact);
  const start = list.filter((d) => d.name.toLowerCase().startsWith(q));
  if (start.length && new Set(start.map((d) => d.name.toLowerCase())).size === 1) return best(start);
  fail(list.length
    ? `No computer named ${query}. The user's computers: ${[...new Set(list.map((d) => d.name))].join(", ")}.`
    : "None of the user's computers is signed in to PacedMind.");
}

/** When a computer was last there, in words. */
function seen(d: Device, now: number): string {
  if (deviceOnline(d, now)) return "online";
  if (!d.lastSeenAt) return "not seen yet";
  const min = Math.round((now - Date.parse(d.lastSeenAt)) / 60_000);
  return min < 120 ? `last seen ${min} min ago` : min < 48 * 60 ? `last seen ${Math.round(min / 60)} h ago` : `last seen ${d.lastSeenAt.slice(0, 10)}`;
}

/** What a computer does with a session you ask it for (start_session with `computer`). */
export function sessionsText(d: Device, here: boolean): string {
  if (here) {
    const where = executeHere() ? " They run as threads in Execute here, in the task's folder." : "";
    const setting = deviceConfig().agentStart;
    const answers = deviceConfig().agentAnswers
      ? " You may answer its sessions' questions (answer_question)."
      : " Its sessions' questions are the user's to answer.";
    if (setting === "off") return `Refuses the sessions agents ask for here (the user changes that in Settings → This computer → General → Your agents).${answers}`;
    if (setting === "auto") return `Starts the sessions you ask for here right away, with the model you pick; one in the agent's cloud waits for the user.${where}${answers}`;
    return `Sessions you ask for here wait for the user to allow them in PacedMind on this computer (to let them start right away, the user sets Your agents to Start in Settings → This computer → General).${where}${answers}`;
  }
  if (d.remoteStart === "off") return "Refuses sessions asked for from elsewhere.";
  if (d.remoteCode) {
    return "Takes sessions from elsewhere only with the user's two-factor code, so you can't ask it: the user starts them there, " +
      "or switches its Two-factor code off in PacedMind on that computer (Settings → General).";
  }
  return d.remoteStart === "auto"
    ? "Starts the sessions you ask for right away (one in the agent's cloud waits for the user there)."
    : "Asks the user there before a session you ask for starts.";
}

/** One agent on a computer: its CLI and sign-in, its desktop app, and what its sessions get besides PacedMind. */
function agentText(agent: AgentId, t: AgentTools): string {
  if (!t.cli && !t.app) return `${AGENT_LABEL[agent]}: not found`;
  const parts: string[] = [];
  if (t.cli) {
    const how = [t.login.method, t.login.plan].filter(Boolean).join(", ");
    const login = t.login.state === "in" ? `, signed in${how ? ` (${how})` : ""}` : t.login.state === "out" ? ", not signed in" : "";
    parts.push(`CLI ${t.cli.version}${login}`);
  }
  if (t.app) parts.push(`${APP_LABEL[agent]}${t.app.version ? ` ${t.app.version}` : ""}`);
  const x = t.extras;
  if (x) {
    parts.push(x.mcp.length ? `MCP servers: ${x.mcp.join(", ")}` : "no other MCP servers");
    if (x.account?.length) parts.push(`claude.ai connectors: ${x.account.join(", ")}`);
    if (x.plugins.length) parts.push(`plugins: ${x.plugins.join(", ")}`);
    if (x.skills) parts.push(plural(x.skills, "skill"));
  }
  return `${AGENT_LABEL[agent]}: ${parts.join(" · ")}`;
}

/**
 * The models a computer's agent offers for a session (start_session's model, effort and speed): its id, name, the
 * thinking levels and speeds it takes. `where` says what lists them.
 */
function modelsText(agent: AgentId, catalog: ModelCatalog | undefined, where: string, defaultModel: string | null = null): string | null {
  if (!catalog?.available || !catalog.models.length) return null;
  const models = catalog.models.map((m) => {
    const parts = [
      m.name !== m.id ? m.name : null, m.id === defaultModel ? "default" : null,
      m.efforts.length ? `thinking ${m.efforts.join("/")}` : null, m.speeds.length ? `speed ${m.speeds.map((x) => x.id).join("/")}` : null,
    ].filter(Boolean);
    return `${m.id}${parts.length ? ` (${parts.join("; ")})` : ""}`;
  });
  return `${AGENT_LABEL[agent]} models${where}: ${models.join(" · ")}`;
}

/** The models of each agent here: Execute's where Execute runs the sessions, else what the CLI said. */
async function modelsHere(d: Device): Promise<Record<AgentId, string | null>> {
  const out: Record<AgentId, string | null> = { claude: null, codex: null };
  for (const agent of ["claude", "codex"] as const) {
    const execute = executeHere() ? await import("../execute/launch").then((m) => m.executeModels(agent)).catch(() => null) : null;
    out[agent] = execute
      ? modelsText(agent, execute.catalog, " (in Execute)", execute.defaultModel)
      : modelsText(agent, d.agents[agent]?.models, executeHere() ? " (its CLI's: Execute, which runs sessions here, isn't running yet, and start_session checks its own list)" : "");
  }
  return out;
}

/** The models another computer's agent offers: Execute's where Execute runs its sessions there, else its CLI's. */
export function modelsThere(d: Device, agent: AgentId): string | null {
  const t = d.agents[agent];
  return t?.execute?.available ? modelsText(agent, t.execute, " (in Execute)") : modelsText(agent, t?.models, "");
}

/** How much of an agent's usage limits its account used on a computer, as that computer last said; null when unknown. */
export function limitsLine(d: Device, agent: AgentId, now = Date.now()): string | null {
  const l = d.agents[agent]?.limits;
  const text = limitsText(l, new Date(now));
  if (!l || !text) return null;
  const age = Math.round((now - Date.parse(l.checkedAt)) / 60_000);
  return `${AGENT_LABEL[agent]} usage limits: ${text}${age > 30 ? ` (as of ${age < 120 ? `${age} min` : `${Math.round(age / 60)} h`} ago)` : ""}`;
}

const PLATFORM = { windows: "Windows", macos: "macOS", linux: "Linux" } as const;

function computerText(d: Device, here: boolean, now: number, models: Record<AgentId, string | null>): string {
  const head = [
    `${d.name}${d.id ? ` (id ${d.id})` : ""}`, PLATFORM[d.platform], here ? "this computer" : seen(d, now), d.isDefault ? "default" : null,
    d.appVersion ? `PacedMind ${d.appVersion}` : null,
  ].filter(Boolean).join(" · ");
  const lines = [
    sessionsText(d, here),
    here ? null : `From elsewhere: ${REMOTE_START_LABEL[d.remoteStart]}${d.remoteCode ? ", with a two-factor code" : ", without a code"}.`,
    d.checkedAt ? agentText("claude", d.agents.claude) : "Hasn't looked for Claude Code and Codex yet.",
    models.claude,
    limitsLine(d, "claude", now),
    d.checkedAt ? agentText("codex", d.agents.codex) : null,
    models.codex,
    limitsLine(d, "codex", now),
  ].filter(Boolean);
  return `${head}\n${lines.map((l) => `- ${l}`).join("\n")}`;
}

export function registerComputerTools(server: McpServer) {
  tool(server, "list_computers", {
    title: "List computers",
    description:
      "The user's computers with the PacedMind desktop app: online or when last seen, the default one" + (HOSTED ? "" : " and this one") +
      "; what each has of Claude Code and Codex (the CLI and its sign-in, the desktop app, MCP servers, claude.ai connectors, plugins, skills); the models each agent can run there, with their thinking levels and speeds (start_session's model, effort and speed); how much of each agent's usage limits its account there has used, with when they reset and how fast they filled lately (get_usage has the history); and what it does with a session you ask it for (start_session with `computer`). Read only: the user changes these in PacedMind on each computer.",
    input: z.object({}),
    kind: "read",
  }, async () => {
    const { list, hereId } = await computers();
    if (!list.length) return "None of the user's computers is signed in to PacedMind yet. Sessions run on a computer with the PacedMind desktop app.";
    const now = Date.now();
    const intro = HOSTED ? "" : !(await usesCloud()) ? "Without an account there's only this computer.\n\n" : "";
    const texts = await Promise.all(list.map(async (d) => {
      const here = !HOSTED && d.id === hereId;
      const models = here ? await modelsHere(d) : {
        claude: modelsThere(d, "claude"), codex: modelsThere(d, "codex"),
      };
      return computerText(d, here, now, models);
    }));
    return intro + texts.join("\n\n");
  });

  tool(server, "set_folder", {
    title: "Set a folder on a computer",
    description:
      "Ask to use a folder on one of the user's computers for a project (its folder), an area (its workspace, which its projects without a folder of their own share) or a task (its own folder): where agent sessions for it start on that computer. Folders are each computer's own settings, so this only asks: the user allows it in PacedMind on that computer, which first checks that the folder is there. The folder is an absolute path on that computer.",
    input: z.object({
      project: projectRef.optional(),
      area: areaRef.optional(),
      task: taskRef.optional(),
      folder: z.string().min(1).max(1000).describe("The folder's absolute path on that computer"),
      computer: z.string().max(200).optional()
        .describe(HOSTED ? "The computer's name or id (list_computers); without it, the only one signed in" : "The computer's name or id (list_computers); without it, this computer"),
    }),
    kind: "create",
    openWorld: true,
  }, async ({ project, area, task, folder, computer }) => {
    const named = [project, area, task].filter((x) => x !== undefined);
    if (named.length !== 1) fail("Name one of project, area or task.");
    let target: FolderTarget;
    let label: string;
    if (project !== undefined) {
      const p = await findProject(project);
      target = { kind: "project", id: p.id };
      label = `the project ${p.name}`;
    } else if (area !== undefined) {
      const a = await findArea(area);
      target = { kind: "area", id: a.id };
      label = `the area ${a.name}'s workspace`;
    } else {
      const t = await findTask(task!);
      target = { kind: "task", id: String(t.id) };
      label = t.key;
    }
    const path = folder.trim();
    const { list, hereId } = await computers();

    // This computer: it checks the folder now, and asks the user in its window.
    if (!HOSTED && (!computer || findComputer(computer, list).id === hereId)) {
      const asked = await askForFolder(target, path, "agent", null);
      if (typeof asked === "string") fail(asked);
      return `Asked the user to use ${path} for ${label} on this computer: PacedMind shows it in its window, and sets it once they allow it (within 30 minutes). Tell the user to look at PacedMind; don't ask again.`;
    }

    // Another computer: it checks the folder when it sees the request, and asks the user there.
    if (!HOSTED && !(await usesCloud())) fail("Without an account there's only this computer.");
    let d: Device;
    if (computer) d = findComputer(computer, list);
    else if (list.length === 1) d = list[0];
    else fail(list.length ? `Which computer? ${list.map((x) => x.name).join(", ")}.` : "None of the user's computers is signed in to PacedMind.");
    await repo.createFolderRequest({ deviceId: d.id, target, folder: path, via: "agent" });
    return `Asked ${d.name} to use ${path} for ${label}. It waits for the user to allow it in PacedMind on ${d.name} (up to a day)` +
      `${deviceOnline(d) ? "" : `; ${d.name} hasn't been online in the last few minutes`}. That computer checks the folder is there first. Tell the user; don't ask again.`;
  });
}
