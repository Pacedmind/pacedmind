import * as repo from "@/server/repo";
import { NO_STORE, guardMobileRead, guardMobileWrite } from "@/server/mobile";
import { noteView, noteViews } from "@/server/notes";
import { Refused } from "@/server/store/shared";
import { CloudReadOnly } from "@/lib/billing";
import { NOTE_BODY_MAX } from "@/lib/types";

export const dynamic = "force-dynamic";

/** The phone's Notes tab: your notes, newest first, with where each belongs and the tasks made from it. */
export async function GET() {
  try {
    await guardMobileRead();
    return Response.json({ notes: await noteViews() }, { headers: NO_STORE });
  } catch (e) {
    if (e instanceof Response) return e;
    throw e;
  }
}

/** A new note from the phone: `{ "body": "…", "voice": true }` (voice: it's a voice note's transcript). */
export async function POST(request: Request) {
  try {
    await guardMobileWrite(request);
    const input = (await request.json().catch(() => null)) as { body?: unknown; voice?: unknown } | null;
    if (typeof input?.body !== "string" || !input.body.trim()) return Response.json({ error: "Write something first." }, { status: 400, headers: NO_STORE });
    if (input.body.length > NOTE_BODY_MAX) return Response.json({ error: `A note holds at most ${NOTE_BODY_MAX} characters.` }, { status: 400, headers: NO_STORE });
    const note = await repo.addNote({ body: input.body, source: input.voice === true ? "voice" : "typed" });
    return Response.json({ note: await noteView(note.id) }, { status: 201, headers: NO_STORE });
  } catch (e) {
    if (e instanceof Response) return e;
    if (e instanceof Refused || e instanceof CloudReadOnly) return Response.json({ error: e.message }, { status: 400, headers: NO_STORE });
    throw e;
  }
}
