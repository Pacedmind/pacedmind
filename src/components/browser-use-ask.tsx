"use client";
import { useTranslation } from "@/components/language";

import { useState } from "react";
import { setBrowserUseAction } from "@/app/actions";
import type { BrowserAsk } from "@/lib/execute";
import { Button, useAction } from "./ui";

const AGENT = { claude: "Claude", codex: "Codex" } as const;

/**
 * An agent in Execute wants computer use to work in your own browser (src/server/execute/computer.ts), and waits for
 * your answer, which is asked once and kept on this computer: "Allow always" lets every agent here do it from now on,
 * "Not now" refuses the agents waiting and asks again later. Settings → This computer → General changes it.
 */
export function BrowserUseAsk({ ask }: { ask: BrowserAsk }) {
  const tx = useTranslation();
  const { pending, run } = useAction();
  // Hidden once answered, until the page brings another ask.
  const [answered, setAnswered] = useState<string | null>(null);
  if (answered === ask.id) return null;
  const who = ask.agent ? AGENT[ask.agent] : tx("An agent");
  const answer = (a: "always" | "not-now") => {
    setAnswered(ask.id);
    run(() => setBrowserUseAction(a));
  };
  const title = tx("Let {0} use your browser?", [who]);
  return (
    <div className="fixed inset-0 z-[70] flex items-start justify-center bg-overlay pt-40 max-md:px-3 max-md:pt-24">
      <div role="alertdialog" aria-label={title} className="flex w-[460px] max-w-full flex-col gap-3 rounded-xl border border-line2 bg-raised p-5 shadow-[var(--shadow-popover)]">
        <h2 className="text-[15px] font-semibold text-strong">{title}</h2>
        <div className="flex flex-col gap-2 text-[13px] leading-relaxed text-mut">
          <p>{tx("{0} wants to work in a page in your browser (Chrome, Edge or Brave), with the accounts you're signed in to there: it reads the page and clicks and types in it, as it does in other apps.", [who])}</p>
          {ask.title && <p className="truncate rounded-md border border-line bg-panel px-2.5 py-1.5 text-[12.5px] text-fg2" title={ask.title}>{ask.title}</p>}
          <p>{tx("The first time, the browser may come to the front for a moment while it connects.")}</p>
          <p className="text-mut2">{tx("Your answer is kept on this computer, for every agent in Execute. You can change it in Settings → This computer → General.")}</p>
        </div>
        <div className="mt-2 flex justify-end gap-2">
          <Button variant="ghost" onClick={() => answer("not-now")} disabled={pending}>{tx("Not now")}</Button>
          <Button onClick={() => answer("always")} disabled={pending} className="border-transparent bg-accent-strong text-white hover:brightness-110">
            {tx("Allow always")}
          </Button>
        </div>
      </div>
    </div>
  );
}
