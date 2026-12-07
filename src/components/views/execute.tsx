"use client";
import { useTranslation } from "@/components/language";

import { Button, useAction } from "../ui";
import { retryEngineAction } from "@/app/(app)/execute/actions";
import { useEngine } from "@/components/execute-engine";
import { useExecutePage } from "@/components/mode-switch";

/**
 * Execute's page: where its engine (T3's server on this computer) stands until it's ready. Then the layout's
 * frame (ModeStage) shows PacedMind's fork of T3 Code's web app over the page.
 */
export function ExecuteView({ access }: { access: string | null }) {
  const tx = useTranslation();
  const engine = useEngine();
  useExecutePage();
  if (access) return <Centered title={tx("Execute needs computer access")} detail={tx(access)} />;
  if (!engine || engine.state === "starting") return <Centered title={tx("Starting…")} detail={tx("Execute's engine is starting on this computer.")} />;
  if (engine.state === "missing") {
    return <Centered title={tx("Execute isn't set up on this computer")}
      detail={tx("Execute runs agent threads with T3 Code's open-source server. Set ORGANIZER_T3_SERVER in .env.local to its bin.mjs or t3 executable, then restart PacedMind.")} />;
  }
  if (engine.state === "failed") return <EngineFailed detail={engine.detail} log={engine.log} />;
  return null;
}

function Centered({ title, detail, children }: { title: string; detail: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-1 items-center justify-center p-8">
      <div className="max-w-[560px] text-center">
        <p className="text-[14px] font-medium text-strong">{title}</p>
        <p className="mt-1.5 text-[12.5px] leading-relaxed text-mut">{detail}</p>
        {children}
      </div>
    </div>
  );
}

/** The engine stopped: what went wrong, the log behind it, and Try again. */
function EngineFailed({ detail, log }: { detail: string; log: string[] }) {
  const tx = useTranslation();
  const { run, pending } = useAction();
  return (
    <Centered title={tx("Execute couldn't start")} detail={detail}>
      <Button className="mt-4" disabled={pending} onClick={() => run(() => retryEngineAction())}>{pending ? tx("Starting…") : tx("Try again")}</Button>
      {log.length > 0 && (
        <details className="mt-4 text-left">
          <summary className="cursor-pointer text-[12px] text-dim hover:text-fg2">{tx("What T3's server said")}</summary>
          <pre className="mt-2 max-h-[300px] overflow-auto rounded-md border border-line bg-input p-2 font-mono text-[11px] leading-relaxed text-fg3 whitespace-pre-wrap">{log.join("\n")}</pre>
        </details>
      )}
    </Centered>
  );
}
