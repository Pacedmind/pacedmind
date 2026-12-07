"use client";
import { useTranslation } from "@/components/language";

import Link from "next/link";
import { useEffect, useState } from "react";
import { executeShareAction, pairExecuteAction, unpairExecuteAction } from "@/app/actions";
import { ago } from "@/lib/ago";
import type { ExecutePairing, ExecuteShareView } from "@/lib/execute";
import { readPairCode, showPairCode } from "@/lib/pair-code";
import { deviceOnline, type Device } from "@/lib/types";
import { useExecution } from "./execution-context";
import { Icon } from "./icons";
import { useExecutePairing } from "./mode-switch";
import { Popover, PopoverLabel, PopoverSeparator } from "./popover";
import { OPEN_DEVICES, useOpenedAt } from "./sidebar-tools";
import { Button, cx, toast, useAction } from "./ui";

const WIDTH = 320;

/** The devices panel, over the button at the foot of Plan's or Execute's sidebar that asked for it (sidebar-tools.tsx). */
export function DevicesPanelHost() {
  const [anchor, close] = useOpenedAt(OPEN_DEVICES);
  if (!anchor) return null;
  return (
    <Popover above anchor={anchor} width={WIDTH} onClose={close}>
      <DevicesPanel onClose={close} />
    </Popover>
  );
}

/**
 * Your devices: the account's computers (one row per name: this computer, else the one seen last), the devices that
 * use Execute here, and pairing: a code to show here, or a code from the other device to type (pair-code.ts).
 */
function DevicesPanel({ onClose }: { onClose: () => void }) {
  const tx = useTranslation();
  const { devices, hereId, desktop } = useExecution();
  const [now] = useState(() => Date.now());
  const [share, setShare] = useState<ExecuteShareView | null>(null);
  const [pairing, setPairing] = useState<ExecutePairing | null>(null);
  const [code, setCode] = useState("");
  const { pending, run } = useAction();
  const pairInExecute = useExecutePairing();

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    executeShareAction().then((v) => { if (active) setShare(v); }).catch(() => {});
    return () => { active = false; };
  }, [desktop]);
  // While a code shows: the other device used it, or it ran out.
  useEffect(() => {
    if (!pairing) return;
    const timer = setInterval(async () => {
      const next = await executeShareAction().catch(() => null);
      if (!next) return;
      if (!next.codes.some((c) => c.id === pairing.id)) {
        if (next.paired.length > (share?.paired.length ?? 0)) toast(tx("Paired"));
        setPairing(null);
      } else if (Date.parse(pairing.expiresAt) < Date.now()) {
        setPairing(null);
      }
      setShare(next);
    }, 3_000);
    return () => clearInterval(timer);
  }, [pairing, share?.paired.length, tx]);

  const show = () => run(async () => {
    const r = await pairExecuteAction();
    if (!r.ok || !r.pairing) return r;
    if (!r.pairing.pairCode) return { ok: false, error: tx("This computer has no address on a private network (Wi-Fi, a LAN or Tailscale).") };
    setPairing(r.pairing);
    return { ok: true };
  });
  const connect = () => run(async () => {
    const response = await fetch("/api/execute/remotes", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }),
    });
    if (!response.ok) return { ok: false, error: await response.text() };
    const { origin, pairingCode } = (await response.json()) as { origin: string; pairingCode: string };
    onClose();
    pairInExecute({ host: origin, pairingCode });
    return { ok: true };
  });
  const unpair = (sessionId: string, label: string) => confirm(tx("Disconnect {0} from Execute here? It needs a new code to come back.", [label])) && run(async () => {
    const r = await unpairExecuteAction(sessionId);
    if (r.view) setShare(r.view);
    return r;
  });
  const copy = (text: string) =>
    navigator.clipboard.writeText(text).then(() => toast(tx("{0} copied", [tx("Code")])), () => toast(tx("Couldn't copy"), "error"));

  // A computer signed in again shows up as a new one: one row per name, the best of them.
  const rank = (d: Device) => (d.id === hereId ? 0 : deviceOnline(d, now) ? 1 : 2);
  const computers = devices.filter((d) => !!d.id && !d.revokedAt)
    .sort((a, b) => rank(a) - rank(b) || (b.lastSeenAt ?? "").localeCompare(a.lastSeenAt ?? ""))
    .filter((d, i, all) => all.findIndex((o) => o.name === d.name) === i);
  const canPair = !!share && share.engine !== "missing";

  return (
    <div className="px-1 pb-1">
      <div className="flex items-center gap-2 px-1 pb-1 pt-1">
        <span className="text-[13px] font-medium text-strong">{tx("Devices")}</span>
        <Link href="/settings/computers" prefetch={false} onClick={onClose} className="ml-auto text-[12px] text-fg3 underline-offset-2 hover:underline">{tx("Computers")}</Link>
      </div>
      <ul className="flex flex-col">
        {computers.map((d) => <ComputerRow key={d.id} device={d} here={d.id === hereId} now={now} />)}
      </ul>

      {share && share.paired.length > 0 && <>
        <PopoverSeparator />
        <PopoverLabel>{tx("Connected here")}</PopoverLabel>
        <ul className="flex flex-col">
          {share.paired.map((c) => (
            <li key={c.sessionId} className="group flex items-center gap-2 rounded px-2 py-1 text-[12.5px]">
              <Dot on={c.connected} />
              <span className={cx("min-w-0 truncate", c.connected ? "text-fg2" : "text-fg3")}>{c.label}</span>
              <span className="ml-auto shrink-0 text-[11.5px] text-mut2">
                {c.connected ? tx("Online") : c.lastConnectedAt ? ago(c.lastConnectedAt, now, tx) : tx("Offline")}
              </span>
              <button type="button" aria-label={tx("Disconnect")} title={tx("Disconnect")} disabled={pending} onClick={() => unpair(c.sessionId, c.label)}
                className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-mut2 opacity-0 hover:bg-hover hover:text-fg2 focus:opacity-100 group-hover:opacity-100">
                <Icon name="x" size={11} />
              </button>
            </li>
          ))}
        </ul>
      </>}

      {canPair && <>
        <PopoverSeparator />
        <div className="flex flex-col gap-1.5 px-1 pb-0.5 pt-1">
          {pairing?.pairCode ? (
            <div className="flex items-center gap-2">
              <code className="min-w-0 flex-1 select-all font-mono text-[14px] tracking-[0.08em] text-strong">{showPairCode(pairing.pairCode)}</code>
              <Button size="sm" variant="ghost" onClick={() => copy(pairing.pairCode!)}>{tx("Copy")}</Button>
            </div>
          ) : (
            <Button className="justify-center" disabled={pending} onClick={show}>{tx("Show pairing code")}</Button>
          )}
          <form className="flex items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); if (readPairCode(code) && !pending) connect(); }}>
            <input value={code} onChange={(e) => setCode(e.currentTarget.value.toUpperCase())} spellCheck={false} autoComplete="off"
              placeholder={tx("Code from another device")} aria-label={tx("Code from another device")}
              className="h-7 min-w-0 flex-1 rounded-md border border-line2 bg-input px-2 font-mono text-[12.5px] tracking-[0.04em] text-fg2 outline-none placeholder:font-sans placeholder:tracking-normal focus:border-line-strong" />
            <Button type="submit" disabled={pending || !readPairCode(code)}>{tx("Connect")}</Button>
          </form>
        </div>
      </>}
    </div>
  );
}

function ComputerRow({ device, here, now }: { device: Device; here: boolean; now: number }) {
  const tx = useTranslation();
  const online = here || deviceOnline(device, now);
  return (
    <li className="flex items-center gap-2 rounded px-2 py-1 text-[12.5px]" title={device.appVersion ? `PacedMind ${device.appVersion}` : undefined}>
      <Dot on={online} />
      <span className={cx("min-w-0 truncate", online ? "text-fg2" : "text-fg3")}>{device.name}</span>
      <span className="ml-auto shrink-0 text-[11.5px] text-mut2">
        {here ? tx("This computer") : online ? tx("Online") : device.lastSeenAt ? ago(device.lastSeenAt, now, tx) : tx("Offline")}
      </span>
    </li>
  );
}

/** Online or connected: a filled dot; otherwise its outline (state is grayscale). */
const Dot = ({ on }: { on: boolean }) =>
  <span aria-hidden className={cx("h-1.5 w-1.5 shrink-0 rounded-full", on ? "bg-fg2" : "border border-mut2")} />;
