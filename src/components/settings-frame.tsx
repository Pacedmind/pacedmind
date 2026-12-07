"use client";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "@/components/language";
import { useEngine } from "@/components/execute-engine";
import {
  executeSettingsPageOf, executeSettingsSlug, isExecuteSettings, isExecuteSettingsHref, settingsHrefFor,
} from "@/lib/execute-settings";
import { useOpenExecute } from "./mode-switch";
import { isThemePreference, setTheme } from "./theme";
import { cx } from "./ui";

/**
 * Execute's settings in Settings (execute-settings.ts): Execute's app in a frame (/execute-app/?embed=settings) that
 * shows one of its settings pages without its own menu, next to Settings' menu, whose Execute group picks the page.
 * It comes with the first of them opened and stays while Settings is open, so moving between them is instant. Its app
 * says which page it shows (a link inside one, a detail page), which the menu and the address follow, and sends
 * anything else (a thread, a project) to the Execute page.
 */
export function ExecuteSettingsFrame({ section }: { section: string | null }) {
  const shown = isExecuteSettings(section);
  const [visited, setVisited] = useState(shown);
  if (shown && !visited) setVisited(true);
  if (!visited) return null;
  return <Frame section={shown ? section : null} />;
}

function Frame({ section }: { section: string | null }) {
  const tx = useTranslation();
  const router = useRouter();
  const openExecute = useOpenExecute();
  const at = useSearchParams().get("at");
  const engine = useEngine();
  const ready = engine?.state === "ready";
  const frame = useRef<HTMLIFrameElement>(null);
  // The page Settings asks for: the exact address in `at` when it's one of this page's, else the page itself.
  const slug = isExecuteSettings(section) ? executeSettingsSlug(section) : null;
  const want = slug && (isExecuteSettingsHref(at) && executeSettingsPageOf(at) === slug ? at : `/settings/${slug}`);
  const [src] = useState(() => `/execute-app/?embed=settings#${want ?? "/settings/general"}`);
  // What the frame shows (its last word), and what it was last asked for, whose answer may still be on its way.
  const showing = useRef<string | null>(null);
  const asked = useRef<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const here = useRef({ section, at, want });
  useEffect(() => {
    here.current = { section, at, want };
  });

  const ask = useCallback((href: string) => {
    asked.current = href;
    frame.current?.contentWindow?.postMessage({ pacedmind: "navigate", path: href }, window.location.origin);
  }, []);

  // A page picked in the menu: the frame goes there, unless it shows it already.
  useEffect(() => {
    if (want && loaded && showing.current !== want) ask(want);
  }, [want, loaded, ask]);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== window.location.origin || e.source !== frame.current?.contentWindow) return;
      const data = e.data as { pacedmind?: unknown; path?: unknown; theme?: unknown } | null;
      // Execute's Appearance page sets PacedMind's light, dark or system setting: one for both.
      if (data?.pacedmind === "theme" && isThemePreference(data.theme)) {
        setTheme(data.theme);
        return;
      }
      if (data?.pacedmind === "execute" && typeof data.path === "string" && data.path.startsWith("/")) {
        openExecute(data.path);
        return;
      }
      // A pointer to one of PacedMind's own pages (where this computer is shared): only a Settings page of ours.
      if (data?.pacedmind === "page" && typeof data.path === "string" && /^\/settings\/[a-z-]+$/.test(data.path)) {
        if (!isExecuteSettings(data.path.slice("/settings/".length))) router.push(data.path);
        return;
      }
      if (data?.pacedmind !== "settings-path" || !isExecuteSettingsHref(data.path)) return;
      const path = data.path;
      showing.current = path;
      setLoaded(true);
      const { section: current, at: currentAt, want: wanted } = here.current;
      // An answer to an earlier page than the one asked for since: the frame is on its way.
      if (asked.current && executeSettingsPageOf(asked.current) !== executeSettingsPageOf(path)) return;
      asked.current = null;
      if (!isExecuteSettings(current)) return;
      // Its first word, on another page than the one picked meanwhile: it goes there.
      if (wanted && executeSettingsPageOf(path) !== executeSettingsPageOf(wanted)) {
        ask(wanted);
        return;
      }
      const address = settingsHrefFor(path);
      const now = `/settings/${current}${currentAt ? `?at=${encodeURIComponent(currentAt)}` : ""}`;
      if (address !== now) router.replace(address, { scroll: false });
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [openExecute, router, ask]);

  const shown = section !== null;
  return (
    <div inert={!shown} aria-hidden={!shown || undefined} className={cx("absolute inset-0", !shown && "invisible")}>
      {ready && (
        <iframe ref={frame} src={src} title={tx("Execute settings")} className={cx("h-full w-full border-0", !loaded && "invisible")}
          allow="clipboard-read; clipboard-write" />
      )}
      {(!ready || !loaded) && (
        <div className="absolute inset-0 flex items-center justify-center text-[12.5px] text-mut2">
          {engine?.state === "failed" ? tx("Execute couldn't start on this computer.") : tx("Opening Execute's settings…")}
        </div>
      )}
    </div>
  );
}
