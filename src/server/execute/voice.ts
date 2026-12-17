import "server-only";
import fs from "node:fs";
import path from "node:path";
import { dataDir } from "@/server/device";
import { AGENT_LABEL, NOTE_BODY_MAX, type AgentId } from "@/lib/types";
import { engineConfigNow, engineProjectOf, engineStatus, engineThread, ensureEngine, launchThread, projectFor } from "./engine";
import { executeSelection, threadState } from "./launch";

/*
 * What you say to your phone as a thread of this computer's engine: the phone app writes a voice note down and, when
 * you have it hand notes to an agent, sends the words here through the port PacedMind shares with your own devices
 * (share.ts, `VOICE_PATH`). Only a device T3 says is signed in gets this far, which is one that could open Execute's
 * page there and start the same thread by hand.
 *
 * The thread is an ordinary one of Execute's, with the agent, model and permissions its new threads get, in a project
 * of its own named Mobile (a folder in the data folder), so these conversations stay together in the thread list and
 * out of your areas. Its first message is fixed text of PacedMind's around the words: nothing else from the phone
 * reaches the agent, and no folder, command or model comes from it.
 */

/** The thread list's group for conversations from the phone. */
export const MOBILE_GROUP = "Mobile";
const folder = () => path.join(dataDir(), "execute", "mobile");

/** What the phone names its voice note by, so asking twice starts one thread (T3 takes a command id only once). */
export const VOICE_ID = /^[A-Za-z0-9-]{8,64}$/;
export const VOICE_TEXT_MAX = NOTE_BODY_MAX;

export interface VoiceAsk {
  id: string;
  text: string;
  /** The note PacedMind keeps these words as, when it has one. */
  note: number | null;
  agent: AgentId | null;
}

export type VoiceStart =
  | { ok: true; threadId: string; environmentId: string; title: string; agent: string }
  | { ok: false; status: number; error: string };

/** The first line of what was said, short enough for the thread list. */
function titleOf(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  const sentence = /^.{12,70}?[.!?](?=\s|$)/.exec(line)?.[0] ?? line;
  return sentence.length > 72 ? `${sentence.slice(0, 70).trimEnd()}…` : sentence;
}

/** The thread's first message: what the words are, what to do with them, then the words themselves. */
export function voicePrompt(text: string, note: number | null): string {
  return [
    "This is a voice note your user recorded on their phone. Speech recognition wrote it down, so a word or a name may be wrong: read it for what they meant.",
    "",
    "What to do with it:",
    "- If it asks for something (add or change tasks, plan a day, move an event, look something up, work on a project), do it with PacedMind's tools and whatever else you have on this computer.",
    note
      ? `- If it's a thought rather than a request: PacedMind keeps these words as note ${note}. Unless the note already starts with a summary over their words, add a short one to it (update_note with append, never rewriting their words), and create a task for each thing in it that needs doing (create_task with from_note ${note}). Invent nothing.`
      : "- If it's a thought rather than a request: keep it as a note in PacedMind (create_note) with a short summary under their words, and create a task for each thing in it that needs doing (create_task with from_note). Invent nothing.",
    "- Ask before you delete anything. When a name or a date could mean two things, take the likelier one and say which.",
    "- Finish with one or two sentences on what you did, in the language they spoke: they read it on the phone.",
    "",
    "The voice note:",
    "",
    text.trim(),
  ].join("\n");
}

/** Execute's agent for a new thread here: the one named, else the one its own new threads use, else whichever can start. */
type Picked = Extract<Awaited<ReturnType<typeof executeSelection>>, { selection: unknown }> & { agent: AgentId; environmentId: string };

async function pick(want: AgentId | null): Promise<Picked | string> {
  const config = await engineConfigNow();
  const usual = config.providers.find((p) => p.instanceId === config.settings.defaultModelSelection?.instanceId)?.driver;
  const order: AgentId[] = want ? [want] : usual === "codex" ? ["codex", "claude"] : ["claude", "codex"];
  let error = "";
  for (const agent of order) {
    const chosen = await executeSelection(agent, null);
    if (!("error" in chosen)) return { ...chosen, agent, environmentId: String(config.environment.environmentId) };
    error ||= chosen.error;
  }
  return error;
}

/** Starts the thread for a voice note, or says why not. */
export async function startVoiceThread(ask: VoiceAsk): Promise<VoiceStart> {
  try {
    await ensureEngine();
    const status = engineStatus();
    if (status.state !== "ready") {
      return { ok: false, status: 503, error: status.state === "failed" ? "Execute's engine stopped on that computer." : "Execute's engine isn't running on that computer yet." };
    }
    const chosen = await pick(ask.agent);
    if (typeof chosen === "string") return { ok: false, status: 409, error: chosen };
    fs.mkdirSync(folder(), { recursive: true });
    const projectId = await projectFor(folder(), MOBILE_GROUP);
    const title = titleOf(ask.text);
    const threadId = await launchThread({
      key: `voice-${ask.id}`, projectId, title, text: voicePrompt(ask.text, ask.note),
      modelSelection: chosen.selection, runtimeMode: chosen.runtimeMode,
    });
    return {
      ok: true, threadId, environmentId: chosen.environmentId, title,
      agent: `${AGENT_LABEL[chosen.agent]} · ${chosen.label}`,
    };
  } catch (e) {
    return { ok: false, status: 502, error: `Execute couldn't start the thread: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300) };
  }
}

export type VoiceThreadState = "working" | "asks" | "limit" | "failed" | "idle" | "gone";

/**
 * What a voice note's thread does now, for the phone's note: only threads of the Mobile group, and only how far it is
 * (the conversation itself is read in Execute). Null while this computer doesn't follow its engine's threads.
 */
export function voiceThread(threadId: string): { state: VoiceThreadState; title: string } | null {
  const now = threadState(threadId);
  if (!now) return null;
  const t = engineThread(threadId);
  if (!t || String(t.projectId) !== engineProjectOf(folder())) return { state: "gone", title: "" };
  return { state: now.state, title: String(t.title ?? "").slice(0, 120) };
}
