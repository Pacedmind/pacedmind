"use client";
import { usePathname } from "next/navigation";
import { addTransitionType, startTransition, useEffect, useRef, useState, ViewTransition, type ReactNode } from "react";
import { useTranslation } from "@/components/language";
import { useEngine } from "@/components/execute-engine";
import { isExecuteSettingsHref, settingsHrefFor } from "@/lib/execute-settings";
import {
  MODE_SWITCH, modeOf, noteExecuteContent, noteFrameDrawn, RELOAD_EXECUTE, useExecuteContent, useOpenFromExecute,
  useRememberPlanPage, useSettingsFromExecute, useSwitchMode,
} from "./mode-switch";
import { openDevices, openNoteLayout } from "./sidebar-tools";
import { isThemePreference, setTheme } from "./theme";
import { cx } from "./ui";

/**
 * The page under the header: Plan's sidebar and the page's card, and, once Execute was opened, Execute's frame
 * (PacedMind's fork of T3 Code's web app, /execute-app/) over both. The frame has its own list of threads where
 * the sidebar is and its card where the page's card is, and it stays loaded in Plan, so switching back is
 * instant. A switch (mode-switch.tsx, in both sidebars' search rows) crossfades the two (React's ViewTransition, for
 * the MODE_SWITCH type only).
 *
 * Settings show in the page's card in both modes. Opened from Execute, they're Execute's: the frame stays, with its
 * thread list, and the card takes the place of Execute's own (where the frame says it is), over the frame. Opening a
 * thread there, or Plan or Execute in its switch, leaves them. Until the frame says where its card is (or when it
 * has none beside a thread list, on a narrow window), they take the whole width and their header leads back.
 */
export function ModeStage({ sidebar, children }: { sidebar: ReactNode; children: ReactNode }) {
  const execute = modeOf(usePathname()) === "execute";
  const overExecute = useSettingsFromExecute();
  const content = useExecuteContent();
  useRememberPlanPage();
  // The frame comes with the first visit to Execute (or Settings opened from it, after a reload) and stays: T3's app
  // takes a moment to open.
  const [visited, setVisited] = useState(execute || overExecute);
  if ((execute || overExecute) && !visited) setVisited(true);
  // Until the frame has drawn T3's app, Plan's sidebar stays and the frame is invisible.
  const [drawn, setDrawn] = useState(false);
  useEffect(() => noteFrameDrawn(drawn), [drawn]);
  const beside = overExecute && drawn && content !== null;
  const framed = (execute || beside) && drawn;
  return (
    <ViewTransition update={{ [MODE_SWITCH]: "auto", default: "none" }} default="none">
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <div inert={framed || overExecute} aria-hidden={framed || overExecute || undefined}
          className={overExecute ? "hidden" : cx("flex shrink-0 max-md:contents", framed && "invisible")}>{sidebar}</div>
        {/* On a phone the sidebar is a panel over the page, and the page takes the whole width. */}
        <main
          style={beside ? { left: content.x, top: content.y, width: content.w, height: content.h } : undefined}
          className={cx("content-landscape flex min-w-0 overflow-hidden rounded-[10px] border border-line bg-panel",
            beside ? "absolute z-20"
              : cx("m-2 ml-0 flex-1 max-md:m-0 max-md:rounded-none max-md:border-x-0 max-md:border-b-0", overExecute && "ml-2"))}>
          {children}
        </main>
        {visited && <ExecuteFrame shown={framed} onDrawn={setDrawn} />}
      </div>
    </ViewTransition>
  );
}

/** A box the frame sent ({x, y, w, h} in its own page), in this page's coordinates; null when it isn't one. */
function inFrame(el: HTMLIFrameElement | null, rect: unknown) {
  const r = rect as { x?: unknown; y?: unknown; w?: unknown; h?: unknown } | null;
  if (!el || !r || ![r.x, r.y, r.w, r.h].every((n) => typeof n === "number" && Number.isFinite(n))) return null;
  const at = el.getBoundingClientRect();
  return { x: at.left + (r.x as number), y: at.top + (r.y as number), w: r.w as number, h: r.h as number };
}

/** The frame, once the engine is ready (its page carries the engine's address and session). */
function ExecuteFrame({ shown, onDrawn }: { shown: boolean; onDrawn: (drawn: boolean) => void }) {
  const engine = useEngine();
  const ready = engine?.state === "ready";
  // A new engine (a restart) is a new page: the frame opens it again.
  useEffect(() => {
    if (!ready) onDrawn(false);
  }, [ready, onDrawn]);
  if (!ready) return null;
  return <Frame shown={shown} onDrawn={onDrawn} />;
}

function Frame({ shown, onDrawn }: { shown: boolean; onDrawn: (drawn: boolean) => void }) {
  const tx = useTranslation();
  const frame = useRef<HTMLIFrameElement>(null);
  const go = useSwitchMode();
  const open = useOpenFromExecute();
  const overExecute = useSettingsFromExecute();
  // The thread list asks with messages, only this frame's, from this origin: its mode switch for Plan, its gear (and
  // any other way to its settings) for Settings, which has Execute's pages, its light or dark switch, and its devices
  // and task notes buttons, whose panels open over them (the button's box, in the frame's coordinates).
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== window.location.origin || e.source !== frame.current?.contentWindow) return;
      const data = e.data as { pacedmind?: unknown; mode?: unknown; path?: unknown; theme?: unknown; rect?: unknown } | null;
      if (data?.pacedmind === "mode" && (data.mode === "plan" || data.mode === "execute")) go(data.mode);
      // Where its content card is, and a page opened from its thread list, which leaves Settings shown beside it.
      if (data?.pacedmind === "content") {
        const box = data.rect as Record<string, unknown> | null;
        if (box && [box.x, box.y, box.w, box.h].every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0 && n < 100_000)) {
          noteExecuteContent({ x: box.x as number, y: box.y as number, w: box.w as number, h: box.h as number });
        }
      }
      if (data?.pacedmind === "route" && overExecute) go("execute");
      if (data?.pacedmind === "settings" && isExecuteSettingsHref(data.path)) open(settingsHrefFor(data.path));
      if (data?.pacedmind === "theme" && isThemePreference(data.theme)) setTheme(data.theme);
      if (data?.pacedmind === "devices" || data?.pacedmind === "note-layout") {
        const at = inFrame(frame.current, data.rect);
        if (at) (data.pacedmind === "devices" ? openDevices : openNoteLayout)(at);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [go, open, overExecute]);
  // A pairing left for it (useExecutePairing): loaded again, it reaches the new computer and takes the pairing.
  useEffect(() => {
    const reload = () => frame.current?.contentWindow?.location.reload();
    window.addEventListener(RELOAD_EXECUTE, reload);
    return () => window.removeEventListener(RELOAD_EXECUTE, reload);
  }, []);
  // Shown once T3's app replaced its boot screen (same origin, so its page can be read), crossfading in.
  const onLoad = (e: React.SyntheticEvent<HTMLIFrameElement>) => {
    const el = e.currentTarget;
    const started = Date.now();
    const check = () => {
      const doc = el.contentDocument;
      const done = !doc || !doc.getElementById("boot-shell") || Date.now() - started > 10_000;
      if (!done) return void setTimeout(check, 50);
      startTransition(() => {
        addTransitionType(MODE_SWITCH);
        onDrawn(true);
      });
    };
    check();
  };
  return (
    <div inert={!shown} aria-hidden={!shown || undefined} className={cx("absolute inset-0 z-10", !shown && "invisible")}>
      <iframe ref={frame} src="/execute-app/" title={tx("Execute")} onLoad={onLoad} className="h-full w-full border-0" allow="clipboard-read; clipboard-write" />
    </div>
  );
}
