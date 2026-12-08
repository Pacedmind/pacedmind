import "server-only";
import * as repo from "@/server/repo";
import { usesCloud } from "@/server/scope";
import { computerAccessProblem } from "@/server/computer-access";
import { readAuthState, supabase } from "@/server/supabase";
import { STEP_UP_REFUSED, codeFreshUntil, refusedStepUp, verifyCode } from "@/server/step-up";
import { deviceOnline, type Device } from "@/lib/types";

/*
 * The PacedMind app on your phone asks one of your computers for its Execute, through the account, the way another
 * computer does (pairing.ts): the phone makes an X25519 key for the request and keeps it, the hosted app files the
 * request from the phone's own two-factor sign-in (the database names that sign-in, and the computer shows "Your
 * phone"), and the computer asked decides by its setting for requests from elsewhere and answers with T3's one-time
 * pairing code sealed to the phone's key. The hosted app hands the sealed answer back as it is: only the phone opens
 * it (mobile/pairing.js), and only the phone reaches the computer's private address (its Wi-Fi or Tailscale).
 */

/** One of the account's computers as the phone's Agents tab lists it. */
export interface PhoneComputer {
  id: string;
  name: string;
  platform: Device["platform"];
  online: boolean;
  /** Where its Execute is reached ("http://100.101.2.3:4321"), or null while it doesn't share it. */
  origins: string[] | null;
  /** What it does with a request from elsewhere: refuse, ask you there, or answer by itself. */
  takes: Device["remoteStart"];
  /** Whether asking it takes a two-factor code you haven't entered in the last few minutes. */
  needsCode: boolean;
}

const signInFirst = "Your computers' Execute comes with PacedMind Cloud. Sign in to your account.";

/** The account's computers that share their Execute or are online, one per name and system, the latest first. */
export async function phoneComputers(): Promise<PhoneComputer[]> {
  if (!(await usesCloud())) return [];
  const [devices, shares, state] = await Promise.all([
    repo.listDevices(), repo.listExecuteShares().catch(() => ({} as Awaited<ReturnType<typeof repo.listExecuteShares>>)), readAuthState(),
  ]);
  const fresh = (codeFreshUntil(state) ?? 0) > Date.now();
  const seen = (d: Device) => Date.parse(d.lastSeenAt ?? d.createdAt) || 0;
  const latest = new Map<string, Device>();
  for (const d of devices) {
    if (d.revokedAt || (!shares[d.id] && !deviceOnline(d))) continue;
    const same = `${d.name.toLowerCase()}|${d.platform}`;
    const was = latest.get(same);
    if (!was || (!!shares[d.id] && !shares[was.id]) || (!!shares[d.id] === !!shares[was.id] && seen(d) > seen(was))) latest.set(same, d);
  }
  return [...latest.values()].map((d) => {
    const share = shares[d.id];
    return {
      id: d.id, name: d.name, platform: d.platform, online: deviceOnline(d),
      origins: share ? share.addresses.map((a) => `http://${a}:${share.port}`) : null,
      takes: d.remoteStart, needsCode: d.remoteCode && !fresh,
    };
  }).sort((a, b) => Number(b.online) - Number(a.online) || Number(!!b.origins) - Number(!!a.origins) || a.name.localeCompare(b.name));
}

const KEY = /^[A-Za-z0-9_-]{43}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What the phone app calls itself: its model, without control characters, at most 60 characters. */
export const phoneLabel = (value: unknown) =>
  typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 60) : "";

/** Asks a computer for its Execute for the phone that holds `publicKey`. The request's id, or why not. */
export async function phoneAskToPair(
  deviceId: unknown, publicKey: unknown, code: unknown, name: unknown,
): Promise<{ id: string; asks: boolean; name: string } | { error: string; needCode?: boolean }> {
  if (!(await usesCloud())) return { error: signInFirst };
  if (typeof deviceId !== "string" || !UUID.test(deviceId) || typeof publicKey !== "string" || !KEY.test(publicKey)) return { error: "That request isn't one PacedMind takes." };
  const access = await computerAccessProblem();
  if (access) return { error: access };
  const device = await repo.getDevice(deviceId);
  if (!device || device.revokedAt) return { error: "That computer isn't signed in to PacedMind anymore." };
  if (device.remoteStart === "off") {
    return { error: `${device.name} doesn't take requests from elsewhere. Change that there, in Settings → Computers.` };
  }
  const typed = typeof code === "string" ? code.trim() : "";
  if (typed) {
    const wrong = await verifyCode(await supabase(), typed);
    if (wrong) return { error: wrong, needCode: true };
  } else if (device.remoteCode && (codeFreshUntil(await readAuthState()) ?? 0) <= Date.now()) {
    return { error: `${device.name} asks for a two-factor code. Enter a current one.`, needCode: true };
  }
  try {
    const r = await repo.createExecutePairRequest(device.id, publicKey, phoneLabel(name) || "Phone");
    return { id: r.id, asks: device.remoteStart === "ask", name: device.name };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (!refusedStepUp(message)) return { error: message };
    return { error: typed ? STEP_UP_REFUSED : `${device.name} asks for a two-factor code. Enter a current one.`, needCode: true };
  }
}

/** What became of the phone's request: waiting, the sealed answer for the phone to open, or why not. */
export async function phonePairState(id: string): Promise<
  { state: "waiting" } | { state: "sent"; sealed: string } | { state: "refused" | "expired" | "withdrawn" | "gone"; note: string | null }
> {
  if (!UUID.test(id)) return { state: "gone", note: "That request is gone. Ask again." };
  const [r] = await repo.listExecutePairRequests({ ids: [id] });
  // The database shows the phone's sign-in only its own requests.
  if (!r || r.fromDeviceId) return { state: "gone", note: "That request is gone. Ask again." };
  if (r.status === "pending") return Date.parse(r.expiresAt) > Date.now() ? { state: "waiting" } : { state: "expired", note: null };
  if (r.status === "sent" && r.sealed) return { state: "sent", sealed: r.sealed };
  return { state: r.status === "sent" ? "refused" : r.status, note: r.note };
}

/** Takes back the phone's request while it waits (you left the screen). */
export async function phoneWithdraw(id: string) {
  if (UUID.test(id)) await repo.answerExecutePairRequest(id, "withdrawn").catch(() => {});
}
