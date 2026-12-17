import type { ReactNode } from "react";

/*
 * The small part of Markdown that agents write in reports and that tasks' descriptions use: headings, paragraphs,
 * lists, quotes, code and tables (shown as they are), with `code`, **bold**, *italic*, ~~struck~~ and links inline. It
 * builds React elements, never HTML, and only http(s) addresses become links. `rich` (a note) draws the rest of what
 * people write too: headings by their level, tables as tables, and list items with check boxes.
 */

/** A list item; `task` when it starts with a check box (`- [ ] text`), with the line of the text it's on. */
type Item = { text: string; depth: number; task?: { checked: boolean; text: string; line: number } };
type Block =
  | { kind: "p" | "quote"; text: string; lines?: string[] }
  | { kind: "h"; text: string; level: number }
  | { kind: "ul" | "ol"; items: Item[] }
  | { kind: "pre"; text: string }
  | { kind: "table"; text: string; head: string[]; rows: string[][] }
  | { kind: "hr" };

const BULLET = /^(\s*)[-*+]\s+(.*)$/;
const NUMBER = /^(\s*)\d+[.)]\s+(.*)$/;
const RULE = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
const DIVIDER = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const CHECK = /^\[([ xX])\]\s+(.*)$/;
const startsBlock = (line: string) => /^\s*(```|#{1,6}\s|>|\|)/.test(line) || BULLET.test(line) || NUMBER.test(line);
const cells = (row: string) => row.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());

function blocks(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    if (/^\s*```/.test(line)) {
      const body: string[] = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) body.push(lines[i]);
      out.push({ kind: "pre", text: body.join("\n") });
      i++;
      continue;
    }
    const heading = /^\s*(#{1,6})\s+(.*)$/.exec(line);
    if (heading) { out.push({ kind: "h", text: heading[2], level: heading[1].length }); i++; continue; }
    if (RULE.test(line)) { out.push({ kind: "hr" }); i++; continue; }
    if (/^\s*\|/.test(line)) {
      const rows: string[] = [];
      for (; i < lines.length && /^\s*\|/.test(lines[i]); i++) rows.push(lines[i].trim());
      // A table has its divider under its first row; anything else that starts with a bar is shown as it is.
      if (rows.length > 1 && DIVIDER.test(rows[1])) out.push({ kind: "table", text: rows.join("\n"), head: cells(rows[0]), rows: rows.slice(2).map(cells) });
      else out.push({ kind: "pre", text: rows.join("\n") });
      continue;
    }
    if (/^\s*>/.test(line)) {
      const quote: string[] = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) quote.push(lines[i].replace(/^\s*>\s?/, ""));
      out.push({ kind: "quote", text: quote.join(" ") });
      continue;
    }
    const list = BULLET.test(line) ? BULLET : NUMBER.test(line) ? NUMBER : null;
    if (list) {
      const items: Item[] = [];
      while (i < lines.length) {
        const m = RULE.test(lines[i]) ? null : list.exec(lines[i]);
        if (m) {
          const check = CHECK.exec(m[2]);
          items.push({
            text: m[2], depth: Math.min(3, Math.floor(m[1].replace(/\t/g, "  ").length / 2)),
            ...(check ? { task: { checked: check[1] !== " ", text: check[2], line: i } } : {}),
          });
          i++;
        } else if (items.length && /^\s+\S/.test(lines[i]) && !startsBlock(lines[i])) {
          const last = items[items.length - 1];
          last.text += ` ${lines[i].trim()}`;
          if (last.task) last.task.text += ` ${lines[i].trim()}`;
          i++;
        } else break;
      }
      out.push({ kind: list === BULLET ? "ul" : "ol", items });
      continue;
    }
    const para: string[] = [];
    for (; i < lines.length && lines[i].trim() && !startsBlock(lines[i]); i++) para.push(lines[i].trim());
    out.push({ kind: "p", text: para.join(" "), lines: para });
  }
  return out;
}

// Link text and addresses have a length limit, so a long run of unclosed brackets can't make a text slow to show.
const INLINE = /`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]]{1,300})\]\((https?:\/\/[^)\s]{1,2000})\)|(https?:\/\/[^\s)<>]+[^\s)<>.,;:!?'"])|(?<![\w*])\*([^*\s][^*]*?)\*(?![\w*])|(?<!\w)_([^_\s][^_]*?)_(?!\w)|~~([^~\n]+)~~/g;

const linkClass = "text-fg2 underline decoration-line-strong underline-offset-2 hover:decoration-fg3";

function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    const at = m.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    const key = out.length;
    // A path or command in backticks breaks anywhere on a phone rather than widening the page.
    if (m[1] !== undefined) out.push(<code key={key} className="rounded bg-hover px-1 py-px font-mono text-[11.5px] text-fg3 max-md:wrap-anywhere">{m[1]}</code>);
    else if (m[2] !== undefined) out.push(<strong key={key} className="font-semibold text-fg2">{m[2]}</strong>);
    else if (m[3] !== undefined) out.push(<a key={key} href={m[4]} target="_blank" rel="noreferrer" className={linkClass}>{m[3]}</a>);
    else if (m[5] !== undefined) out.push(<a key={key} href={m[5]} target="_blank" rel="noreferrer" className={`${linkClass} break-all`}>{m[5]}</a>);
    else if (m[8] !== undefined) out.push(<s key={key} className="text-mut2">{m[8]}</s>);
    else out.push(<em key={key}>{m[6] ?? m[7]}</em>);
    last = at + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Inline Markdown only: for one-line texts such as a criterion's note or a question. */
export function InlineMarkdown({ text }: { text: string }) {
  return <>{inline(text)}</>;
}

const HEADINGS = ["text-[19px] leading-snug", "text-[16px] leading-snug", "text-[14px]", "text-[13.5px]"];

/**
 * `breaks` keeps a paragraph's line breaks as they were typed, as in a GitHub issue: for texts people write, like a
 * task's description. `className` replaces the size and color of the text. `rich` draws a note: headings by level,
 * tables, check boxes; with `onCheck` the boxes can be ticked (the line of the text the box is on, and what it becomes).
 */
export function Markdown({ text, className, breaks = false, rich = false, onCheck }: {
  text: string; className?: string; breaks?: boolean; rich?: boolean; onCheck?: (line: number, checked: boolean) => void;
}) {
  // On a phone, a word longer than the line breaks; code and tables keep their lines and scroll sideways.
  return (
    <div className={`flex flex-col gap-2 leading-relaxed max-md:wrap-break-word ${className ?? "text-[12.5px] text-mut"}`}>
      {blocks(text).map((b, i) => {
        switch (b.kind) {
          case "h":
            return rich
              ? <p key={i} role="heading" aria-level={b.level} className={`pt-2 font-semibold text-strong ${HEADINGS[Math.min(b.level, HEADINGS.length) - 1]}`}>{inline(b.text)}</p>
              : <p key={i} className="pt-1 font-medium text-fg2">{inline(b.text)}</p>;
          case "hr":
            return <hr key={i} className="my-1 border-line" />;
          case "table":
            if (!rich) return <pre key={i} className="overflow-x-auto rounded-md border border-line bg-raised px-3 py-2 font-mono text-[11.5px] leading-[1.55] text-fg3">{b.text}</pre>;
            return (
              <div key={i} className="overflow-x-auto rounded-md border border-line">
                <table className="w-full border-collapse text-left">
                  <thead>
                    <tr className="bg-raised">{b.head.map((c, k) => <th key={k} className="border-b border-line px-3 py-1.5 font-medium text-fg2">{inline(c)}</th>)}</tr>
                  </thead>
                  <tbody>
                    {b.rows.map((row, r) => (
                      <tr key={r} className="border-b border-line last:border-b-0">
                        {b.head.map((_, k) => <td key={k} className="px-3 py-1.5 align-top">{inline(row[k] ?? "")}</td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case "p":
            return <p key={i}>{breaks && b.lines ? b.lines.map((l, k) => <span key={k}>{k > 0 && <br />}{inline(l)}</span>) : inline(b.text)}</p>;
          case "quote":
            return <p key={i} className="border-l-2 border-line-strong pl-3 text-mut2">{inline(b.text)}</p>;
          case "pre":
            return <pre key={i} className="overflow-x-auto rounded-md border border-line bg-raised px-3 py-2 font-mono text-[11.5px] leading-[1.55] text-fg3">{b.text}</pre>;
          default: {
            const Tag = b.kind === "ul" ? "ul" : "ol";
            return (
              <Tag key={i} className={`flex flex-col gap-1 pl-5 ${b.kind === "ul" ? "list-disc" : "list-decimal"} marker:text-dim`}>
                {b.items.map((it, k) => {
                  const indent = it.depth ? { marginLeft: it.depth * 16 } : undefined;
                  const task = rich ? it.task : undefined;
                  if (!task) return <li key={k} style={indent}>{inline(it.text)}</li>;
                  const box = `mt-[3px] flex h-[15px] w-[15px] shrink-0 items-center justify-center rounded-[4px] border ${task.checked ? "border-fg3 bg-fg3 text-panel" : "border-ctl"}`;
                  const mark = task.checked && (
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M5 12l5 5 9-10" />
                    </svg>
                  );
                  return (
                    <li key={k} style={indent} className="-ml-5 flex list-none items-start gap-2">
                      {onCheck
                        ? <button type="button" role="checkbox" aria-checked={task.checked} aria-label={task.text} onClick={() => onCheck(task.line, !task.checked)}
                          className={`${box} hover:border-fg3`}>{mark}</button>
                        : <span aria-hidden="true" className={box}>{mark}</span>}
                      <span className={task.checked ? "text-mut2 line-through" : undefined}>{inline(task.text)}</span>
                    </li>
                  );
                })}
              </Tag>
            );
          }
        }
      })}
    </div>
  );
}
