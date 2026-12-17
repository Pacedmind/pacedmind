import { NOTE_BODY_MAX } from "./types";

/*
 * Notes: what a note's Markdown says about itself. Shared by the app, the phone's API and the MCP tools, so a note
 * has the same title and makes the same tasks everywhere. (Floating task notes are something else: task-notes.ts.)
 */

/** A note's text as it's kept: its line breaks and tabs, no other control characters, no blank lines around it. */
export function cleanNote(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").slice(0, NOTE_BODY_MAX)
    .replace(/^(?:[ \t]*\n)+/, "").trimEnd();
}

/** A line without the Markdown that starts it (a heading, a quote, a list item, a checkbox) or wraps its words. */
const plain = (line: string) => line
  .replace(/^\s*(?:#{1,6}\s+|>\s?|(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?)/, "")
  .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
  .replace(/(\*\*|__|~~|`)(.+?)\1/g, "$2")
  .replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=$|[\s).,;:!?])/g, "$1$2")
  .trim();

/** What a note is called in lists: its first line with words, without its Markdown, at most `max` characters. */
export function noteTitle(body: string, max = 80): string {
  for (const line of body.split("\n")) {
    const text = plain(line);
    if (!text || /^(?:[-*_]\s*){3,}$/.test(line.trim()) || /^(?:```|~~~)/.test(line.trim())) continue;
    return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
  }
  return "";
}

/** The rest of a note after its title's line, on one line, for a list's second line. */
export function notePreview(body: string, max = 160): string {
  const lines = body.split("\n");
  const first = lines.findIndex((l) => plain(l) && !/^(?:```|~~~)/.test(l.trim()));
  const rest = lines.slice(first + 1).map(plain).filter(Boolean).join(" ");
  return rest.length > max ? `${rest.slice(0, max - 1).trimEnd()}…` : rest;
}

/** A list item: `- text`, `* text`, `1. text`, with or without a checkbox. Captures whether it's checked, and its text. */
const ITEM = /^\s*(?:[-*+]|\d{1,9}[.)])\s+(?:\[([ xX])\]\s+)?(.+)$/;

/**
 * The tasks a note lists: its list items that aren't checked off (outside code blocks), in order, each at most 200
 * characters, at most 50. A note without a list is one task: its title. A list with everything checked off is none.
 */
export function noteTasks(body: string): string[] {
  const out: string[] = [];
  let fenced = false;
  let listed = false;
  for (const line of body.split("\n")) {
    if (/^\s*(?:```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const m = ITEM.exec(line);
    if (!m) continue;
    listed = true;
    if (m[1] && m[1] !== " ") continue;
    const text = plain(m[2]).slice(0, 200).trim();
    if (text && !out.includes(text)) out.push(text);
    if (out.length === 50) break;
  }
  if (listed) return out;
  const title = noteTitle(body, 200);
  return title ? [title] : [];
}

/** A note's text with the check box of the list item on `line` (counted from 0) ticked or cleared; unchanged when that line has none. */
export function setNoteCheck(body: string, line: number, checked: boolean): string {
  const lines = body.split("\n");
  if (lines[line] === undefined) return body;
  lines[line] = lines[line].replace(/^(\s*(?:[-*+]|\d{1,9}[.)])\s+)\[[ xX]\]/, `$1[${checked ? "x" : " "}]`);
  return lines.join("\n");
}
