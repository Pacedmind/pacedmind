import "server-only";
import { randomBytes } from "node:crypto";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import { deviceConfig, updateDevice } from "@/server/device";
import { MODE } from "@/server/supabase";
import { computerAccessProblem } from "@/server/computer-access";
import type { ExecutePairing, ExecuteShareView } from "@/lib/execute";
import { pairCode } from "@/lib/pair-code";
import { platformName } from "@/lib/types";
import * as repo from "@/server/repo";
import { pictureHash } from "@/server/store/shared";
import { engineStatus, enginePort, ensureEngine, issuePairingCode, onEngineChange, pairedClients, t3Millis } from "./engine";
import { accountExecuteLinks, executeAreas, executeComputers, executeLinks } from "./plan";
import { executeUiBuilt, executeUiDir, executeUiFile, executeUiPage } from "./ui";
import { startVoiceThread, voiceThread, VOICE_ID, VOICE_TEXT_MAX } from "./voice";

/**
 * Execute on your other computers (Settings → General → Execute): they connect to this computer's T3 the way T3's
 * own apps pair with a server, with a one-time code, and then a bearer session of their own.
 *
 * T3 itself keeps listening on 127.0.0.1 only. While the switch is on, PacedMind listens on one port of its own on
 * every interface and passes each request to T3, only when both ends are private addresses (a LAN, or a tailnet
 * such as Tailscale's 100.64.0.0/10): a public address, a port forward or a cloud VM's public side gets nothing. T3
 * asks every request for its session anyway: what comes through the port is T3's descriptor, its code exchange,
 * and whatever a paired session may do. The port stays the same across starts, so pairings keep working. Turning
 * the switch off closes the port and every connection through it at once.
 *
 * The pages a browser opens there (the phone app's Execute tab) are PacedMind's own: the fork of T3's web app
 * (ui.ts) with a page that says it runs on its own, without PacedMind's session with T3, so it signs in with T3's
 * own cookie as T3's web app does (`phonePage`). Its files come from /execute-app/, as in the desktop window, and
 * nothing else is read from this computer's disk. T3's own paths (its API, OAuth, WebSocket and MCP) and every
 * request that isn't a read go to T3 as they came; T3's own web app never goes out (while the fork isn't built
 * here, everything goes to T3). What PacedMind adds is the plan's areas for the thread list (`PLAN_PATH`) and a voice
 * note's thread (`VOICE_PATH`, voice.ts), only to a request T3 says is signed in.
 */

interface Share {
  server: http.Server | null;
  port: number | null;
  sockets: Set<net.Socket>;
  problem: string | null;
  started: boolean;
  applying: Promise<void>;
}

const g = globalThis as typeof globalThis & { __pacedmindExecuteShare?: Share };
const share: Share = (g.__pacedmindExecuteShare ??= {
  server: null, port: null, sockets: new Set(), problem: null, started: false, applying: Promise.resolve(),
});
// A development server's reload keeps the object from before this module changed.
share.applying ??= Promise.resolve();

/** Loopback, RFC 1918 or CGNAT (tailnets) IPv4, plain or IPv4-mapped; never link-local or public. As T3's own check. */
export function isPrivateAddress(address: string | undefined): boolean {
  if (!address) return false;
  const ip = address.replace(/^::ffff:/i, "");
  if (!net.isIPv4(ip)) return false;
  const [a, b] = ip.split(".").map(Number);
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

const isTailnet = (ip: string) => {
  const [a, b] = ip.split(".").map(Number);
  return a === 100 && b >= 64 && b <= 127;
};

// Container and VM adapters have private addresses only this computer reaches.
const VIRTUAL = /^(docker|br-|veth|virbr|vmnet|vboxnet|vEthernet|VirtualBox|VMware|podman|cni|flannel|cali|lxcbr|lxdbr|bridge\d)/i;

/** Where your other computers reach this one: its private addresses, the LAN's first, then a tailnet's. */
export function shareAddresses(): ExecuteShareView["addresses"] {
  const found: ExecuteShareView["addresses"] = [];
  for (const [name, entries] of Object.entries(os.networkInterfaces())) {
    if (VIRTUAL.test(name)) continue;
    for (const e of entries ?? []) {
      if (e.internal || e.family !== "IPv4" || e.address.startsWith("169.254.") || !isPrivateAddress(e.address)) continue;
      found.push({ address: e.address, kind: isTailnet(e.address) ? "tailnet" : "lan" });
    }
  }
  return found.sort((x, y) => (x.kind === y.kind ? 0 : x.kind === "lan" ? -1 : 1));
}

function closeShare() {
  for (const s of share.sockets) s.destroy();
  share.sockets.clear();
  share.server?.close();
  share.server = null;
  share.port = null;
}

/** Both ends private: a public client reaching a private address through a port forward is refused too. */
const reachable = (socket: net.Socket) => isPrivateAddress(socket.remoteAddress) && isPrivateAddress(socket.localAddress);

function track(socket: net.Socket) {
  share.sockets.add(socket);
  socket.once("close", () => share.sockets.delete(socket));
}

/** T3's own paths: its API, sign-in, descriptor, WebSocket and MCP (`DEV_PROXIED_PATH_PREFIXES` in T3's shared/devProxy). */
const T3_PATHS = ["/api", "/oauth", "/.well-known", "/ws", "/mcp"];
const isT3Path = (pathname: string) => T3_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));

/** Where the phone's thread list reads the plan's areas (`usePlan` in the fork). */
export const PLAN_PATH = "/pacedmind/plan";
/** An area's own picture for the thread list: `/pacedmind/areas/<id>/picture?v=<its hash>`. */
const AREA_PICTURE = /^\/pacedmind\/areas\/([A-Za-z0-9-]{1,100})\/picture$/;
/** Where the phone app hands a voice note to an agent here (POST), and asks how far its thread is (GET `/<thread>`). */
export const VOICE_PATH = "/pacedmind/voice";
const VOICE_THREAD = /^\/pacedmind\/voice\/([A-Za-z0-9-]{1,100})$/;
const VOICE_BODY_MAX = 4 * VOICE_TEXT_MAX + 2_000;
const FORK_PREFIX = "/execute-app/";

// Headers about one hop, which each side sets for itself.
const HOP = new Set(["connection", "keep-alive", "proxy-connection", "transfer-encoding", "te", "trailer", "upgrade"]);
const endToEnd = (raw: string[]) => {
  const out: string[] = [];
  for (let i = 0; i + 1 < raw.length; i += 2) if (!HOP.has(raw[i].toLowerCase())) out.push(raw[i], raw[i + 1]);
  return out;
};

const toT3 = new http.Agent({ keepAlive: true });

/** A request on to T3, as it came: method, path, headers (its Host and Origin, which T3 checks), body. */
function forward(req: http.IncomingMessage, res: http.ServerResponse, port: number) {
  const upstream = http.request(
    { host: "127.0.0.1", port, method: req.method, path: req.url, headers: endToEnd(req.rawHeaders), agent: toT3 },
    (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.statusMessage, endToEnd(answer.rawHeaders));
      answer.pipe(res);
      answer.on("error", () => res.destroy());
    },
  );
  upstream.on("error", () => {
    if (!res.headersSent) res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" }).end("Execute's engine didn't answer.");
    else res.destroy();
  });
  res.on("close", () => upstream.destroy());
  req.pipe(upstream);
}

/** A WebSocket (or any upgrade) on to T3: the request's head as it came, then both ways as they are. */
function forwardUpgrade(req: http.IncomingMessage, socket: net.Socket, head: Buffer, port: number) {
  const upstream = net.connect({ host: "127.0.0.1", port });
  track(upstream);
  const end = () => {
    socket.destroy();
    upstream.destroy();
  };
  socket.on("error", end).on("close", end);
  upstream.on("error", end).on("close", end);
  upstream.once("connect", () => {
    const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
    for (let i = 0; i + 1 < req.rawHeaders.length; i += 2) lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
    upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
    if (head.length) upstream.write(head);
    socket.pipe(upstream);
    upstream.pipe(socket);
  });
}

const HARDENING = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
};

/** As the desktop frame's (proxy.ts `executeAppPolicy`), with T3 at this same address, and no frame around it. */
function phonePolicy(nonce: string): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'wasm-unsafe-eval'`,
    "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** The fork's page for a device of yours: no session of PacedMind's with T3, only that it runs on its own. */
function phonePage(req: http.IncomingMessage, res: http.ServerResponse, root: string) {
  const nonce = randomBytes(16).toString("base64");
  const html = executeUiPage(root, nonce, { phone: true });
  res.writeHead(200, {
    ...HARDENING,
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy": phonePolicy(nonce),
    "X-Frame-Options": "DENY",
  });
  res.end(req.method === "HEAD" ? undefined : html);
}

/** Whether T3 says this request's session (its cookie or bearer token) is signed in. */
function signedIn(req: http.IncomingMessage, port: number): Promise<boolean> {
  const headers: Record<string, string> = { host: req.headers.host ?? `127.0.0.1:${port}`, accept: "application/json" };
  if (req.headers.cookie) headers.cookie = req.headers.cookie;
  if (req.headers.authorization) headers.authorization = req.headers.authorization;
  return new Promise((resolve) => {
    const check = http.get({ host: "127.0.0.1", port, path: "/api/auth/session", headers, agent: toT3, timeout: 5_000 }, (answer) => {
      let body = "";
      answer.setEncoding("utf8");
      answer.on("data", (chunk: string) => { if (body.length < 64_000) body += chunk; });
      answer.on("end", () => {
        try {
          resolve(answer.statusCode === 200 && (JSON.parse(body) as { authenticated?: unknown }).authenticated === true);
        } catch {
          resolve(false);
        }
      });
      answer.on("error", () => resolve(false));
    });
    check.on("timeout", () => check.destroy());
    check.on("error", () => resolve(false));
  });
}

/**
 * The plan's areas for the thread list on a device of yours: names, colors, icons, their projects' names, their folders
 * on this computer (which a device signed in to T3 browses there anyway) and which area each of T3's projects is under
 * (ids), each area's picture's hash (the picture itself from areaPicture) and its computer, and the account's computers
 * by name (whether each is online, which one this is), so a new thread there shows where it runs and can go to an
 * area's own computer. Nothing else of the account, and only for a request T3 says is signed in, from this page's own
 * address.
 */
async function phonePlan(req: http.IncomingMessage, res: http.ServerResponse, port: number) {
  const json = (status: number, body: unknown) => {
    res.writeHead(status, { ...HARDENING, "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(req.method === "HEAD" ? undefined : JSON.stringify(body));
  };
  const origin = req.headers.origin;
  if (origin && origin !== `http://${req.headers.host}`) return json(403, { error: "Not from this page." });
  if (!(await signedIn(req, port))) return json(401, { error: "Pair this device first." });
  try {
    const [areas, elsewhere, computers] = await Promise.all([
      executeAreas(), accountExecuteLinks().catch(() => []), executeComputers().catch(() => []),
    ]);
    const links = new Map<string, (typeof elsewhere)[number]>();
    for (const link of [...elsewhere, ...executeLinks()]) {
      const key = `${link.environmentId}\n${link.projectId}`;
      links.delete(key);
      links.set(key, link);
    }
    json(200, {
      areas: areas.map((a) => ({
        id: a.id, name: a.name, color: a.color, icon: a.icon, picture: a.picture, workspace: a.workspace, deviceId: a.deviceId,
        folders: a.folders, projects: a.projects,
      })),
      links: [...links.values()],
      computers,
      here: computers.length ? deviceConfig().deviceId : null,
    });
  } catch {
    json(503, { error: "The plan isn't readable now." });
  }
}

/**
 * An area's own picture (a small PNG the store already checked, area-picture.ts) for its mark in the thread list, as
 * `/api/areas/[id]/picture` gives it to the app's window: only for a request T3 says is signed in, from this page's own
 * address, and only the data in use's own area.
 */
async function areaPicture(req: http.IncomingMessage, res: http.ServerResponse, port: number, id: string) {
  const fail = (status: number) => {
    res.writeHead(status, { ...HARDENING, "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    res.end(req.method === "HEAD" ? undefined : "Not found");
  };
  const origin = req.headers.origin;
  if (origin && origin !== `http://${req.headers.host}`) return fail(403);
  if (!(await signedIn(req, port))) return fail(401);
  const picture = await repo.areaPicture(id).catch(() => null);
  if (!picture) return fail(404);
  const data = Buffer.from(picture, "base64");
  const current = new URL(req.url ?? "/", "http://share").searchParams.get("v") === pictureHash(picture);
  res.writeHead(200, {
    ...HARDENING, "Content-Type": "image/png", "Content-Length": String(data.length),
    "Cache-Control": current ? "private, max-age=31536000, immutable" : "private, no-cache",
  });
  res.end(req.method === "HEAD" ? undefined : data);
}

/** A small JSON body, or null when it's too long or isn't JSON. */
function readJson(req: http.IncomingMessage, limit: number): Promise<unknown> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        resolve(null);
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        resolve(null);
      }
    });
    req.on("error", () => resolve(null));
  });
}

// Voice notes a minute, from every device together: each starts an agent.
const VOICE_PER_MINUTE = 6;
const voiceTimes: number[] = [];

/**
 * A voice note from the phone app, started as a thread here (voice.ts). Only for a request T3 says is signed in, which
 * could start the same thread in Execute's page; the header and the JSON type keep a page in a browser elsewhere
 * from sending one with that browser's session (such a request needs a preflight, which nothing here answers).
 */
async function phoneVoice(req: http.IncomingMessage, res: http.ServerResponse, port: number) {
  const json = (status: number, body: unknown) => {
    res.writeHead(status, { ...HARDENING, "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(body));
  };
  const origin = req.headers.origin;
  if (origin && origin !== `http://${req.headers.host}`) return json(403, { error: "Not from this page." });
  if (req.headers["x-pacedmind-voice"] !== "1" || !/^application\/json\b/i.test(req.headers["content-type"] ?? "")) {
    return json(400, { error: "Not a voice note." });
  }
  if (!(await signedIn(req, port))) return json(401, { error: "Pair this device first." });
  const body = await readJson(req, VOICE_BODY_MAX) as { id?: unknown; text?: unknown; note?: unknown; agent?: unknown } | null;
  const text = typeof body?.text === "string" ? body.text.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim() : "";
  if (!body || typeof body.id !== "string" || !VOICE_ID.test(body.id) || !text || text.length > VOICE_TEXT_MAX) {
    return json(400, { error: "That voice note can't be read." });
  }
  const now = Date.now();
  while (voiceTimes.length && now - voiceTimes[0] > 60_000) voiceTimes.shift();
  if (voiceTimes.length >= VOICE_PER_MINUTE) return json(429, { error: "Too many voice notes at once. Try again in a minute." });
  voiceTimes.push(now);
  const note = typeof body.note === "number" && Number.isSafeInteger(body.note) && body.note > 0 ? body.note : null;
  const agent = body.agent === "claude" || body.agent === "codex" ? body.agent : null;
  const started = await startVoiceThread({ id: body.id, text, note, agent });
  if (!started.ok) return json(started.status, { error: started.error });
  json(200, { threadId: started.threadId, environmentId: started.environmentId, title: started.title, agent: started.agent });
}

/** How far a voice note's thread is, for the phone's note: signed-in requests only, and only the Mobile group's threads. */
async function phoneVoiceState(req: http.IncomingMessage, res: http.ServerResponse, port: number, threadId: string) {
  const json = (status: number, body: unknown) => {
    res.writeHead(status, { ...HARDENING, "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(req.method === "HEAD" ? undefined : JSON.stringify(body));
  };
  const origin = req.headers.origin;
  if (origin && origin !== `http://${req.headers.host}`) return json(403, { error: "Not from this page." });
  if (!(await signedIn(req, port))) return json(401, { error: "Pair this device first." });
  const thread = voiceThread(threadId);
  json(thread ? 200 : 503, thread ?? { error: "Execute's engine isn't running on that computer yet." });
}

function serve(req: http.IncomingMessage, res: http.ServerResponse) {
  const port = enginePort();
  if (!port) {
    res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" }).end("Execute's engine isn't ready.");
    return;
  }
  const read = req.method === "GET" || req.method === "HEAD";
  let pathname = "/";
  try {
    pathname = decodeURIComponent(new URL(req.url ?? "/", "http://share").pathname);
  } catch {
    return forward(req, res, port);
  }
  if (read && pathname === PLAN_PATH) return void phonePlan(req, res, port);
  const picture = read ? AREA_PICTURE.exec(pathname) : null;
  if (picture) return void areaPicture(req, res, port, picture[1]);
  if (req.method === "POST" && pathname === VOICE_PATH) return void phoneVoice(req, res, port);
  const spoken = read ? VOICE_THREAD.exec(pathname) : null;
  if (spoken) return void phoneVoiceState(req, res, port, spoken[1]);
  const root = executeUiDir();
  if (!read || isT3Path(pathname) || !executeUiBuilt(root)) return forward(req, res, port);
  // Everything else is the fork's, never T3's own web app: its page for the app's routes (/, /pair, a thread's
  // /<environment>/<thread>) and whatever else a browser opens as a page, else its files (under /execute-app/, as it's
  // built). index.html only ever goes out as its page, with the phone's settings and the policy above.
  const relative = pathname.startsWith(FORK_PREFIX) ? pathname.slice(FORK_PREFIX.length) : pathname.slice(1);
  const accept = req.headers.accept ?? "";
  if (!/\.[^/]+$/.test(relative) || /\.html$/i.test(relative)) return phonePage(req, res, root);
  const file = executeUiFile(root, relative);
  if (file) {
    res.writeHead(200, { ...HARDENING, "Content-Type": file.type, "Cache-Control": file.cacheControl, "Content-Length": file.body.length });
    res.end(req.method === "HEAD" ? undefined : file.body);
    return;
  }
  if (accept.includes("text/html")) return phonePage(req, res, root);
  res.writeHead(404, { ...HARDENING, "Content-Type": "text/plain; charset=utf-8" }).end("Not found.");
}

function makeServer(): http.Server {
  const server = http.createServer(serve);
  server.on("connection", (socket: net.Socket) => {
    if (!reachable(socket) || !enginePort()) {
      socket.destroy();
      return;
    }
    track(socket);
  });
  server.on("upgrade", (req: http.IncomingMessage, socket: net.Socket, head: Buffer) => {
    const port = enginePort();
    if (!port || !reachable(socket)) {
      socket.destroy();
      return;
    }
    forwardUpgrade(req, socket, head, port);
  });
  server.on("clientError", (_error, socket: net.Socket) => socket.destroy());
  return server;
}

/** A free port for the first time the switch goes on; kept afterwards. */
const freePort = () => new Promise<number>((resolve, reject) => {
  const s = net.createServer();
  s.once("error", reject);
  s.listen(0, "0.0.0.0", () => {
    const { port } = s.address() as net.AddressInfo;
    s.close(() => resolve(port));
  });
});

function listen(port: number) {
  return new Promise<void>((resolve, reject) => {
    const server = makeServer();
    server.once("error", reject);
    server.listen(port, "0.0.0.0", () => {
      server.off("error", reject);
      server.on("error", (e) => { share.problem = e.message; closeShare(); });
      share.server = server;
      share.port = port;
      resolve();
    });
  });
}

/** Opens or closes the port as the switch, the engine and this computer's sign-in say. Safe to call any time. */
export function applyShare(): Promise<void> {
  // One at a time: two at once would both try to open the port.
  share.applying = share.applying.then(applyNow, applyNow);
  return share.applying;
}

async function applyNow(): Promise<void> {
  const want = deviceConfig().executeShare;
  const allowed = MODE === "desktop" && !!want?.on && !(await computerAccessProblem());
  if (!allowed || !want) {
    closeShare();
    share.problem = null;
    return;
  }
  await ensureEngine();
  if (engineStatus().state !== "ready") return;
  if (share.server && share.port === want.port) {
    share.problem = null;
    return;
  }
  closeShare();
  try {
    await listen(want.port);
    share.problem = null;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    share.problem = code === "EADDRINUSE" ? `Port ${want.port} is taken by another program.` : e instanceof Error ? e.message : String(e);
  }
}

/** Starts following the switch: from the background loop, once, when the server starts. */
export function startShare() {
  if (share.started || MODE !== "desktop") return;
  share.started = true;
  onEngineChange(() => void applyShare());
  void applyShare();
  // A sign-in that loses computer access (or gets it back) counts within a minute.
  setInterval(() => void applyShare(), 60_000).unref();
}

/** Turns the switch on or off; the first time it goes on it picks the port it keeps. */
export async function setShare(on: boolean): Promise<void> {
  const was = deviceConfig().executeShare;
  const port = was?.port ?? await freePort();
  updateDevice({ executeShare: { on, port } });
  startShare();
  await applyShare();
}

/** A time from T3 as ISO text, null if none. */
const at = (v: unknown): string | null => {
  const ms = t3Millis(v);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};

/** The names T3 gives its own clients, which say nothing about the computer. */
const T3_LABELS = new Set(["T3 Code Web", "T3 Code Desktop"]);

/**
 * What a paired device is called. Execute's frame names itself after its computer; one paired before it did goes by
 * the account's one other computer on its system, else its browser and system.
 */
function namer(others: { name: string; platform: string }[]) {
  return (client: { label?: string | null; browser?: string | null; os?: string | null }) => {
    if (client.label && !T3_LABELS.has(client.label)) return client.label;
    const names = [...new Set(others.filter((d) => client.os && platformName(d.platform) === client.os).map((d) => d.name))];
    if (names.length === 1) return names[0];
    return [client.browser, client.os].filter(Boolean).join(" on ") || client.label || "A computer";
  };
}

/** What Settings shows: the switch, where the port is, and the computers paired with this one. */
export async function shareView(): Promise<ExecuteShareView> {
  const want = deviceConfig().executeShare;
  const engine = engineStatus();
  // The network's part lives with the pairing through the account, which imports this module.
  const network = await import("./pairing").then((m) => m.networkView()).catch(() => null);
  const base = {
    on: !!want?.on, port: want?.port ?? null, addresses: shareAddresses(),
    engine: engine.state, problem: share.problem ?? (engine.state === "failed" ? engine.detail : null),
    listening: !!share.server, network,
  };
  try {
    const { clients, codes } = engine.state === "ready" ? await pairedClients() : { clients: [], codes: [] };
    const here = deviceConfig().deviceId;
    const others = clients.length
      ? (await repo.listDevices().catch(() => [])).filter((d) => d.id !== here && !d.revokedAt)
      : [];
    const name = namer(others);
    return {
      ...base,
      paired: clients.map((c) => ({
        sessionId: String(c.sessionId),
        label: name(c.client),
        connected: c.connected, lastConnectedAt: at(c.lastConnectedAt), issuedAt: at(c.issuedAt) ?? "", expiresAt: at(c.expiresAt) ?? "",
      })),
      codes: codes.map((l) => ({ id: l.id, expiresAt: at(l.expiresAt) ?? "" })),
    };
  } catch (e) {
    return { ...base, problem: base.problem ?? (e instanceof Error ? e.message : String(e)), paired: [], codes: [] };
  }
}

/**
 * A pairing code: the one code the other computer types (pair-code.ts: this computer's tailnet address when it has
 * one, else its first LAN address, with the port and T3's code), and for each address here the link to paste.
 * Turns sharing on first when it's off.
 */
export async function pairingLinks(): Promise<ExecutePairing> {
  if (!deviceConfig().executeShare?.on) await setShare(true);
  const want = deviceConfig().executeShare;
  if (!want?.on || !share.server) throw new Error(share.problem ?? "Execute here isn't open to your other computers yet. Try again in a moment.");
  // No label of its own: the session it makes then carries the name the other computer gives.
  const issued = await issuePairingCode();
  const addresses = shareAddresses();
  const best = addresses.find((a) => a.kind === "tailnet") ?? addresses[0];
  return {
    id: issued.id,
    code: issued.credential,
    pairCode: best ? pairCode(best.address, want.port, issued.credential) : null,
    expiresAt: issued.expiresAt,
    links: addresses.map((a) => ({ ...a, url: `http://${a.address}:${want.port}/pair#token=${encodeURIComponent(issued.credential)}` })),
  };
}

/**
 * Where your other computers reach this one's Execute, for its entry in the account (execute/pairing.ts): the port and
 * up to eight private addresses, while the port is open; null otherwise.
 */
export function sharedAt(): { port: number; addresses: string[] } | null {
  const want = deviceConfig().executeShare;
  if (!want?.on || !share.server || share.port !== want.port) return null;
  const addresses = shareAddresses().map((a) => a.address).slice(0, 8);
  return addresses.length ? { port: want.port, addresses } : null;
}
