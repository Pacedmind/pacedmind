import { EXECUTE_ACCOUNT_ID } from "@/lib/agent-models";
import { NO_STORE, guardMobileRead, guardMobileWrite, mobileRunOptions, mobileStart } from "@/server/mobile";

export const dynamic = "force-dynamic";

const taskId = async (ctx: RouteContext<"/api/mobile/tasks/[id]/start">) => {
  const id = Number((await ctx.params).id);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};

const text = (value: unknown, max: number) => (typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null);

/** What the phone's Execute sheet offers for a task: your computers, their agents, models and thinking levels (mobileRunOptions). */
export async function GET(_request: Request, ctx: RouteContext<"/api/mobile/tasks/[id]/start">) {
  try {
    await guardMobileRead();
    const id = await taskId(ctx);
    const options = id ? await mobileRunOptions(id) : null;
    if (!options) return Response.json({ error: "That task isn't open anymore." }, { status: 404, headers: NO_STORE });
    return Response.json(options, { headers: NO_STORE });
  } catch (e) {
    if (e instanceof Response) return e;
    throw e;
  }
}

/**
 * Hands a task to an agent on one of your computers, from the phone: `{ agent?, deviceId?, executeAccountId?, model?, effort?, code? }`
 * (mobileStart). Refused with `needCode` until a current two-factor code goes with it, unless that computer takes
 * requests without one, and with `needAgent` for a task you do yourself until the phone names Claude Code or Codex.
 */
export async function POST(request: Request, ctx: RouteContext<"/api/mobile/tasks/[id]/start">) {
  try {
    await guardMobileWrite(request);
    const id = await taskId(ctx);
    if (!id) return Response.json({ error: "No such task" }, { status: 404, headers: NO_STORE });
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const agent = body?.agent === "claude" || body?.agent === "codex" ? (body.agent as "claude" | "codex") : null;
    const accountId = body?.executeAccountId;
    if (accountId != null && (typeof accountId !== "string" || !EXECUTE_ACCOUNT_ID.test(accountId))) {
      return Response.json({ error: "Pick an Execute account again." }, { status: 400, headers: NO_STORE });
    }
    const run = { agent, deviceId: text(body?.deviceId, 100), executeAccountId: accountId, model: text(body?.model, 200), effort: text(body?.effort, 40) };
    const r = await mobileStart(id, run, text(body?.code, 20) ?? "");
    if (!r.ok) {
      return Response.json({ error: r.error, needCode: !!r.needCode, needAgent: !!r.needAgent },
        { status: r.needCode ? 403 : 409, headers: NO_STORE });
    }
    return Response.json({ message: r.message, launchPendingUntil: r.launchPendingUntil }, { headers: NO_STORE });
  } catch (e) {
    if (e instanceof Response) return e;
    throw e;
  }
}
