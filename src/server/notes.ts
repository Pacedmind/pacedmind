import "server-only";
import * as repo from "./repo";
import { projectColor } from "@/lib/colors";
import { noteTasks, notePreview, noteTitle } from "@/lib/notes";
import { taskHref, type Area, type Note, type NoteSource, type Project, type Task } from "@/lib/types";
import type { NoteFilter } from "./store/shared";

/*
 * Notes as the app shows them (the Notes page, the phone's Notes tab) and what making tasks from one does. The data
 * functions are repo.ts's; the MCP tools (mcp/notes.ts) use the same rules.
 */

/** A task made from a note, as a note lists it. */
export interface NoteTaskView {
  id: number;
  key: string;
  title: string;
  done: boolean;
  href: string;
}

/** A note with what a list and its page show: its title and second line, where it belongs in words, and its tasks. */
export interface NoteView {
  id: number;
  title: string;
  preview: string;
  body: string;
  source: NoteSource;
  areaId: string | null;
  projectId: string | null;
  /** The project's name, else the area's; null while it isn't sorted. */
  place: string | null;
  /** That project's or area's color. */
  color: string | null;
  tasks: NoteTaskView[];
  createdAt: string;
  updatedAt: string;
}

/** A problem the person can fix, in words for them. */
export class NoteProblem extends Error {}

function view(note: Note, areas: Area[], projects: Project[], tasks: Map<number, Task>): NoteView {
  const project = note.projectId ? projects.find((p) => p.id === note.projectId) : undefined;
  const area = note.areaId ? areas.find((a) => a.id === note.areaId) : undefined;
  return {
    id: note.id, title: noteTitle(note.body) || "Note", preview: notePreview(note.body), body: note.body, source: note.source,
    areaId: note.areaId, projectId: note.projectId,
    place: project?.name ?? area?.name ?? null,
    color: project ? projectColor(project, areas) : area?.color ?? null,
    tasks: note.taskIds.flatMap((id) => {
      const t = tasks.get(id);
      return t ? [{ id: t.id, key: t.key, title: t.title, done: t.status === "done" || t.status === "canceled", href: taskHref(t) }] : [];
    }),
    createdAt: note.createdAt, updatedAt: note.updatedAt,
  };
}

/** The notes a filter leaves, newest first, as the app shows them. */
export async function noteViews(filter: NoteFilter = {}): Promise<NoteView[]> {
  const [notes, areas, projects] = await Promise.all([repo.listNotes(filter), repo.listAreas(), repo.listProjects()]);
  const linked = notes.some((n) => n.taskIds.length);
  const tasks = new Map((linked ? await repo.listTasks() : []).map((t) => [t.id, t]));
  return notes.map((n) => view(n, areas, projects, tasks));
}

/** A note you can see (not one sorted into a hidden area or project), or null. */
export async function visibleNote(id: number): Promise<Note | null> {
  const note = await repo.getNote(id);
  return note && (await repo.isTaskVisible(note)) ? note : null;
}

/** One note as the app shows it, or null. */
export async function noteView(id: number): Promise<NoteView | null> {
  const note = await visibleNote(id);
  if (!note) return null;
  const [areas, projects, tasks] = await Promise.all([
    repo.listAreas(), repo.listProjects(), Promise.all(note.taskIds.map((t) => repo.getTask(t))),
  ]);
  return view(note, areas, projects, new Map(tasks.flatMap((t) => (t ? [[t.id, t] as const] : []))));
}

/**
 * Makes tasks from a note: one for each list item that isn't checked off, or, when it lists nothing, one with the
 * note's title and its text as the description. They go where the note is sorted (its project, else its area, else
 * the Inbox), without a day, and the note remembers them. An item that already has a task of that name isn't made
 * again. Answers the new tasks.
 */
export async function tasksFromNote(id: number): Promise<Task[]> {
  const note = await visibleNote(id);
  if (!note) throw new NoteProblem("That note isn't there any more.");
  const have = new Set((await Promise.all(note.taskIds.map((t) => repo.getTask(t)))).flatMap((t) => (t ? [t.title.trim().toLowerCase()] : [])));
  const titles = noteTasks(note.body).filter((t) => !have.has(t.toLowerCase()));
  if (!titles.length) throw new NoteProblem(note.taskIds.length ? "Its tasks are made already." : "There's nothing in it to make a task from.");
  const title = noteTitle(note.body);
  const whole = titles.length === 1 && titles[0] === noteTitle(note.body, 200);
  const made: Task[] = [];
  for (const t of titles) {
    const task = await repo.createTask({
      title: t, projectId: note.projectId, areaId: note.areaId,
      description: whole ? note.body : title && title !== t ? `From the note "${title}".` : "",
      plannedDate: null,
    });
    await repo.linkNoteTask(note.id, task.id);
    made.push(task);
  }
  return made;
}
