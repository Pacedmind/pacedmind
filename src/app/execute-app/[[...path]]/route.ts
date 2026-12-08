import { MODE, authState } from "@/server/supabase";
import { nextStep } from "@/server/auth-flow";
import { computerAccessProblem } from "@/server/computer-access";
import { engineConnection, ensureEngine } from "@/server/execute/engine";
import { deviceConfig } from "@/server/device";
import { executeRemotes } from "@/server/execute/remotes";
import { executeUiBuilt, executeUiDir, executeUiFile, executeUiPage } from "@/server/execute/ui";

export const dynamic = "force-dynamic";

/**
 * Execute's UI: PacedMind's fork of T3 Code's web app (execute-ui/, built by `npm run execute-ui -- build`),
 * framed by the Execute page. Its page gets the address of T3's server on this computer and PacedMind's session
 * with it, so like the Execute page it needs the desktop window (proxy.ts) and computer access. Its own Content
 * Security Policy is proxy.ts's `executeAppPolicy`; the nonce goes on the page's scripts here. Your other devices get
 * the same files from the share port, without that session (src/server/execute/share.ts).
 */
const text = (body: string, status: number) => new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });

export async function GET(request: Request, ctx: RouteContext<"/execute-app/[[...path]]">) {
  if (MODE !== "desktop") return text("Execute runs in the desktop app.", 404);
  const root = executeUiDir();
  if (!executeUiBuilt(root)) return text("Execute's UI isn't built on this computer yet: npm run execute-ui -- build.", 503);
  const parts = (await ctx.params).path ?? [];
  const relative = parts.join("/");
  // Routes live in the hash, so only the page itself is HTML.
  if (!relative || !/\.[^/]+$/.test(relative) || relative.toLowerCase().endsWith(".html")) return page(request, root);
  const file = executeUiFile(root, relative);
  if (!file) return text("Not found.", 404);
  return new Response(new Uint8Array(file.body), { headers: { "Content-Type": file.type, "Cache-Control": file.cacheControl } });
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
  const html = executeUiPage(root, nonce, {
    httpBaseUrl: t3.origin,
    wsBaseUrl: t3.origin.replace(/^http/, "ws"),
    token: t3.token,
    // The name a device it pairs with knows it by (Devices → Connected here there).
    computer: deviceConfig().name,
    // The other computers' addresses this page's Content Security Policy lets it reach (proxy.ts, the same list):
    // one added since takes a reload of the frame.
    remotes: executeRemotes(),
  });
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}
