import { File, Paths } from "expo-file-system";

/**
 * The hosted app's mobile API (src/app/api/mobile/, src/server/mobile.ts). The sign-in lives in the app's WebView as
 * the hosted app's HttpOnly cookies; on Android, React Native's requests use the same cookie store, so these carry them
 * and nothing here ever holds a token. Writes name the app's origin, which the server requires.
 */
export class SignedOut extends Error {
  constructor() { super("Sign in first"); }
}

const TIMEOUT = 15_000;

export function createApi(origin) {
  async function call(path, { method = "GET", body } = {}) {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), TIMEOUT);
    try {
      const res = await fetch(`${origin}${path}`, {
        method,
        credentials: "include",
        signal: abort.signal,
        headers: { Accept: "application/json", ...(body ? { "Content-Type": "application/json", Origin: origin } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      if (res.status === 401) throw new SignedOut();
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error ?? `PacedMind answered ${res.status}. Try again.`);
      return data;
    } catch (e) {
      if (e instanceof SignedOut) throw e;
      if (e?.name === "AbortError") throw new Error("PacedMind didn't answer. Check your connection.");
      throw e instanceof Error && e.message && !/network request failed/i.test(e.message) ? e : new Error("You're offline.");
    } finally {
      clearTimeout(timer);
    }
  }
  return {
    home: () => call("/api/mobile/home"),
    add: (text) => call("/api/mobile/tasks", { method: "POST", body: { text } }),
    done: (id, done) => call(`/api/mobile/tasks/${id}`, { method: "POST", body: { done } }),
  };
}

/**
 * The last Home the phone saw, so the app opens on it at once and works offline. In the app's own storage (backups
 * are off); kept per origin, and deleted when the account signs out.
 */
const homeFile = () => new File(Paths.document, "home.json");

export function cachedHome(origin) {
  try {
    const file = homeFile();
    if (!file.exists) return null;
    const saved = JSON.parse(file.textSync());
    return saved?.origin === origin && saved.home ? saved : null;
  } catch {
    return null;
  }
}

export function cacheHome(origin, home) {
  try {
    const file = homeFile();
    if (!file.exists) file.create();
    file.write(JSON.stringify({ origin, at: Date.now(), home }));
  } catch {
    // A phone without space still shows what it fetched.
  }
}

export function forgetHome() {
  try {
    const file = homeFile();
    if (file.exists) file.delete();
  } catch {
    // Nothing to forget.
  }
}
