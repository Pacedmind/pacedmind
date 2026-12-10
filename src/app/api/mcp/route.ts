import { createMcpHandler } from "mcp-handler";
import { authorizeMcp } from "@/server/auth";
import { SERVER_INSTRUCTIONS, registerTools } from "@/server/mcp";
import { runAs } from "@/server/mcp/principal";
import { noteClient } from "@/server/signals";
import { runAsAgent } from "@/server/supabase";
import { EXECUTE_CALLER, agentDisplayName } from "@/lib/agent-names";

// The tools live in src/server/mcp: planning.ts (areas, projects, tasks), calendar.ts (events, agenda,
// work hours) and agents.ts (dependencies, sessions and the start_task / finish_task protocol). A new server is
// made for every request, inside runAs, so a session's token only ever sees that session's tools.
const handler = createMcpHandler(registerTools, {
  serverInfo: { name: "pacedmind", version: "0.4.0" },
  instructions: SERVER_INSTRUCTIONS,
});

async function guarded(req: Request): Promise<Response> {
  const caller = await authorizeMcp(req);
  if (caller instanceof Response) return caller;
  const { who, agentToken, scope } = caller;
  // In the hosted app, every query of the request runs with the agent's own token (row level security), and the tools
  // it gets are those its connection may use.
  if (agentToken) return runAsAgent(agentToken, () => runAs(who, () => handler(req), null, scope ?? null));
  // An agent says which client it is: in its initialize request, or with every request since MCP 2026-07-28
  // (params._meta). A session's records it (signals.ts keeps that to once per client and version); for your own agents
  // it names the sessions they ask for, else their User-Agent does. Execute's threads use Execute's own token.
  let client: { name?: unknown; version?: unknown } | null = null;
  if (req.method === "POST") {
    const body: unknown = await req.clone().json().catch(() => null);
    for (const m of Array.isArray(body) ? body : [body]) {
      const params = m && typeof m === "object" ? (m as { params?: Record<string, unknown> }).params : undefined;
      const meta = params?._meta as Record<string, unknown> | undefined;
      const info = (meta?.["io.modelcontextprotocol/clientInfo"] ?? params?.clientInfo) as { name?: unknown; version?: unknown } | undefined;
      if (info && typeof info === "object") {
        client = info;
        break;
      }
    }
  }
  if (who.kind === "session") {
    if (client) await noteClient(who.sessionId, client.name, client.version).catch(() => {});
    return runAs(who, () => handler(req));
  }
  const name = who.via === "execute" ? EXECUTE_CALLER : agentDisplayName(client?.name) ?? agentDisplayName(req.headers.get("user-agent"));
  return runAs(who, () => handler(req), name);
}

export { guarded as GET, guarded as POST, guarded as DELETE };
