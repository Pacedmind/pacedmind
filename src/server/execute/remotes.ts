import fs from "node:fs";
import net from "node:net";
import path from "node:path";

/*
 * The other computers Execute's frame may reach besides this computer's own engine (127.0.0.1): their addresses,
 * added from Execute's "Add a computer" (/api/execute/remotes) before the frame pairs with one. proxy.ts adds them to
 * the frame's Content Security Policy, so a page there can't talk to any other address.
 *
 * Addresses only: no tokens (the frame keeps the paired sessions, as T3's web app does). Each one is checked on every
 * read, so a line someone else put in the file can only be another such address. Imported by proxy.ts, so no
 * "server-only" here.
 */

const file = () =>
  path.join(process.env.ORGANIZER_DB ? path.dirname(process.env.ORGANIZER_DB) : path.join(/*turbopackIgnore: true*/ process.cwd(), "data"), "execute", "remotes.json");

const MAX = 50;
const HOST = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i;

/**
 * The origin of a T3 server's address ("http://192.168.1.5:3773"), from a pairing link, a URL or "host:port"; null
 * for anything else. Never this computer itself, which the frame reaches anyway.
 */
export function remoteOrigin(input: string): string | null {
  const text = input.trim();
  if (!text || text.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!(net.isIP(host) || HOST.test(host))) return null;
  if (host === "localhost" || host.startsWith("127.") || host === "::1") return null;
  return url.origin;
}

let cache: { mtime: number; list: string[] } | null = null;

/** The addresses added so far, each checked again. */
export function executeRemotes(): string[] {
  try {
    const stat = fs.statSync(/*turbopackIgnore: true*/ file());
    if (cache?.mtime === stat.mtimeMs) return cache.list;
    const raw: unknown = JSON.parse(fs.readFileSync(/*turbopackIgnore: true*/ file(), "utf8"));
    const list = Array.isArray(raw) ? raw.filter((o): o is string => typeof o === "string" && remoteOrigin(o) === o).slice(-MAX) : [];
    cache = { mtime: stat.mtimeMs, list };
    return list;
  } catch {
    return [];
  }
}

/** Adds an address; true when it's new (the frame has to load again to reach it). */
export function addExecuteRemote(origin: string): boolean {
  if (remoteOrigin(origin) !== origin) throw new Error("That isn't a computer's address.");
  const list = executeRemotes();
  if (list.includes(origin)) return false;
  const next = [...list, origin].slice(-MAX);
  fs.mkdirSync(path.dirname(/*turbopackIgnore: true*/ file()), { recursive: true });
  fs.writeFileSync(/*turbopackIgnore: true*/ file(), JSON.stringify(next, null, 2));
  cache = null;
  return true;
}

/** The addresses as CSP sources: each origin, and its WebSocket twin. */
export const remoteSources = (list: string[]) =>
  list.flatMap((o) => [o, o.replace(/^http/, "ws")]).join(" ");
