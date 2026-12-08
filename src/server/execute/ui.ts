import "server-only";
import fs from "node:fs";
import path from "node:path";

/**
 * Execute's UI: PacedMind's fork of T3 Code's web app (execute-ui/, built by `npm run execute-ui -- build` with the
 * base /execute-app/). The desktop window's frame gets it from Next (src/app/execute-app), your other devices from the
 * share port (share.ts): the same files, and a page that says which of the two it is.
 */
export const executeUiDir = () =>
  path.resolve(/* turbopackIgnore: true */ process.env.ORGANIZER_EXECUTE_UI ?? path.join(process.cwd(), "execute-ui", "dist"));

/** Whether the fork is built here. */
export const executeUiBuilt = (root = executeUiDir()) => fs.existsSync(/* turbopackIgnore: true */ path.join(root, "index.html"));

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json", ".webmanifest": "application/manifest+json",
  ".wasm": "application/wasm", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".webp": "image/webp",
  ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".otf": "font/otf", ".mp3": "audio/mpeg",
  ".glb": "model/gltf-binary", ".bcmap": "application/octet-stream", ".pfb": "application/octet-stream", ".txt": "text/plain; charset=utf-8",
};

export interface UiFile {
  body: Buffer;
  type: string;
  /** Vite's hashed assets never change under their name. */
  cacheControl: string;
}

/** A file of the build by its path inside it (`assets/index-…js`), or null: outside the build, missing, or a folder. */
export function executeUiFile(root: string, relative: string): UiFile | null {
  if (!relative || relative.includes("\0")) return null;
  const file = path.resolve(root, path.normalize(relative));
  if (!file.startsWith(root + path.sep)) return null;
  try {
    if (!fs.statSync(/* turbopackIgnore: true */ file).isFile()) return null;
  } catch {
    return null;
  }
  const ext = path.extname(file).toLowerCase();
  const hashed = path.relative(root, file).replaceAll("\\", "/").startsWith("assets/");
  return {
    body: fs.readFileSync(/* turbopackIgnore: true */ file),
    type: TYPES[ext] ?? "application/octet-stream",
    cacheControl: hashed ? "public, max-age=31536000, immutable" : "no-cache",
  };
}

/**
 * Its page, with `host` as `window.__PACEDMIND__` (what the fork reads to know where it runs) and `nonce` on every
 * script, for a Content Security Policy that allows only those.
 */
export function executeUiPage(root: string, nonce: string, host: Record<string, unknown>): string {
  const config = `<script nonce="${nonce}">window.__PACEDMIND__=${JSON.stringify(host).replace(/</g, "\\u003c")};</script>`;
  return fs.readFileSync(/* turbopackIgnore: true */ path.join(root, "index.html"), "utf8")
    .replace(/<script(?![^>]*\bnonce=)/g, `<script nonce="${nonce}"`)
    .replace(/<head>/i, `<head>${config}`);
}
