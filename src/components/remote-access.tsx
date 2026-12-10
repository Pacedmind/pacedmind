"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "@/components/language";
import {
  installTailscaleAction, openTailscaleAction, prepareHeadlessAction, tailscaleAction, tailscaleConnectAction, tailscaleDisconnectAction,
} from "@/app/actions";
import { ago } from "@/lib/ago";
import { sameComputer, type TailscaleDevice, type TailscaleView } from "@/lib/tailscale";
import type { StartupState } from "@/lib/theme";
import type { Device } from "@/lib/types";
import { useExecution } from "./execution-context";
import { Popover, PopoverSeparator, type Anchor } from "./popover";
import { Button, cx, toast, useAction } from "./ui";

/**
 * The header's two buttons for reaching this computer from your other devices (desktop app only): headless mode
 * (PacedMind on in the tray, without its window: desktop/main.mjs), which needs Tailscale connected, and Tailscale (its
 * state, this computer and the tailnet's devices, Connect and Disconnect, or installing it).
 */
export function RemoteAccess() {
  const [startup, setStartup] = useState<StartupState | null>(null);
  const { view, reload, set } = useTailscale(startup !== null);
  useEffect(() => {
    let active = true;
    window.pacedMindDesktop?.startupState?.().then((s) => { if (active) setStartup(s ?? null); }).catch(() => {});
    return () => { active = false; };
  }, []);
  // A browser, or an app built before these: neither button.
  if (!startup) return null;
  return <>
    <HeadlessButton startup={startup} onChange={setStartup} tailscale={view} reload={reload} />
    <TailscaleButton view={view} reload={reload} set={set} />
  </>;
}

/** Tailscale here, asked now and then while the window shows (and at once with `reload`). */
export function useTailscale(on = true, every = 30_000) {
  const [view, setView] = useState<TailscaleView | null>(null);
  const reload = useCallback(async () => {
    try {
      const r = await fetch("/api/tailscale", { cache: "no-store" });
      if (r.ok) setView((await r.json()) as TailscaleView);
    } catch {
      // The server is restarting: the next tick asks again.
    }
  }, []);
  useEffect(() => {
    if (!on) return;
    const first = window.setTimeout(() => void reload(), 0);
    const id = window.setInterval(() => { if (document.visibilityState === "visible") void reload(); }, every);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(id);
    };
  }, [on, every, reload]);
  return { view, reload, set: setView };
}

const PANEL_WIDTH = 320;

/** Below the button, right-aligned with it. */
const below = (el: HTMLElement, width: number): Anchor => {
  const r = el.getBoundingClientRect();
  return { x: r.right - width - 6, y: r.bottom + 4, from: el };
};

export function tailscaleStateText(view: TailscaleView | null, tx: ReturnType<typeof useTranslation>): string {
  switch (view?.state) {
    case "running": return tx("Connected");
    case "starting": return tx("Connecting…");
    case "stopped": return tx("Disconnected");
    case "needs-login": return tx("Needs you to sign in");
    case "off": return tx("Not running");
    case "missing": return tx("Not installed");
    default: return tx("Checking…");
  }
}

function TailscaleButton({ view, reload, set }: { view: TailscaleView | null; reload: () => Promise<void>; set: (v: TailscaleView) => void }) {
  const tx = useTranslation();
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const label = `Tailscale: ${tailscaleStateText(view, tx)}`;
  return <>
    <button type="button" className="app-titlebar__button" aria-label={label} title={label} aria-haspopup="dialog"
      onClick={(e) => {
        if (anchor) return setAnchor(null);
        setAnchor(below(e.currentTarget, PANEL_WIDTH));
        void reload();
      }}>
      <TailscaleMark state={view?.state ?? null} size={16} />
    </button>
    {anchor && (
      <Popover anchor={anchor} width={PANEL_WIDTH} onClose={() => setAnchor(null)}>
        <TailscalePanel view={view} set={set} onClose={() => setAnchor(null)} />
      </Popover>
    )}
  </>;
}

/** What the panel shows: the state, this computer, the tailnet's devices, and what you can do. */
function TailscalePanel({ view, set, onClose }: { view: TailscaleView | null; set: (v: TailscaleView) => void; onClose: () => void }) {
  const tx = useTranslation();
  const { devices } = useExecution();
  return (
    <div className="px-1 pb-1">
      <div className="flex items-center gap-2 px-1 pb-1.5 pt-1">
        <TailscaleMark state={view?.state ?? null} size={14} className="text-fg2" />
        <span className="text-[13px] font-medium text-strong">{tx("Tailscale")}</span>
        <span className="ml-auto text-[12px] text-fg3">{tailscaleStateText(view, tx)}</span>
      </div>
      {view?.self && (
        <div className="px-1 pb-1.5 text-[12px] text-fg3">
          {tx("This computer")}: <span className="text-fg2">{view.self.name}</span>
          {view.self.address && <span className="tabular-nums"> · {view.self.address}</span>}
          {view.tailnet && <div className="truncate text-mut2">{view.tailnet}</div>}
        </div>
      )}
      {view?.problem && <p className="px-1 pb-1.5 text-[12px] text-fg3">{view.problem}</p>}
      {view?.state === "running" && <>
        <PopoverSeparator />
        <div className="max-h-[240px] overflow-y-auto py-1">
          <TailscaleDeviceList view={view} computers={devices} />
        </div>
      </>}
      <PopoverSeparator />
      <div className="flex flex-wrap items-center gap-1.5 px-1 pt-1.5">
        <TailscaleActions view={view} set={set} />
        <Link href="/settings/computers" onClick={onClose} className="ml-auto text-[12px] text-fg3 underline-offset-2 hover:underline">{tx("Computers")}</Link>
      </div>
    </div>
  );
}

/** What you can do with Tailscale in its state: Connect, Disconnect, sign in, open its app, or install it. */
export function TailscaleActions({ view, set }: { view: TailscaleView | null; set: (v: TailscaleView) => void }) {
  const tx = useTranslation();
  const { run, pending } = useAction();
  const connect = () => run(async () => {
    const r = await tailscaleConnectAction();
    if (r.view) set(r.view);
    // Signing in happens in the browser, at Tailscale's own page (the window sends https links there).
    if (r.signIn) window.open(r.signIn, "_blank");
    return r;
  });
  const disconnect = () => run(async () => {
    const r = await tailscaleDisconnectAction();
    if (r.view) set(r.view);
    return r;
  });
  // Installing happens in a terminal; once Tailscale is there, its app opens, where you sign in as usual.
  const [installing, setInstalling] = useState(false);
  const install = () => run(async () => {
    const r = await installTailscaleAction();
    if (r.ok) setInstalling(true);
    return r;
  });
  useEffect(() => {
    if (!installing) return;
    const started = Date.now();
    const timer = setInterval(async () => {
      const next = await tailscaleAction().catch(() => null);
      if (next && next.state !== "missing") {
        setInstalling(false);
        set(next);
        if (next.state === "off") void openTailscaleAction();
      } else if (Date.now() - started > 15 * 60_000) {
        setInstalling(false);
      }
    }, 3_000);
    return () => clearInterval(timer);
  }, [installing, set]);
  return <>
    {view?.state === "running" && <Button size="sm" disabled={pending} onClick={disconnect}>{tx("Disconnect")}</Button>}
    {(view?.state === "stopped" || view?.state === "starting") && <Button size="sm" variant="primary" disabled={pending} onClick={connect}>{tx("Connect")}</Button>}
    {view?.state === "needs-login" && <Button size="sm" variant="primary" disabled={pending} onClick={connect}>{tx("Sign in to Tailscale")}</Button>}
    {view?.state === "off" && <Button size="sm" variant="primary" disabled={pending} onClick={() => run(openTailscaleAction)}>{tx("Open Tailscale")}</Button>}
    {view?.state === "missing" && (
      <Button size="sm" variant="primary" disabled={pending || installing} onClick={install}>{installing ? tx("Installing…") : tx("Install Tailscale")}</Button>
    )}
  </>;
}

/**
 * The tailnet's devices, online first, each with the PacedMind computer it is (by its host name, the computer's default
 * name) and when it was last seen.
 */
export function TailscaleDeviceList({ view, computers }: { view: TailscaleView; computers: Device[] }) {
  const tx = useTranslation();
  const [now] = useState(() => Date.now());
  const computerOf = (d: TailscaleDevice) => computers.find((c) => !c.revokedAt && sameComputer(d, c.name)) ?? null;
  if (!view.peers.length) return <p className="px-1 py-1 text-[12px] text-fg3">{tx("No other devices on your tailnet yet.")}</p>;
  return (
    <ul className="flex flex-col">
      {view.peers.map((d) => {
        const computer = computerOf(d);
        return (
          <li key={d.dnsName ?? d.name} className="flex items-center gap-2 rounded px-1 py-1 text-[12.5px]" title={d.dnsName ?? d.name}>
            <span aria-hidden className={cx("h-1.5 w-1.5 shrink-0 rounded-full", d.online ? "bg-fg2" : "border border-mut2")} />
            <span className={cx("min-w-0 truncate", d.online ? "text-fg2" : "text-fg3")}>{d.name}</span>
            {computer && <span className="shrink-0 rounded border border-line2 px-1 text-[11px] text-fg3" title={tx("A PacedMind computer: {0}", [computer.name])}>PacedMind</span>}
            <span className="ml-auto shrink-0 text-[11.5px] text-mut2">
              {d.online ? tx("Online") : d.lastSeen ? ago(d.lastSeen, now, tx) : tx("Offline")}
              {d.os && ` · ${d.os}`}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** Tailscale's T, the middle row and the bottom middle dot of its three by three, in the order it lights up. */
const T_DOTS = [3, 4, 5, 7];

/**
 * Tailscale's mark as its nine dots: the T lit while it's connected, all faint otherwise, and a wave through them
 * while it connects (globals.css, .ts-mark).
 */
export function TailscaleMark({ state, size = 16, className }: { state: TailscaleView["state"] | null; size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden
      className={cx("ts-mark", state === "running" && "ts-mark--on", state === "starting" && "ts-mark--busy", className)}>
      {Array.from({ length: 9 }, (_, i) => {
        const t = T_DOTS.indexOf(i);
        return (
          <circle key={i} cx={4 + (i % 3) * 8} cy={4 + Math.floor(i / 3) * 8} r={2.7} fill="currentColor"
            className={cx("ts-mark__dot", t >= 0 && "ts-mark__dot--t")}
            style={{ "--dot-delay": `${Math.max(t, 0) * 60}ms`, "--wave-delay": `${((i % 3) + Math.floor(i / 3)) * 120}ms` } as React.CSSProperties} />
        );
      })}
    </svg>
  );
}

/**
 * Headless mode: a window while it's off; on, the window goes and a dot stays with rings going out from it, PacedMind
 * running for your other devices without its window (globals.css, .headless-mark).
 */
export function HeadlessMark({ on, size = 16 }: { on: boolean; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round"
      strokeLinejoin="round" aria-hidden className={cx("headless-mark", on && "headless-mark--on")}>
      <g className="headless-mark__window">
        <rect x="2" y="4" width="20" height="16" rx="3" />
        <path d="M2 9h20" />
      </g>
      <g className="headless-mark__live">
        <circle className="headless-mark__ring" cx="12" cy="12" r="2.2" strokeWidth={1.2} />
        <circle className="headless-mark__ring headless-mark__ring--late" cx="12" cy="12" r="2.2" strokeWidth={1.2} />
        <circle cx="12" cy="12" r="2.6" fill="currentColor" stroke="none" />
      </g>
    </svg>
  );
}

const HEADLESS_WIDTH = 300;

/** Headless mode: asks before the window closes, and only once Tailscale is connected; on, it's turned off here too. */
function HeadlessButton({ startup, onChange, tailscale, reload }: {
  startup: StartupState; onChange: (s: StartupState) => void; tailscale: TailscaleView | null; reload: () => Promise<void>;
}) {
  const tx = useTranslation();
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const { run, pending } = useAction();
  const connected = tailscale?.state === "running";
  const label = startup.headless ? tx("Headless mode is on") : tx("Run headless");
  const turnOn = () => run(async () => {
    const r = await prepareHeadlessAction();
    if (!r.ok) return r;
    const next = await window.pacedMindDesktop?.setHeadless?.(true);
    if (!next) return { ok: false, error: tx("Couldn't switch to headless mode. Try again when PacedMind is ready.") };
    onChange(next);
    setAnchor(null);
    return { ok: true };
  });
  const turnOff = () => run(async () => {
    const next = await window.pacedMindDesktop?.setHeadless?.(false);
    if (!next) return { ok: false, error: tx("Couldn't switch headless mode off. Try again.") };
    onChange(next);
    setAnchor(null);
    toast(tx("Headless mode is off"));
    return { ok: true };
  });
  return <>
    <button type="button" className={cx("app-titlebar__button", startup.headless && "text-fg2")} aria-label={label} title={label}
      aria-pressed={startup.headless} aria-haspopup="dialog"
      onClick={(e) => {
        if (anchor) return setAnchor(null);
        setAnchor(below(e.currentTarget, HEADLESS_WIDTH));
        void reload();
      }}>
      <HeadlessMark on={startup.headless} size={18} />
    </button>
    {anchor && (
      <Popover anchor={anchor} width={HEADLESS_WIDTH} onClose={() => setAnchor(null)}>
        <div className="px-2 pb-2 pt-1.5">
          <p className="text-[13px] font-medium text-strong">{startup.headless ? tx("Headless mode is on") : tx("Headless mode")}</p>
          <p className="mt-1 text-[12px] leading-relaxed text-fg3">
            {startup.mac
              ? tx("The window closes and PacedMind keeps running in the menu bar: your other devices can send it sessions and use Execute here over Tailscale. This Mac won't go to sleep, and PacedMind opens at login. Open it again from the menu bar icon.")
              : tx("The window closes and PacedMind keeps running in the tray: your other devices can send it sessions and use Execute here over Tailscale. This computer won't go to sleep, and PacedMind starts with Windows. Open it again from the tray icon.")}
          </p>
          {!startup.headless && !connected && (
            <p className="mt-1.5 text-[12px] text-fg2">{tx("Connect Tailscale first: your other devices reach this computer through it.")}</p>
          )}
          <div className="mt-2.5 flex justify-end gap-1.5">
            {startup.headless
              ? <Button size="sm" disabled={pending} onClick={turnOff}>{tx("Turn off")}</Button>
              : <Button size="sm" variant="primary" disabled={pending || !connected} onClick={turnOn}>{tx("Run headless")}</Button>}
          </div>
        </div>
      </Popover>
    )}
  </>;
}
