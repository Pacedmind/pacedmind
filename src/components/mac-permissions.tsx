"use client";
import { useTranslation } from "@/components/language";

import { useCallback, useEffect, useState } from "react";
import type { MacPermission, MacPermissions } from "@/lib/theme";
import { Icon } from "./icons";
import { Button } from "./ui";

/** Each permission, with what it gives Execute's agents. Full Disk Access and App Management are optional. */
export const MAC_PERMISSIONS: { kind: MacPermission; label: string; what: string; optional?: boolean }[] = [
  { kind: "accessibility", label: "Accessibility", what: "Clicking and typing in apps" },
  { kind: "screen", label: "Screen Recording", what: "Seeing windows and the screen" },
  {
    kind: "disk", label: "Full Disk Access", optional: true,
    what: "Optional. Spares you macOS's questions when agents work with files in Desktop, Documents, Downloads, iCloud Drive or other drives. It also lets them read other apps' data, which PacedMind tells them not to do.",
  },
  {
    kind: "apps", label: "App Management", optional: true,
    what: "Optional. Lets agents update or replace apps in Applications (rebuild PacedMind, update apps with Homebrew) without macOS stopping them. macOS doesn't tell PacedMind whether it's on: if PacedMind isn't in the list, add it with +.",
  },
];

/** Whether computer use has what it needs: Accessibility and Screen Recording. */
export const macReady = (p: MacPermissions) => p.accessibility && p.screen;

/**
 * What PacedMind may do on this Mac for computer use, from the desktop app (desktop/mac-permissions.mjs), looked at
 * again every two seconds while `watch` and when the window comes back: switching one on happens in System Settings.
 * Null in a browser, off macOS and in desktop builds from before.
 */
export function useMacPermissions(watch: boolean) {
  const [state, setState] = useState<MacPermissions | null>(null);
  useEffect(() => {
    const read = window.pacedMindDesktop?.macPermissions;
    if (!read) return;
    let live = true;
    const look = () => { read().then((s) => { if (live) setState(s); }).catch(() => {}); };
    look();
    window.addEventListener("focus", look);
    const timer = watch ? setInterval(look, 2_000) : null;
    return () => {
      live = false;
      window.removeEventListener("focus", look);
      if (timer) clearInterval(timer);
    };
  }, [watch]);
  const ask = useCallback(async (kind: MacPermission) => {
    const s = await window.pacedMindDesktop?.requestMacPermission?.(kind).catch(() => null);
    if (s) setState(s);
  }, []);
  return { state, ask };
}

/** One permission: allowed, or a button that opens its switch in System Settings. */
export function MacPermissionState({ granted, onAsk }: { granted: boolean | null; onAsk: () => void }) {
  const tx = useTranslation();
  return granted
    ? <span className="flex shrink-0 items-center gap-1 text-[12.5px] text-ok"><Icon name="check" size={13} />{tx("Allowed")}</span>
    : <Button size="sm" onClick={onAsk} className="shrink-0">{tx("Open System Settings")}</Button>;
}

const LATER = "pacedmind:mac-permissions-later";

/**
 * When the app opens on a Mac and computer use is on without Accessibility or Screen Recording, asks for them once,
 * up front, so an agent never stops in the middle of its work to wait for them: macOS lets only you switch them on.
 * Not now hides it until PacedMind opens again; Settings → This computer → General has the same buttons.
 */
export function MacPermissionsAsk() {
  const tx = useTranslation();
  const [open, setOpen] = useState(true);
  // Once the person has seen it missing, it stays up until they close it, with what's allowed ticked off.
  const [shown, setShown] = useState(false);
  // Read once when the app opens (and when its window comes back), every two seconds only while it's up.
  const { state, ask } = useMacPermissions(open && shown);
  // Nothing shows before the desktop app answers, so the server's render (no storage there) matches the window's.
  const [later] = useState(() => {
    try { return typeof window !== "undefined" && sessionStorage.getItem(LATER) === "1"; } catch { return false; }
  });
  if (state && !macReady(state) && !later && open && !shown) setShown(true);
  if (!open || !state || !shown) return null;
  const ready = macReady(state);
  const close = () => {
    setOpen(false);
    if (!ready) try { sessionStorage.setItem(LATER, "1"); } catch { /* no storage */ }
  };
  const title = tx("Let agents use this computer");
  return (
    <div className="fixed inset-0 z-[70] flex items-start justify-center bg-overlay pt-32 max-md:px-3 max-md:pt-20">
      <div role="alertdialog" aria-label={title} className="flex w-[500px] max-w-full flex-col gap-3 rounded-xl border border-line2 bg-raised p-5 shadow-[var(--shadow-popover)]">
        <h2 className="text-[15px] font-semibold text-strong">{title}</h2>
        <p className="text-[13px] leading-relaxed text-mut">
          {tx("Agents in Execute see the screen and click and type in apps through PacedMind. macOS lets them only once you switch PacedMind on in System Settings → Privacy & Security. Do it now, once, so an agent never stops in the middle of its work to ask.")}
        </p>
        <div className="flex flex-col rounded-lg border border-line">
          {MAC_PERMISSIONS.map((p) => (
            <div key={p.kind} className="flex items-center gap-3 border-b border-line px-3 py-2.5 last:border-b-0">
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-[13px] text-fg2">{tx(p.label)}</span>
                <span className="text-[12px] leading-snug text-mut2">{tx(p.what)}</span>
              </div>
              <MacPermissionState granted={state[p.kind]} onAsk={() => ask(p.kind)} />
            </div>
          ))}
        </div>
        <p className="text-[12px] leading-relaxed text-mut2">
          {tx("Each button opens its list in System Settings: switch PacedMind on there and come back. Settings → This computer → General has them too.")}
        </p>
        <div className="mt-1 flex justify-end gap-2">
          {ready
            ? <Button variant="primary" onClick={close}>{tx("Done")}</Button>
            : <Button variant="ghost" onClick={close}>{tx("Not now")}</Button>}
        </div>
      </div>
    </div>
  );
}
