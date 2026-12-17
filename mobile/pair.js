import { Platform } from "react-native";
import { getRandomBytes } from "expo-crypto";
import * as SecureStore from "expo-secure-store";
import { NeedsCode, SignedOut } from "./api";
import { pairKey, unseal } from "./pairing-crypto.cjs";
import { executeOrigin, sealedPairing } from "./navigation.cjs";

/**
 * Asking one of your computers for its Execute through your account, without a screen of its own: the list of
 * computers in Agents uses it (computers.jsx), and so does a note handed to an agent on a computer the phone has no
 * session with yet (voice-agent.js). The phone makes a key for the request and keeps it; the computer decides by its
 * setting for requests from elsewhere (it may ask you there) and answers with its one-time pairing code sealed to
 * that key, which only the phone opens.
 */

const POLL_MS = 1500;
const WAIT_MS = 10 * 60_000;

/** What the phone calls itself where the computer asks you: its model. */
export const phoneName = () => String(Platform.constants?.Model ?? (Platform.OS === "ios" ? "iPhone" : "Android phone")).slice(0, 60);

/** Whether the phone gets through to an origin within a couple of seconds (any answer will do). */
export async function reaches(origin) {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 2500);
  try {
    await fetch(`${origin}/`, { method: "GET", signal: abort.signal, credentials: "omit" });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** The first of a computer's addresses the phone reaches, else its first. */
export async function reachable(origins) {
  const ok = await Promise.all(origins.map(reaches));
  return origins[ok.indexOf(true)] ?? origins[0];
}

/**
 * Asks `computer` ({ id, name }, from the account's list) and waits for its answer: { origin, code } with the address
 * the phone reaches and the computer's one-time pairing code, or null when you gave no two-factor code or `control`
 * was stopped. What went wrong is thrown, as a sentence to show.
 *
 * `askCode(problem)` asks you for a two-factor code (`problem`: why the last one didn't do, or null the first time)
 * and answers it or null. `onState("waiting", request)` says the computer has the request (`request.asks`: it asks
 * you there), `onState("opening")` that its answer is in. `control` is the caller's handle: set `stop` to leave, and
 * read `requestId` to take a waiting request back (api.withdrawPair).
 */
export async function askComputer(api, computer, { askCode, onState = () => {}, control = {} }) {
  const key = pairKey(getRandomBytes(32));
  let code = null;
  let request = null;
  while (!request) {
    try {
      request = await api.askToPair({ deviceId: computer.id, publicKey: key.publicKey, code, name: phoneName() });
    } catch (e) {
      if (!(e instanceof NeedsCode)) throw e;
      code = await askCode(code ? e.message : null);
      if (!code || control.stop) return null;
    }
  }
  control.requestId = request.id;
  onState("waiting", request);
  const until = Date.now() + WAIT_MS;
  let answer = { state: "waiting" };
  while (!control.stop && answer.state === "waiting" && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    if (control.stop) return null;
    answer = await api.pairState(request.id).catch((e) => (e instanceof SignedOut ? { state: "gone", note: e.message } : { state: "waiting" }));
  }
  if (control.stop) return null;
  control.requestId = null;
  if (answer.state !== "sent") {
    throw new Error(answer.note ?? (answer.state === "refused" ? `${computer.name} refused.` : `${computer.name} didn't answer in time.`));
  }
  let found;
  try {
    found = sealedPairing(unseal(request.id, key.privateKey, answer.sealed));
  } catch {
    found = null;
  }
  if (!found) throw new Error(`${computer.name}'s answer couldn't be opened here. Ask again.`);
  onState("opening");
  return { origin: await reachable(found.origins), code: found.code };
}

/**
 * Trades a computer's one-time pairing code for a session there, as the page in Agents does: T3 answers with its
 * session cookie, which the phone's requests to that address and the Agents view share. Only the code goes, to the
 * computer's own address.
 */
export async function signInThere(origin, code) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 12000);
  try {
    const answer = await fetch(`${origin}/api/auth/browser-session`, {
      method: "POST", credentials: "include", signal: stop.signal,
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ credential: code }),
    });
    return answer.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Where the phone last had a session with each of your computers, by the computer's id: an address and a name, no
 * secret. Asking there first saves asking the computer again.
 */
const KNOWN_KEY = "pacedmind.execute.known";
const KNOWN_MAX = 8;
export const knownComputers = {
  async all() {
    try {
      const raw = JSON.parse((await SecureStore.getItemAsync(KNOWN_KEY)) ?? "{}");
      const out = {};
      for (const [id, at] of Object.entries(raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {})) {
        const origin = typeof at?.origin === "string" ? executeOrigin(at.origin) : null;
        if (origin) out[id] = { origin, name: String(at.name ?? ""), at: Number(at.at) || 0 };
      }
      return out;
    } catch {
      return {};
    }
  },
  async add(id, origin, name) {
    if (!id) return;
    const all = { ...(await knownComputers.all()), [id]: { origin, name, at: Date.now() } };
    const kept = Object.fromEntries(Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, KNOWN_MAX));
    await SecureStore.setItemAsync(KNOWN_KEY, JSON.stringify(kept)).catch(() => {});
  },
};
