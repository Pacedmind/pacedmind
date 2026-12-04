"use client";
import { usePathname } from "next/navigation";
import { addTransitionType, startTransition, useEffect, useState, ViewTransition, type ReactNode } from "react";
import { useTranslation } from "@/components/language";
import { useEngine } from "@/components/execute-engine";
import { cx } from "./ui";

/** The transition type of switching between Plan and Execute (the header's switch): the page crossfades. */
export const MODE_SWITCH = "mode-switch";

const inExecute = (path: string) => path.startsWith("/execute");

/**
 * The page under the header: Plan's sidebar and the page's card, and, once Execute was opened, Execute's frame
 * (PacedMind's fork of T3 Code's web app, /execute-app/) over both. The frame has its own list of threads where
 * the sidebar is and its card where the page's card is, and it stays loaded in Plan, so switching back is
 * instant. A switch crossfades the two (React's ViewTransition, for the MODE_SWITCH type only).
 */
export function ModeStage({ sidebar, children }: { sidebar: ReactNode; children: ReactNode }) {
  const execute = inExecute(usePathname());
  // The frame comes with the first visit to Execute and stays: T3's app takes a moment to open.
  const [visited, setVisited] = useState(execute);
  if (execute && !visited) setVisited(true);
  // Until the frame has drawn T3's app, Plan's sidebar stays and the frame is invisible.
  const [drawn, setDrawn] = useState(false);
  const framed = execute && drawn;
  return (
    <ViewTransition update={{ [MODE_SWITCH]: "auto", default: "none" }} default="none">
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <div inert={framed} aria-hidden={framed || undefined} className={cx("flex shrink-0 max-md:contents", framed && "invisible")}>{sidebar}</div>
        {/* On a phone the sidebar is a panel over the page, and the page takes the whole width. */}
        <main className="m-2 ml-0 flex min-w-0 flex-1 overflow-hidden rounded-[10px] border border-line bg-panel max-md:m-0 max-md:rounded-none max-md:border-x-0 max-md:border-b-0">{children}</main>
        {visited && <ExecuteFrame shown={framed} onDrawn={setDrawn} />}
      </div>
    </ViewTransition>
  );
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
  // Shown once T3's app replaced its boot screen (same origin, so its page can be read), crossfading in.
  const onLoad = (e: React.SyntheticEvent<HTMLIFrameElement>) => {
    const frame = e.currentTarget;
    const started = Date.now();
    const check = () => {
      const doc = frame.contentDocument;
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
      <iframe src="/execute-app/" title={tx("Execute")} onLoad={onLoad} className="h-full w-full border-0" allow="clipboard-read; clipboard-write" />
    </div>
  );
}
