import "server-only";
import crypto from "node:crypto";
import net from "node:net";
import * as repo from "@/server/repo";
import { usesCloud } from "@/server/scope";
import { thisDevice } from "@/server/devices";
import { computerAccessProblem } from "@/server/computer-access";
import { readAuthState, supabase } from "@/server/supabase";
import { STEP_UP_REFUSED, codeFreshUntil, refusedStepUp, verifyCode } from "@/server/step-up";
import { handledPairRequests, pairApprovals, type PairApproval } from "@/server/approval-store";
import { deviceConfig, updateDevice } from "@/server/device";
import { deviceOnline, type RemoteStart } from "@/lib/types";
import {
  executeShareOf, type ExecuteAccountComputer, type ExecuteNetworkMember, type ExecutePairAnswer, type ExecutePairRequest,
  type ExecuteShareView,
} from "@/lib/execute";
import { addExecuteRemote, remoteOrigin } from "./remotes";
import { isPrivateAddress, pairingLinks, setShare, sharedAt } from "./share";

/*
 * Execute on your other computers, through the account. A computer that shares its Execute (share.ts) says where in
 * its entry (devices.execute_share: its private addresses and the port). Another computer of the account offers it in
 * Execute's Run on menu, and asks it for a pairing (execute_pair_requests): from its own two-factor session, with a
 * fresh code unless the computer asked takes requests without one. The computer asked decides by its setting for
 * requests from elsewhere (refuse, ask you, or do it), and answers with one of T3's one-time pairing codes, sealed to a
 * key the asking computer made for this request and keeps in memory: X25519, HKDF-SHA256 and AES-256-GCM, bound to the
 * request's id. Anyone else who can read the row (the database, a backup) learns nothing they can use. The asking
 * computer then pairs as Add a computer does, and its frame keeps the session T3 gives it.
 *
 * Your computers' network (execute_network) makes one such pairing enough: one sent for a request with a fresh code, or
 * one you allowed on the computer asked, brings both computers into it (the database decides). Its computers then
 * share their Execute, ask each other without a code and answer each other without asking you, and Execute's frame
 * on each pairs by itself with every other one (the fork's PacedMindNetwork.tsx). A computer whose requests from
 * elsewhere are off still refuses; each one takes part while its own switch is on (Settings → General).
 */

const g = globalThis as typeof globalThis & {
  /** Requests this computer sent: the key their answer is sealed to, which computer, and what it does with requests. */
  __pacedmindPairAsked?: Map<string, { key: crypto.KeyObject; deviceId: string; name: string; asks: boolean; at: number }>;
  /** This computer's share as last written to its entry, and when. */
  __pacedmindSharePublished?: { deviceId: string; key: string; at: number };
  __pacedmindShareFailedAt?: number;
  __pacedmindPairSyncFailed?: boolean;
  /** When this computer last looked at the network (syncNetwork). */
  __pacedmindNetworkAt?: number;
};
const asked = () => (g.__pacedmindPairAsked ??= new Map());

/* ---------- sealing the answer ---------- */

const INFO = Buffer.from("PacedMind Execute pairing v1");
const rawPublic = (k: crypto.KeyObject) => Buffer.from(k.export({ format: "jwk" }).x ?? "", "base64url");
const publicFrom = (x: string) => crypto.createPublicKey({ key: { kty: "OKP", crv: "X25519", x }, format: "jwk" });
const keyFor = (shared: Buffer, id: string, ephemeral: Buffer, recipient: Buffer) =>
  Buffer.from(crypto.hkdfSync("sha256", shared, Buffer.from(id), Buffer.concat([INFO, ephemeral, recipient]), 32));

/** `payload` for the holder of `recipient` (base64url X25519) only, bound to request `id`. */
export function seal(id: string, recipient: string, payload: unknown): string {
  const them = publicFrom(recipient);
  const ephemeral = crypto.generateKeyPairSync("x25519");
  const shared = crypto.diffieHellman({ privateKey: ephemeral.privateKey, publicKey: them });
  const eph = rawPublic(ephemeral.publicKey);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", keyFor(shared, id, eph, rawPublic(them)), iv);
  cipher.setAAD(Buffer.from(id));
  const body = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
  return Buffer.concat([eph, iv, body, cipher.getAuthTag()]).toString("base64url");
}

/** Opens what `seal` made for this key and request; throws for anything else. */
export function unseal(id: string, key: crypto.KeyObject, sealed: string): unknown {
  const raw = Buffer.from(sealed, "base64url");
  if (raw.length < 32 + 12 + 16 + 2) throw new Error("Too short");
  const eph = raw.subarray(0, 32);
  const iv = raw.subarray(32, 44);
  const tag = raw.subarray(raw.length - 16);
  const shared = crypto.diffieHellman({ privateKey: key, publicKey: publicFrom(eph.toString("base64url")) });
  const decipher = crypto.createDecipheriv("aes-256-gcm", keyFor(shared, id, eph, rawPublic(crypto.createPublicKey(key))), iv);
  decipher.setAAD(Buffer.from(id));
  decipher.setAuthTag(tag);
  return JSON.parse(Buffer.concat([decipher.update(raw.subarray(44, raw.length - 16)), decipher.final()]).toString("utf8"));
}

/* ---------- the computer asking ---------- */

const signInFirst = "Sign in to PacedMind Cloud to use your other computers.";

/**
 * The account's other computers for Execute's Run on menu: those that share their Execute (where), and those online
 * that don't yet. A computer's earlier sign-ins (offline, same name and system) are left out.
 */
export async function accountComputers(): Promise<ExecuteAccountComputer[]> {
  if (!(await usesCloud())) return [];
  const [devices, shares, me, state, members] = await Promise.all([
    repo.listDevices(), repo.listExecuteShares().catch(() => ({} as Awaited<ReturnType<typeof repo.listExecuteShares>>)),
    thisDevice(), readAuthState(), networkMembers(),
  ]);
  const fresh = (codeFreshUntil(state) ?? 0) > Date.now();
  const together = inNetworkWith(members, me.id);
  const latest = new Map<string, (typeof devices)[number]>();
  for (const d of devices) {
    if (d.revokedAt || d.id === me.id) continue;
    const share = shares[d.id];
    if (!share && !deviceOnline(d)) continue;
    const same = `${d.name.toLowerCase()}|${d.platform}`;
    const was = latest.get(same);
    const seen = (x: typeof d) => Date.parse(x.lastSeenAt ?? x.createdAt) || 0;
    if (!was || (!!shares[d.id] && !shares[was.id]) || (!!shares[d.id] === !!shares[was.id] && seen(d) > seen(was))) latest.set(same, d);
  }
  return [...latest.values()].map((d) => {
    const share = shares[d.id];
    return {
      id: d.id, name: d.name, platform: d.platform, online: deviceOnline(d),
      origins: share ? share.addresses.map((a) => `http://${a}:${share.port}`) : null,
      needsCode: d.remoteCode && !fresh && !together(d.id),
      network: together(d.id),
    };
  }).sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
}

/** Verifies a code typed for this request, or checks one entered in the last few minutes. Why not, or null. */
async function stepUp(code: string | null): Promise<string | null> {
  if (code?.trim()) return verifyCode(await supabase(), code);
  return (codeFreshUntil(await readAuthState()) ?? 0) > Date.now() ? null : "Enter a current two-factor code.";
}

/** Asks another computer of the account for its Execute. The request's id, or why not (and whether a code would do). */
export async function askToPair(deviceId: string, code: string | null): Promise<{ id: string } | { error: string; needCode?: boolean }> {
  if (!(await usesCloud())) return { error: signInFirst };
  const access = await computerAccessProblem();
  if (access) return { error: access };
  const me = await thisDevice();
  const device = await repo.getDevice(deviceId);
  if (!device || device.revokedAt || device.id === me.id) return { error: "That computer isn't signed in to PacedMind anymore." };
  if (device.remoteStart === "off") {
    return { error: `${device.name} doesn't take requests from elsewhere. Change that there, in Settings → Computers.` };
  }
  const given = !!code?.trim();
  const together = inNetworkWith(await networkMembers(), me.id)(device.id);
  if (given || (device.remoteCode && !together)) {
    const problem = await stepUp(code);
    if (problem) return { error: problem, needCode: true };
  }
  for (const [id, a] of asked()) if (Date.now() - a.at > 15 * 60_000) asked().delete(id);
  const pair = crypto.generateKeyPairSync("x25519");
  try {
    const r = await repo.createExecutePairRequest(deviceId, rawPublic(pair.publicKey).toString("base64url"));
    asked().set(r.id, {
      key: pair.privateKey, deviceId, name: device.name, asks: device.remoteStart === "ask" && !r.network, at: Date.now(),
    });
    return { id: r.id };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (!refusedStepUp(message)) return { error: message };
    return { error: given ? STEP_UP_REFUSED : `${device.name} asks for a two-factor code. Enter a current one.`, needCode: true };
  }
}

/** Reaches a TCP port within a second and a half: whether this computer gets through to that address. */
const reaches = (host: string, port: number) => new Promise<boolean>((resolve) => {
  const socket = net.connect({ host, port });
  const end = (ok: boolean) => {
    socket.destroy();
    resolve(ok);
  };
  socket.setTimeout(1500, () => end(false));
  socket.once("connect", () => end(true)).once("error", () => end(false));
});

/**
 * The address to pair at: a tailnet's first (it stays the same when either computer changes networks), then the LAN's,
 * the first this computer reaches; null when it reaches none.
 */
async function bestAddress(addresses: string[], port: number): Promise<string | null> {
  const tailnet = (a: string) => a.startsWith("100.");
  const order = [...addresses.filter(tailnet), ...addresses.filter((a) => !tailnet(a))].filter(isPrivateAddress);
  const ok = await Promise.all(order.map((a) => reaches(a, port)));
  return order[ok.indexOf(true)] ?? null;
}

/** Why this computer reaches none of another's addresses, and what to look at on each side. */
function unreachable(name: string, addresses: string[]): string {
  const here = process.platform === "darwin"
    ? " On this Mac, allow PacedMind in System Settings → Privacy & Security → Local Network."
    : "";
  return `This computer can't reach ${name} at ${addresses.join(" or ")}.${here} Both computers need to be on the same network ` +
    `or the same tailnet, and ${name}'s firewall has to let PacedMind in on that network.`;
}

/** What became of a request this computer sent: still waiting, the pairing link once it's answered, or why not. */
export async function pairAnswer(id: string): Promise<ExecutePairAnswer> {
  const mine = asked().get(id);
  if (!mine) return { state: "failed", note: "This computer doesn't have that request's key anymore (PacedMind restarted). Ask again." };
  const [r] = await repo.listExecutePairRequests({ ids: [id] });
  if (!r) return { state: "failed", note: "That request is gone. Ask again." };
  if (r.status === "pending") {
    if (Date.parse(r.expiresAt) > Date.now()) return { state: "waiting", asks: mine.asks };
    asked().delete(id);
    return { state: "expired", note: `${mine.name} didn't answer in time. Ask again.` };
  }
  asked().delete(id);
  if (r.status !== "sent" || !r.sealed) {
    const why = r.note ?? (r.status === "expired" ? `${mine.name} didn't answer in time.` : `${mine.name} refused.`);
    return { state: r.status === "expired" ? "expired" : r.status === "refused" ? "refused" : "failed", note: why };
  }
  type Sealed = { code?: unknown; port?: unknown; addresses?: unknown } | null;
  let payload: Sealed;
  try {
    payload = unseal(id, mine.key, r.sealed) as Sealed;
  } catch {
    return { state: "failed", note: `${mine.name}'s answer couldn't be opened here. Ask again.` };
  }
  const share = executeShareOf({ port: payload?.port, addresses: payload?.addresses });
  const code = typeof payload?.code === "string" && /^[A-Za-z0-9_-]{6,128}$/.test(payload.code) ? payload.code : null;
  if (!share || !code) return { state: "failed", note: `${mine.name}'s answer wasn't a pairing. Ask again.` };
  const address = await bestAddress(share.addresses, share.port);
  if (!address) return { state: "failed", note: unreachable(mine.name, share.addresses) };
  return { state: "sent", name: mine.name, url: `http://${address}:${share.port}/pair#token=${encodeURIComponent(code)}` };
}

/** Takes back a request still waiting (the menu was closed, say). */
export async function withdrawPair(id: string) {
  if (!asked().has(id)) return;
  asked().delete(id);
  await repo.answerExecutePairRequest(id, "withdrawn").catch(() => {});
}

/* ---------- the computer asked ---------- */

/**
 * Says in this computer's entry where it shares its Execute, or that it doesn't: when that changes, and every half hour.
 * An account's database from before execute_share refuses it; then it tries again in ten minutes.
 */
export async function publishShare(deviceId: string) {
  const share = sharedAt();
  const key = JSON.stringify(share);
  const now = Date.now();
  const last = g.__pacedmindSharePublished;
  if (last && last.deviceId === deviceId && last.key === key && now - last.at < 30 * 60_000) return;
  if (g.__pacedmindShareFailedAt && now - g.__pacedmindShareFailedAt < 10 * 60_000) return;
  try {
    await repo.saveExecuteShare(deviceId, share);
    g.__pacedmindSharePublished = { deviceId, key, at: now };
    g.__pacedmindShareFailedAt = undefined;
  } catch (e) {
    if (!g.__pacedmindShareFailedAt) console.error("[organizer] Execute share", e);
    g.__pacedmindShareFailedAt = now;
  }
}

type Settings = { remoteStart: RemoteStart; remoteCode: boolean };

/** Hands out a pairing code, sealed to the asking computer's key; `approved` when you allowed it here. */
async function send(r: { id: string; publicKey: string }, approved = false): Promise<string | null> {
  const at = sharedAt();
  if (!at) {
    await repo.answerExecutePairRequest(r.id, "refused", { note: "Execute on your other computers is off there" });
    return "Execute on your other computers is off here.";
  }
  try {
    const pairing = await pairingLinks();
    await repo.answerExecutePairRequest(r.id, "sent", { sealed: seal(r.id, r.publicKey, { code: pairing.code, ...at }), approved });
    return null;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await repo.answerExecutePairRequest(r.id, "refused", { note: `Execute couldn't make a pairing code there: ${message}` }).catch(() => {});
    return message;
  }
}

/** How a request from the phone app names it where you allow it: "Your phone, Pixel 8". */
export const phoneName = (name: string | null) => (name && name !== "Phone" ? `Your phone, ${name}` : "Your phone");

/**
 * Decides one request by this computer's settings, as for a session asked from elsewhere (requests.ts). One from a
 * computer of your network (the database says so) needs no code and doesn't ask you, while this computer takes part.
 */
async function handle(r: ExecutePairRequest, settings: Settings) {
  const refuse = (note: string) => repo.answerExecutePairRequest(r.id, "refused", { note });
  if (!sharedAt()) return refuse("Execute on your other computers is off there");
  if (settings.remoteStart === "off") return refuse("Taking requests from elsewhere is off there");
  const together = r.network && networkOn();
  if (!together && !r.freshCode && settings.remoteCode !== false) {
    return refuse("That computer takes requests from elsewhere only with a two-factor code");
  }
  // The phone app has no entry of its own: its request names its sign-in, which the database checked.
  const from = r.fromDeviceId ? await repo.getDevice(r.fromDeviceId) : null;
  if (r.fromDeviceId && (!from || from.revokedAt)) return refuse("The computer asking isn't signed in to PacedMind anymore");
  if (together || settings.remoteStart === "auto") return void (await send(r));
  const name = from?.name ?? phoneName(r.fromName);
  pairApprovals().set(r.id, {
    id: r.id, fromDeviceId: r.fromDeviceId, name, requestedAt: Date.parse(r.requestedAt), expiresAt: Date.parse(r.expiresAt),
  } satisfies PairApproval);
}

/** The requests for this computer's Execute, every few seconds while it's signed in (requests.ts): each decided once. */
export async function syncPairRequests(here: string, settings: Settings, now: number) {
  let pending: ExecutePairRequest[];
  try {
    pending = await repo.listExecutePairRequests({ deviceId: here, status: ["pending"] });
    g.__pacedmindPairSyncFailed = false;
  } catch (e) {
    // An account's database from before execute_pair_requests: said once in the log.
    if (!g.__pacedmindPairSyncFailed) console.error("[organizer] Execute requests", e);
    g.__pacedmindPairSyncFailed = true;
    return;
  }
  const open = new Set(pending.map((r) => r.id));
  for (const id of pairApprovals().keys()) if (!open.has(id)) pairApprovals().delete(id);
  for (const r of pending) {
    if (Date.parse(r.expiresAt) <= now) {
      pairApprovals().delete(r.id);
      await repo.answerExecutePairRequest(r.id, "expired").catch(() => {});
      continue;
    }
    if (handledPairRequests().has(r.id)) continue;
    handledPairRequests().add(r.id);
    await handle(r, settings).catch((e) => console.error("[organizer] Execute request", e));
  }
}

export function pendingPairApprovals(): PairApproval[] {
  const now = Date.now();
  for (const [id, a] of pairApprovals()) if (a.expiresAt <= now) pairApprovals().delete(id);
  return [...pairApprovals().values()];
}

export const isPairApproval = (id: string) => pairApprovals().has(id);

/** You allowed it in this window: the pairing goes to the computer that asked. */
export async function approvePair(id: string): Promise<{ ok: boolean; error?: string; message?: string }> {
  const a = pairApprovals().get(id);
  pairApprovals().delete(id);
  if (!a || a.expiresAt <= Date.now()) return { ok: false, error: "That request expired. Ask again from the other computer." };
  const [r] = await repo.listExecutePairRequests({ ids: [id] });
  if (!r || r.status !== "pending") return { ok: false, error: "That request was withdrawn." };
  const problem = await send(r, true);
  return problem ? { ok: false, error: problem } : { ok: true, message: `${a.name} can use Execute here now` };
}

export async function refusePair(id: string) {
  pairApprovals().delete(id);
  await repo.answerExecutePairRequest(id, "refused", { note: "Refused on the computer" }).catch(() => {});
}

/* ---------- your computers' network ---------- */

/** Whether this computer takes part in the network once it's in it (its own switch). */
const networkOn = () => deviceConfig().executeNetwork !== false;

/** The account's network: who is in it and takes part. Empty without an account, or a database from before it. */
async function networkMembers(): Promise<ExecuteNetworkMember[]> {
  if (!(await usesCloud())) return [];
  return repo.listExecuteNetwork().catch(() => []);
}

/** Whether a computer and this one (`here`) are both in the network and take part, this one by its switch too. */
function inNetworkWith(members: ExecuteNetworkMember[], here: string) {
  const active = new Set(members.filter((m) => m.active).map((m) => m.deviceId));
  const mine = !!here && networkOn() && active.has(here);
  return (id: string) => mine && id !== here && active.has(id);
}

/**
 * Keeps this computer's part in the network, once a minute from the loop (requests.ts): its row says what its switch
 * does; while it takes part it shares its Execute, so the others reach it, and lets its Execute frame reach theirs
 * (remotes.ts), so the frame pairs with them without loading again.
 */
export async function syncNetwork(here: string, force = false) {
  const now = Date.now();
  if (!force && g.__pacedmindNetworkAt && now - g.__pacedmindNetworkAt < 60_000) return;
  g.__pacedmindNetworkAt = now;
  let members: ExecuteNetworkMember[];
  try {
    members = await repo.listExecuteNetwork();
  } catch {
    return; // A database from before the network.
  }
  const mine = members.find((m) => m.deviceId === here);
  if (!mine) return;
  const on = networkOn();
  if (mine.active !== on) await repo.setExecuteNetworkActive(here, on).catch((e) => console.error("[organizer] Execute network", e));
  if (!on) return;
  if (!deviceConfig().executeShare?.on) await setShare(true);
  const shares = await repo.listExecuteShares().catch(() => ({} as Awaited<ReturnType<typeof repo.listExecuteShares>>));
  for (const m of members) {
    const share = m.active && m.deviceId !== here ? shares[m.deviceId] : undefined;
    for (const address of share?.addresses ?? []) {
      const origin = remoteOrigin(`http://${address}:${share!.port}`);
      if (origin) {
        try {
          addExecuteRemote(origin);
        } catch { /* not an address after all */ }
      }
    }
  }
}

/** Takes part in the network or steps out (Settings → General), at once. */
export async function setNetwork(on: boolean) {
  updateDevice({ executeNetwork: on });
  const here = deviceConfig().deviceId;
  if (here && (await usesCloud())) await syncNetwork(here, true);
}

/** What Settings shows of the network: null without an account or before the database has it. */
export async function networkView(): Promise<ExecuteShareView["network"]> {
  if (!(await usesCloud())) return null;
  const here = deviceConfig().deviceId ?? "";
  let members: ExecuteNetworkMember[];
  try {
    members = await repo.listExecuteNetwork();
  } catch {
    return null;
  }
  const devices = new Map((await repo.listDevices().catch(() => [])).filter((d) => !d.revokedAt).map((d) => [d.id, d.name]));
  const others = [...new Set(members.filter((m) => m.active && m.deviceId !== here && devices.has(m.deviceId))
    .map((m) => devices.get(m.deviceId)!))].sort((a, b) => a.localeCompare(b));
  return { on: networkOn(), member: members.some((m) => m.deviceId === here), others };
}
