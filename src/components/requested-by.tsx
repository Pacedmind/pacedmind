"use client";

import { AgentIcon, Icon } from "./icons";
import { ToolIcon, toolBrand } from "./tool-icon";
import { useTranslation } from "./language";

/** The mark of an agent that asked for a session: Claude Code's and Codex's own, a brand PacedMind knows, else a bot. */
export function AgentNameMark({ name, size = 12, className }: { name: string; size?: number; className?: string }) {
  if (name === "Claude Code" || name === "Claude") return <AgentIcon agent="claude" size={size} className={className} />;
  if (name === "Codex") return <AgentIcon agent="codex" size={size} className={className} />;
  if (toolBrand(name)) return <ToolIcon name={name} size={size} className={className} />;
  return <Icon name="bot" size={size} className={className} />;
}

/**
 * Marks a session that an agent asked for (Session.requestedBy): its mark and, unless `compact`, its name, as the agent
 * calls itself.
 */
export function RequestedBy({ name, compact = false, className = "" }: { name: string; compact?: boolean; className?: string }) {
  const tx = useTranslation();
  return (
    <span title={tx("Started at {0}'s request", [name])}
      className={`inline-flex shrink-0 items-center gap-1 rounded-full border border-line2 px-1.5 py-px text-[11px] leading-4 text-mut2 ${className}`}>
      <AgentNameMark name={name} size={11} className="text-mut" />
      {!compact && <span className="max-w-[110px] truncate">{name}</span>}
    </span>
  );
}
