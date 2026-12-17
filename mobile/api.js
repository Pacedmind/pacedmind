import { Directory, File, Paths } from "expo-file-system";

/**
 * The hosted app's mobile API (src/app/api/mobile/, src/server/mobile.ts). The sign-in lives in the app's WebView as
 * the hosted app's HttpOnly cookies; on Android, React Native's requests use the same cookie store, so these carry them
 * and nothing here ever holds a token. Writes name the app's origin, which the server requires.
 */
export class SignedOut extends Error {
  constructor() { super("Sign in first"); }
}

/** A refusal the server says a current two-factor code would turn around. */
export class NeedsCode extends Error {}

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
      const data = res.status === 204 ? {} : await res.json().catch(() => null);
      if (!res.ok) {
        const message = data?.error ?? `PacedMind answered ${res.status}. Try again.`;
        // needAgent: a task you do yourself, which the phone hands to an agent only once you pick one.
        throw data?.needCode ? new NeedsCode(message) : Object.assign(new Error(message), { status: res.status, needAgent: !!data?.needAgent });
      }
      return data;
    } catch (e) {
      if (e instanceof SignedOut || e instanceof NeedsCode) throw e;
      if (e?.name === "AbortError") throw new Error("PacedMind didn't answer. Check your connection.");
      throw e instanceof Error && e.message && !/network request failed/i.test(e.message) ? e : new Error("You're offline.");
    } finally {
      clearTimeout(timer);
    }
  }
  return {
    home: () => call("/api/mobile/home"),
    // A new task: the quick add's text, and what the new task's Advanced set (mobileCreate on the server).
    add: (text, more = {}) => call("/api/mobile/tasks", { method: "POST", body: { text, ...more } }),
    // What Advanced offers: your areas and projects, labels in use, your computers and their models.
    newTaskOptions: () => call("/api/mobile/tasks"),
    done: (id, done) => call(`/api/mobile/tasks/${id}`, { method: "POST", body: { done } }),
    list: (which) => call(`/api/mobile/list?which=${encodeURIComponent(which)}`),
    task: (id) => call(`/api/mobile/tasks/${id}`),
    tomorrow: (id) => call(`/api/mobile/tasks/${id}`, { method: "POST", body: { tomorrow: true } }),
    // Where a task's session runs and with what: the computers, their agents, models and thinking levels.
    runOptions: (id) => call(`/api/mobile/tasks/${id}/start`),
    start: (id, { agent, deviceId, executeAccountId, model, effort, code } = {}) => call(`/api/mobile/tasks/${id}/start`, {
      method: "POST",
      body: Object.fromEntries(Object.entries({ agent, deviceId, executeAccountId, model, effort, code }).filter(([, v]) => v)),
    }),
    subtask: (id, subtask, done) => call(`/api/mobile/tasks/${id}`, { method: "POST", body: { subtask, done } }),
    days: (from, count = 7) => call(`/api/mobile/list?which=days&from=${encodeURIComponent(from)}&count=${count}`),
    // Plans a task on a day ("YYYY-MM-DD", or null: off the calendar) at a time ("HH:mm", or null: any time that day).
    plan: (id, date, time) => call(`/api/mobile/tasks/${id}`, { method: "POST", body: { plan: { date, time } } }),
    timeline: () => call("/api/mobile/list?which=timeline"),
    // Sessions (waiting for you, at work, earlier), Projects by area, and one project with its open tasks.
    sessions: () => call("/api/mobile/list?which=sessions"),
    projects: () => call("/api/mobile/list?which=projects"),
    project: (id) => call(`/api/mobile/list?which=project&id=${encodeURIComponent(id)}`),
    // An area's open to-dos (its tasks in no project).
    todos: (id) => call(`/api/mobile/list?which=todos&id=${encodeURIComponent(id)}`),
    // Puts a project or an area aside (hidden true), or back.
    /** Deletes a project; its tasks stay in its area (the answer's `kept` says how many). */
    deleteProject: (id) => call(`/api/mobile/projects/${encodeURIComponent(id)}`, { method: "DELETE", body: {} }),
    /**
     * Changes an activity from one of its days: `{ occurrence, title?, start?, end? }` (`occurrence` as the server gave
     * it for that day); one that repeats changes every time it comes. `deleteEvent` deletes all of it.
     */
    changeEvent: (eventId, change) => call(`/api/mobile/events/${eventId}`, { method: "POST", body: change }),
    deleteEvent: (eventId, occurrence) => call(`/api/mobile/events/${eventId}`, { method: "DELETE", body: { occurrence } }),
    hide: (kind, id, hidden) => call("/api/mobile/hide", { method: "POST", body: { kind, id, hidden } }),
    answer: (id, answer, code) => call("/api/mobile/answer", { method: "POST", body: { id, answer, ...(code ? { code } : {}) } }),
    computers: () => call("/api/mobile/computers"),
    askToPair: (body) => call("/api/mobile/pair", { method: "POST", body }),
    pairState: (id) => call(`/api/mobile/pair?id=${encodeURIComponent(id)}`),
    withdrawPair: (id) => call(`/api/mobile/pair?id=${encodeURIComponent(id)}`, { method: "DELETE", body: {} }),
    // Notes: what you wrote or said before it was a task. Each answer with a note has it as the lists show it.
    notes: () => call("/api/mobile/notes"),
    note: (id) => call(`/api/mobile/notes/${id}`),
    addNote: (body, voice) => call("/api/mobile/notes", { method: "POST", body: { body, ...(voice ? { voice: true } : {}) } }),
    // `change`: { body } rewrites it; { projectId, areaId } sorts it (both null: not sorted).
    updateNote: (id, change) => call(`/api/mobile/notes/${id}`, { method: "POST", body: change }),
    deleteNote: (id) => call(`/api/mobile/notes/${id}`, { method: "DELETE", body: {} }),
    // Makes tasks from a note: one for each open list item, else one from the whole note.
    noteTasks: (id) => call(`/api/mobile/notes/${id}/tasks`, { method: "POST", body: {} }),
  };
}

/**
 * What the phone last saw (Home, Inbox, Upcoming, your notes, your computers), so each opens on it at once and works offline. In
 * the app's own storage (backups are off); kept per origin, and deleted when the account signs out.
 */
const savedFile = (name) => new File(Paths.document, `${name}.json`);
const SAVED = ["home", "inbox", "upcoming", "computers", "sessions", "projects", "notes", "places"];
/** Saved one per item: `project-<id>`. */
const SAVED_EACH = ["project-", "days-", "task-"];

export function cached(origin, name) {
  try {
    const file = savedFile(name);
    if (!file.exists) return null;
    const saved = JSON.parse(file.textSync());
    return saved?.origin === origin && saved.data ? saved : null;
  } catch {
    return null;
  }
}

export function cache(origin, name, data) {
  try {
    const file = savedFile(name);
    if (!file.exists) file.create();
    file.write(JSON.stringify({ origin, at: Date.now(), data }));
  } catch {
    // A phone without space still shows what it fetched.
  }
}

export function forgetAll() {
  for (const name of SAVED) {
    try {
      const file = savedFile(name);
      if (file.exists) file.delete();
    } catch {
      // Nothing to forget.
    }
  }
  try {
    for (const item of new Directory(Paths.document).list()) {
      if (item instanceof File && item.name.endsWith(".json") && SAVED_EACH.some((prefix) => item.name.startsWith(prefix))) item.delete();
    }
  } catch {
    // Nothing to forget.
  }
}

/** Home from before this version kept it as `{ home }`. */
export function cachedHome(origin) {
  const saved = cached(origin, "home");
  return saved ? { at: saved.at, home: saved.data } : null;
}
export const cacheHome = (origin, home) => cache(origin, "home", home);
