import { MODE } from "@/server/supabase";
import { tailscaleStatus } from "@/server/tailscale";

/** Tailscale on this computer (src/server/tailscale.ts), for the header's Tailscale button. Desktop app only. */
export async function GET() {
  if (MODE !== "desktop") return new Response("Not found", { status: 404 });
  return Response.json(await tailscaleStatus(), { headers: { "Cache-Control": "no-store" } });
}
