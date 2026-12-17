import "server-only";
import fs from "node:fs";
import path from "node:path";
import * as repo from "@/server/repo";
import { dataDir } from "@/server/device";
import { changesPrompt, kickoffPrompt } from "@/server/launcher";
import { modelCatalogOf, type ModelCatalog, type ModelSelection } from "@/lib/agent-models";
import { askedFromOutside } from "@/lib/agent-names";
import { CloudReadOnly } from "@/lib/billing";
import { eachOnItsOwn } from "@/lib/each-on-its-own";
import { nudgeText } from "@/lib/recovery";
import { usageLimitsOf, type UsageLimits } from "@/lib/usage-limits";
import { AGENT_LABEL, MCP_NAME, isLiveSession, type AgentId, type Project, type Session, type Task } from "@/lib/types";
import {
  engineConfigNow, engineFollowsThreads, engineStatus, engineThread, ensureEngine, interruptThreadRun, launchThread, messageThread,
  projectFor, resumeAfterLimit, resumeThreadRun, t3Millis,
} from "./engine";
import { executeLinks, linkExecuteProject } from "./plan";

/*
 * A task's session as one of Execute's threads, started by this server without the window: for a session that a request
 * starts (an agent's over MCP, one from the web app or another computer, or one you allowed here), so it runs while
 * nobody is at this computer, with the model, thinking level and speed the task names. The task's Execute button still
 * opens a thread in the window for you to send.
 *
 * Such a session is a PacedMind session like a terminal one (its agent calls start_task with its id, and hands back with
 * finish_task), whose terminal is a thread of this computer's engine: this computer keeps which thread
 * (execute/task-threads.json), reports what the thread waits for as session events (syncTaskThreads), and sends
 * requested changes to the same thread.
 */

/** T3's driver for each agent. */
const DRIVER: Record<AgentId, string> = { claude: "claudeAgent", codex: "codex" };

/** The thinking level's option: Claude's `effort`, Codex's `reasoningEffort`, or one T3 marks as the reasoning control. */
const EFFORT_IDS = new Set(["effort", "reasoningEffort"]);
const OPTION = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,29}$/;

type Config = Awaited<ReturnType<typeof engineConfigNow>>;
type Provider = Config["providers"][number];
type ProviderModel = Provider["models"][number];
type Descriptor = NonNullable<NonNullable<ProviderModel["capabilities"]>["optionDescriptors"]>[number];

/** An account of Execute's the agent says isn't signed in (T3 asks it; unknown counts as signed in). */
const signedOut = (p: Provider) => p.auth.status === "unauthenticated";

/**
 * Execute's instance (account) of an agent here: a signed-in one, its default (instance id = driver) first, else any
 * enabled one, which a thread then can't use (`executeSelection` says so).
 */
const providersOf = (config: Config, agent: AgentId) =>
  config.providers.filter((p) => p.driver === DRIVER[agent] && p.enabled);

const canStart = (p: Provider) => p.installed && !signedOut(p) && p.models.some((m) => !m.isLegacy);

function providerOf(config: Config, agent: AgentId): Provider | null {
  const all = providersOf(config, agent);
  const first = (list: Provider[]) => list.find((p) => p.instanceId === DRIVER[agent]) ?? list[0] ?? null;
  return first(all.filter(canStart)) ?? first(all.filter((p) => !signedOut(p))) ?? first(all);
}

/** How to sign an agent's CLI in on its computer, for the message when Execute has no signed-in account of it. */
const SIGN_IN: Record<AgentId, string> = { claude: "claude auth login", codex: "codex login" };

/** Why a thread of `agent` can't start on this account here, or null. */
function signedOutError(agent: AgentId, provider: Provider): string | null {
  if (!signedOut(provider)) return null;
  const account = provider.displayName && provider.displayName !== AGENT_LABEL[agent] ? ` (Execute's account ${provider.displayName})` : "";
  return `${AGENT_LABEL[agent]} isn't signed in on this computer${account}. Sign in there with \`${SIGN_IN[agent]}\` in a terminal, or add a signed-in account in Execute's settings, then start it again.`;
}

const descriptors = (m: ProviderModel): Descriptor[] => [...(m.capabilities?.optionDescriptors ?? [])];
const effortOf = (m: ProviderModel) => descriptors(m).find((d) => d.type === "select" && (EFFORT_IDS.has(d.id) || d.role === "reasoning"));
const fastOf = (m: ProviderModel) => descriptors(m).find((d) => d.type === "boolean" && d.id === "fastMode");
const tierOf = (m: ProviderModel) => descriptors(m).find((d) => d.type === "select" && d.id === "serviceTier");

/** A model's speeds as PacedMind names them: fast mode on or off, or Codex's service tiers. */
function speedsOf(m: ProviderModel): { id: string; name: string }[] {
  const tier = tierOf(m);
  if (tier?.type === "select") return tier.options.filter((o) => OPTION.test(o.id)).map((o) => ({ id: o.id, name: o.label }));
  return fastOf(m) ? [{ id: "standard", name: "Standard" }, { id: "fast", name: "Fast (increased usage)" }] : [];
}

/**
 * The models Execute offers for an agent here, as PacedMind's catalog (its ids are T3's slugs), and the one a thread
 * gets when none is named. Null when Execute isn't running here (`start` starts it first) or has no such agent.
 */
export async function executeModels(agent: AgentId, start = false):
  Promise<{ catalog: ModelCatalog; defaultModel: string | null; resolve: (id: string) => string | null } | null> {
  if (start) await ensureEngine();
  if (engineStatus().state !== "ready") return null;
  const config = await engineConfigNow();
  const provider = providerOf(config, agent);
  if (!provider) return null;
  const modelsOf = (p: Provider) => p.models.filter((m) => !m.isLegacy).map((m) => {
    const effort = effortOf(m);
    return {
      id: m.slug, name: m.name,
      efforts: effort?.type === "select" ? effort.options.map((o) => o.id).filter((id) => OPTION.test(id)) : [],
      speeds: speedsOf(m),
    };
  });
  const accounts = [provider, ...providersOf(config, agent).filter((p) => p !== provider)]
    .filter(canStart).map((p) => ({ id: p.instanceId, name: p.displayName, models: modelsOf(p) }));
  const catalog = modelCatalogOf({
    checkedAt: new Date().toISOString(), available: provider.installed, models: modelsOf(provider),
    signedOut: signedOut(provider), accounts,
  })!;
  // Claude Code's own names (opus, sonnet…), which a task's model settings from its CLI's list have, are aliases here.
  return { catalog, defaultModel: defaultModel(config, provider)?.slug ?? null, resolve: (id) => findModel(provider, id)?.slug ?? null };
}

/**
 * How much of an agent's usage limits its account here has used, as Execute last checked (T3 asks the agent's account
 * every few minutes while it runs): numbers, labels and times only. Undefined while Execute isn't running here, and for
 * an agent it doesn't have.
 */
export async function executeLimits(agent: AgentId): Promise<UsageLimits | undefined> {
  if (engineStatus().state !== "ready") return undefined;
  const provider = providerOf(await engineConfigNow(), agent);
  const limits = provider?.usageLimits;
  if (!limits) return undefined;
  const unavailable = limits.unavailable
    ? limits.unavailable.reason === "unsupported" ? "the account doesn't say (an API key, say)" : "asking the account failed"
    : undefined;
  return usageLimitsOf({
    checkedAt: limits.checkedAt,
    windows: limits.windows.map((w) => ({ kind: w.kind, label: w.label, usedPercent: w.usedPercent, resetsAt: w.resetsAt, models: w.modelIds })),
    resets: limits.resetCredits?.availableCount,
    unavailable,
  });
}

/** The model a thread of this provider gets when none is named: T3's default model setting, else the provider's. */
function defaultModel(config: Config, provider: Provider): ProviderModel | null {
  const set = config.settings.defaultModelSelection;
  const fromSettings = set && set.instanceId === provider.instanceId ? findModel(provider, set.model) : null;
  return fromSettings ?? provider.models.find((m) => m.isDefault) ?? provider.models.find((m) => !m.isLegacy) ?? null;
}

/** A model by T3's slug, one of its aliases (Claude Code's `opus`, `sonnet`…) or its name, whatever the case. */
function findModel(provider: Provider, id: string): ProviderModel | null {
  const q = id.trim().toLowerCase();
  const plain = q.replace(/\[1m\]$/, "");
  const match = (m: ProviderModel) => [m.slug, ...(m.aliases ?? [])].some((x) => {
    const v = x.toLowerCase();
    return v === q || v === plain;
  });
  return provider.models.find(match)
    ?? provider.models.find((m) => [m.name, m.shortName].some((n) => n?.toLowerCase() === q)) ?? null;
}

type Selection = { instanceId: string; model: string; options?: { id: string; value: string | boolean }[] };

/**
 * What T3 gets for a thread of `agent` with the task's model settings (`want`, null for the defaults): the model, with
 * the thinking level and speed as that model's options, and the permissions T3's settings give new threads. Or why not.
 */
export async function executeSelection(agent: AgentId, want: ModelSelection | null, accountId?: string | null):
  Promise<{ selection: Selection; runtimeMode: string; label: string } | { error: string }> {
  const config = await engineConfigNow();
  const provider = accountId ? providersOf(config, agent).find((p) => p.instanceId === accountId) : providerOf(config, agent);
  if (accountId && !provider) return { error: "That Execute account is no longer available on this computer. Pick an account again." };
  if (!provider) return { error: `Execute has no ${AGENT_LABEL[agent]} on this computer. Turn it on in Execute's settings.` };
  if (!provider.installed) return { error: `Execute can't find ${AGENT_LABEL[agent]} on this computer.` };
  const out = signedOutError(agent, provider);
  if (out) return { error: out };
  const runtimeModes = provider.supportedRuntimeModes ?? [];
  const configured = config.settings.defaultRuntimeMode;
  const runtimeMode = !runtimeModes.length || runtimeModes.includes(configured) ? configured : runtimeModes[0];
  const named = want && want.model !== "default" ? want.model : null;
  const model = named ? findModel(provider, named) : defaultModel(config, provider);
  if (!model) {
    const ids = provider.models.filter((m) => !m.isLegacy).map((m) => m.slug);
    return { error: named ? `Execute has no ${AGENT_LABEL[agent]} model ${named} here. Its models: ${ids.join(", ") || "none"}.` : `Execute has no ${AGENT_LABEL[agent]} model here.` };
  }
  const options: { id: string; value: string | boolean }[] = [];
  // No model named: T3's default selection keeps its own options (its thinking level, say).
  const set = config.settings.defaultModelSelection;
  if (!named && set && set.instanceId === provider.instanceId && set.model === model.slug && Array.isArray(set.options)) {
    for (const o of set.options as { id: string; value: string | boolean }[]) options.push(o);
  }
  const put = (id: string, value: string | boolean) => {
    const at = options.findIndex((o) => o.id === id);
    if (at >= 0) options.splice(at, 1);
    options.push({ id, value });
  };
  if (want?.effort) {
    const effort = effortOf(model);
    if (effort?.type !== "select" || !effort.options.some((o) => o.id === want.effort)) {
      const levels = effort?.type === "select" ? effort.options.map((o) => o.id).join(", ") : "";
      return { error: `${model.name} in Execute has ${levels ? `the thinking levels ${levels}` : "no thinking levels to pick"}, not ${want.effort}.` };
    }
    put(effort.id, want.effort);
  }
  if (want?.speed) {
    const tier = tierOf(model);
    const fast = fastOf(model);
    if (tier?.type === "select" && tier.options.some((o) => o.id === want.speed)) put(tier.id, want.speed);
    else if (fast && (want.speed === "fast" || want.speed === "standard")) put(fast.id, want.speed === "fast");
    else return { error: `${model.name} in Execute has ${speedsOf(model).length ? `the speeds ${speedsOf(model).map((s) => s.id).join(", ")}` : "no speeds to pick"}, not ${want.speed}.` };
  }
  const level = options.find((o) => EFFORT_IDS.has(o.id))?.value;
  const fastOn = options.some((o) => o.id === "fastMode" && o.value === true);
  return {
    selection: { instanceId: provider.instanceId, model: model.slug, ...(options.length ? { options } : {}) },
    runtimeMode,
    label: [model.name, typeof level === "string" ? `thinking ${level}` : null, fastOn ? "fast" : null].filter(Boolean).join(" · "),
  };
}

/* ---------- which thread runs which session ---------- */

interface ThreadLink {
  sessionId: string;
  threadId: string;
  taskId: number;
  at: string;
  /**
   * What the thread was doing when this computer last looked (syncTaskThreads), so each change is said once: `sent`
   * from a message to it (the first one, or changes) until its run is seen, `settled` once its session isn't running
   * (handed back or closed), until changes send it back to the thread.
   */
  state?: ThreadState | "sent" | "settled";
  /** When the latest message went to the thread (ms): a turn that ended before it isn't the one it started. */
  sentAt?: number;
  /** The task's recovery reminded the agent to go on (once per round: changes sent to it start a new one). */
  nudged?: boolean;
  /** The usage limit (its reset time) the task's recovery already had T3 wait out. */
  waitedFor?: string;
}

const LINKS_LIMIT = 300;
const linksFile = () => path.join(dataDir(), "execute", "task-threads.json");

function readLinks(): ThreadLink[] {
  try {
    const raw = JSON.parse(fs.readFileSync(linksFile(), "utf8")) as unknown;
    return Array.isArray(raw) ? raw.filter((l): l is ThreadLink =>
      !!l && typeof l === "object" && typeof l.sessionId === "string" && typeof l.threadId === "string" && typeof l.taskId === "number") : [];
  } catch {
    return [];
  }
}

function writeLinks(links: ThreadLink[]) {
  fs.mkdirSync(path.dirname(linksFile()), { recursive: true });
  fs.writeFileSync(`${linksFile()}.tmp`, JSON.stringify(links.slice(-LINKS_LIMIT)));
  fs.renameSync(`${linksFile()}.tmp`, linksFile());
}

/** The Execute thread a session runs in on this computer, or null (a terminal session, or one that ran elsewhere). */
export const threadOfSession = (sessionId: string): string | null => readLinks().findLast((l) => l.sessionId === sessionId)?.threadId ?? null;

/* ---------- starting ---------- */

/**
 * Starts `session` (just created, for `task` in `folder`) as a new thread of this computer's engine, with the task's model
 * settings. The thread's T3 project is the folder's, put under the task's area when it isn't under one yet.
 */
export async function startTaskThread(session: Session, task: Task, project: Project | null, folder: string, accountId?: string | null):
  Promise<{ ok: true; threadId: string; label: string } | { ok: false; error: string }> {
  try {
    await ensureEngine();
    const status = engineStatus();
    if (status.state !== "ready") {
      return { ok: false, error: status.state === "failed" ? `Execute's engine stopped here: ${status.detail}` : "Execute's engine isn't running here yet. Open Execute once, then ask again." };
    }
    const own = task.modelSettings;
    if (own && own.agent !== session.agent) {
      return { ok: false, error: `${task.key}'s model settings are for ${AGENT_LABEL[own.agent]}. Pick a model for ${AGENT_LABEL[session.agent]}, or use the default.` };
    }
    const chosen = await executeSelection(session.agent, own, accountId);
    if ("error" in chosen) return { ok: false, error: chosen.error };
    const config = await engineConfigNow();
    const projectId = await projectFor(folder, project?.name ?? (path.basename(folder) || folder));
    const areaId = task.areaId ?? project?.areaId ?? null;
    const environmentId = String(config.environment.environmentId);
    if (areaId && !executeLinks().some((l) => l.environmentId === environmentId && l.projectId === projectId)) {
      await linkExecuteProject({ environmentId, projectId, areaId, planProjectId: task.projectId }).catch(() => null);
    }
    const threadId = await launchThread({
      key: `session-${session.id}`, projectId, title: `${task.key} · ${task.title}`.slice(0, 120), text: kickoffPrompt(task, session.id),
      modelSelection: chosen.selection, runtimeMode: chosen.runtimeMode,
      // An agent outside Execute asked for it over MCP: Execute's thread list marks it with a robot. Execute's own
      // agents' threads are part of their conversation, like the ones T3's own tools start.
      creationSource: askedFromOutside(session.requestedBy) ? "mcp" : "server",
    });
    writeLinks([
      ...readLinks().filter((l) => l.sessionId !== session.id),
      { sessionId: session.id, threadId, taskId: task.id, at: new Date().toISOString(), state: "sent", sentAt: Date.now() },
    ]);
    return { ok: true, threadId, label: chosen.label };
  } catch (e) {
    return { ok: false, error: `Execute couldn't start the thread: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/**
 * Sends a session that ran in a thread here back to it with what the user wrote (requestChanges in ops.ts already put it
 * on the report): the same thread, whose agent calls start_task to read it. False when there's no such thread any more.
 */
export async function messageTaskThread(session: Session, task: Task): Promise<boolean> {
  const threadId = threadOfSession(session.id);
  if (!threadId) return false;
  await ensureEngine();
  if (engineStatus().state !== "ready" || (engineFollowsThreads() && !engineThread(threadId))) return false;
  const sentAt = Date.now();
  await messageThread(threadId, changesPrompt(task, session.id), `changes-${session.id}-${sentAt}`);
  const links = readLinks();
  const link = links.find((l) => l.sessionId === session.id);
  if (link) {
    link.state = "sent";
    link.sentAt = sentAt;
    link.nudged = false;
    writeLinks(links);
  }
  return true;
}

/* ---------- going on, stopping ---------- */

/** What a thread's session can do next, or why not, in words for MCP and the window. */
export type ThreadControl = { ok: true; text: string } | { ok: false; error: string };

/** The text a session goes on with: T3's own, with whoever asked's message after it when there is one. */
const CONTINUE_TEXT = "Continue where you left off.";

/** Marks a link as just written to, so syncTaskThreads doesn't take the turn before it for the one it starts. */
function noteSent(sessionId: string, sentAt: number) {
  const links = readLinks();
  const link = links.find((l) => l.sessionId === sessionId);
  if (!link) return;
  link.state = "sent";
  link.sentAt = sentAt;
  writeLinks(links);
}

/** The session's thread as T3 has it now, or why there's none to act on. */
async function liveThread(session: Session): Promise<{ threadId: string; t: NonNullable<ReturnType<typeof engineThread>> } | { error: string }> {
  const threadId = threadOfSession(session.id);
  if (!threadId) {
    return {
      error: session.surface === "terminal"
        ? "That session runs in a terminal, which PacedMind can't type into. Answer it there, use request_changes once it hands back, or move_session to start it again in Execute."
        : "That session doesn't run in an Execute thread on this computer.",
    };
  }
  await ensureEngine();
  if (engineStatus().state !== "ready" || !engineFollowsThreads()) return { error: "Execute's engine isn't running on this computer yet. Try again in a minute." };
  const t = engineThread(threadId);
  if (!t) return { error: "The session's Execute thread is gone (archived or deleted). Close the session, or start a new one." };
  return { threadId, t };
}

/**
 * Goes on with a session that runs in a thread here: one stopped at a usage limit (at once if it has reset, else once
 * it does), one that was stopped or failed, or one whose turn ended without handing back. `message`, from whoever asked
 * (untrusted: the agent reads it, nothing runs it), goes with it; a session at work gets it after its turn.
 */
export async function continueTaskThread(session: Session, message?: string | null): Promise<ThreadControl> {
  if (!isLiveSession(session)) return { ok: false, error: "That session isn't running any more. Start a new one, or request changes to its last report." };
  const live = await liveThread(session);
  if ("error" in live) return { ok: false, error: live.error };
  const { threadId, t } = live;
  const who = AGENT_LABEL[session.agent];
  const note = message?.trim().slice(0, 4000) || "";
  const text = note ? `${CONTINUE_TEXT}\n\n${note}` : CONTINUE_TEXT;
  const key = `continue-${session.id}-${Date.now()}`;
  if (t.pendingRuntimeRequest && t.pendingRuntimeRequest.blocking !== false) {
    return { ok: false, error: `${who} waits for an answer in Execute (${String(t.pendingRuntimeRequest.kind ?? "a request")}). Answer it there, or with answer_question when it's a question.` };
  }
  if (t.status === "failed" && t.lastErrorClass === "usage_limit") {
    const reset = t.usageLimitResetAt ? Date.parse(String(t.usageLimitResetAt)) : NaN;
    if (Number.isFinite(reset) && reset > Date.now()) {
      if (!t.latestRunId) return { ok: false, error: `${who} is paused at its usage limit until ${new Date(reset).toISOString()}.` };
      await resumeAfterLimit(threadId, String(t.latestRunId), String(t.usageLimitResetAt), `wait-${session.id}-${reset}`);
      await repo.addSessionEvent(session.id, "limit", `${who} goes on by itself in Execute when its usage limit resets`);
      return { ok: true, text: `${who} is paused at its usage limit; Execute goes on with it by itself when the limit resets (${new Date(reset).toISOString()}).` };
    }
  }
  const sentAt = Date.now();
  const stopped = t.latestRunId && (t.status === "interrupted" || (t.status === "failed" && t.lastErrorClass === "usage_limit"));
  if (stopped) {
    try {
      await resumeThreadRun(threadId, String(t.latestRunId), text, key);
    } catch {
      // T3 resumes only from the thread's latest run: a newer message went in meanwhile. A plain message goes on too.
      await messageThread(threadId, text, key);
    }
  } else if (WORKING.has(String(t.status))) {
    if (!note) return { ok: true, text: `${who} is at work already.` };
    await messageThread(threadId, note, key);
    return { ok: true, text: `${who} is at work: it gets the message after its turn.` };
  } else {
    await messageThread(threadId, text, key);
  }
  noteSent(session.id, sentAt);
  await repo.addSessionEvent(session.id, "working", `Asked ${who} to go on in Execute${note ? `: ${note.replace(/\s+/g, " ").slice(0, 200)}` : ""}`);
  return { ok: true, text: `${who} goes on in Execute.` };
}

/** Stops the turn of a session that runs in a thread here (as Execute's Stop button). The session stays open. */
export async function stopTaskThread(session: Session): Promise<ThreadControl> {
  const live = await liveThread(session);
  if ("error" in live) return { ok: false, error: live.error };
  const { threadId, t } = live;
  const who = AGENT_LABEL[session.agent];
  if (!t.activeRunId) return { ok: true, text: `${who} isn't at work in Execute (${String(t.status)}): nothing to stop.` };
  await interruptThreadRun(threadId, String(t.activeRunId), `stop-${session.id}-${String(t.activeRunId)}`);
  await repo.addSessionEvent(session.id, "waiting", `${who} was stopped in Execute`);
  return { ok: true, text: `${who} was stopped. The session stays open: continue_session goes on with it, close_session ends it.` };
}

/** Whether a session runs in a thread here that PacedMind can go on with or stop. */
export const controlsHere = (session: Session) => !!threadOfSession(session.id);

/* ---------- what the threads do ---------- */

type ThreadState = "working" | "asks" | "limit" | "failed" | "idle" | "gone";

/** A thread's run statuses while its agent is at work. */
const WORKING: ReadonlySet<string> = new Set(["preparing", "starting", "running", "waiting"]);

/** A time from T3's shell (an Effect DateTime, or its text) in ms, or 0. */
const msOf = (value: unknown): number => t3Millis(value) || 0;

/**
 * What a thread does now, as T3's shell says, with when its latest run ended (ms, 0 if none); null while this server
 * doesn't follow the engine's threads.
 */
export function threadState(threadId: string): { state: ThreadState; detail: string; endedAt?: number } | null {
  if (!engineFollowsThreads()) return null;
  const t = engineThread(threadId);
  if (!t) return { state: "gone", detail: "" };
  if (t.pendingRuntimeRequest && t.pendingRuntimeRequest.blocking !== false) {
    return { state: "asks", detail: String(t.pendingRuntimeRequest.kind ?? "") };
  }
  if (t.usageLimitResetAt) return { state: "limit", detail: String(t.usageLimitResetAt) };
  if (t.status === "failed") return { state: "failed", detail: t.lastError ?? "" };
  if (t.status === "idle" || t.status === "completed" || t.status === "interrupted" || t.status === "cancelled" || t.status === "rolled_back") {
    return { state: "idle", detail: t.status, endedAt: msOf(t.latestRunCompletedAt) };
  }
  return { state: "working", detail: t.status };
}

/** A thread's state in words, for MCP's session lines; null when unknown here. */
export function threadStateText(sessionId: string): string | null {
  const threadId = threadOfSession(sessionId);
  if (!threadId) return null;
  const now = threadState(threadId);
  if (!now) return `Execute thread ${threadId}`;
  const words: Record<ThreadState, string> = {
    working: "the agent is at work", asks: `waits for your answer in Execute${now.detail ? ` (${now.detail})` : ""}`,
    limit: "paused at the usage limit", failed: `failed${now.detail ? `: ${now.detail.slice(0, 200)}` : ""}`,
    idle: "its turn ended", gone: "the thread is gone",
  };
  return `Execute thread ${threadId}: ${words[now.state]}`;
}

/**
 * Keeps the sessions running in threads here current with what their threads do, as session events (which notify you
 * when one needs you, like a terminal session's hooks): a question or permission it waits for, the usage limit, a
 * failure, a turn that ended without handing the task back, and going on after any of those. A thread that's gone ends
 * its session. Each change is said once (the link keeps the last state). One the database refuses for billing (the
 * session's workspace or the account is read-only) isn't said: the thread's next change is.
 */
export async function syncTaskThreads(): Promise<void> {
  if (!engineFollowsThreads()) return;
  const links = readLinks();
  let changed = false;
  await eachOnItsOwn(links, followThread);
  if (changed) writeLinks(links);

  async function followThread(link: (typeof links)[number]): Promise<void> {
    if (link.state === "gone" || link.state === "settled") return;
    const now = threadState(link.threadId);
    if (!now || now.state === link.state) return;
    // A message just went to the thread: until its run starts the thread is still idle from before. Two minutes at most,
    // in case a run came and went between two looks without T3 saying when it ended.
    if (link.state === "sent" && now.state === "idle" && (now.endedAt ?? 0) < (link.sentAt ?? 0) && Date.now() - (link.sentAt ?? 0) < 120_000) return;
    const s = await repo.getSession(link.sessionId);
    if (!s || !isLiveSession(s)) {
      link.state = "settled";
      changed = true;
      return;
    }
    const before = link.state;
    link.state = now.state;
    changed = true;
    const who = AGENT_LABEL[s.agent];
    // What the task asks its sessions to do by themselves when they get stuck (Task.recovery): fixed steps only.
    const recovery = now.state === "limit" || now.state === "idle" || now.state === "failed" ? (await repo.getTask(s.taskId))?.recovery : null;
    if (now.state === "limit" && recovery?.limit === "wait") {
      const t = engineThread(link.threadId);
      const resetAt = t?.usageLimitResetAt ? String(t.usageLimitResetAt) : "";
      if (t?.latestRunId && resetAt && link.waitedFor !== resetAt && !(t.limitRecovery?.autoResume && t.limitRecovery.resetAt === resetAt)) {
        try {
          await resumeAfterLimit(link.threadId, String(t.latestRunId), resetAt, `wait-${s.id}-${Date.parse(resetAt)}`);
          link.waitedFor = resetAt;
          await repo.addSessionEvent(s.id, "limit", `${who} paused at the usage limit in Execute, and goes on by itself when it resets (${resetAt})`);
          return;
        } catch (e) {
          if (e instanceof CloudReadOnly) throw e;
          console.error("[organizer] waiting out a usage limit", e);
        }
      }
    }
    if ((now.state === "idle" || now.state === "failed") && recovery?.stall === "nudge" && !link.nudged) {
      const task = await repo.getTask(s.taskId);
      if (task) {
        try {
          const sentAt = Date.now();
          await messageThread(link.threadId, nudgeText(task.key, s.id, MCP_NAME), `nudge-${s.id}-${sentAt}`);
          link.nudged = true;
          link.state = "sent";
          link.sentAt = sentAt;
          await repo.addSessionEvent(s.id, "working", `${who}'s turn in Execute ended without handing the task back. PacedMind reminded it once to go on`);
          return;
        } catch (e) {
          if (e instanceof CloudReadOnly) throw e;
          console.error("[organizer] reminding a session to go on", e);
        }
      }
    }
    if (now.state === "gone") {
      // Archived in Execute, or deleted: the session stays as it is until the user closes it.
      await repo.addSessionEvent(s.id, "waiting", `${who}'s Execute thread isn't in Execute's list any more (archived or deleted). Close the session if it's done with`);
    } else if (now.state === "asks") {
      await repo.addSessionEvent(s.id, "permission", `${who} waits for your answer in Execute${now.detail ? ` (${now.detail})` : ""}`);
    } else if (now.state === "limit") {
      await repo.addSessionEvent(s.id, "limit", `${who} paused at the usage limit in Execute`);
    } else if (now.state === "failed") {
      await repo.addSessionEvent(s.id, "error", `${who}'s turn failed in Execute${now.detail ? `: ${now.detail}` : ""}`.slice(0, 2000));
    } else if (now.state === "idle") {
      await repo.addSessionEvent(s.id, "waiting", `${who}'s turn in Execute ended without handing the task back`);
    } else if (now.state === "working" && before && before !== "sent") {
      await repo.addSessionEvent(s.id, "working", `${who} went on in Execute`);
    }
  }
}
