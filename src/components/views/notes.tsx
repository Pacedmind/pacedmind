"use client";
import Link from "next/link";
import { useEffect, useRef, useState, useTransition } from "react";
import { addNoteAction, deleteNoteAction, makeNoteTasksAction, updateNoteAction } from "@/app/actions";
import { useTranslation } from "@/components/language";
import { parseLocal, todayStr } from "@/lib/dates";
import { setNoteCheck } from "@/lib/notes";
import type { NoteView } from "@/server/notes";
import { ConfirmDialog } from "../dialog";
import { Icon, StatusIcon } from "../icons";
import { Markdown } from "../markdown";
import { Button, Dot, IconButton, Kbd, Menu, Segmented, cx, toast } from "../ui";
import { ViewHeader } from "./calendar-parts";

type Filter = "all" | "unsorted" | "voice";
type Place = { projectId: string | null; areaId: string | null };
type Result = { ok: boolean; error?: string };

/**
 * Notes: what you wrote or said before it was a task. The list on the left, by day; the note you picked on the right,
 * its Markdown drawn (its check boxes tick), with where it's sorted, the tasks made from it and **Make tasks**. A new
 * note is written in the box floating at the foot. On a phone the list and the note take turns.
 */
export function NotesView({ notes, areas, projects, initialId }: {
  notes: NoteView[];
  areas: { id: string; name: string; color: string }[];
  projects: { id: string; name: string; areaId: string; color: string }[];
  initialId: number | null;
}) {
  const tx = useTranslation();
  const [filter, setFilter] = useState<Filter>("all");
  const [picked, setPicked] = useState<number | null>(initialId);
  const [editing, setEditing] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  // A note's text as you just changed it (a ticked box), until the page has it.
  const [ahead, setAhead] = useState<{ id: number; body: string } | null>(null);
  const [draft, setDraft] = useState("");
  const [pending, start] = useTransition();
  const box = useRef<HTMLTextAreaElement>(null);

  const shown = notes.filter((n) => (filter === "unsorted" ? !n.areaId && !n.projectId : filter === "voice" ? n.source === "voice" : true));
  // On a wide window a note is always open: the one you picked, else the newest. On a phone, only one you picked.
  const current = notes.find((n) => n.id === picked) ?? shown[0] ?? null;
  const body = current && ahead?.id === current.id ? ahead.body : current?.body ?? "";
  const unsorted = notes.filter((n) => !n.areaId && !n.projectId).length;

  function act<R extends Result>(run: () => Promise<R>, then?: (r: R) => void) {
    start(async () => {
      try {
        const r = await run();
        if (!r.ok) toast(tx.generated(r.error ?? "Something went wrong"), "error");
        else then?.(r);
      } catch {
        toast(tx("Something went wrong"), "error");
      }
      setAhead(null);
    });
  }

  function pick(id: number | null) {
    setPicked(id);
    setEditing(null);
  }

  function add() {
    const text = draft.trim();
    if (!text || pending) return;
    act(() => addNoteAction(text), (r) => {
      setDraft("");
      setFilter((f) => (f === "voice" ? "all" : f));
      if (r.id) pick(r.id);
    });
  }

  function save() {
    if (!current || editing === null) return;
    const text = editing.trim();
    if (!text) return toast(tx("A note can't be empty: delete it instead."), "error");
    if (text === current.body) return setEditing(null);
    act(() => updateNoteAction(current.id, { body: text }), () => setEditing(null));
  }

  function check(line: number, checked: boolean) {
    if (!current) return;
    const next = setNoteCheck(body, line, checked);
    if (next === body) return;
    setAhead({ id: current.id, body: next });
    act(() => updateNoteAction(current.id, { body: next }));
  }

  // The box grows with what you write, up to a third of the window.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, Math.round(window.innerHeight / 3))}px`;
  }, [draft]);

  const today = todayStr();
  const dayOf = (stamp: string) => {
    const days = Math.round((parseLocal(today).getTime() - parseLocal(stamp.slice(0, 10)).getTime()) / 86_400_000);
    if (days === 0) return tx("Today");
    if (days === 1) return tx("Yesterday");
    return tx.date(parseLocal(stamp.slice(0, 10)), stamp.slice(0, 4) === today.slice(0, 4) ? "EEEE, d MMM" : "EEEE, d MMM yyyy");
  };
  const days: { label: string; notes: NoteView[] }[] = [];
  for (const n of shown) {
    const label = dayOf(n.createdAt);
    const last = days[days.length - 1];
    if (last?.label === label) last.notes.push(n);
    else days.push({ label, notes: [n] });
  }
  const how = (n: NoteView) => (n.source === "voice" ? tx("Voice note") : n.source === "agent" ? tx("By an agent") : null);
  const places: { value: Place; label: string; icon: React.ReactNode; hint?: string }[] = [
    { value: { projectId: null, areaId: null }, label: tx("Not sorted"), icon: <span className="inline-block h-2 w-2 rounded-full border border-mut2" /> },
    ...areas.flatMap((a) => [
      { value: { projectId: null, areaId: a.id }, label: a.name, icon: <Dot color={a.color} /> },
      ...projects.filter((p) => p.areaId === a.id).map((p) => ({ value: { projectId: p.id, areaId: a.id }, label: p.name, icon: <Dot color={p.color} />, hint: a.name })),
    ]),
  ];

  return (
    <section aria-label={tx("Notes")} className="relative flex min-w-0 flex-1 flex-col">
      <ViewHeader icon="note" title={tx("Notes")} />
      <div className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-line pl-5 pr-4 max-sm:pl-4 max-sm:pr-3">
        <Segmented value={filter} onChange={setFilter}
          options={[{ value: "all", label: tx("All") }, { value: "unsorted", label: tx("Not sorted") }, { value: "voice", label: tx("Voice") }]} />
        <span className="truncate text-[12px] text-mut2">
          {tx.count(notes.length, "note")}{unsorted > 0 && ` · ${tx("{0} not sorted", [unsorted])}`}
        </span>
      </div>

      <div className="flex min-h-0 flex-1">
        {/* The list. */}
        <div className={cx("w-[372px] shrink-0 overflow-y-auto border-r border-line px-2 pb-28 pt-1 max-md:w-full max-md:border-r-0", picked !== null && "max-md:hidden")}>
          {days.map((day) => (
            <div key={day.label}>
              <div className="px-3 pb-1.5 pt-4 text-[12px] font-medium text-mut2">{day.label}</div>
              {day.notes.map((n) => {
                const on = current?.id === n.id;
                return (
                  <button key={n.id} type="button" aria-current={on || undefined} onClick={() => pick(n.id)}
                    className={cx("mb-0.5 flex w-full flex-col gap-1 rounded-lg px-3 py-2.5 text-left", on ? "bg-sel max-md:bg-transparent" : "hover:bg-hover")}>
                    <span className="w-full truncate text-[13px] font-semibold text-strong">{n.title}</span>
                    {n.preview && <span className="line-clamp-2 w-full text-[12.5px] leading-[1.45] text-mut">{n.preview}</span>}
                    <span className="mt-0.5 flex w-full items-center gap-1.5 text-[11.5px] text-mut2">
                      {n.source === "voice" && <Icon name="mic" size={12} />}
                      <span>{n.createdAt.slice(11, 16)}</span>
                      {n.source === "agent" && <span>· {tx("By an agent")}</span>}
                      <span className="flex-1" />
                      {n.tasks.length > 0 && <span>{tx.count(n.tasks.length, "task")}</span>}
                      {n.place && <>
                        {n.tasks.length > 0 && <span>·</span>}
                        <Dot color={n.color ?? "var(--color-mut2)"} size={6} />
                        <span className="max-w-[120px] truncate">{n.place}</span>
                      </>}
                    </span>
                  </button>
                );
              })}
            </div>
          ))}
          {!shown.length && (
            <div className="px-3 pt-8">
              <p className="text-[13px] text-fg2">{filter === "voice" ? tx("No voice notes") : filter === "unsorted" && notes.length ? tx("Every note is sorted") : tx("No notes yet")}</p>
              {!notes.length && <p className="mt-1 text-[12.5px] leading-relaxed text-mut2">{tx("Write down a thought before it's a task. Your agents can read your notes and make tasks from them.")}</p>}
            </div>
          )}
        </div>

        {/* The note. */}
        <div className={cx("min-w-0 flex-1 overflow-y-auto", picked === null && "max-md:hidden")}>
          {current && (
            <article className="mx-auto max-w-[760px] px-10 pb-36 pt-5 max-md:px-4">
              <div className="flex min-h-7 flex-wrap items-center gap-1.5">
                <IconButton label={tx("Back to the notes")} className="-ml-1.5 md:hidden" onClick={() => pick(null)}><Icon name="chevronLeft" /></IconButton>
                <span className="flex-1 md:hidden" />
                {/* On a phone, when it was made goes under the buttons. */}
                <span className="flex min-w-0 flex-1 items-center gap-1.5 text-[12px] text-mut2 max-md:order-last max-md:basis-full max-md:pt-1.5">
                  {current.source === "voice" && <Icon name="mic" size={13} />}
                  <span className="truncate">
                    {[`${dayOf(current.createdAt)} ${current.createdAt.slice(11, 16)}`, how(current), current.updatedAt !== current.createdAt ? tx("edited") : null].filter(Boolean).join(" · ")}
                  </span>
                </span>
                <Button disabled={pending} onClick={() => act(() => makeNoteTasksAction(current.id))}>
                  <Icon name="plus" size={13} />{tx("Make tasks")}
                </Button>
                <Menu align="right" width={240} items={places}
                  onSelect={(v) => { if (v.projectId !== current.projectId || v.areaId !== current.areaId) act(() => updateNoteAction(current.id, v)); }}
                  trigger={<Button aria-haspopup="menu">
                    {current.place ? <Dot color={current.color ?? "var(--color-mut2)"} /> : null}
                    <span className="max-w-[160px] truncate">{current.place ?? tx("Not sorted")}</span>
                  </Button>} />
                <IconButton label={tx("Edit")} onClick={() => setEditing(editing === null ? body : null)}><Icon name="pen" size={15} /></IconButton>
                <IconButton label={tx("Delete")} onClick={() => setConfirming(true)}><Icon name="trash" size={15} /></IconButton>
              </div>

              {editing !== null ? (
                <div className="mt-4">
                  <textarea autoFocus aria-label={tx("The note's text")} value={editing} maxLength={20000} onChange={(e) => setEditing(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); }
                      if (e.key === "Escape") { e.stopPropagation(); setEditing(null); }
                    }}
                    className="block h-[46vh] w-full resize-y rounded-lg border border-line2 bg-input px-3.5 py-3 font-mono text-[12.5px] leading-[1.6] text-fg outline-none focus:border-ctl" />
                  <div className="mt-2.5 flex items-center gap-2">
                    <Button variant="primary" disabled={pending} onClick={save}>{tx("Save")}</Button>
                    <Button variant="ghost" onClick={() => setEditing(null)}>{tx("Cancel")}</Button>
                    <span className="flex-1" />
                    <span className="text-[11.5px] text-mut2">{tx("Markdown works: headings, lists, check boxes, tables, code.")}</span>
                  </div>
                </div>
              ) : (
                <Markdown text={body} rich breaks onCheck={check} className="mt-4 text-[13.5px] text-fg" />
              )}

              {current.tasks.length > 0 && (
                <div className="mt-8">
                  <div className="flex items-center gap-2 pb-1 text-[12px] font-medium text-mut2">
                    <span>{tx("Tasks from this note")}</span><span>{current.tasks.length}</span>
                  </div>
                  {current.tasks.map((t) => (
                    <Link key={t.id} href={t.href} className="flex h-[38px] items-center gap-3 border-b border-line text-[13px] hover:bg-hover">
                      <span className="w-[60px] shrink-0 font-mono text-[11px] text-mut2">{t.key}</span>
                      <StatusIcon status={t.done ? "done" : "todo"} />
                      <span className={cx("min-w-0 flex-1 truncate", t.done ? "text-mut2 line-through" : "text-fg")}>{t.title}</span>
                    </Link>
                  ))}
                </div>
              )}
            </article>
          )}
          {!current && notes.length > 0 && <p className="px-10 pt-10 text-[12.5px] text-mut2 max-md:hidden">{tx("Pick a note on the left.")}</p>}
        </div>
      </div>

      {/* A new note: floating at the foot, over the note (on a phone, over whichever shows). */}
      <div className="pointer-events-none absolute inset-x-0 bottom-5 flex justify-center px-4 md:left-[372px]">
        <div className="pointer-events-auto flex w-full max-w-[560px] items-end gap-2 rounded-xl border border-line2 bg-raised py-2 pl-4 pr-2 shadow-[var(--shadow-popover)]">
          <textarea ref={box} rows={1} aria-label={tx("New note")} placeholder={tx("Write a note…")} value={draft} maxLength={20000}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); add(); } }}
            className="min-h-7 flex-1 resize-none bg-transparent py-1 text-[13px] leading-[1.5] text-fg outline-none placeholder:text-mut2" />
          <span className="flex h-7 items-center max-sm:hidden"><Kbd>Ctrl ↵</Kbd></span>
          <button type="button" aria-label={tx("Keep the note")} title={tx("Keep the note")} disabled={!draft.trim() || pending} onClick={add}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-accent-strong text-white hover:brightness-110 disabled:opacity-40">
            <Icon name="arrowUp" size={15} strokeWidth={2.2} />
          </button>
        </div>
      </div>

      {confirming && current && (
        <ConfirmDialog title={tx("Delete this note?")} confirmLabel={tx("Delete note")} danger onCancel={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false);
            act(() => deleteNoteAction(current.id), () => pick(null));
          }}>
          {current.tasks.length ? tx("The tasks made from it stay.") : tx("It can't be undone.")}
        </ConfirmDialog>
      )}
    </section>
  );
}
