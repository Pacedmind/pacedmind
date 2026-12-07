"use client";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect } from "react";
import { useTranslation } from "@/components/language";
import { Icon } from "./icons";
import { cx } from "./ui";

/** The transition type of switching between Plan and Execute: the page crossfades (mode-stage.tsx). */
export const MODE_SWITCH = "mode-switch";

export type Mode = "plan" | "execute";

const PLAN_PAGE = "pacedmind:plan-page";

export const modeOf = (path: string): Mode => (path.startsWith("/execute") ? "execute" : "plan");

/**
 * Goes to Plan or Execute. Plan goes back to the planner page you left, so switching back and forth keeps your
 * place; it's remembered while you're in Plan (useRememberPlanPage).
 */
export function useSwitchMode() {
  const router = useRouter();
  const path = usePathname();
  return useCallback((to: Mode) => {
    if (modeOf(path) === to) return;
    const href = to === "execute" ? "/execute" : (sessionStorage.getItem(PLAN_PAGE) ?? "/today");
    router.push(href, { transitionTypes: [MODE_SWITCH] });
  }, [router, path]);
}

// A task to start a thread for, left for Execute's frame (the fork's pacedmindTaskStart.ts, the same origin and tab,
// so the same sessionStorage), which takes it once: at once when it's loaded (a storage event), else when it opens.
const EXECUTE_TASK = "pacedmind:execute-task";

/** The task's Execute button: switches to Execute, which starts a thread for the task (asking where, when it can't tell). */
export function useExecuteTask() {
  const router = useRouter();
  return useCallback((taskId: number) => {
    sessionStorage.setItem(EXECUTE_TASK, JSON.stringify({ taskId, at: Date.now() }));
    router.push("/execute", { transitionTypes: [MODE_SWITCH] });
  }, [router]);
}

// Also sent by the desktop app's main process when a request starts a task here (openInExecute in desktop/main.mjs).
const OPEN_EXECUTE = "pacedmind:open-execute";

/**
 * The same outside a component (startSessionOrAsk, when a Start runs in Execute): the mode switch goes there with the
 * page's own transition (useOpenExecuteOnAsk), else the page loads Execute.
 */
export function executeTaskNow(taskId: number) {
  sessionStorage.setItem(EXECUTE_TASK, JSON.stringify({ taskId, at: Date.now() }));
  const taken = !window.dispatchEvent(new Event(OPEN_EXECUTE, { cancelable: true }));
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- no router out here, and no mode switch to ask
  if (!taken) window.location.assign("/execute");
}

function useOpenExecuteOnAsk() {
  const router = useRouter();
  useEffect(() => {
    const go = (e: Event) => {
      e.preventDefault();
      router.push("/execute", { transitionTypes: [MODE_SWITCH] });
    };
    window.addEventListener(OPEN_EXECUTE, go);
    return () => window.removeEventListener(OPEN_EXECUTE, go);
  }, [router]);
}

/** Keeps the planner page you're on, for the way back from Execute. */
export function useRememberPlanPage() {
  const path = usePathname();
  useEffect(() => {
    if (modeOf(path) === "plan") sessionStorage.setItem(PLAN_PAGE, path + window.location.search);
  }, [path]);
}

/**
 * Plan (the planner) or Execute (agent threads, /execute), as two icons across the top of the sidebar, above its
 * search. Execute's thread list draws the same switch there (the fork's PacedMindModeSwitch), so the two crossfade
 * in place.
 */
export function ModeSwitch() {
  useOpenExecuteOnAsk();
  const tx = useTranslation();
  const mode = modeOf(usePathname());
  const go = useSwitchMode();
  const tab = (to: Mode, label: string, icon: "calendarCheck" | "play") => (
    <button type="button" role="tab" aria-selected={mode === to} aria-label={label} title={label} onClick={() => go(to)}
      className={cx("flex h-6 flex-1 items-center justify-center rounded-[4px]",
        mode === to ? "bg-sel text-strong" : "text-mut hover:text-fg2")}>
      <Icon name={icon} size={14} />
    </button>
  );
  return (
    <div role="tablist" aria-label={tx("Mode")} className="flex h-[30px] shrink-0 items-center gap-0.5 rounded-md border border-line p-0.5">
      {tab("plan", tx("Plan"), "calendarCheck")}
      {tab("execute", tx("Execute"), "play")}
    </div>
  );
}
