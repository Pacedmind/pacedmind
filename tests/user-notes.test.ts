import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// This computer's own store, empty, in a folder of its own.
const dir = mkdtempSync(path.join(tmpdir(), "pacedmind-user-notes-test-"));
process.env.ORGANIZER_DB = path.join(dir, "organizer.db");
process.env.ORGANIZER_SEED = "empty";
process.env.ORGANIZER_MODE = "desktop";

test("a note's title, second line and tasks come from its Markdown", async () => {
  const { cleanNote, noteTasks, notePreview, noteTitle } = await import("../src/lib/notes");
  assert.equal(cleanNote("\r\n\n  first\u0007 line\r\n\tsecond\n\n"), "  first line\n\tsecond");
  assert.equal(noteTitle("\n## **Pricing** page\nrest"), "Pricing page");
  assert.equal(noteTitle("---\n```\ncode\n```\n- [ ] _first_ item"), "code");
  assert.equal(noteTitle("x".repeat(100)).length, 80);
  assert.equal(notePreview("# Title\n\n- one\n- [x] two\n> three"), "one two three");
  assert.deepEqual(noteTasks("# Plan\n- [ ] first\n- [x] done\n* second\n1. third\n- first\n```\n- in code\n```"), ["first", "second", "third"]);
  assert.deepEqual(noteTasks("Call the accountant\nabout the invoices"), ["Call the accountant"]);
  assert.deepEqual(noteTasks("Shopping\n- [x] all done"), []);
  assert.deepEqual(noteTasks("   \n"), []);
});

test("notes in this computer's own store: sorting, filters, tasks, hidden places and deletes", async () => {
  const repo = await import("../src/server/repo");
  const { noteView, noteViews, tasksFromNote, visibleNote } = await import("../src/server/notes");
  const area = await repo.createArea({ name: "Notes test", color: "#123456" });
  const project = await repo.createProject({ name: "Website", areaId: area.id });

  const ideas = await repo.addNote({ body: "\n# Ideas\n\n- [ ] first thing\n- [x] done thing\n- second thing\n", source: "typed" });
  assert.equal(ideas.body, "# Ideas\n\n- [ ] first thing\n- [x] done thing\n- second thing");
  assert.deepEqual([ideas.source, ideas.areaId, ideas.projectId, ideas.taskIds], ["typed", null, null, []]);
  const call = await repo.addNote({ body: "Call the accountant", source: "voice", projectId: project.id });
  // A project brings its area.
  assert.deepEqual([call.projectId, call.areaId], [project.id, area.id]);
  await assert.rejects(repo.addNote({ body: " \n ", source: "typed" }), /Write something first/);
  await assert.rejects(repo.addNote({ body: "x", source: "typed", projectId: "nope" }), /Unknown project/);
  await assert.rejects(repo.addNote({ body: "x", source: "typed", areaId: "nope" }), /Unknown area/);

  const ids = async (filter = {}) => (await repo.listNotes(filter)).map((n) => n.id);
  assert.deepEqual(await ids(), [call.id, ideas.id]);
  assert.deepEqual(await ids({ unsorted: true }), [ideas.id]);
  assert.deepEqual(await ids({ source: "voice" }), [call.id]);
  assert.deepEqual(await ids({ query: "ACCOUNTANT" }), [call.id]);
  assert.deepEqual(await ids({ areaId: area.id }), [call.id]);
  assert.deepEqual(await ids({ limit: 1 }), [call.id]);

  const sorted = await repo.updateNote(ideas.id, { areaId: area.id });
  assert.deepEqual([sorted?.projectId, sorted?.areaId], [null, area.id]);
  const unsorted = await repo.updateNote(ideas.id, { projectId: null, areaId: null });
  assert.deepEqual([unsorted?.projectId, unsorted?.areaId], [null, null]);
  await assert.rejects(repo.updateNote(ideas.id, { body: "  " }), /can't be empty/);
  assert.equal(await repo.updateNote(9999, { body: "x" }), null);

  // One task for each item that isn't checked off, in the Inbox (the note isn't sorted), without a day.
  const made = await tasksFromNote(ideas.id);
  assert.deepEqual(made.map((t) => t.title), ["first thing", "second thing"]);
  assert.deepEqual(made.map((t) => [t.projectId, t.areaId, t.plannedDate, t.description]), [
    [null, null, null, 'From the note "Ideas".'], [null, null, null, 'From the note "Ideas".'],
  ]);
  assert.deepEqual((await repo.getNote(ideas.id))?.taskIds, made.map((t) => t.id));
  await assert.rejects(tasksFromNote(ideas.id), /made already/);
  // A new item makes only its own task.
  await repo.updateNote(ideas.id, { body: `${unsorted!.body}\n- third thing` });
  assert.deepEqual((await tasksFromNote(ideas.id)).map((t) => t.title), ["third thing"]);

  // A note without a list is one task, with the note as its description, where the note is sorted.
  const [one] = await tasksFromNote(call.id);
  assert.deepEqual([one.title, one.description, one.projectId], ["Call the accountant", "Call the accountant", project.id]);
  await repo.linkNoteTask(call.id, one.id);
  assert.deepEqual((await repo.getNote(call.id))?.taskIds, [one.id]);
  await assert.rejects(repo.linkNoteTask(call.id, 987654), /Unknown note or task/);

  const view = await noteView(call.id);
  assert.deepEqual([view?.title, view?.place, view?.color, view?.tasks.map((t) => t.title)], ["Call the accountant", "Website", "#123456", ["Call the accountant"]]);
  assert.deepEqual((await noteViews({ unsorted: true })).map((n) => [n.title, n.preview, n.tasks.length]), [["Ideas", "first thing done thing second thing third thing", 3]]);

  // A hidden project puts its notes aside with it, without changing them.
  await repo.updateProject(project.id, { hidden: true });
  assert.deepEqual(await ids(), [ideas.id]);
  assert.equal(await visibleNote(call.id), null);
  assert.equal(await noteView(call.id), null);
  await assert.rejects(tasksFromNote(call.id), /isn't there any more/);
  assert.ok((await repo.listAllNotes()).some((n) => n.id === call.id));
  await repo.updateProject(project.id, { hidden: false });
  assert.deepEqual(await ids(), [call.id, ideas.id]);

  // A deleted task leaves its note; a deleted project leaves the note in its area; a deleted note leaves its tasks.
  await repo.deleteTask(one.id);
  assert.deepEqual((await repo.getNote(call.id))?.taskIds, []);
  await repo.deleteProject(project.id);
  assert.deepEqual([(await repo.getNote(call.id))?.projectId, (await repo.getNote(call.id))?.areaId], [null, area.id]);
  assert.equal(await repo.deleteNote(ideas.id), true);
  assert.equal(await repo.deleteNote(ideas.id), false);
  assert.equal(await repo.getNote(ideas.id), null);
  for (const t of made) assert.ok(await repo.getTask(t.id));
});

test("the note tools: agents read, add to and sort notes, and make tasks from them; sessions don't", async () => {
  const repo = await import("../src/server/repo");
  const { createMcpHandler } = await import("mcp-handler");
  const { registerTools } = await import("../src/server/mcp");
  const { runAs } = await import("../src/server/mcp/principal");
  const handler = createMcpHandler(registerTools);
  type Who = Parameters<typeof runAs>[0];
  const meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} };
  async function rpc(who: Who, method: string, params: Record<string, unknown>) {
    const request = new Request("http://127.0.0.1/api/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": method,
        ...(typeof params.name === "string" ? { "Mcp-Name": params.name } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: meta } }),
    });
    const body = await (await runAs(who, () => handler(request))).json();
    assert.equal(body.error, undefined, JSON.stringify(body.error));
    return body.result;
  }
  const call = async (who: Who, name: string, args: Record<string, unknown>) => {
    const result = await rpc(who, "tools/call", { name, arguments: args });
    return { text: (result.content as { text: string }[]).map((c) => c.text).join("\n"), error: !!result.isError };
  };
  const owner: Who = { kind: "owner" };

  const area = await repo.createArea({ name: "Tools test", color: "#654321" });
  const saved = await call(owner, "create_note", { text: "Footer ideas\n\n- [ ] add the docs link", area: area.name });
  assert.match(saved.text, /^Saved \[\d+\] .* · by an agent · Tools test · Footer ideas\.$/);
  const id = Number(/\[(\d+)\]/.exec(saved.text)![1]);
  assert.equal((await repo.getNote(id))?.source, "agent");

  assert.match((await call(owner, "list_notes", { query: "footer" })).text, new RegExp(`^1 note:\\n\\[${id}\\]`));
  assert.equal((await call(owner, "list_notes", { show: "voice", query: "footer" })).text, "No notes match.");
  assert.match((await call(owner, "update_note", { id, append: "- [ ] and the status page" })).text, /^Updated /);
  assert.equal((await repo.getNote(id))?.body, "Footer ideas\n\n- [ ] add the docs link\n\n- [ ] and the status page");
  assert.match((await call(owner, "update_note", { id, text: "a", append: "b" })).text, /not both/);
  assert.match((await call(owner, "update_note", { id })).text, /Nothing to change/);
  assert.match((await call(owner, "update_note", { id, area: "none" })).text, /not sorted/);
  assert.match((await call(owner, "get_note", { id: 424242 })).text, /No note 424242/);

  // A task made from a note is listed on it; a note that isn't there stops the task before it's made.
  const before = (await repo.listAllTasks()).length;
  const refused = await call(owner, "create_task", { title: "From nowhere", from_note: 424242 });
  assert.ok(refused.error);
  assert.equal((await repo.listAllTasks()).length, before);
  const made = await call(owner, "create_task", { title: "Add the docs link to the footer", from_note: id });
  assert.ok(!made.error, made.text);
  const note = await repo.getNote(id);
  assert.equal(note?.taskIds.length, 1);
  assert.match((await call(owner, "get_note", { id })).text, /Tasks made from it:\n.*Add the docs link to the footer/);

  // A session PacedMind started sees no note tools, and can't tie its tasks to notes.
  const task = (await repo.getTask(note!.taskIds[0]))!;
  const session = await repo.createSession({ taskId: task.id, agent: "claude", folder: null, status: "running" });
  const worker: Who = { kind: "session", sessionId: session.id, taskId: task.id };
  const listed = ((await rpc(worker, "tools/list", {})).tools as { name: string }[]).map((t) => t.name);
  assert.ok(listed.includes("create_task"));
  for (const name of ["list_notes", "get_note", "create_note", "update_note", "delete_note"]) assert.ok(!listed.includes(name), name);
  assert.match((await call(worker, "create_task", { title: "Sneaky", from_note: id })).text, /can't link tasks to the user's notes/);

  assert.match((await call(owner, "delete_note", { id })).text, new RegExp(`^Deleted note ${id} · Footer ideas\\.$`));
  assert.ok(await repo.getTask(task.id));
});
