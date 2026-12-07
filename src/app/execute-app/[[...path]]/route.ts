import fs from "node:fs";
import path from "node:path";
import { MODE, authState } from "@/server/supabase";
import { nextStep } from "@/server/auth-flow";
import { computerAccessProblem } from "@/server/computer-access";
import { engineConnection, ensureEngine } from "@/server/execute/engine";
import { deviceConfig } from "@/server/device";
import { executeRemotes } from "@/server/execute/remotes";

export const dynamic = "force-dynamic";

/**
 * Execute's UI: PacedMind's fork of T3 Code's web app (execute-ui/, built by `npm run execute-ui -- build`),
 * framed by the Execute page. Its page gets the address of T3's server on this computer and PacedMind's session
 * with it, so like the Execute page it needs the desktop window (proxy.ts) and computer access. Its own Content
 * Security Policy is proxy.ts's `executeAppPolicy`; the nonce goes on the page's scripts here.
 */
const dist = () => path.resolve(/* turbopackIgnore: true */ process.env.ORGANIZER_EXECUTE_UI ?? path.join(process.cwd(), "execute-ui", "dist"));

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json", ".webmanifest": "application/manifest+json",
  ".wasm": "application/wasm", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".webp": "image/webp",
  ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".otf": "font/otf", ".mp3": "audio/mpeg",
  ".glb": "model/gltf-binary", ".bcmap": "application/octet-stream", ".pfb": "application/octet-stream", ".txt": "text/plain; charset=utf-8",
};

const text = (body: string, status: number) => new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });

export async function GET(request: Request, ctx: RouteContext<"/execute-app/[[...path]]">) {
  if (MODE !== "desktop") return text("Execute runs in the desktop app.", 404);
  const root = dist();
  if (!fs.existsSync(/* turbopackIgnore: true */ path.join(root, "index.html"))) {
    return text("Execute's UI isn't built on this computer yet: npm run execute-ui -- build.", 503);
  }
  const parts = (await ctx.params).path ?? [];
  const relative = parts.length ? path.normalize(parts.join("/")) : "index.html";
  const file = path.resolve(root, relative);
  if (!file.startsWith(root + path.sep)) return text("Not found.", 404);
  const ext = path.extname(file).toLowerCase();

  // Routes live in the hash, so only the page itself is HTML.
  if (!ext || ext === ".html") return page(request, root);
  if (!fs.existsSync(/* turbopackIgnore: true */ file) || !fs.statSync(/* turbopackIgnore: true */ file).isFile()) return text("Not found.", 404);
  const body = fs.readFileSync(/* turbopackIgnore: true */ file);
  const hashed = relative.replaceAll("\\", "/").startsWith("assets/");
  return new Response(new Uint8Array(body), {
    headers: {
      "Content-Type": TYPES[ext] ?? "application/octet-stream",
      "Cache-Control": hashed ? "public, max-age=31536000, immutable" : "no-cache",
    },
  });
}

async function page(request: Request, root: string) {
  const state = await authState();
  if (state && nextStep(state)) return text("Sign in first.", 401);
  const access = await computerAccessProblem();
  if (access) return text(access, 403);
  await ensureEngine();
  const t3 = engineConnection();
  if (!t3) return text("Execute's engine isn't ready.", 503);
  const nonce = request.headers.get("x-nonce") ?? "";
  const host = {
    httpBaseUrl: t3.origin,
    wsBaseUrl: t3.origin.replace(/^http/, "ws"),
    token: t3.token,
    // The name a device it pairs with knows it by (Devices → Connected here there).
    computer: deviceConfig().name,
    // The other computers' addresses this page's Content Security Policy lets it reach (proxy.ts, the same list):
    // one added since takes a reload of the frame.
    remotes: executeRemotes(),
  };
  const config = `<script nonce="${nonce}">window.__PACEDMIND__=${JSON.stringify(host).replace(/</g, "\\u003c")};</script>`;
  const html = fs.readFileSync(/* turbopackIgnore: true */ path.join(root, "index.html"), "utf8")
    .replace(/<script(?![^>]*\bnonce=)/g, `<script nonce="${nonce}"`)
    .replace(/<head>/i, `<head>${config}`);
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}
