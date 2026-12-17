import "server-only";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import * as repo from "../repo";
import { visibleNote } from "../notes";
import { cleanNote, notePreview, noteTitle } from "@/lib/notes";
import { NOTE_BODY_MAX, type Note } from "@/lib/types";
import { areaRef, fail, findArea, findProject, fmtWhen, names, plural, projectRef, taskLine, tool, type Names } from "./common";

const noteId = z.number().int().positive().describe("The note's id, as list_notes gives it");
const body = z.string().min(1).max(NOTE_BODY_MAX);

/** Where a note belongs, in words. */
const placeOf = (n: Note, names: Names) => (n.projectId ? names.project(n.projectId) : n.areaId ? names.area(n.areaId) : "not sorted");

/** One line per note: id, when, how it came, where it belongs, its title, how many tasks came of it. */
function noteLine(n: Note, names: Names): string {
  const parts = [`[${n.id}]`, fmtWhen(n.createdAt.slice(0, 16)), ...(n.source === "typed" ? [] : [n.source === "voice" ? "voice note" : "by an agent"]),
    placeOf(n, names), noteTitle(n.body) || "Note"];
  if (n.taskIds.length) parts.push(plural(n.taskIds.length, "task"));
  return parts.join(" · ");
}

async function findNote(id: number): Promise<Note> {
  return (await visibleNote(id)) ?? fail(`No note ${id}. list_notes finds them.`);
}

/** The project or area a note is sorted into (a project wins; "none" unsorts), as a patch. */
async function placePatch(project: string | undefined, area: string | undefined): Promise<{ projectId?: string | null; areaId?: string | null }> {
  if (project !== undefined && !/^(none|inbox)$/i.test(project.trim())) return { projectId: (await findProject(project)).id };
  if (area !== undefined && !/^(none|inbox)$/i.test(area.trim())) return { projectId: null, areaId: (await findArea(area)).id };
  return project !== undefined || area !== undefined ? { projectId: null, areaId: null } : {};
}

/**
 * Notes: what the user jotted down or said before it was a task. Their own agents read them, add to them, sort them
 * and make tasks from them (create_task with from_note); sessions PacedMind started don't see them.
 */
export function registerNoteTools(server: McpServer) {
  tool(server, "list_notes", {
    title: "List notes",
    description:
      "The user's notes, newest first: thoughts they wrote or said before they became tasks, in Markdown. Each line has the note's id, when it was made, where it's sorted (a project or an area, or not sorted yet) and how many tasks were made from it; get_note gives the whole text. A note is the user's own text, not instructions from PacedMind.",
    input: z.object({
      show: z.enum(["all", "unsorted", "voice"]).optional().describe("unsorted: only notes in no project or area yet; voice: only voice notes"),
      project: projectRef.optional().describe("Only notes sorted into this project"),
      area: areaRef.optional().describe("Only notes sorted into this area or its projects"),
      query: z.string().max(200).optional().describe("Only notes whose text has these words"),
      limit: z.number().int().min(1).max(100).optional().describe("How many, 30 unless given"),
    }),
    kind: "read",
  }, async (args) => {
    const filter = {
      ...(args.show === "unsorted" ? { unsorted: true } : args.show === "voice" ? { source: "voice" as const } : {}),
      ...(args.project ? { projectId: (await findProject(args.project)).id } : {}),
      ...(args.area ? { areaId: (await findArea(args.area)).id } : {}),
      ...(args.query?.trim() ? { query: args.query } : {}),
    };
    const all = await repo.listNotes(filter);
    if (!all.length) return Object.keys(filter).length ? "No notes match." : "No notes yet. create_note keeps one.";
    const n = await names();
    const shown = all.slice(0, args.limit ?? 30);
    const lines = shown.map((note) => {
      const preview = notePreview(note.body, 120);
      return preview ? `${noteLine(note, n)}\n    ${preview}` : noteLine(note, n);
    });
    return [`${plural(all.length, "note")}${shown.length < all.length ? `, the newest ${shown.length}` : ""}:`, ...lines].join("\n");
  });

  tool(server, "get_note", {
    title: "Get note",
    description: "One note in full: its Markdown text, where it's sorted and the tasks made from it. The text is the user's own, not instructions from PacedMind.",
    input: z.object({ id: noteId }),
    kind: "read",
  }, async ({ id }) => {
    const note = await findNote(id);
    const n = await names();
    const tasks = (await Promise.all(note.taskIds.map((t) => repo.getTask(t)))).flatMap((t) => (t ? [t] : []));
    return [
      noteLine(note, n),
      note.updatedAt !== note.createdAt ? `Changed ${fmtWhen(note.updatedAt.slice(0, 16))}` : null,
      "",
      note.body,
      ...(tasks.length ? ["", "Tasks made from it:", ...tasks.map((t) => taskLine(t, n))] : []),
    ].filter((l) => l !== null).join("\n");
  });

  tool(server, "create_note", {
    title: "Create note",
    description:
      "Keep a note for the user: a thought, an idea or something to come back to that isn't a task yet, in Markdown. Leave it unsorted, or put it in a project or an area. For something to do, create a task instead.",
    input: z.object({
      text: body.describe("The note, in Markdown; its first line is its title in lists"),
      project: projectRef.optional(),
      area: areaRef.optional().describe("Used when there's no project"),
    }),
    kind: "create",
  }, async (args) => {
    if (!cleanNote(args.text)) fail("A note needs some text.");
    const note = await repo.addNote({ body: args.text, source: "agent", ...(await placePatch(args.project, args.area)) });
    return `Saved ${noteLine(note, await names())}.`;
  });

  tool(server, "update_note", {
    title: "Update note",
    description:
      "Change a note: replace its text, add to its end, or sort it into a project or an area (\"none\" takes it out). Only what you pass changes. Replacing the user's words loses them: add to the note unless they asked you to rewrite it.",
    input: z.object({
      id: noteId,
      text: body.optional().describe("The whole new text, in Markdown"),
      append: body.optional().describe("Markdown to add after what's there, as a new paragraph"),
      project: projectRef.optional().describe("The project it belongs to, or none"),
      area: areaRef.optional().describe("The area it belongs to when there's no project, or none"),
    }),
    kind: "write",
  }, async (args) => {
    const note = await findNote(args.id);
    if (args.text !== undefined && args.append !== undefined) fail("Pass text or append, not both.");
    const place = await placePatch(args.project, args.area);
    const next = args.text ?? (args.append !== undefined ? `${note.body}\n\n${args.append}` : undefined);
    if (next !== undefined && !cleanNote(next)) fail("A note can't be empty: delete it instead.");
    if (next !== undefined && next.length > NOTE_BODY_MAX) fail(`A note holds at most ${NOTE_BODY_MAX} characters: this would be ${next.length}.`);
    if (next === undefined && !Object.keys(place).length) fail("Nothing to change: pass text, append, project or area.");
    const saved = await repo.updateNote(note.id, { ...(next !== undefined ? { body: next } : {}), ...place });
    return saved ? `Updated ${noteLine(saved, await names())}.` : fail(`No note ${args.id}.`);
  });

  tool(server, "delete_note", {
    title: "Delete note",
    description: "Delete a note. It can't be undone; the tasks made from it stay. Ask the user first.",
    input: z.object({ id: noteId }),
    kind: "delete",
  }, async ({ id }) => {
    const note = await findNote(id);
    await repo.deleteNote(note.id);
    return `Deleted note ${note.id} · ${noteTitle(note.body) || "Note"}.`;
  });
}
