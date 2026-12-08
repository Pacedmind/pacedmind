"use client";

import { useTranslation } from "@/components/language";
import { Segmented, cx } from "@/components/ui";
import type { Translator } from "@/lib/i18n";
import { pickedComputers, type AgentComputer } from "@/lib/agent-access";
import { platformName, type AgentAccess, type AgentScopeChoice } from "@/lib/types";

/*
 * What an agent connected to PacedMind Cloud may do, chosen when you allow it (the consent page) and changed later
 * (Settings → MCP server → Connected agents). The database enforces it: supabase/migrations/*_agent_scopes.sql.
 */

const ACCESS_TEXT = (tx: Translator): Record<AgentAccess, { label: string; note: string }> => ({
  read: { label: tx("Read only"), note: tx("Reads your areas, projects, tasks, calendar and sessions. Changes nothing.") },
  plan: { label: tx("Your plan"), note: tx("Reads and changes your plan, and reports on its work. Never asks your computers for anything.") },
  computers: {
    label: tx("Your plan and computers"),
    note: tx("Also asks your computers to start, continue or stop sessions, use folders and show task notes, and answers questions where a computer lets agents. Each computer's own settings still decide."),
  },
});

type Idle = "30" | "90" | "365" | "never";
const idleOf = (days: number | null): Idle => (days === 30 ? "30" : days === 365 ? "365" : days === null ? "never" : "90");
const daysOf = (idle: Idle): number | null => (idle === "never" ? null : Number(idle));

/** The choice in a line, for the list of connected agents. */
export function scopeSummary(scope: AgentScopeChoice, computers: AgentComputer[], tx: Translator): string {
  if (scope.access === "read") return tx("Reads your plan");
  if (scope.access === "plan") return tx("Reads and changes your plan");
  if (!scope.computers) return tx("Your plan and all your computers");
  const names = pickedComputers(computers, scope.computers).map((c) => c.name);
  return names.length ? tx("Your plan and {0}", [names.join(", ")]) : tx("Your plan; its computers were removed");
}

/** How long it may go unused, in a line. */
export function idleSummary(days: number | null, tx: Translator): string {
  if (days === null) return tx("Stays connected while unused");
  return days === 365 ? tx("Disconnects after a year unused") : tx("Disconnects after {0} days unused", [days]);
}

export function AgentAccessFields({ value, onChange, computers, canUseComputers, disabled }: {
  value: AgentScopeChoice;
  onChange: (value: AgentScopeChoice) => void;
  /** The account's computers, folded by name and system. */
  computers: AgentComputer[];
  /** Whether this connection may be given computers (allowed from an established two-factor sign-in). */
  canUseComputers: boolean;
  disabled?: boolean;
}) {
  const tx = useTranslation();
  const text = ACCESS_TEXT(tx);
  const shown = computers.filter((c) => !c.signedOut || c.ids.some((id) => value.computers?.includes(id)));
  const picked = (c: AgentComputer) => !!value.computers && c.ids.some((id) => value.computers!.includes(id));
  const toggle = (c: AgentComputer) => {
    const rest = (value.computers ?? []).filter((id) => !c.ids.includes(id));
    onChange({ ...value, computers: picked(c) ? rest : [...rest, c.id] });
  };
  return (
    <div className="flex flex-col gap-3">
      <fieldset className="flex flex-col gap-1.5" disabled={disabled}>
        <legend className="mb-1.5 text-[12.5px] font-medium text-fg2">{tx("What it may do")}</legend>
        {(["read", "plan", "computers"] as AgentAccess[]).map((access) => {
          const off = access === "computers" && !canUseComputers;
          return (
            <label key={access}
              className={cx("flex cursor-pointer items-start gap-2.5 rounded-md border px-3 py-2.5",
                value.access === access ? "border-line-strong bg-raised" : "border-line2", off && "cursor-not-allowed opacity-60")}>
              <input type="radio" name="agent-access" className="mt-0.5" checked={value.access === access} disabled={off}
                onChange={() => onChange({ ...value, access, computers: access === "computers" ? value.computers : null })} />
              <span className="flex flex-col gap-0.5">
                <span className="text-[13px] text-fg">{text[access].label}</span>
                <span className="text-[12px] leading-relaxed text-mut2">
                  {off ? tx("Needs two-factor sign-in: set it up, sign in again with your code, then connect the agent again.") : text[access].note}
                </span>
              </span>
            </label>
          );
        })}
      </fieldset>

      {value.access === "computers" && (
        <fieldset className="flex flex-col gap-1.5" disabled={disabled}>
          <legend className="mb-1.5 text-[12.5px] font-medium text-fg2">{tx("Which computers")}</legend>
          <label className="flex items-center gap-2 text-[12.5px] text-fg2">
            <input type="radio" name="agent-computers" checked={!value.computers} onChange={() => onChange({ ...value, computers: null })} />
            {tx("All your computers, also those you add later")}
          </label>
          <label className="flex items-center gap-2 text-[12.5px] text-fg2">
            <input type="radio" name="agent-computers" checked={!!value.computers} disabled={!shown.length}
              onChange={() => onChange({ ...value, computers: shown.filter((c) => !c.signedOut).map((c) => c.id) })} />
            {tx("Only these")}
          </label>
          {value.computers && (
            <div className="ml-6 flex flex-col gap-1">
              {shown.map((c) => (
                <label key={c.id} className="flex items-center gap-2 text-[12.5px] text-fg2">
                  <input type="checkbox" checked={picked(c)} onChange={() => toggle(c)} />
                  <span>{c.name}</span>
                  <span className="text-mut2">{platformName(c.platform)}{c.signedOut ? ` · ${tx("signed out")}` : ""}</span>
                </label>
              ))}
              {!value.computers.length && <span className="text-[12px] text-mut2">{tx("Pick at least one computer.")}</span>}
            </div>
          )}
        </fieldset>
      )}

      <div className="flex flex-col gap-1.5">
        <span className="text-[12.5px] font-medium text-fg2">{tx("Disconnect it when unused for")}</span>
        <div className={cx("flex", disabled && "pointer-events-none opacity-60")}>
          <Segmented<Idle> value={idleOf(value.idleDays)} onChange={(idle) => onChange({ ...value, idleDays: daysOf(idle) })} options={[
            { value: "30", label: tx("30 days") }, { value: "90", label: tx("90 days") },
            { value: "365", label: tx("A year") }, { value: "never", label: tx("Never") },
          ]} />
        </div>
        <span className="text-[12px] leading-relaxed text-mut2">
          {tx("While it's used, it stays connected: its sign-in renews itself. You can disconnect it any time in Settings.")}</span>
      </div>
    </div>
  );
}

/** Whether a choice can be saved: computers picked when it names some. */
export const scopeReady = (value: AgentScopeChoice): boolean => value.access !== "computers" || value.computers === null || value.computers.length > 0;
