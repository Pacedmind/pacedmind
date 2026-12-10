"use client";
import { usePathname, useRouter } from "next/navigation";
import { addTransitionType, startTransition, useCallback, useEffect, useSyncExternalStore } from "react";
import { useTranslation } from "@/components/language";
import { Icon } from "./icons";
import { cx } from "./ui";

/** The transition type of switching between Plan and Execute: the page crossfades (mode-stage.tsx). */
export const MODE_SWITCH = "mode-switch";

export type Mode = "plan" | "execute";

const PLAN_PAGE = "pacedmind:plan-page";

export const modeOf = (path: string): Mode => (path.startsWith("/execute") ? "execute" : "plan");

// Whether Execute's frame shows T3's app (ModeStage), and whether the page under it is Execute's own (ExecuteView)
// rather than a planner page.
let frameDrawn = false;
let executePage = false;

/** ModeStage says whether the frame shows T3's app. */
export function noteFrameDrawn(drawn: boolean) {
  frameDrawn = drawn;
}

/** Execute's own page says it's the one under the frame. */
export function useExecutePage() {
  useEffect(() => {
    executePage = true;
    return () => {
      executePage = false;
    };
  }, []);
}

/**
 * Goes to `href`, crossfading. Once the frame shows T3's app and the page under it is a planner page, only the address
 * changes: the frame comes over that page or goes off it at once, with no trip to the server. Otherwise (the first
 * visit, or the page under the frame is Execute's own since a refresh) the page is fetched.
 */
function navigate(router: ReturnType<typeof useRouter>, href: string) {
  if (frameDrawn && !executePage) {
    startTransition(() => {
      addTransitionType(MODE_SWITCH);
      window.history.pushState(null, "", href);
    });
    return;
  }
  router.push(href, { transitionTypes: [MODE_SWITCH] });
}

/**
 * Goes to Plan or Execute. Plan goes back to the planner page you left, so switching back and forth keeps your
 * place; it's remembered while you're in Plan (useRememberPlanPage).
 */
export function useSwitchMode() {
  const router = useRouter();
  const path = usePathname();
  // Settings opened from Execute are Execute's: Plan leaves them for the planner page you left, Execute closes them.
  const overExecute = useSettingsFromExecute();
  return useCallback((to: Mode) => {
    if (!overExecute && modeOf(path) === to) return;
    navigate(router, to === "execute" ? "/execute" : (sessionStorage.getItem(PLAN_PAGE) ?? "/today"));
  }, [router, path, overExecute]);
}

// A task to start a thread for, left for Execute's frame (the fork's pacedmindTaskStart.ts, the same origin and tab,
// so the same sessionStorage), which takes it once: at once when it's loaded (a storage event), else when it opens.
const EXECUTE_TASK = "pacedmind:execute-task";

/** The task's Execute button: switches to Execute, which starts a thread for the task (asking where, when it can't tell). */
export function useExecuteTask() {
  const router = useRouter();
  return useCallback((taskId: number) => {
    sessionStorage.setItem(EXECUTE_TASK, JSON.stringify({ taskId, at: Date.now() }));
    navigate(router, "/execute");
  }, [router]);
}

const isSettingsPath = (path: string) => path === "/settings" || path.startsWith("/settings/");

// Settings opened from Execute (its gear, its thread list's Settings) stay Execute's: Plan's sidebar keeps away and
// Settings' header leads back to Execute, as T3's own settings did. Kept for the tab until a page other than Settings.
const SETTINGS_FROM_EXECUTE = "pacedmind:settings-from-execute";
const fromExecuteListeners = new Set<() => void>();
const settingsFromExecute = () => sessionStorage.getItem(SETTINGS_FROM_EXECUTE) === "1";

function setSettingsFromExecute(on: boolean) {
  if (on === settingsFromExecute()) return;
  if (on) sessionStorage.setItem(SETTINGS_FROM_EXECUTE, "1");
  else sessionStorage.removeItem(SETTINGS_FROM_EXECUTE);
  for (const listener of fromExecuteListeners) listener();
}

function onSettingsFromExecute(listener: () => void) {
  fromExecuteListeners.add(listener);
  return () => void fromExecuteListeners.delete(listener);
}

/** Whether the Settings page showing was opened from Execute. */
export function useSettingsFromExecute(): boolean {
  const path = usePathname();
  const from = useSyncExternalStore(onSettingsFromExecute, settingsFromExecute, () => false);
  return from && isSettingsPath(path);
}

/** Where Execute's content card is in its frame (the frame covers the whole stage, so in the stage's coordinates). */
export interface FrameBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

// The frame reports it whenever it changes (the fork's reportPacedMindContent): Settings opened from Execute take
// that place, beside Execute's thread list.
let executeContent: FrameBox | null = null;
const contentListeners = new Set<() => void>();

/** ModeStage passes on what the frame said. */
export function noteExecuteContent(box: FrameBox) {
  executeContent = box;
  for (const listener of contentListeners) listener();
}

/** Execute's content card, once the frame said where it is; null before, or when it has none on screen. */
export function useExecuteContent(): FrameBox | null {
  const box = useSyncExternalStore(
    (listener) => {
      contentListeners.add(listener);
      return () => void contentListeners.delete(listener);
    },
    () => executeContent,
    () => null,
  );
  return box && box.w > 0 && box.h > 0 ? box : null;
}

/** Opens a planner page from Execute's frame (its settings, which Settings shows there, still in Execute), crossfading. */
export function useOpenFromExecute() {
  const router = useRouter();
  return useCallback((href: string) => {
    setSettingsFromExecute(isSettingsPath(href.split(/[?#]/)[0]));
    router.push(href, { transitionTypes: [MODE_SWITCH] });
  }, [router]);
}

// A pairing with another computer, left for Execute's frame the same way (the fork's usePendingPairing in
// PacedMindAddComputer.tsx, which takes it when the frame loads): `host` is its origin, `pairingCode` T3's code.
const EXECUTE_PAIRING = "pacedmind:execute:pairing";
/** Asks Execute's frame to load again (mode-stage.tsx), so it reaches a computer just added and takes the pairing. */
export const RELOAD_EXECUTE = "pacedmind:reload-execute";

/** Pairs Execute here with another computer from the code it shows (the devices panel), and switches to Execute. */
export function useExecutePairing() {
  const router = useRouter();
  return useCallback((pairing: { host: string; pairingCode: string }) => {
    sessionStorage.setItem(EXECUTE_PAIRING, JSON.stringify(pairing));
    window.dispatchEvent(new Event(RELOAD_EXECUTE));
    navigate(router, "/execute");
  }, [router]);
}

// A page of Execute's app left for its frame, the same way as a task (the fork's startPacedMindBridge in pacedmind.ts).
const EXECUTE_OPEN = "pacedmind:execute-open";

/** Opens a page of Execute's app (a thread, a project) on the Execute page: a link in Execute's settings, in Settings. */
export function useOpenExecute() {
  const router = useRouter();
  return useCallback((path: string) => {
    sessionStorage.setItem(EXECUTE_OPEN, JSON.stringify({ path, at: Date.now() }));
    navigate(router, "/execute");
  }, [router]);
}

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

/** Keeps the planner page you're on, for the way back from Execute (not Settings opened from Execute, which is Execute's). */
export function useRememberPlanPage() {
  const path = usePathname();
  useEffect(() => {
    if (!isSettingsPath(path)) setSettingsFromExecute(false);
    if (modeOf(path) === "plan" && !(isSettingsPath(path) && settingsFromExecute())) {
      sessionStorage.setItem(PLAN_PAGE, path + window.location.search);
    }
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
