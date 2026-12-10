import "server-only";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";
import {
  AuthAccessWriteScope, AuthStandardClientScopes, CLIENT_CAPABILITIES_QUERY_PARAM, ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION, ORCHESTRATION_V2_WS_METHODS as V2, SETTINGS_SECRET_REFERENCES_CAPABILITY, WS_METHODS, WsRpcGroup,
  type AuthAccessSnapshot, type OrchestrationV2ShellSnapshot, type ProjectId, type ProviderInstanceConfig, type ProviderInstanceId,
  type ServerConfig,
} from "./t3/contracts/index.ts";
import { applyShellStreamEvent } from "./t3/client-runtime/shellReducer.ts";
import { activeDir, computerMcp, prepareComputerUse, syncOverlayHost } from "./computer";
import { EXECUTE_TOKEN_ENV, withAgentArgs } from "./agent-args";
import { t3ServerPath } from "./here";
import { agentCommandFor, dataDir, executeToken } from "@/server/device";
import { codexOffPath } from "@/server/devices";
import { agentEnv } from "@/server/shell";
import type { ExecEngine } from "@/lib/execute";
import type { AgentId } from "@/lib/types";

/**
 * Execute's engine: T3 Code's server (MIT, github.com/pingdotgg/t3code), which runs the agent threads, started by
 * PacedMind's server on this computer. Execute's UI (PacedMind's fork of T3's web app, src/app/execute-app) talks
 * to it with the session this module issues; this module keeps its own connection to follow T3's projects and
 * to tell the page when the engine is ready or failed.
 *
 * T3 listens on 127.0.0.1 on a port of its own, keeps its data in `t3/` in PacedMind's data folder (not the
 * user's own ~/.t3), and lets in only sessions issued with T3's own CLI as the computer's user. Where T3's server
 * is: `ORGANIZER_T3_SERVER`, its `bin.mjs` (run with this Node) or its `t3` executable. Until PacedMind ships one,
 * that's a development setting: `npm run desktop` builds T3's server from Execute's checkout (scripts/execute-ui.mjs)
 * unless .env.local names one, and records it in the app it installs (`execute-engine.json`, passed on by
 * desktop/main.mjs).
 */

type Client = Effect.Success<ReturnType<typeof makeClient>>;
const makeClient = () => RpcClient.make(WsRpcGroup);

interface Engine {
  status: ExecEngine;
  starting: Promise<void> | null;
  child: ChildProcess | null;
  origin: string | null;
  token: string | null;
  scope: Scope.Closeable | null;
  client: Client | null;
  config: ServerConfig | null;
  shell: OrchestrationV2ShellSnapshot | null;
  shellFiber: Fiber.Fiber<unknown, unknown> | null;
  settingsFiber: Fiber.Fiber<unknown, unknown> | null;
  listeners: Set<() => void>;
  log: string[];
}

const g = globalThis as typeof globalThis & { __pacedmindExecute?: Engine };
const engine: Engine = (g.__pacedmindExecute ??= {
  status: { state: "missing" }, starting: null, child: null, origin: null, token: null, scope: null, client: null,
  config: null, shell: null, shellFiber: null, settingsFiber: null, listeners: new Set(), log: [],
});

/** How to run T3's CLI here, or null when this computer has none set. */
function t3Command(): { file: string; pre: string[] } | null {
  const where = t3ServerPath();
  if (!where) return null;
  return /\.(c|m)?js$/i.test(where) ? { file: process.execPath, pre: [where] } : { file: where, pre: [] };
}

const baseDir = () => path.join(dataDir(), "t3");

/**
 * T3 and the agents it starts get the user's environment, never PacedMind's own variables, plus Execute's token for
 * PacedMind's MCP server (agent-args.ts), which Codex reads from there. T3 runs Codex as `codex`
 * unless its settings name another binary; where PacedMind found Codex's CLI off the PATH (on Windows, inside the Codex
 * app, whose folder changes with each update), that folder goes last on T3's PATH, so whatever the PATH had wins.
 */
async function t3Env(): Promise<NodeJS.ProcessEnv> {
  const env: NodeJS.ProcessEnv = { ...agentEnv(), T3CODE_NO_BROWSER: "1", [EXECUTE_TOKEN_ENV]: executeToken() };
  // In the desktop app this server runs as Electron's Node; T3's server has to as well.
  if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = "1";
  const codex = await codexOffPath().catch(() => null);
  const dir = codex && path.isAbsolute(codex) ? path.dirname(codex) : null;
  if (dir && !dir.includes(path.delimiter)) {
    const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
    env[key] = env[key] ? `${env[key]}${path.delimiter}${dir}` : dir;
  }
  return env;
}

function note(line: string) {
  engine.log.push(line.trimEnd());
  if (engine.log.length > 200) engine.log.splice(0, engine.log.length - 200);
}

function changed() {
  for (const fn of engine.listeners) fn();
}

const freePort = () => new Promise<number>((resolve, reject) => {
  const server = net.createServer();
  server.once("error", reject);
  server.listen(0, "127.0.0.1", () => {
    const { port } = server.address() as net.AddressInfo;
    server.close(() => resolve(port));
  });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Runs T3's CLI to the end, for its output. */
async function runCli(args: string[]) {
  const cmd = t3Command();
  if (!cmd) throw new Error("T3 isn't set up on this computer.");
  const env = await t3Env();
  return new Promise<string>((resolve, reject) => {
    execFile(cmd.file, [...cmd.pre, ...args], { env, windowsHide: true, timeout: 60_000 }, (err, stdout, stderr) => {
      if (err) reject(new Error(stderr.trim() || err.message));
      else resolve(stdout);
    });
  });
}

/**
 * Starts T3's server once and signs in to it. Safe to call on every request. After a failure it stays stopped,
 * with what went wrong on the page, until `retryEngine()` (the page's Try again): starting again on every
 * request would hide the failure behind "Starting…".
 */
export function ensureEngine(): Promise<void> {
  if (engine.client || engine.status.state === "failed") return engine.starting ?? Promise.resolve();
  if (!t3Command()) {
    engine.status = { state: "missing" };
    return Promise.resolve();
  }
  return (engine.starting ??= start().catch((e: unknown) => fail(e instanceof Error ? e.message : String(e)))
    .finally(() => { engine.starting = null; }));
}

/** Starts T3's server again after it failed or stopped. */
export function retryEngine(): Promise<void> {
  if (engine.status.state === "failed") engine.status = { state: "missing" };
  return ensureEngine();
}

function fail(detail: string) {
  note(`PacedMind: ${detail}`);
  console.error(`Execute: ${detail}`);
  stop();
  engine.status = { state: "failed", detail, log: engine.log.slice(-40) };
  changed();
}

async function start() {
  const cmd = t3Command()!;
  engine.status = { state: "starting" };
  changed();
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  fs.mkdirSync(baseDir(), { recursive: true });
  const env = await t3Env();
  const child = spawn(cmd.file, [...cmd.pre, "serve", "--mode", "desktop", "--host", "127.0.0.1", "--port", String(port), "--base-dir", baseDir(), "--no-browser"], {
    env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
  });
  engine.child = child;
  child.stdout?.on("data", (b: Buffer) => b.toString().split(/\r?\n/).filter(Boolean).forEach(note));
  child.stderr?.on("data", (b: Buffer) => b.toString().split(/\r?\n/).filter(Boolean).forEach(note));
  child.once("exit", (code) => {
    note(`PacedMind: T3's server exited (${code})`);
    if (engine.child === child) fail(`T3's server stopped (exit code ${code}).`);
  });

  // Up when it describes itself.
  let version = "";
  for (let i = 0; ; i++) {
    if (child.exitCode !== null) throw new Error("T3's server stopped while starting.");
    try {
      // A signal of its own: without one, Next memoizes a GET made while a page renders, and every try would get the
      // first one's refusal back.
      const res = await fetch(`${origin}/.well-known/t3/environment`, { signal: AbortSignal.timeout(5_000) });
      if (res.ok) {
        const d = await res.json() as { serverVersion?: string; orchestrationProtocolVersion?: number };
        if ((d.orchestrationProtocolVersion ?? 1) !== ORCHESTRATION_PROTOCOL_VERSION) {
          throw new Error(`This T3 server speaks protocol ${d.orchestrationProtocolVersion ?? 1}; PacedMind speaks ${ORCHESTRATION_PROTOCOL_VERSION}.`);
        }
        version = d.serverVersion ?? "";
        break;
      }
    } catch (e) {
      if (e instanceof Error && e.message.startsWith("This T3 server")) throw e;
    }
    if (i > 240) throw new Error("T3's server didn't answer within a minute.");
    await sleep(250);
  }

  // A session for PacedMind, issued by T3's CLI as this computer's user. Execute's UI uses it too. Its subject tells
  // it apart from the computers paired with this one (one-time-token), which a paired computer can't choose.
  const token = (await runCli(["auth", "session", "issue", "--base-dir", baseDir(), "--label", "PacedMind", "--subject", OWN_SUBJECT, "--ttl", "7d", "--token-only", "--log-level", "error"])).trim().split(/\s+/).pop() ?? "";
  if (!token) throw new Error("T3 didn't issue a session for PacedMind.");
  engine.origin = origin;
  engine.token = token;

  // One socket, with a fresh ticket each time it connects.
  const socketUrl = Effect.promise(async () => {
    const res = await fetch(`${origin}/api/auth/websocket-ticket/rpc`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(`T3 refused a socket ticket (${res.status}).`);
    const { ticket } = await res.json() as { ticket: string };
    const url = new URL("/ws", origin.replace(/^http/, "ws"));
    url.searchParams.set("wsTicket", ticket);
    url.searchParams.set(ORCHESTRATION_PROTOCOL_QUERY_PARAM, String(ORCHESTRATION_PROTOCOL_VERSION));
    url.searchParams.set(CLIENT_CAPABILITIES_QUERY_PARAM, SETTINGS_SECRET_REFERENCES_CAPABILITY);
    return url.toString();
  });
  const protocol = Layer.effect(RpcClient.Protocol, RpcClient.makeProtocolSocket({ retryTransientErrors: true })).pipe(
    Layer.provide(Layer.mergeAll(
      Socket.layerWebSocket(socketUrl).pipe(Layer.provide(Socket.layerWebSocketConstructorGlobal)),
      RpcSerialization.layerJson,
    )),
  );
  const scope = await Effect.runPromise(Scope.make());
  engine.scope = scope;
  const context = await Effect.runPromise(Layer.buildWithScope(protocol, scope));
  const client = await Effect.runPromise(makeClient().pipe(Effect.provideContext(context), Scope.provide(scope)));
  engine.client = client;
  // The socket retries on its own; a server that never answers on it is a failure, not "Starting…" forever.
  engine.config = await Promise.race([
    Effect.runPromise(client[WS_METHODS.serverGetConfig]({})),
    sleep(30_000).then(() => { throw new Error("T3's server didn't answer on its socket within 30 seconds."); }),
  ]);
  followShell(client);
  followSettings(client);
  try {
    await applyAgentArgs();
  } catch (e) {
    note(`PacedMind: couldn't set up the agents: ${e instanceof Error ? e.message : String(e)}`);
  }
  // The driver the first time, which applies again once it's here.
  void prepareComputerUse();
  engine.status = { state: "ready", version };
  note(`PacedMind: connected to T3 ${version} at ${origin}`);
  changed();
  void forgetOldSessions();
}

/** T3's drivers that get PacedMind's part of their launch arguments (agent-args.ts), as those take it. */
const AGENT_DRIVERS = { codex: "codex", claudeAgent: "claude" } as const;

/**
 * The program of PacedMind's command for an agent (Settings → This computer → Sessions: `claude`, or a path with
 * options), or "" for the plain one, which T3 finds on the PATH itself. Its options stay with PacedMind's terminal
 * sessions: T3 asks for permissions its own way, and Codex's options are `codex`'s, not those of the `codex app-server`
 * T3 runs.
 */
function agentProgram(kind: AgentId): string {
  const command = agentCommandFor(kind);
  const program = /^"([^"]+)"/.exec(command)?.[1] ?? command.split(/\s+/)[0] ?? "";
  return program === kind ? "" : program;
}

// The programs last given T3's default Claude and Codex, so a change in PacedMind's commands goes on to them, and one
// made since in T3's own settings stays.
const programsFile = () => path.join(baseDir(), "pacedmind-programs.json");

function givenPrograms(): Partial<Record<AgentId, string>> {
  try {
    const read = JSON.parse(fs.readFileSync(programsFile(), "utf8")) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(read).filter(([k, v]) => (k === "claude" || k === "codex") && typeof v === "string"));
  } catch {
    return {};
  }
}

/**
 * Gives every Claude and Codex instance in T3's settings PacedMind's MCP server, and Cua Driver while this computer's
 * computer use is on: on each start, and when that setting changes. Only the part agent-args.ts adds to an instance's
 * launch arguments changes; the rest of it stays as T3 and you have it. An instance T3 hasn't stored (the default one
 * of each, until its settings change) is stored with only that. The default ones also run the program PacedMind's
 * own command names (agentProgram), whenever that changes.
 */
export async function applyAgentArgs(): Promise<void> {
  const client = engine.client;
  if (!client) return;
  const settings = await run(client[WS_METHODS.serverGetSettings]({}));
  const instances: Record<string, { driver: string; config?: unknown }> = { ...settings.providerInstances };
  for (const driver of Object.keys(AGENT_DRIVERS)) instances[driver] ??= { driver };
  syncOverlayHost(computerMcp("codex") !== null);
  const given = givenPrograms();
  for (const [instanceId, instance] of Object.entries(instances)) {
    const kind = AGENT_DRIVERS[instance.driver as keyof typeof AGENT_DRIVERS];
    if (!kind) continue;
    const mcp = computerMcp(kind);
    const config = (instance.config && typeof instance.config === "object" ? instance.config : {}) as Record<string, unknown>;
    const before = typeof config.launchArgs === "string" ? config.launchArgs : "";
    const after = withAgentArgs(kind, before);
    const next: Record<string, unknown> = { ...config, launchArgs: after };
    const program = instanceId === instance.driver ? agentProgram(kind) : null;
    const newProgram = program !== null && program !== (given[kind] ?? "");
    if (newProgram) {
      if (program) next.binaryPath = program;
      else delete next.binaryPath;
    }
    if (after === before.trim() && !newProgram) continue;
    await run(client[WS_METHODS.serverUpdateSettings]({
      patch: {},
      providerInstanceMutation: {
        operation: "upsert", instanceId: instanceId as ProviderInstanceId, instance: { ...instance, config: next } as ProviderInstanceConfig,
      },
    }));
    if (newProgram) {
      given[kind] = program;
      fs.writeFileSync(programsFile(), JSON.stringify(given));
      note(`PacedMind: ${instanceId} runs ${program || kind}`);
    }
    if (after !== before.trim()) note(`PacedMind: computer use ${mcp ? "on" : "off"} for ${instanceId}`);
  }
}

/** The subject of the sessions PacedMind issues itself; a paired computer's is T3's `one-time-token`. */
const OWN_SUBJECT = "pacedmind-local";
const PAIRED_SUBJECT = "one-time-token";

/** Each start issues PacedMind a new session: the ones from earlier starts go. */
async function forgetOldSessions() {
  try {
    const access = await engineAccess();
    for (const s of access?.clientSessions ?? []) {
      if (s.subject === OWN_SUBJECT && !s.current) await authPost("/api/auth/clients/revoke", { sessionId: s.sessionId });
    }
  } catch (e) {
    note(`PacedMind: couldn't tidy T3's sessions: ${e instanceof Error ? e.message : String(e)}`);
  }
}

function stop() {
  const { scope, child, shellFiber, settingsFiber } = engine;
  engine.client = null;
  engine.scope = null;
  engine.shell = null;
  engine.shellFiber = null;
  engine.settingsFiber = null;
  engine.child = null;
  engine.origin = null;
  engine.token = null;
  if (shellFiber) Effect.runFork(Fiber.interrupt(shellFiber));
  if (settingsFiber) Effect.runFork(Fiber.interrupt(settingsFiber));
  if (scope) Effect.runFork(Scope.close(scope, Exit.void));
  if (child && child.exitCode === null) child.kill();
  noteTurns(false);
}

// PacedMind's server going away takes T3's along.
if (!(g as { __pacedmindExecuteExit?: boolean }).__pacedmindExecuteExit) {
  (g as { __pacedmindExecuteExit?: boolean }).__pacedmindExecuteExit = true;
  process.once("exit", () => { if (engine.child && engine.child.exitCode === null) engine.child.kill(); });
}

/** Keeps T3's projects and threads current (`engine.shell`). */
function followShell(client: Client) {
  engine.shellFiber = Effect.runFork(
    client[V2.subscribeShell]({}).pipe(Stream.runForEach((item) => Effect.sync(() => {
      if (item.kind === "snapshot") engine.shell = item.snapshot;
      else if ("sequence" in item && engine.shell) engine.shell = applyShellStreamEvent(engine.shell, item);
      noteTurns(!!engine.shell?.threads.some((t) => WORKING.has(t.status)));
    }))),
  );
}

// A thread whose agent is at work: its turn goes on, and it isn't waiting for you.
const WORKING: ReadonlySet<string> = new Set(["preparing", "starting", "running"]);

/** How many of Execute's threads have an agent at work right now: their turns end if the engine stops (updates.ts). */
export const workingThreads = () => engine.shell?.threads.filter((t) => WORKING.has(t.status)).length ?? 0;

let turnsNoted: boolean | null = null;
/**
 * Tells computer use's glow (desktop/computer-overlay.mjs and the shim, cua-shim.ts) whether an agent's turn goes on:
 * `turns.json` in its active folder. While one does, the glow stays up between the agent's steps, which come seconds
 * apart while it thinks, instead of going out and back each time; once the turn ends it fades as before.
 */
function noteTurns(working: boolean) {
  if (working === turnsNoted) return;
  turnsNoted = working;
  try {
    const file = path.join(activeDir(), "turns.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify({ working, at: Date.now() }));
    fs.renameSync(`${file}.tmp`, file);
  } catch {
    turnsNoted = null; // The glow fades between steps, as without this; the next change tries again.
  }
}

/**
 * Gives an instance added or edited in T3's settings PacedMind's part of its launch arguments right away (a Claude
 * instance for another account, say), rather than at the engine's next start: until then its threads would start
 * without PacedMind's MCP server and computer use. Our own update comes back as a change too, and then finds nothing
 * left to do.
 */
function followSettings(client: Client) {
  engine.settingsFiber = Effect.runFork(
    client[WS_METHODS.subscribeServerConfig]({}).pipe(Stream.runForEach((item) => Effect.sync(() => {
      if (item.type === "settingsUpdated") scheduleAgentArgs();
    }))),
  );
}

let argsTimer: NodeJS.Timeout | null = null;
let argsRunning: Promise<void> | null = null;
let argsAgain = false;

/** applyAgentArgs shortly after a burst of changes, one run at a time. */
function scheduleAgentArgs() {
  if (argsTimer) clearTimeout(argsTimer);
  argsTimer = setTimeout(() => {
    argsTimer = null;
    if (argsRunning) {
      argsAgain = true;
      return;
    }
    argsRunning = applyAgentArgs()
      .catch((e) => note(`PacedMind: couldn't set up the agents: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => {
        argsRunning = null;
        if (argsAgain) {
          argsAgain = false;
          scheduleAgentArgs();
        }
      });
  }, 300);
}

/** Calls `onChange` whenever the engine's state changes. */
export function onEngineChange(onChange: () => void): () => void {
  engine.listeners.add(onChange);
  return () => { engine.listeners.delete(onChange); };
}

export const engineStatus = () => engine.status;

/** Where T3's server is and PacedMind's session with it, once it's ready: what Execute's UI connects with. */
export const engineConnection = () =>
  engine.client && engine.origin && engine.token ? { origin: engine.origin, token: engine.token } : null;

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect.pipe(
  Effect.mapError((e) => new Error(typeof e === "object" && e && "message" in e ? String((e as { message: unknown }).message) : String(e))),
));

/** Who may use T3 here, as T3 says: the pairing codes not used yet and the clients' sessions. */
export async function engineAccess(): Promise<AuthAccessSnapshot | null> {
  const client = engine.client;
  if (!client) return null;
  const first = await Promise.race([
    run(client[WS_METHODS.subscribeAuthAccess]({}).pipe(Stream.take(1), Stream.runCollect)),
    sleep(10_000).then(() => { throw new Error("T3 didn't say who may use it within 10 seconds."); }),
  ]);
  const event = Array.from(first)[0];
  return event?.type === "snapshot" ? event.payload : null;
}

/** A time from T3 in ms, NaN if none: its RPC client decodes times to Effect DateTimes, its routes send text. */
export function t3Millis(value: unknown): number {
  if (DateTime.isDateTime(value)) return DateTime.toEpochMillis(value);
  if (typeof value === "string") return Date.parse(value);
  return typeof value === "number" ? value : NaN;
}

/** POSTs to one of T3's auth routes with PacedMind's session. */
async function authPost<T>(route: string, body: unknown): Promise<T> {
  const conn = engineConnection();
  if (!conn) throw new Error("T3's server isn't ready yet.");
  const res = await fetch(`${conn.origin}${route}`, {
    method: "POST", headers: { authorization: `Bearer ${conn.token}`, "content-type": "application/json" }, body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`T3 refused (${res.status}): ${(await res.text()).slice(0, 200)}`);
  return await res.json() as T;
}

/**
 * The computers paired with this one: T3's sessions that came from a pairing code. PacedMind's own (OWN_SUBJECT) and
 * any other kind don't count.
 */
export async function pairedClients() {
  const access = await engineAccess();
  return {
    clients: (access?.clientSessions ?? []).filter((s) => s.subject === PAIRED_SUBJECT),
    codes: (access?.pairingLinks ?? []).filter((l) => l.subject === PAIRED_SUBJECT && !l.connectDeviceRequest),
  };
}

/**
 * A one-time pairing code (T3's own: twelve characters, five minutes, used once). The computer that uses it gets T3's
 * usual scopes except `access:write`, so it can't hand out codes or sign other computers out here.
 */
export async function issuePairingCode(label?: string): Promise<{ id: string; credential: string; expiresAt: string }> {
  const scopes = AuthStandardClientScopes.filter((s) => s !== AuthAccessWriteScope);
  const r = await authPost<{ id: string; credential: string; expiresAt: string }>("/api/auth/pairing-token", { ...(label ? { label } : {}), scopes });
  return { id: r.id, credential: r.credential, expiresAt: String(r.expiresAt) };
}

/** Signs a paired computer out of T3 here. */
export async function revokePairedClient(sessionId: string): Promise<void> {
  const { clients } = await pairedClients();
  if (!clients.some((c) => c.sessionId === sessionId)) throw new Error("That computer isn't paired with this one.");
  await authPost("/api/auth/clients/revoke", { sessionId });
}

/** Takes back a pairing code nobody used yet. */
export async function revokePairingCode(id: string): Promise<void> {
  await authPost("/api/auth/pairing-links/revoke", { id });
}

/** Whether this computer has T3's server to run (ORGANIZER_T3_SERVER), so Execute exists here. */
export const engineAvailable = () => t3Command() !== null;

/** The port T3 listens on here (127.0.0.1), once it's ready. */
export const enginePort = () => (engine.client && engine.origin ? Number(new URL(engine.origin).port) : null);

/**
 * Writes `text` to one of this engine's threads, as a message its agent answers (after the turn it's in, if any).
 * `key` makes it once only: T3 takes a command id it already has as that command again, never a second message.
 */
export async function messageThread(threadId: string, text: string, key: string): Promise<void> {
  const client = engine.client;
  if (!client) throw new Error("T3's server isn't ready yet.");
  const id = `pacedmind:${key}`;
  await run(client[V2.dispatchCommand]({
    type: "message.dispatch", commandId: id as never, messageId: id as never, threadId: threadId as never,
    text, attachments: [], dispatchMode: { type: "queue_after_active" }, createdBy: "user", creationSource: "server",
  }));
}

/**
 * Goes on with a thread from its latest run, which was interrupted or failed at a usage limit that has reset, as T3's own
 * Resume does: `text` starts a new run at once, in the same conversation.
 */
export async function resumeThreadRun(threadId: string, runId: string, text: string, key: string): Promise<void> {
  const client = engine.client;
  if (!client) throw new Error("T3's server isn't ready yet.");
  const id = `pacedmind:${key}`;
  await run(client[V2.dispatchCommand]({
    type: "message.dispatch", commandId: id as never, messageId: id as never, threadId: threadId as never,
    manualContinuationOfRunId: runId as never, text, attachments: [], dispatchMode: { type: "start_immediately" },
    createdBy: "user", creationSource: "server",
  }));
  // Messages that waited behind the stopped run go on after it.
  await run(client[V2.dispatchCommand]({ type: "queue.resume", commandId: `${id}:queue` as never, threadId: threadId as never })).catch(() => {});
}

/** Stops a thread's run, as its Stop button does. */
export async function interruptThreadRun(threadId: string, runId: string, key: string): Promise<void> {
  const client = engine.client;
  if (!client) throw new Error("T3's server isn't ready yet.");
  await run(client[V2.dispatchCommand]({
    type: "run.interrupt", commandId: `pacedmind:${key}` as never, threadId: threadId as never, runId: runId as never,
    reason: "Stopped from PacedMind",
  }));
}

/**
 * Has T3 go on with a thread by itself once its usage limit resets ("Continue where you left off.", T3's own recovery,
 * UsageLimitRecoveryWorker), for the run that hit it.
 */
export async function resumeAfterLimit(threadId: string, runId: string, resetAt: string, key: string): Promise<void> {
  const client = engine.client;
  if (!client) throw new Error("T3's server isn't ready yet.");
  await run(client[V2.dispatchCommand]({
    type: "thread.metadata.update", commandId: `pacedmind:${key}` as never, threadId: threadId as never,
    limitRecovery: { runId: runId as never, resetAt: resetAt as never, autoResume: true },
  }));
}

/** T3's settings and agents (providers, with their models) as T3 has them now. */
export async function engineConfigNow(): Promise<ServerConfig> {
  const client = engine.client;
  if (!client) throw new Error("T3's server isn't ready yet.");
  engine.config = await run(client[WS_METHODS.serverGetConfig]({}));
  return engine.config;
}

/** One of this engine's threads as T3's shell has it, or null (not there, or the engine isn't running). */
export const engineThread = (threadId: string) => engine.shell?.threads.find((t) => t.id === threadId) ?? null;

/** Whether the engine follows T3's threads, so a thread missing from engineThread is really gone. */
export const engineFollowsThreads = () => !!engine.client && !!engine.shell;

/**
 * Starts a thread in one of T3's projects with its first message, as T3's own launcher does (orchestration.launchThread):
 * the thread and its first run start together, with the model, thinking level and permissions given. Returns its id.
 * `key` makes it once only: T3 takes a command id it already has as that command again.
 */
export async function launchThread(input: {
  key: string; projectId: string; title: string; text: string;
  modelSelection: { instanceId: string; model: string; options?: { id: string; value: string | boolean }[] };
  runtimeMode: string;
  /**
   * "mcp" for a thread an agent outside Execute asked for over MCP (start_session from ChatGPT, Claude…): T3 records it
   * as launched for you (createdBy "user") from MCP, which Execute's thread list marks with a robot.
   */
  creationSource?: "server" | "mcp";
}): Promise<string> {
  const client = engine.client;
  if (!client) throw new Error("T3's server isn't ready yet.");
  const result = await run(client[V2.launchThread]({
    commandId: `pacedmind:${input.key}` as never, creationSource: input.creationSource ?? "server", projectId: input.projectId as ProjectId,
    title: input.title, modelSelection: input.modelSelection as never, runtimeMode: input.runtimeMode as never,
    interactionMode: "default", workspaceStrategy: { type: "root" }, initialMessage: { text: input.text, attachments: [] },
  }));
  return String(result.threadId);
}

/** T3's project for a folder here, when it has one (not archived); null otherwise, or while its projects aren't known. */
export function engineProjectOf(folder: string): string | null {
  const same = (a: string) => path.resolve(a).toLowerCase() === path.resolve(folder).toLowerCase();
  return engine.shell?.projects.find((p) => same(p.workspaceRoot) && !p.archivedAt)?.id ?? null;
}

/** T3's project for a folder, made the first time it's needed. */
export async function projectFor(folder: string, title: string): Promise<string> {
  const client = engine.client;
  if (!client) throw new Error("T3's server isn't ready yet.");
  const same = (a: string) => path.resolve(a).toLowerCase() === path.resolve(folder).toLowerCase();
  const known = engine.shell?.projects.find((p) => same(p.workspaceRoot) && !p.archivedAt);
  if (known) return known.id;
  const projectId = randomUUID();
  await run(client[WS_METHODS.projectsMutate]({ type: "project.create", commandId: randomUUID() as never, projectId: projectId as ProjectId, title, workspaceRoot: folder }));
  return projectId;
}
