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
import { deviceOnline, type RemoteStart } from "@/lib/types";
import {
  executeShareOf, type ExecuteAccountComputer, type ExecutePairAnswer, type ExecutePairRequest,
} from "@/lib/execute";
import { isPrivateAddress, pairingLinks, sharedAt } from "./share";

/*
 * Execute on your other computers, through the account. A computer that shares its Execute (share.ts) says where in
 * its entry (devices.execute_share: its private addresses and the port). Another computer of the account offers it in
 * Execute's Run on menu, and asks it for a pairing (execute_pair_requests): from its own two-factor session, with a
 * fresh code unless the computer asked takes requests without one. The computer asked decides by its setting for
 * requests from elsewhere (refuse, ask you, or do it), and answers with one of T3's one-time pairing codes, sealed to a
 * key the asking computer made for this request and keeps in memory: X25519, HKDF-SHA256 and AES-256-GCM, bound to the
 * request's id. Anyone else who can read the row (the database, a backup) learns nothing they can use. The asking
 * computer then pairs as Add a computer does, and its frame keeps the session T3 gives it.
 */

const g = globalThis as typeof globalThis & {
  /** Requests this computer sent: the key their answer is sealed to, which computer, and what it does with requests. */
  __pacedmindPairAsked?: Map<string, { key: crypto.KeyObject; deviceId: string; name: string; asks: boolean; at: number }>;
  /** This computer's share as last written to its entry, and when. */
  __pacedmindSharePublished?: { deviceId: string; key: string; at: number };
  __pacedmindShareFailedAt?: number;
  __pacedmindPairSyncFailed?: boolean;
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
  const [devices, shares, me, state] = await Promise.all([
    repo.listDevices(), repo.listExecuteShares().catch(() => ({} as Awaited<ReturnType<typeof repo.listExecuteShares>>)),
    thisDevice(), readAuthState(),
  ]);
  const fresh = (codeFreshUntil(state) ?? 0) > Date.now();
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
      needsCode: d.remoteCode && !fresh,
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
  if (device.remoteCode || given) {
    const problem = await stepUp(code);
    if (problem) return { error: problem, needCode: true };
  }
  for (const [id, a] of asked()) if (Date.now() - a.at > 15 * 60_000) asked().delete(id);
  const pair = crypto.generateKeyPairSync("x25519");
  try {
    const r = await repo.createExecutePairRequest(deviceId, rawPublic(pair.publicKey).toString("base64url"));
    asked().set(r.id, { key: pair.privateKey, deviceId, name: device.name, asks: device.remoteStart === "ask", at: Date.now() });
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
 * the first this computer reaches; the first of them when it reaches none (pairing then says why).
 */
async function bestAddress(addresses: string[], port: number): Promise<string> {
  const tailnet = (a: string) => a.startsWith("100.");
  const order = [...addresses.filter(tailnet), ...addresses.filter((a) => !tailnet(a))].filter(isPrivateAddress);
  const ok = await Promise.all(order.map((a) => reaches(a, port)));
  return order[ok.indexOf(true)] ?? order[0] ?? addresses[0];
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

/** Hands out a pairing code, sealed to the asking computer's key. */
async function send(r: { id: string; publicKey: string }): Promise<string | null> {
  const at = sharedAt();
  if (!at) {
    await repo.answerExecutePairRequest(r.id, "refused", { note: "Execute on your other computers is off there" });
    return "Execute on your other computers is off here.";
  }
  try {
    const pairing = await pairingLinks();
    await repo.answerExecutePairRequest(r.id, "sent", { sealed: seal(r.id, r.publicKey, { code: pairing.code, ...at }) });
    return null;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await repo.answerExecutePairRequest(r.id, "refused", { note: `Execute couldn't make a pairing code there: ${message}` }).catch(() => {});
    return message;
  }
}

/** Decides one request by this computer's settings, as for a session asked from elsewhere (requests.ts). */
async function handle(r: ExecutePairRequest, settings: Settings) {
  const refuse = (note: string) => repo.answerExecutePairRequest(r.id, "refused", { note });
  if (!sharedAt()) return refuse("Execute on your other computers is off there");
  if (settings.remoteStart === "off") return refuse("Taking requests from elsewhere is off there");
  if (!r.freshCode && settings.remoteCode !== false) return refuse("That computer takes requests from elsewhere only with a two-factor code");
  const from = await repo.getDevice(r.fromDeviceId);
  if (!from || from.revokedAt) return refuse("The computer asking isn't signed in to PacedMind anymore");
  if (settings.remoteStart === "auto") return void (await send(r));
  pairApprovals().set(r.id, {
    id: r.id, fromDeviceId: r.fromDeviceId, name: from.name, requestedAt: Date.parse(r.requestedAt), expiresAt: Date.parse(r.expiresAt),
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
  const problem = await send(r);
  return problem ? { ok: false, error: problem } : { ok: true, message: `${a.name} can use Execute here now` };
}

export async function refusePair(id: string) {
  pairApprovals().delete(id);
  await repo.answerExecutePairRequest(id, "refused", { note: "Refused on the computer" }).catch(() => {});
}
