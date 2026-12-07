"use client";
import { useTranslation } from "@/components/language";

import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import type { TaskNotesState } from "@/lib/theme";
import { Icon } from "./icons";
import { anchorOf, type Anchor } from "./popover";
import { cx, useAction } from "./ui";

/**
 * The buttons at the foot of the sidebar, next to Settings: your devices and the task notes (desktop app). The same
 * two are at the foot of Execute's thread list, whose frame asks with a message (mode-stage.tsx), so both open the
 * one panel PacedMind draws, over the button that asked.
 */
export const OPEN_DEVICES = "pacedmind:open-devices";
export const OPEN_NOTE_LAYOUT = "pacedmind:open-note-layout";
export const openDevices = (anchor: Anchor) => window.dispatchEvent(new CustomEvent<Anchor>(OPEN_DEVICES, { detail: anchor }));
export const openNoteLayout = (anchor: Anchor) => window.dispatchEvent(new CustomEvent<Anchor>(OPEN_NOTE_LAYOUT, { detail: anchor }));

/**
 * Where one of those panels is open: the anchor of the button that asked, or null; `onOpen` runs as it opens. Asking
 * again while it's open closes it, also when the press that asked already closed it (a press outside a panel does).
 */
export function useOpenedAt(type: string, onOpen?: () => void) {
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const closedAt = useRef(0);
  const asked = useEffectEvent((at: Anchor) => {
    if (Date.now() - closedAt.current < 300) return;
    if (anchor) {
      closedAt.current = Date.now();
      setAnchor(null);
      return;
    }
    setAnchor(at);
    onOpen?.();
  });
  useEffect(() => {
    const on = (e: Event) => asked((e as CustomEvent<Anchor>).detail);
    window.addEventListener(type, on);
    return () => window.removeEventListener(type, on);
  }, [type]);
  // A press in Execute's frame never reaches this page; the window loses focus to the frame instead.
  useEffect(() => {
    if (!anchor) return;
    const blur = () => setTimeout(() => {
      if (document.activeElement instanceof HTMLIFrameElement) { closedAt.current = Date.now(); setAnchor(null); }
    }, 0);
    window.addEventListener("blur", blur);
    return () => window.removeEventListener("blur", blur);
  }, [anchor]);
  const close = useCallback(() => { closedAt.current = Date.now(); setAnchor(null); }, []);
  return [anchor, close] as const;
}

/** How many task notes there are and whether they show (desktop app); null in a browser and in older builds. */
export function useTaskNotes() {
  const [state, setState] = useState<TaskNotesState | null>(null);
  useEffect(() => {
    const desktop = window.pacedMindDesktop;
    if (!desktop?.taskNotesState || !desktop.toggleTaskNotes) return;
    let active = true;
    let updated = false;
    const unsubscribe = desktop.onTaskNotesChanged?.((next) => {
      updated = true;
      if (active) setState(next);
    });
    void desktop.taskNotesState().then((next) => { if (active && !updated) setState(next); }).catch(() => {});
    return () => { active = false; unsubscribe?.(); };
  }, []);
  return [state, setState] as const;
}

/** The look of an icon button at the foot of the sidebar (the light or dark switch's). */
export const footIcon = "flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-md text-mut hover:bg-hover hover:text-fg2";

/** Your devices: this computer, your others, and pairing one with Execute here (devices-panel.tsx). */
export function DevicesButton() {
  const tx = useTranslation();
  return (
    <button type="button" className={footIcon} aria-label={tx("Devices")} title={tx("Devices")} aria-haspopup="dialog"
      onClick={(e) => openDevices(anchorOf(e.currentTarget))}>
      <Icon name="laptop" size={16} />
    </button>
  );
}

/** Shows or hides every open task as a note on the screen; a right-click opens their layout. */
export function NotesButton() {
  const tx = useTranslation();
  const [state, setState] = useTaskNotes();
  const { run, pending } = useAction();
  if (!state) return null;
  const label = state.visible ? tx("Hide task notes") : tx("Show task notes");
  const title = `${state.count ? `${label} (${state.count})` : tx("Show all open tasks as notes")}. ${tx("Right-click: layout")}`;
  return (
    <button type="button" className={cx(footIcon, state.visible && "text-strong")} aria-label={label} aria-pressed={state.visible}
      disabled={pending} title={title}
      onContextMenu={(e) => { e.preventDefault(); openNoteLayout(anchorOf(e.currentTarget)); }}
      onClick={() => run(async () => {
        const next = await window.pacedMindDesktop?.toggleTaskNotes?.();
        if (next) { setState(next); return next; }
        return { ok: false, error: tx("Couldn't show or hide notes. Try again when PacedMind is ready.") };
      })}>
      <Icon name="layers" size={16} />
    </button>
  );
}
