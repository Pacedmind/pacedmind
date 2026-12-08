import "server-only";
import net from "node:net";
import os from "node:os";
import { deviceConfig, updateDevice } from "@/server/device";
import { MODE } from "@/server/supabase";
import { computerAccessProblem } from "@/server/computer-access";
import type { ExecutePairing, ExecuteShareView } from "@/lib/execute";
import { pairCode } from "@/lib/pair-code";
import { platformName } from "@/lib/types";
import * as repo from "@/server/repo";
import { engineStatus, enginePort, ensureEngine, issuePairingCode, onEngineChange, pairedClients, t3Millis } from "./engine";

/**
 * Execute on your other computers (Settings → General → Execute): they connect to this computer's T3 the way T3's
 * own apps pair with a server, with a one-time code, and then a bearer session of their own.
 *
 * T3 itself keeps listening on 127.0.0.1 only. While the switch is on, PacedMind listens on one port of its own on
 * every interface and passes each connection to T3, only when both ends are private addresses (a LAN, or a tailnet
 * such as Tailscale's 100.64.0.0/10): a public address, a port forward or a cloud VM's public side gets nothing. T3
 * asks every request for its session anyway: what comes through the port is T3's descriptor, its code exchange,
 * and whatever a paired session may do. The port stays the same across starts, so pairings keep working. Turning
 * the switch off closes the port and every connection through it at once.
 */

interface Share {
  server: net.Server | null;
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

function pass(client: net.Socket) {
  // Both ends: a public client reaching a private address through a port forward is refused too.
  const target = enginePort();
  if (!isPrivateAddress(client.remoteAddress) || !isPrivateAddress(client.localAddress) || !target) {
    client.destroy();
    return;
  }
  const upstream = net.connect({ host: "127.0.0.1", port: target });
  share.sockets.add(client);
  share.sockets.add(upstream);
  const end = () => {
    client.destroy();
    upstream.destroy();
    share.sockets.delete(client);
    share.sockets.delete(upstream);
  };
  client.on("error", end).on("close", end);
  upstream.on("error", end).on("close", end);
  client.pipe(upstream);
  upstream.pipe(client);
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
    const server = net.createServer(pass);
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
