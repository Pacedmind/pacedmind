import { MODE, authState } from "@/server/supabase";
import { nextStep } from "@/server/auth-flow";
import { computerAccessProblem } from "@/server/computer-access";
import { engineStatus, ensureEngine, onEngineChange } from "@/server/execute/engine";

export const dynamic = "force-dynamic";

/**
 * Where Execute's engine stands (Server-Sent Events, `engine` whenever it changes), for the Execute page, which
 * frames Execute's UI once it's ready. Only the desktop app's window can open it (proxy.ts), with computer access.
 */
export async function GET(request: Request) {
  if (MODE !== "desktop") return new Response("Execute runs in the desktop app.", { status: 404 });
  const state = await authState();
  if (state && nextStep(state)) return new Response("Sign in first.", { status: 401 });
  const access = await computerAccessProblem();
  if (access) return new Response(access, { status: 403 });
  void ensureEngine();

  const encoder = new TextEncoder();
  let close = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let open = true;
      let last = "";
      const send = () => {
        const data = JSON.stringify(engineStatus());
        if (!open || data === last) return;
        last = data;
        controller.enqueue(encoder.encode(`event: engine\ndata: ${data}\n\n`));
      };
      const off = onEngineChange(send);
      const ping = setInterval(() => { if (open) controller.enqueue(encoder.encode(": ping\n\n")); }, 20_000);
      send();
      close = () => {
        if (!open) return;
        open = false;
        clearInterval(ping);
        off();
        try { controller.close(); } catch { /* already closed */ }
      };
      request.signal.addEventListener("abort", () => close());
    },
    cancel() { close(); },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" } });
}
