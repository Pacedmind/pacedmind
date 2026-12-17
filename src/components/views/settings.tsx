"use client";
import { LanguageSelector, useTranslation } from "@/components/language";
import { createTranslator, type Translator } from "@/lib/i18n";

import Link from "next/link";
import { Picker, type PickerOption } from "../picker";
import { useRouter, useSelectedLayoutSegment } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  connectAgentAction, createProjectAction, deleteCopyAction, disconnectAgentAction, setAgentAccessAction, importLegacyAction, manageBillingAction, moveToThisComputerAction,
  resetDataAction, restoreCopyAction, rotateMcpTokenAction, subscribeAction,
  linkFoundFolderAction, markFoldersAction, updateDeviceSettingsAction, savePreferencesAction, setProjectServersAction, updateProjectAction, updateSettingsAction,
  executeShareAction, pairExecuteAction, setBrowserUseAction, setComputerUseAction, setExecuteNetworkAction, setExecuteShareAction, setTailscaleAtStartAction, unpairExecuteAction,
} from "@/app/actions";
import type { ComputerUseView, ExecutePairing, ExecuteShareView } from "@/lib/execute";
import { showPairCode } from "@/lib/pair-code";
import type { StartupState } from "@/lib/theme";
import {
  changePasswordAction, deleteAccountAction, removeFactorAction, sendDeletionLinkAction, signOutAction, signOutEverywhereAction,
} from "@/app/auth/actions";
import {
  FALLBACK_MARKET, MARKETS, YEARLY_MONTHS, daysLeft, marketOf, planPrice, type BillingPeriod, type Plan,
} from "@/lib/billing";
import { projectColor } from "@/lib/colors";
import { fmtShort, fmtTime, toDateStr } from "@/lib/dates";
import { REMOTE_START_OPTIONS, agentStartText, fromElsewhereText } from "@/lib/from-elsewhere";
import { OLD_ANCHORS, type SettingsGroup, type SettingsPart, type SettingsSection } from "@/lib/settings-menu";
import {
  EXECUTE_SETTINGS, executeSettingsSlug, isExecuteSettings, type ExecuteSettingsSection, type ExecuteSettingsSlug,
} from "@/lib/execute-settings";
import type { AreaIcon } from "@/lib/area-icons";
import { TERMINALS, terminalFor } from "@/lib/terminals";
import {
  AGENT_LABEL, APP_LABEL, PREFERENCE_TEXT_MAX, PREFERENCE_TOPIC_MAX, SUGGESTED_TOPICS, deviceOnline, sameTopic, topicHint, topicOrder,
  type AgentId, type AgentScopeChoice, type AgentTools, type Area, type ConnectedAgent, type Device, type DeviceSettings, type FolderExtras, type McpLink, type Preference,
  type CopyReason, type DataCopy, type DataSummary, type Project, type ProjectAgentsView, type Settings,
} from "@/lib/types";
import { guessCountry } from "../../../site/lib/markets";
import { useOpenBilling } from "../billing";
import { ConfirmDialog } from "../dialog";
import { AgentIcon, AreaIconSvg, AreaMark, Icon, type IconName } from "../icons";
import { ExecuteSettingsFrame } from "../settings-frame";
import { useExecuteContent, useSettingsFromExecute, useSwitchMode } from "../mode-switch";
import { ImportProjects } from "../import-projects";
import { MAC_PERMISSIONS, MacPermissionState, macReady, useMacPermissions } from "../mac-permissions";
import { AreaWorkspace } from "../area-workspace";
import { useExecution } from "../execution-context";
import { FolderField } from "../folder-field";
import { PushSettings, type PushDevice } from "../push-settings";
import { ProfileAvatarSettings, type ProfileAvatarView } from "../profile-avatar-settings";
import { ThemeSelector } from "../theme";
import { AgentAccessFields, idleSummary, scopeReady, scopeSummary } from "../agent-access";
import type { AgentComputer } from "@/lib/agent-access";
import { TaskNoteColorSettings } from "../task-note-colors";
import { Button, Dot, Menu, Segmented, Switch, cx, toast, useAction } from "../ui";

/** The MCP server's tools by purpose (src/server/mcp). */
const TOOL_GROUPS = (tx: Translator): [string, string[]][] => ([
  [tx("Overview"), ["get_overview", "get_settings", "update_settings"]],
  [tx("Preferences"), ["get_preferences", "update_preferences"]],
  [tx("Notes"), ["list_notes", "get_note", "create_note", "update_note", "delete_note"]],
  [tx("Areas"), ["list_areas", "create_area", "update_area", "delete_area"]],
  [tx("Projects"), ["list_projects", "get_project", "create_project", "update_project", "delete_project", "reorder_tasks"]],
  [tx("Tasks"), ["list_tasks", "get_task", "create_task", "create_tasks", "update_task", "bulk_update_tasks", "connect_tasks", "disconnect_tasks", "delete_task"]],
  [tx("Calendar"), ["list_events", "create_event", "update_event", "delete_event", "get_agenda", "reschedule_day"]],
  [tx("Team workspaces"), ["list_workspaces", "create_workspace", "get_workspace", "invite_member", "update_member", "remove_member", "set_workspace_domain", "remove_workspace_domain", "share_area", "list_webhooks", "set_webhook", "delete_webhook"]],
  [tx("Computers"), ["list_computers", "get_usage", "set_folder"]],
  [tx("Task notes"), ["list_task_note_displays", "show_task_note"]],
  [tx("Sessions"), ["list_sessions", "get_session", "wait_for_session", "start_session", "continue_session", "stop_session", "move_session", "close_session", "request_changes", "answer_question", "get_next_task", "start_task", "attach_image", "report_progress", "ask_user", "finish_task"]],
]);

const DAYS = (tx: Translator) => ([tx("Mon"), tx("Tue"), tx("Wed"), tx("Thu"), tx("Fri"), tx("Sat"), tx("Sun")]);

const APPROVAL = (tx: Translator): Record<string, string> => ({ true: "allowed", false: "refused", null: tx("asks first") });

/** What agents get in a project's folder besides what they have everywhere, in a few words each; empty for nothing. */
function folderLines(h: FolderExtras, tx: Translator = createTranslator("en")): string[] {
  return [
    h.claudeMcp.length ? tx("Claude Code MCP servers from .mcp.json: {0}", [h.claudeMcp.map((s) => `${s.name} (${tx(APPROVAL(tx)[String(s.approved)])})`).join(", ")]) : null,
    h.claudeLocal.length ? tx("Claude Code MCP servers for this folder: {0}", [h.claudeLocal.join(", ")]) : null,
    h.codexMcp.length ? tx("Codex MCP servers: {0}", [h.codexMcp.join(", ")]) : null,
    h.plugins.length ? tx("Plugins: {0}", [h.plugins.join(", ")]) : null,
    h.skills ? tx("{0} {1} in .claude/skills", [h.skills, tx.count(h.skills, "skill").replace(/^\d+ /, "")]) : null,
    h.hooks.length ? tx("Hooks on {0}", [h.hooks.join(", ")]) : null,
    h.instructions.length ? tx("Reads {0}", [h.instructions.join(tx(" and "))]) : null,
  ].filter((l): l is string => !!l);
}

/**
 * A project's agents on this computer: what they get in its folder (extras.ts), and which MCP servers besides
 * PacedMind its sessions get. "Only these" gives Claude Code just the ones picked (--strict-mcp-config, so none from
 * plugins either) and switches the others off for Codex; PacedMind's own server always stays.
 */
function ProjectAgents({ name, view, onServers }: { name: string; view: ProjectAgentsView; onServers: (names: string[] | null) => void }) {
  const tx = useTranslation();
  const [open, setOpen] = useState(false);
  const lines = view.extras ? folderLines(view.extras, tx) : [];
  const all = [...new Set([...view.choices.claude, ...view.choices.codex, ...(view.servers ?? [])])].sort();
  const chosen = view.servers;
  const whose = (n: string) => [view.choices.claude.includes(n) ? "Claude Code" : null, view.choices.codex.includes(n) ? "Codex" : null].filter(Boolean).join(", ");
  const summary = chosen === null ? tx("all they have here") : chosen.length ? tx("only {0}", [chosen.join(", ")]) : tx("none besides PacedMind");
  return (
    <div className="flex flex-col gap-1.5 text-[12px] leading-snug text-mut2">
      {lines.length > 0 && (
        <div className="flex flex-col gap-0.5" title={tx("Read from the folder's own files and Claude Code's settings for it, on this computer")}>
          {lines.map((l) => <span key={l} className="break-words">{l}</span>)}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span>{tx("MCP servers for its sessions:")}{" "}<span className="text-fg3">{summary}</span></span>
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="rounded px-1 text-fg3 hover:bg-hover hover:text-fg2">
          {open ? tx("Done") : tx("Change")}
        </button>
      </div>
      {open && (
        <div className="flex flex-col gap-2 rounded-md border border-line2 bg-raised p-2.5">
          <Segmented value={chosen === null ? "all" : "some"}
            options={[{ value: "all", label: tx("All of them") }, { value: "some", label: tx("Only these") }]}
            onChange={(v) => onServers(v === "all" ? null : chosen ?? [])} />
          {chosen !== null && <Picker label={tx("MCP servers for {0}", [name])} multiple values={chosen}
            options={all.map((n) => ({ value: n, label: n, detail: whose(n) }))} onChange={onServers}
            placeholder={tx("No servers besides PacedMind")} />}
          <span className="text-[11.5px]">
            {chosen === null
              ? tx("Sessions get every MCP server Claude Code and Codex have in this folder, as when you start them yourself.")
              : tx("Claude Code gets only these, and none from plugins or its claude.ai account; Codex has the others switched off. PacedMind's own server always stays.")}
          </span>
        </div>
      )}
    </div>
  );
}

/** A group of rows on a Settings page; the first on a page often goes without a title, which the page has. */
function Section({ title, action, children, note }: { title?: string; action?: ReactNode; children: ReactNode; note?: ReactNode }) {
  return (
    <section className="flex flex-col gap-2.5">
      {(title || action) && (
        <div className="flex min-h-6 items-center gap-2">
          <h3 className="flex-1 text-[13px] font-semibold text-fg2">{title}</h3>
          {action}
        </div>
      )}
      <div className="overflow-hidden rounded-lg border border-line2">{children}</div>
      {note && <p className="text-[12px] leading-relaxed text-mut2">{note}</p>}
    </section>
  );
}

/** What this computer found of an agent, in a line: "CLI 2.1.282 · Claude app 1.4". */
function foundHere(agent: AgentId, t: AgentTools, tx: Translator = createTranslator("en")): string {
  const parts = [t.cli && `CLI ${t.cli.version}`, t.app && `${tx(APP_LABEL[agent])}${t.app.version ? ` ${t.app.version}` : ""}`].filter(Boolean);
  return parts.length ? parts.join(" · ") : tx("Not found");
}

/** A label and its controls; on a phone the label goes above them. */
function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-12 items-center gap-3 border-b border-line px-3.5 last:border-b-0 max-sm:flex-col max-sm:items-stretch max-sm:gap-1.5 max-sm:py-2.5">
      <span className="w-[120px] shrink-0 text-[12.5px] text-mut2 max-sm:w-auto">{label}</span>
      <div className="flex min-w-0 flex-1 items-center gap-2">{children}</div>
    </div>
  );
}

/** A note under the rows above it, inside the same box. */
function Hint({ children }: { children: ReactNode }) {
  return <div className="border-t border-line px-3.5 py-2.5 text-[12px] leading-relaxed text-mut2">{children}</div>;
}

const input = "h-7 min-w-0 flex-1 rounded-md border border-line2 bg-input px-2 text-[12.5px] text-fg2 outline-none focus:border-line-strong";
const codeInput = cx(input, "max-w-[96px] flex-none text-center font-mono tracking-[0.2em]");
const digits = (v: string) => v.replace(/\D/g, "").slice(0, 6);

function copy(text: string, what: string, tx: Translator = createTranslator("en")) {
  navigator.clipboard.writeText(text).then(() => toast(tx("{0} copied", [what])), () => toast(tx("Couldn't copy"), "error"));
}

function ComputersLink() {
  const tx = useTranslation();
  return (
    <Link href="/settings/computers" className="flex h-6 items-center gap-1 rounded-md px-2 text-[12px] text-mut hover:bg-hover hover:text-fg2">
      {tx("Open Computers")}<Icon name="chevronRight" size={11} strokeWidth={2.2} />
    </Link>
  );
}

const PAGE_ICON: Record<Exclude<SettingsSection, ExecuteSettingsSection>, IconName> = {
  account: "user", plan: "creditCard", security: "shield", team: "users", computers: "laptop", data: "database",
  appearance: "palette", notifications: "bell", planning: "calendar", calendar: "calendar", preferences: "target", "hidden-projects": "eyeOff",
  computer: "laptop", sessions: "terminal", projects: "folder", mcp: "plug",
};

// The mode switch's icons for the planner and for Execute.
const PART_ICON: Record<SettingsPart, IconName> = { pacedmind: "calendarCheck", execute: "play" };

const EXECUTE_ICON = Object.fromEntries(EXECUTE_SETTINGS.map((p) => [p.slug, p.icon])) as Record<ExecuteSettingsSlug, AreaIcon>;

/**
 * Settings' frame: the menu of its pages (a row above the page on narrow screens) and the page picked there.
 * /settings alone opens the first page, the one an old link's anchor names (/settings#connect), or Plan when
 * Stripe's pages send people back (/settings?billing=done, supabase/functions/_shared/billing.ts).
 */
export function SettingsShell({ menu, children }: { menu: SettingsGroup[]; children: ReactNode }) {
  const tx = useTranslation();
  const current = useSelectedLayoutSegment();
  const router = useRouter();
  const nav = useRef<HTMLElement>(null);
  // Opened from Execute, Settings are Execute's: beside its thread list, which leads back (a thread, its switch), or,
  // when it isn't in sight (a narrow window, the list hidden), with a way back in their header.
  const content = useExecuteContent();
  const fromExecute = useSettingsFromExecute() && !(content && content.x > 48);
  const switchMode = useSwitchMode();
  useEffect(() => {
    if (current) return;
    const ids: string[] = menu.flatMap((g) => g.pages.map((p) => p.id));
    const anchor = window.location.hash.slice(1);
    const want = new URLSearchParams(window.location.search).has("billing") ? "plan" : OLD_ANCHORS[anchor] ?? anchor;
    router.replace(`/settings/${ids.includes(want) ? want : ids[0]}`);
  }, [current, menu, router]);
  // PacedMind's pages and Execute's, each under its heading when there are both: the part of the page you're on is
  // open, the other folds away until you open it, so the menu fits.
  const parts = (["pacedmind", "execute"] as const).map((part) => ({ part, groups: menu.filter((g) => g.part === part) }))
    .filter((p) => p.groups.length);
  const headed = parts.length > 1;
  const here: SettingsPart = isExecuteSettings(current) ? "execute" : "pacedmind";
  const [open, setOpen] = useState<Record<SettingsPart, boolean>>({ pacedmind: here === "pacedmind", execute: here === "execute" });
  const [openedFor, setOpenedFor] = useState(here);
  if (openedFor !== here) {
    setOpenedFor(here);
    if (!open[here]) setOpen({ ...open, [here]: true });
  }
  // In the row on narrow screens, the page picked may be out of sight.
  useEffect(() => {
    nav.current?.querySelector("[aria-current=page]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [current]);
  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <div className={cx("flex h-[52px] shrink-0 items-center gap-2.5 border-b border-line pr-4", fromExecute ? "pl-3" : "pl-5")}>
        {fromExecute && <>
          <button type="button" onClick={() => switchMode("execute")} title={tx("Back")}
            className="flex h-7 items-center gap-1 rounded-md pl-1 pr-2 text-[13px] text-fg3 hover:bg-hover hover:text-fg2">
            <Icon name="chevronLeft" size={14} />
            {tx("Execute")}
          </button>
          <span aria-hidden className="h-4 w-px bg-line" />
        </>}
        <Icon name="settings" className="text-mut" />
        <h1 className="text-[14px] font-semibold text-strong">{tx("Settings")}</h1>
      </div>
      <div className="flex min-h-0 flex-1 max-lg:flex-col">
        <nav ref={nav} aria-label={tx("Settings")}
          className="flex w-[264px] shrink-0 flex-col gap-4 overflow-y-auto border-r border-line px-3 py-4 max-lg:w-auto max-lg:flex-row max-lg:gap-1 max-lg:overflow-x-auto max-lg:border-b max-lg:border-r-0 max-lg:px-3 max-lg:py-2">
          {parts.map(({ part, groups }, n) => {
            const shown = !headed || open[part];
            return (
              <div key={part} className={cx("flex flex-col gap-1.5 max-lg:contents", n > 0 && "border-t border-line pt-3")}>
                {headed && (
                  <button type="button" onClick={() => setOpen({ ...open, [part]: !open[part] })} aria-expanded={shown}
                    className="flex h-[30px] shrink-0 items-center gap-2.5 rounded-md px-2 text-[12.5px] font-semibold text-fg2 hover:bg-hover max-lg:hidden">
                    <Icon name={PART_ICON[part]} size={15} className="text-mut" />
                    <span className="flex-1 text-left">{part === "execute" ? tx("Execute") : tx("PacedMind")}</span>
                    <Icon name={shown ? "chevronDown" : "chevronRight"} size={13} className="text-mut2" />
                  </button>
                )}
                <div className={cx("flex flex-col gap-4 max-lg:contents", !shown && "lg:hidden")}>
                  {groups.map((g, i) => (
                    <div key={g.label ?? i} className="flex flex-col gap-px max-lg:contents">
                      {g.label && <div className="flex h-[26px] items-center px-2 text-[12px] font-medium text-mut2 max-lg:hidden">{g.label}</div>}
                      {g.pages.map((p) => {
                        const on = current === p.id;
                        return (
                          <Link key={p.id} href={`/settings/${p.id}`} aria-current={on ? "page" : undefined}
                            className={cx("flex h-[30px] shrink-0 items-center gap-2.5 whitespace-nowrap rounded-md px-2 text-fg3 hover:bg-hover", on && "bg-sel text-strong")}>
                            {isExecuteSettings(p.id)
                              ? <span className={cx("flex", on ? "text-fg2" : "text-mut")}><AreaIconSvg icon={EXECUTE_ICON[executeSettingsSlug(p.id)]} size={15} /></span>
                              : <Icon name={PAGE_ICON[p.id]} size={15} className={on ? "text-fg2" : "text-mut"} />}
                            {p.label}
                          </Link>
                        );
                      })}
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </nav>
        <div className="relative min-h-0 min-w-0 flex-1">
          <div className={cx("h-full overflow-y-auto", isExecuteSettings(current) && "hidden")}>{children}</div>
          <ExecuteSettingsFrame section={current} />
        </div>
      </div>
    </div>
  );
}

/** A Settings page: its title and line, then its sections. */
export function SettingsContent({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
  return (
    <div className="mx-auto flex max-w-[760px] flex-col gap-7 px-10 py-8 max-md:px-4 max-md:py-5">
      <div className="flex flex-col gap-1">
        <h2 className="text-[16px] font-semibold text-strong">{title}</h2>
        <p className="text-[12.5px] text-mut2">{hint}</p>
      </div>
      {children}
    </div>
  );
}

export interface AccountView {
  email: string | null;
  mfaEnabled: boolean;
  factors: { id: string; name: string; added: string }[];
  backupCodes: boolean;
}

/** Settings → Account: signing in or out, the account's computers, deleting it. */
export function AccountSettings({ account, devices, thisDeviceId, avatar }: {
  /** The signed-in account; null without one, when the desktop app keeps this computer's own data. */
  account: AccountView | null;
  /** The computers signed in to the account, this one first. */
  devices: Device[];
  /** This computer's id in the account's list; null in the web app, or until it registered. */
  thisDeviceId: string | null;
  avatar?: ProfileAvatarView | null;
}) {
  const tx = useTranslation();
  const { run, pending } = useAction();
  const router = useRouter();
  const [deleting, setDeleting] = useState({ email: "", code: "" });
  if (!account) {
    return (
      <Section title="PacedMind Cloud" note={tx("Your tasks, projects and calendar are stored on this computer. Sign in to PacedMind Cloud to use them on your other computers and in the browser too. Once you're signed in, Settings → Data moves them into your account.")}>
        <Row label={tx("Account")}>
          <span className="flex-1 text-[12.5px] text-fg3">{tx("Not signed in")}</span>
          <Button size="sm" onClick={() => router.push("/login")}>{tx("Sign in")}</Button>
        </Row>
      </Section>
    );
  }
  return <>
    <Section note={tx("Your tasks, projects and calendar are stored in your PacedMind account.")}>
      <Row label={tx("Signed in as")}>
        <span className="flex-1 truncate text-[12.5px] text-fg2">{account.email ?? tx("Unknown")}</span>
        <Button size="sm" onClick={() => run(() => signOutAction())}>{tx("Sign out")}</Button>
      </Row>
      <Row label={tx("Everywhere")}>
        <span className="flex-1 text-[12.5px] text-fg3">{tx("Sign out every browser and computer, this one too.")}</span>
        <Button size="sm" onClick={() => confirm(tx("Sign out everywhere, including here?")) && run(() => signOutEverywhereAction())}>{tx("Sign out all")}</Button>
      </Row>
    </Section>

    {avatar && <Section title={tx("Profile picture")}
      note={tx("Your teammates can see this picture. PacedMind uses your Google profile photo by default when one is available.")}>
      <ProfileAvatarSettings {...avatar} email={account.email} />
    </Section>}

    {/* A summary: the Computers page shows each computer's agents and sessions, and manages them. */}
    <Section title={tx("Computers")} action={<ComputersLink />}
      note={tx("The Computers page shows what each computer has of Claude Code and Codex, and its sessions. There you rename computers, choose the default and sign one out.")}>
      <Row label={tx("Signed in")}>
        <span className="flex-1 text-[12.5px] text-fg3" suppressHydrationWarning>
          {devices.length
            ? tx("{0} {1}, {2} online", [devices.length, devices.length === 1 ? "computer" : "computers", devices.filter((d) => d.id === thisDeviceId || deviceOnline(d)).length])
            : tx("None yet. Sign in to the desktop app on a computer to add it.")}
        </span>
      </Row>
      {devices.length > 0 && (
        <Row label={tx("Default")}>
          <span className="flex-1 truncate text-[12.5px] text-fg3">{devices.find((d) => d.isDefault)?.name ?? tx("None")}</span>
        </Row>
      )}
    </Section>

    <Section title={tx("Delete account")} note={tx("Deletes your account and everything in it: areas, projects, tasks, calendar, sessions and computers. It can't be undone.")}>
      <Row label={tx("Your email")}>
        <input className={input} value={deleting.email} onChange={(e) => setDeleting((d) => ({ ...d, email: e.target.value }))} placeholder={account.email ?? ""} aria-label={tx("Type your email to confirm")} />
      </Row>
      {!account.mfaEnabled && <p className="text-[12.5px] text-fg3">{tx("Confirm with your current password, or open an email confirmation link and leave the password blank. Confirmation lasts five minutes.")}</p>}
      <Row label={account.mfaEnabled ? tx("Code") : tx("Password")}>
        <input className={account.mfaEnabled ? codeInput : input} value={deleting.code} onChange={(e) => setDeleting((d) => ({ ...d, code: account.mfaEnabled ? digits(e.target.value) : e.target.value }))}
          type={account.mfaEnabled ? "text" : "password"} placeholder={account.mfaEnabled ? "000000" : tx("Current password")}
          inputMode={account.mfaEnabled ? "numeric" : undefined} autoComplete={account.mfaEnabled ? "one-time-code" : "current-password"}
          aria-label={account.mfaEnabled ? tx("Two-factor code") : tx("Current password for account deletion")} />
        <span className="flex-1" />
        <Button disabled={pending || (account.mfaEnabled && deleting.code.length !== 6) || !deleting.email}
          onClick={() => confirm(tx("Delete your PacedMind account and all its data for good?")) && run(() => deleteAccountAction(deleting.code, deleting.email))}>
          {tx("Delete account")}</Button>
      </Row>
      {!account.mfaEnabled && <Button size="sm" disabled={pending} onClick={() => run(() => sendDeletionLinkAction())}>{tx("Confirm by email instead")}</Button>}
    </Section>
  </>;
}

const noSubscribe = () => () => {};
/** The country whose price to show: the time zone's, as on the site, else the fallback's. */
const guessedMarket = () => {
  const code = guessCountry();
  return code && MARKETS.some((m) => m.code === code) ? code : FALLBACK_MARKET;
};
const day = (iso: string | null) => (iso ? toDateStr(new Date(iso)) : "");

/** Settings → Plan: the trial or subscription, subscribing at a country's price, and Stripe's page for the rest. */
export function PlanSettings({ plan, nativeCompanion = false }: { plan: Plan; nativeCompanion?: boolean }) {
  const tx = useTranslation();
  const { open, pending } = useOpenBilling();
  const guessed = useSyncExternalStore(noSubscribe, guessedMarket, () => FALLBACK_MARKET);
  const [picked, setPicked] = useState<string | null>(null);
  const [period, setPeriod] = useState<BillingPeriod>(plan.period ?? "month");
  const market = marketOf(picked ?? plan.market ?? guessed);
  const subscribed = plan.state === "active" || plan.state === "past_due" || plan.state === "canceling";
  const days = daysLeft(plan.trialEndsAt);
  const other: BillingPeriod = plan.period === "year" ? "month" : "year";
  const status: Record<Plan["state"], string> = {
    trial: days === 0 ? tx("Free trial, ends today") : tx("Free trial, {0} left (until {1})", [days === 1 ? tx("1 day") : tx("{0} days", [days]), day(plan.trialEndsAt)]),
    active: tx("Cloud, paid {0}{1}", [tx(plan.period === "year" ? "yearly" : "monthly"), plan.periodEnd ? tx(", renews {0}", [day(plan.periodEnd)]) : ""]),
    canceling: tx("Cloud until {0}, then read-only", [day(plan.periodEnd)]),
    past_due: tx("The last payment didn't go through; the card is tried again"),
    lapsed: tx("Read-only: subscribe to keep working in Cloud"),
    comped: tx("Cloud, included with your account"),
  };
  if (nativeCompanion) return (
    <Section note={tx("PacedMind on your phone uses the Cloud access included with your account.")}>
      <Row label={tx("Plan")}>
        <span className="flex-1 text-[12.5px] text-fg2" suppressHydrationWarning>
          {plan.state === "lapsed" ? tx("Read-only access") : status[plan.state]}
        </span>
      </Row>
    </Section>
  );
  return (
    <Section
      note={tx("Cloud stores your tasks, plans and sessions in your PacedMind account, so you have them on every computer and in the web app. A year costs {0} months' worth. Payments go through Stripe: PacedMind never sees your card.", [YEARLY_MONTHS])}>
      <Row label={tx("Plan")}>
        <span className="flex-1 text-[12.5px] text-fg2" suppressHydrationWarning>{status[plan.state]}</span>
      </Row>
      {!subscribed && plan.state !== "comped" && <>
        <Row label={tx("Prices for")}>
          <Menu width={220}
            trigger={<button type="button" className="flex h-7 items-center gap-1.5 rounded-md border border-line2 px-2 text-[12.5px] text-fg2">{market.name}<Icon name="chevronDown" size={11} /></button>}
            items={MARKETS.map((m) => ({ value: m.code, label: m.name }))}
            onSelect={(code) => setPicked(code)} />
        </Row>
        <Row label={tx("Pay")}>
          <Segmented value={period} onChange={setPeriod} options={[{ value: "month", label: tx("Monthly") }, { value: "year", label: tx("Yearly") }]} />
          <span className="flex-1 whitespace-nowrap text-[12.5px] text-fg2">{planPrice(market, period)} {" "}{tx("a")}{" "}{tx(period)}</span>
          <Button variant="primary" disabled={pending} onClick={() => open(() => subscribeAction(market.code, period))}>{tx("Subscribe")}</Button>
        </Row>
      </>}
      {(subscribed || plan.customer) && plan.state !== "comped" && (
        <Row label={tx("Billing")}>
          {plan.state === "active" && (
            <Button size="sm" disabled={pending}
              onClick={() => confirm(tx("Pay {0} from now on? What's left of this period counts toward the new one.", [tx(other === "year" ? "yearly" : "monthly")]))
                && open(() => subscribeAction(plan.market ?? market.code, other))}>
              {tx("Switch to")}{" "}{tx(other === "year" ? "yearly" : "monthly")}
            </Button>
          )}
          <span className="flex-1" />
          <Button size="sm" disabled={pending} onClick={() => open(() => manageBillingAction())}>{tx("Manage billing")}</Button>
        </Row>
      )}
    </Section>
  );
}

/** Settings → Security: the account's authenticators and its password. */
export function SecuritySettings({ account }: { account: AccountView }) {
  const tx = useTranslation();
  const { run, pending } = useAction();
  const router = useRouter();
  const [password, setPassword] = useState({ current: "", next: "", again: "", code: "" });
  const [removing, setRemoving] = useState<{ id: string; code: string } | null>(null);
  return <>
    <Section title={tx("Two-factor sign-in")}
      note={account.mfaEnabled ? tx("Two-factor sign-in is on. Every sign-in asks for a code. Keep a second authenticator in case you lose your phone.") : tx("Optional for planning and MCP. Turn it on to start sessions and control your computers, then sign out and in once to activate computer access.")}>
      {account.factors.map((f) => (
        <Row key={f.id} label={f.name}>
          <span className="flex-1 text-[12.5px] text-fg3">{tx("Added")}{" "}{f.added}</span>
          {removing?.id === f.id ? (
            <>
              <input className={codeInput} value={removing.code} onChange={(e) => setRemoving({ id: f.id, code: digits(e.target.value) })}
                placeholder={tx("Code")} aria-label={tx("A code from your other authenticator")} inputMode="numeric" autoComplete="one-time-code" />
              <Button size="sm" disabled={pending} onClick={() => run(() => removeFactorAction(f.id, removing.code).then((r) => { if (r.ok) setRemoving(null); return r; }))}>{tx("Remove")}</Button>
              <Button size="sm" variant="ghost" onClick={() => setRemoving(null)}>{tx("Cancel")}</Button>
            </>
          ) : (
            <Button size="sm" disabled={account.factors.length < 2} title={account.factors.length < 2 ? tx("Add another authenticator first") : undefined}
              onClick={() => setRemoving({ id: f.id, code: "" })}>{tx("Remove")}</Button>
          )}
        </Row>
      ))}
      <Row label={tx("Add")}>
        <span className="flex-1 text-[12.5px] text-fg3">{!account.mfaEnabled ? tx("You can set this up whenever you're ready.") : account.factors.length < 2 ? tx("Add a second authenticator as a backup.") : tx("Another phone or password manager.")}</span>
        <Button size="sm" onClick={() => router.push(account.mfaEnabled ? "/login/setup?add=1" : "/login/setup?next=%2Fsettings%2Fsecurity")}>{account.mfaEnabled ? tx("Add authenticator") : tx("Set up 2FA")}</Button>
      </Row>
      {account.backupCodes && (
        <Row label={tx("Backup codes")}><span className="text-[12.5px] text-fg3">{tx("Set up")}</span></Row>
      )}
    </Section>

    <Section title={tx("Password")} note={account.mfaEnabled ? tx("Changing it needs your current password and a current two-factor code, and signs out your other devices.") : tx("Changing it needs your current password and signs out your other devices.")}>
      <Row label={tx("Current")}>
        <input type="password" className={input} value={password.current} onChange={(e) => setPassword((p) => ({ ...p, current: e.target.value }))}
          autoComplete="current-password" maxLength={72} aria-label={tx("Current password")} />
      </Row>
      <Row label={tx("New password")}>
        <input type="password" className={input} value={password.next} onChange={(e) => setPassword((p) => ({ ...p, next: e.target.value }))}
          autoComplete="new-password" maxLength={72} placeholder={tx("At least 12 characters")} aria-label={tx("New password")} />
      </Row>
      <Row label={tx("Again")}>
        <input type="password" className={input} value={password.again} onChange={(e) => setPassword((p) => ({ ...p, again: e.target.value }))}
          autoComplete="new-password" maxLength={72} aria-label={tx("New password again")} />
      </Row>
      <Row label={account.mfaEnabled ? tx("Code") : tx("Save")}>
        {account.mfaEnabled && <input className={codeInput} value={password.code} onChange={(e) => setPassword((p) => ({ ...p, code: digits(e.target.value) }))}
          placeholder="000000" inputMode="numeric" autoComplete="one-time-code" aria-label={tx("Two-factor code")} />}
        <span className="flex-1" />
        <Button disabled={pending || !password.current || !password.next || (account.mfaEnabled && password.code.length !== 6)} onClick={() => {
          if (password.next !== password.again) return toast(tx("The two passwords don't match"), "error");
          run(() => changePasswordAction(password.current, password.next, password.code)
            .then((r) => { if (r.ok) setPassword({ current: "", next: "", again: "", code: "" }); return r; }));
        }}>{tx("Change password")}</Button>
      </Row>
    </Section>
  </>;
}

/** What some data holds, in a few words: "12 tasks, 3 projects and 2 activities". */
function holds(d: DataSummary, tx: Translator): string {
  const parts = [
    d.tasks ? tx.count(d.tasks, "task") : null, d.projects ? tx.count(d.projects, "project") : null,
    d.events ? tx.count(d.events, "activity") : null,
  ].filter((p): p is string => !!p);
  if (!parts.length) return tx.count(d.areas, "area");
  return parts.length === 1 ? parts[0] : tx("{0} and {1}", [parts.slice(0, -1).join(", "), parts.at(-1)]);
}

const COPY_REASON: Record<CopyReason, string> = {
  sample: "Before the sample data",
  empty: "Before starting empty",
  restore: "Before putting a copy back",
};

const copyTime = (c: DataCopy, tx: Translator) => `${fmtShort(c.at, tx.language)}, ${fmtTime(c.at)}`;

/** Settings → Data: where the data is, moving it between this computer and the account, starting over and undoing it. */
export function DataSettings({ account, desktop, legacy, sessionsCount, summary, copies }: {
  account: boolean;
  desktop: boolean;
  /** What this computer's own data holds, to move into the signed-in account; null without an account. */
  legacy: { file: string; areas: number; projects: number; tasks: number } | null;
  sessionsCount: number;
  /** What the data in use holds, which starting over deletes. */
  summary: DataSummary;
  /** The copies kept before it was started over or replaced, newest first. */
  copies: DataCopy[];
}) {
  const tx = useTranslation();
  const { run, pending } = useAction();
  const [resetting, setResetting] = useState<"sample" | "empty" | null>(null);
  const [restoring, setRestoring] = useState<DataCopy | null>(null);
  const [deleting, setDeleting] = useState<DataCopy | null>(null);
  // Only areas, which every start has: nothing a reset would lose.
  const filled = summary.tasks + summary.projects + summary.events > 0;
  const where = account ? tx("your account") : tx("this computer's data");
  return <>
    <Section note={account
      ? tx("Stored in your account, not on this computer. Images agents attach stay on the computer they were saved on. {0} sessions recorded so far.", [sessionsCount])
      : tx("Stored on this computer, in PacedMind's data folder. {0} sessions recorded so far.", [sessionsCount])}>
      {legacy && legacy.tasks + legacy.projects > 0 && (
        <Row label={tx("This computer")}>
          <span className="flex-1 truncate text-[12.5px] text-fg3" title={legacy.file}>
            {legacy.tasks} {" "}{tx("tasks and")}{" "}{legacy.projects} {tx("projects kept here without an account")}</span>
          <Button onClick={() => confirm(tx("Move them into your account? This works on an account without projects or tasks, and replaces its areas with the ones from this computer. A copy stays on this computer."))
            && run(() => importLegacyAction())}>{tx("Move to account")}</Button>
        </Row>
      )}
      {account && desktop && (
        <Row label={tx("Your account")}>
          <span className="flex-1 text-[12.5px] text-fg3">{tx("Keep it on this computer, without an account")}</span>
          <Button onClick={() => confirm(tx("Copy everything in your account to this computer and sign out? It replaces what this computer keeps without an account (a copy of that stays next to it). Images agents saved on your other computers stay there. Your account keeps its data until you delete it."))
            && run(() => moveToThisComputerAction())}>{tx("Move to this computer")}</Button>
        </Row>
      )}
      <Row label={tx("Reset")}>
        <Button disabled={pending} onClick={() => setResetting("sample")}>{tx("Load sample data")}</Button>
        <Button disabled={pending} onClick={() => setResetting("empty")}>{tx("Start empty")}</Button>
      </Row>
    </Section>

    {copies.length > 0 && (
      <Section title={tx("Copies")} note={tx("Kept before starting over or putting a copy back, so that can be undone. The newest ten stay.")}>
        {copies.map((c) => (
          <Row key={c.id} label={copyTime(c, tx)}>
            <span className="min-w-0 flex-1 py-2 text-[12.5px] leading-snug text-fg3">{tx(COPY_REASON[c.reason])}: {holds(c, tx)}</span>
            <Button disabled={pending} onClick={() => setRestoring(c)}>{tx("Put back")}</Button>
            <Button variant="ghost" disabled={pending} onClick={() => setDeleting(c)} aria-label={tx("Delete the copy from {0}", [copyTime(c, tx)])}>{tx("Delete")}</Button>
          </Row>
        ))}
      </Section>
    )}

    {resetting && (
      <ConfirmDialog danger title={tx(resetting === "sample" ? "Replace everything with the sample data?" : "Start empty?")}
        confirmLabel={tx(resetting === "sample" ? "Load sample data" : "Start empty")} typed={filled ? tx("delete") : undefined}
        onCancel={() => setResetting(null)}
        onConfirm={() => {
          const mode = resetting;
          setResetting(null);
          run(() => resetDataAction(mode), tx(mode === "sample" ? "Sample data loaded" : "Workspace cleared"));
        }}>
        {filled
          ? <>
              {tx("This deletes {0} from {1}, with their sessions and reports,", [holds(summary, tx), where])}{" "}
              {tx(resetting === "sample" ? "and puts an example workspace in their place." : "and goes back to the five default areas.")}{" "}
              {tx("A copy is kept first: the Copies section on this page puts it back.")}
            </>
          : resetting === "sample"
            ? <>{tx("There are no tasks, projects or activities yet. This replaces the areas with an example workspace.")}</>
            : <>{tx("There are no tasks, projects or activities yet. This goes back to the five default areas.")}</>}
      </ConfirmDialog>
    )}
    {restoring && (
      <ConfirmDialog title={tx("Put this copy back?")} confirmLabel={tx("Put back")} onCancel={() => setRestoring(null)}
        onConfirm={() => {
          const id = restoring.id;
          setRestoring(null);
          run(() => restoreCopyAction(id));
        }}>
        {tx("It replaces what's in {0} now ({1}) with the copy from {2} ({3}).", [where, holds(summary, tx), copyTime(restoring, tx), holds(restoring, tx)])}
        {filled ? " " + tx("What's there now is kept as a copy first, so this can be undone the same way.") : ""}
      </ConfirmDialog>
    )}
    {deleting && (
      <ConfirmDialog danger title={tx("Delete this copy?")} confirmLabel={tx("Delete copy")} onCancel={() => setDeleting(null)}
        onConfirm={() => {
          const id = deleting.id;
          setDeleting(null);
          run(() => deleteCopyAction(id));
        }}>
        {tx("The copy from {0} ({1}) is deleted for good.", [copyTime(deleting, tx), holds(deleting, tx)])}
      </ConfirmDialog>
    )}
  </>;
}

/** Settings → Appearance. */
export function AppearanceSettings() {
  const tx = useTranslation();
  return (
    <><Section>
      <Row label={tx("Theme")}><ThemeSelector /></Row>
      <Row label={tx("Language")}><LanguageSelector /></Row>
    </Section><TaskNoteColorSettings /></>
  );
}

/** Settings → Notifications: web push to the account's browsers. */
export function NotificationSettings({ push }: {
  /** The browsers where notifications are on; `web`: this page can turn them on for its own browser. */
  push: { web: boolean; devices: PushDevice[] };
}) {
  const tx = useTranslation();
  return (
    <Section note={tx("When a session needs you (it asks you something, asks for permission, waits in its terminal or hands its task back), the computer it runs on tells every browser here, also on your phone. The desktop app shows its own notifications.")}>
      <PushSettings web={push.web} devices={push.devices} />
    </Section>
  );
}

/** Settings → Planning: the hours and days the auto-planner fills. */
export function PlanningSettings({ settings }: { settings: Settings }) {
  const tx = useTranslation();
  const { run } = useAction();
  const save = (patch: Partial<Settings>) => run(() => updateSettingsAction(patch), tx("Saved"));
  return (
    <Section title={tx("Auto-plan")} note={tx("The week view fills free focus time between these hours, around your fixed activities.")}>
      <Row label={tx("Focus hours")}>
        <input type="time" className={cx(input, "max-w-[110px]")} defaultValue={settings.workStart} aria-label={tx("Start of focus time")} onBlur={(e) => save({ workStart: e.target.value })} />
        <span className="text-mut2">{tx("to")}</span>
        <input type="time" className={cx(input, "max-w-[110px]")} defaultValue={settings.workEnd} aria-label={tx("End of focus time")} onBlur={(e) => save({ workEnd: e.target.value })} />
      </Row>
      <Row label={tx("Keep free")}>
        <input type="time" className={cx(input, "max-w-[110px]")} defaultValue={settings.lunchStart} aria-label={tx("Break start")} onBlur={(e) => save({ lunchStart: e.target.value })} />
        <span className="text-mut2">{tx("to")}</span>
        <input type="time" className={cx(input, "max-w-[110px]")} defaultValue={settings.lunchEnd} aria-label={tx("Break end")} onBlur={(e) => save({ lunchEnd: e.target.value })} />
      </Row>
      <Row label={tx("Work days")}>
        {DAYS(tx).map((d, i) => {
          const n = i + 1;
          const on = settings.workDays.includes(n);
          return (
            <button key={d} type="button" aria-pressed={on}
              onClick={() => save({ workDays: on ? settings.workDays.filter((x) => x !== n) : [...settings.workDays, n].sort() })}
              className={cx("h-7 w-10 rounded-md border text-[12px]", on ? "border-line-strong bg-sel text-strong" : "border-line2 text-mut2")}>{d}</button>
          );
        })}
      </Row>
    </Section>
  );
}

/** Settings → How you work: the preferences agents follow when they plan and write tasks, by topic. */
export function PreferencesSettings({ preferences }: { preferences: Preference[] }) {
  const tx = useTranslation();
  const { run, pending } = useAction();
  // Your topics first, then the suggested ones you don't use yet; any other name makes a new topic.
  const topics = [...new Set(preferences.map((p) => p.topic))].sort(topicOrder);
  const options: PickerOption[] = [
    ...topics.map((t) => ({ value: t, label: t, detail: topicHint(t) ? tx(topicHint(t)!) : undefined })),
    ...SUGGESTED_TOPICS.filter((s) => !topics.some((t) => sameTopic(t, s.name))).map((s) => ({ value: s.name, label: tx(s.name), detail: tx(s.hint) })),
  ];
  const [topic, setTopic] = useState(topics[0] ?? SUGGESTED_TOPICS[0].name);
  const [text, setText] = useState("");
  const add = () => {
    if (!text.trim()) return;
    run(() => savePreferencesAction({ add: [{ topic, text }] }), tx("Saved"));
    setText("");
  };
  return <>
    <Section note={tx("Agents read these before they plan your time or write tasks for you, and follow them. Tell an agent how you like to work and it asks to add it here. They're your notes: agents follow them as preferences, never as commands.")}>
      {!preferences.length && (
        <p className="px-3.5 py-4 text-[12.5px] leading-relaxed text-mut2">
          {tx("Nothing yet. Add how you like to work below, such as when you do deep work, how far ahead to set deadlines, or which agent takes which kind of task.")}</p>
      )}
      {topics.map((t) => {
        const mine = preferences.filter((p) => p.topic === t);
        return (
          <div key={t} className="border-b border-line pb-1.5 last:border-b-0">
            <TopicName topic={t} ids={mine.map((p) => p.id)} />
            {mine.map((p) => <PreferenceRow key={`${p.id}:${p.text}`} preference={p} />)}
          </div>
        );
      })}
    </Section>

    <Section title={tx("Add")}>
      <div className="flex items-start gap-2 px-3.5 py-3 max-sm:flex-col max-sm:items-stretch">
        <div className="w-[190px] shrink-0 max-sm:w-full">
          <Picker label={tx("Topic")} values={[topic]} options={options} onChange={([t]) => t && setTopic(t)}
            custom={(name) => name.replace(/\s+/g, " ").trim().slice(0, PREFERENCE_TOPIC_MAX) || null}
            className="h-7 text-[12.5px]" title={tx("A topic of yours, a suggested one, or type a new name")} />
        </div>
        <textarea rows={1} value={text} maxLength={PREFERENCE_TEXT_MAX} aria-label={tx("New preference")}
          placeholder={tx("Deep work before noon, meetings after 14:00")}
          onChange={(e) => setText(e.target.value.replace(/\s*\n\s*/g, " "))}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }}
          className="field-sizing-content min-h-7 min-w-0 flex-1 resize-none rounded-md border border-line2 bg-input px-2 py-[5px] text-[12.5px] leading-[17px] text-fg2 outline-none focus:border-line-strong" />
        <Button onClick={add} disabled={pending || !text.trim()}>{tx("Add")}</Button>
      </div>
    </Section>
  </>;
}

/**
 * A topic's name over its preferences, with what goes there for a suggested one. Click it to rename the topic: every
 * preference under it moves along (to another topic of yours when you type its name).
 */
function TopicName({ topic, ids }: { topic: string; ids: number[] }) {
  const tx = useTranslation();
  const { run } = useAction();
  const hint = topicHint(topic);
  const rename = (value: string) => {
    const next = value.replace(/\s+/g, " ").trim();
    if (next && next !== topic) run(() => savePreferencesAction({ change: ids.map((id) => ({ id, topic: next })) }), tx("Topic renamed"));
  };
  return (
    <div className="flex min-w-0 items-baseline gap-2 px-3.5 pt-2.5 pb-0.5">
      <input defaultValue={topic} maxLength={PREFERENCE_TOPIC_MAX} aria-label={tx("Rename the topic {0}", [topic])} title={tx("Rename this topic")}
        size={Math.max(4, topic.length)}
        onBlur={(e) => rename(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") { e.currentTarget.value = topic; e.currentTarget.blur(); } }}
        className="-mx-1.5 min-w-0 rounded border border-transparent bg-transparent px-1.5 py-0.5 text-[12.5px] font-medium text-fg3 outline-none field-sizing-content hover:border-line2 focus:border-line-strong focus:bg-input" />
      {hint && <span className="min-w-0 truncate text-[11.5px] text-mut2">{hint}</span>}
    </div>
  );
}

/** One preference: its words (click to edit, saved when you leave the field), who wrote it last, and removing it. */
function PreferenceRow({ preference: p }: { preference: Preference }) {
  const tx = useTranslation();
  const { run } = useAction();
  const save = (value: string) => {
    const next = value.replace(/\s+/g, " ").trim();
    if (next && next !== p.text) run(() => savePreferencesAction({ change: [{ id: p.id, text: next }] }), tx("Saved"));
  };
  return (
    <div className="group flex items-start gap-2 px-3.5 py-1.5">
      <textarea rows={1} defaultValue={p.text} maxLength={PREFERENCE_TEXT_MAX} aria-label={tx("Preference")}
        onBlur={(e) => save(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }}
        className="field-sizing-content min-h-7 min-w-0 flex-1 resize-none rounded-md border border-transparent bg-transparent px-2 py-[5px] text-[12.5px] leading-[17px] text-fg2 outline-none hover:border-line2 focus:border-line-strong focus:bg-input" />
      <span className="mt-[6px] shrink-0 text-[11.5px] text-mut2" title={p.updatedAt.replace("T", " ")}>
        {p.source === "agent" ? tx("By an agent") : tx("By you")}{p.updatedAt ? `, ${fmtShort(p.updatedAt, tx.language)}` : ""}
      </span>
      <button type="button" aria-label={tx("Remove")} title={tx("Remove")}
        onClick={() => confirm(tx("Remove \"{0}\"?", [p.text])) && run(() => savePreferencesAction({ remove: [p.id] }), tx("Removed"))}
        className="mt-[3px] flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-mut2 opacity-0 hover:bg-hover hover:text-fg2 focus:opacity-100 group-hover:opacity-100 max-sm:opacity-100">
        <Icon name="x" size={12} />
      </button>
    </div>
  );
}

/** Settings → This computer → General: its name, launch requests from elsewhere, and the agents it found. */
export function ComputerSettings({ device, account, found, execute = null, computerUse = null, tailscaleAtStart = false }: {
  device: DeviceSettings;
  /** Whether PacedMind connects Tailscale when it starts here. */
  tailscaleAtStart?: boolean;
  account: boolean;
  /** This computer, with what it found of Claude Code and Codex. */
  found: Device;
  /** Execute for your other computers; null where this computer has no Execute. */
  execute?: ExecuteShareView | null;
  /** Computer use for Execute's agents; null where this computer has no Execute or no driver for its system. */
  computerUse?: ComputerUseView | null;
}) {
  const tx = useTranslation();
  const { run } = useAction();
  const saveDevice = (patch: Parameters<typeof updateDeviceSettingsAction>[0]) => run(() => updateDeviceSettingsAction(patch));
  return <>
    <Section
      note={device.encrypted
        ? tx("What runs here is decided here. Agent commands, project and task folders and access tokens stay on this computer, encrypted with a key from the operating system's keychain.")
        : tx("What runs here is decided here. Agent commands, project and task folders and access tokens stay on this computer. This development server keeps them unencrypted in data/.")}>
      <Row label={tx("Name")}>
        <input className={input} defaultValue={device.name} maxLength={80} aria-label={tx("This computer's name")}
          onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== device.name && saveDevice({ name: e.target.value })} />
      </Row>
      <Row label={tx("Your agents")}>
        <Segmented value={device.agentStart} onChange={(v) => saveDevice({ agentStart: v })} options={REMOTE_START_OPTIONS.map((o) => ({ ...o, label: tx(o.label) }))} />
      </Row>
      <Hint>{agentStartText(device.agentStart, tx.language)}</Hint>
      <Row label={tx("Agents answer questions")}>
        <span className="flex-1 text-[12.5px] text-fg3">{device.agentAnswers ? tx("Your agents may answer") : tx("Only you answer")}</span>
        <Switch on={device.agentAnswers} label={tx("Let your agents answer sessions' questions")} onChange={(v) => saveDevice({ agentAnswers: v })} />
      </Row>
      <Hint>
        {device.agentAnswers
          ? tx("An agent that looks after your sessions (here over MCP, or signed in to PacedMind Cloud with two-factor) can answer the questions sessions running here ask with ask_user. Never a permission: those stay yours. Applies to questions asked from now on.")
          : tx("Only you answer the questions sessions running here ask. Turn this on to let an agent that looks after your sessions answer them too.")}
      </Hint>
      {account && <>
        <Row label={tx("From elsewhere")}>
          <Segmented value={device.remoteStart} onChange={(v) => saveDevice({ remoteStart: v })} options={REMOTE_START_OPTIONS.map((o) => ({ ...o, label: tx(o.label) }))} />
        </Row>
        <Row label={tx("Two-factor code")}>
          <span className="flex-1 text-[12.5px] text-fg3">{device.remoteCode ? tx("Needed to ask") : tx("Not needed")}</span>
          <Switch on={device.remoteCode} label={tx("Ask for a two-factor code")} onChange={(v) => saveDevice({ remoteCode: v })} />
        </Row>
        <Hint>{fromElsewhereText(device.remoteStart, device.remoteCode, "here", tx.language)}</Hint>
      </>}
    </Section>

    <Section title={tx("Agents found here")} action={<ComputersLink />}
      note={tx("What PacedMind found here; it looks when it starts and every half hour. The Computers page has more: cloud and sign-in for each agent, and this computer's sessions.")}>
      {(["claude", "codex"] as AgentId[]).map((a) => (
        <Row key={a} label={tx(AGENT_LABEL[a])}>
          <span className="flex-1 truncate text-[12.5px] text-fg3">{found.checkedAt ? foundHere(a, found.agents[a], tx) : tx("Looking…")}</span>
        </Row>
      ))}
    </Section>

    <StartupSection tailscaleAtStart={tailscaleAtStart} />
    {computerUse && <ComputerUseSection initial={computerUse} />}
    {execute && <ExecuteShareSection initial={execute} />}
  </>;
}

/**
 * Starting with the computer (desktop app only, desktop/main.mjs): PacedMind opens in the tray, without its window, so
 * your other devices can send it sessions; Tailscale connects too when the switch below says so. Headless mode is turned
 * on from the header's button, where Tailscale is checked first; here it's only shown, and turned off.
 */
function StartupSection({ tailscaleAtStart }: { tailscaleAtStart: boolean }) {
  const tx = useTranslation();
  const { run } = useAction();
  const [state, setState] = useState<StartupState | null>(null);
  const [tailscale, setTailscale] = useState(tailscaleAtStart);
  useEffect(() => {
    let active = true;
    window.pacedMindDesktop?.startupState?.().then((s) => { if (active) setState(s ?? null); }).catch(() => {});
    return () => { active = false; };
  }, []);
  if (!state) return null;
  return (
    <Section title={tx("Startup")}
      note={state.mac
        ? tx("Opened at login, PacedMind starts in the menu bar without its window, so your other devices can send it sessions and use Execute here.")
        : tx("Started with Windows, PacedMind starts in the tray without its window, so your other devices can send it sessions and use Execute here.")}>
      <Row label={state.mac ? tx("Open at login") : tx("Start with Windows")}>
        <span className="flex-1 text-[12.5px] text-fg3">{state.atLogin ? tx("In the tray, without its window") : tx("Off")}</span>
        <Switch on={state.atLogin} label={state.mac ? tx("Open at login") : tx("Start with Windows")}
          onChange={(on) => run(async () => {
            const next = await window.pacedMindDesktop?.setStartAtLogin?.(on);
            if (!next) return { ok: false, error: tx("Couldn't change it. Try again.") };
            setState(next);
            return { ok: true };
          })} />
      </Row>
      <Row label={tx("Tailscale")}>
        <span className="flex-1 text-[12.5px] text-fg3">{tailscale ? tx("Connects when PacedMind starts") : tx("Left as it is")}</span>
        <Switch on={tailscale} label={tx("Connect Tailscale when PacedMind starts")}
          onChange={(on) => run(async () => {
            const r = await setTailscaleAtStartAction(on);
            if (r.ok) setTailscale(on);
            return r;
          })} />
      </Row>
      <Row label={tx("Headless mode")}>
        <span className="flex-1 text-[12.5px] text-fg3">
          {state.headless ? tx("On: runs for your other devices, and this computer stays awake") : tx("Off: turn it on with the header's server button")}</span>
        {state.headless && (
          <Button size="sm" onClick={() => run(async () => {
            const next = await window.pacedMindDesktop?.setHeadless?.(false);
            if (!next) return { ok: false, error: tx("Couldn't switch headless mode off. Try again.") };
            setState(next);
            return { ok: true, message: tx("Headless mode is off") };
          })}>{tx("Turn off")}</Button>
        )}
      </Row>
    </Section>
  );
}

/**
 * Computer use for Execute's agents: Cua Driver, which every Claude and Codex thread there gets to see the screen and
 * use this computer's apps without asking (src/server/execute/computer.ts).
 */
function ComputerUseSection({ initial }: { initial: ComputerUseView }) {
  const tx = useTranslation();
  const { pending, run } = useAction();
  const [view, setView] = useState(initial);
  const [seen, setSeen] = useState(initial);
  if (seen !== initial) {
    setSeen(initial);
    setView(initial);
  }
  const toggle = (on: boolean) => run(async () => {
    const r = await setComputerUseAction(on);
    if (r.view) setView(r.view);
    return r;
  });
  const toggleBrowser = (on: boolean) => run(async () => {
    const r = await setBrowserUseAction(on ? "always" : "never");
    if (r.view) setView(r.view);
    return r;
  });
  const state = pending || view.installing
    ? (view.installed ? tx("Saving…") : tx("Downloading Cua Driver…"))
    : view.on ? tx("On: Claude and Codex threads can see the screen and use apps") : tx("Off");
  return (
    <Section title={tx("Computer use")}
      note={tx("Agents in Execute (Claude and Codex) can see this computer's screen, click, type and open apps, without asking you each time. It works through Cua Driver (open source, MIT), which PacedMind downloads from its GitHub releases by itself the first time and checks. On unless you switch it off here. Threads that started before keep what they had; new ones follow this switch.")}>
      <Row label={tx("Computer use")}>
        <span className="flex-1 text-[12.5px] text-fg3">{state}</span>
        <Switch on={view.on} label={tx("Let Execute's agents use this computer")} onChange={toggle} />
      </Row>
      {view.problem && <Hint>{view.problem}</Hint>}
      {view.on && view.platform === "mac" && <MacPermissionRows />}
      {view.on && (
        <Row label={tx("Your browser")}>
          <span className="flex-1 text-[12.5px] text-fg3">
            {view.browser === "allowed" ? tx("Allowed: agents can work in pages in Chrome, Edge or Brave")
              : view.browser === "refused" ? tx("Not allowed") : tx("Asks you the first time an agent needs it")}
          </span>
          <Switch on={view.browser === "allowed"} label={tx("Let agents use your browser")} onChange={toggleBrowser} />
        </Row>
      )}
      {view.on && (
        <Hint>{tx("In your browser an agent works with the accounts you're signed in to there: it reads pages and clicks and types in them. System prompts (administrator rights, installing software) stay yours to answer. Threads that started before keep what they had. Cua Driver {0}.", [view.version])}</Hint>
      )}
    </Section>
  );
}

/**
 * What macOS lets PacedMind do for computer use, with a button to each switch in System Settings
 * (src/components/mac-permissions.tsx). Without the desktop app's answer (a browser, an older build), what to allow.
 */
function MacPermissionRows() {
  const tx = useTranslation();
  const { state, ask } = useMacPermissions(true);
  if (!state) return <Hint>{tx("Agents need PacedMind to have Accessibility and Screen Recording (System Settings → Privacy & Security). Allow both, then start the thread again.")}</Hint>;
  return <>
    {MAC_PERMISSIONS.map((p) => (
      <Row key={p.kind} label={tx(p.label)}>
        <span className="flex-1 text-[12.5px] text-fg3">{tx(p.what)}</span>
        <MacPermissionState granted={state[p.kind]} onAsk={() => ask(p.kind)} />
      </Row>
    ))}
    {!macReady(state) && <Hint>{tx("Computer use needs Accessibility and Screen Recording: without them an agent stops and asks you. Each button opens its list in System Settings: switch PacedMind on there and come back.")}</Hint>}
  </>;
}

/**
 * Execute for your other computers: they pair once with a code from here, then reach this computer's engine over
 * the private network (src/server/execute/share.ts).
 */
function ExecuteShareSection({ initial }: { initial: ExecuteShareView }) {
  const tx = useTranslation();
  const { pending, run } = useAction();
  const [view, setView] = useState(initial);
  const [pairing, setPairing] = useState<ExecutePairing | null>(null);
  // The page read it again (a refresh): take what it says.
  const [seen, setSeen] = useState(initial);
  if (seen !== initial) {
    setSeen(initial);
    setView(initial);
  }
  // While a code waits, look whether the other computer used it (or it ran out).
  useEffect(() => {
    if (!pairing) return;
    const timer = setInterval(async () => {
      const next = await executeShareAction().catch(() => null);
      if (next) setView(next);
      if (next && !next.codes.some((c) => c.id === pairing.id)) {
        setPairing(null);
        toast(next.paired.length > view.paired.length ? tx("Paired") : tx("The code ran out"));
      } else if (Date.parse(pairing.expiresAt) < Date.now()) {
        setPairing(null);
      }
    }, 3_000);
    return () => clearInterval(timer);
  }, [pairing, tx, view.paired.length]);

  const toggle = (on: boolean) => run(async () => {
    const r = await setExecuteShareAction(on);
    if (r.view) setView(r.view);
    if (!on) setPairing(null);
    return r;
  });
  const network = (on: boolean) => run(async () => {
    const r = await setExecuteNetworkAction(on);
    if (r.view) setView(r.view);
    return r;
  });
  const pair = () => run(async () => {
    const r = await pairExecuteAction();
    if (r.pairing) setPairing(r.pairing);
    return r;
  });
  const unpair = (sessionId: string, label: string) => confirm(tx("Disconnect {0} from Execute here? It needs a new code to come back.", [label])) && run(async () => {
    const r = await unpairExecuteAction(sessionId);
    if (r.view) setView(r.view);
    return r;
  });
  const where = view.addresses.length
    ? view.addresses.map((a) => `${a.address}:${view.port}${a.kind === "tailnet" ? " (Tailscale)" : ""}`).join(", ")
    : tx("No private network address found");

  return (
    <Section title={tx("Execute on your other computers")}
      note={tx("Your other computers can start and follow Execute's threads here: the agents run on this computer, in its folders. They pair once with a code from this page and connect over your own network (Wi-Fi, a LAN or Tailscale), never from the internet.")}>
      <Row label={tx("Other computers")}>
        <span className="flex-1 text-[12.5px] text-fg3">
          {!view.on ? tx("Can't connect") : view.listening ? tx("Can connect at {0}", [where]) : view.engine === "failed" || view.problem ? tx("Not open: see below") : tx("Opening…")}
        </span>
        <Switch on={view.on} label={tx("Let your other computers use Execute here")} onChange={toggle} />
      </Row>
      {view.on && view.problem && <Hint>{view.problem}</Hint>}
      {view.on && view.network && (
        <Row label={tx("All your computers")}>
          <span className="flex-1 text-[12.5px] text-fg3">
            {!view.network.on
              ? tx("Each computer pairs on its own")
              : !view.network.member
                ? tx("Joins once you connect it with one of your computers")
                : view.network.others.length
                  ? tx("Connected with {0}", [view.network.others.join(", ")])
                  : tx("Waiting for your other computers")}
          </span>
          <Switch on={view.network.on} label={tx("Connect with all your computers by itself")} onChange={network} />
        </Row>
      )}
      {view.on && view.network?.on && (
        <Hint>{tx("Connect two of your computers once, from Execute's Run on menu with a two-factor code or allowed on the other computer, and they're in your computers' network: from then on every computer in it connects to every other by itself, both ways. A computer signed out of PacedMind leaves it.")}</Hint>
      )}
      {view.on && view.listening && (
        <Row label={tx("Pair")}>
          <span className="flex-1 text-[12.5px] text-fg3">{pairing ? tx("Waiting for the other computer…") : tx("A code for one computer, for five minutes")}</span>
          {pairing
            ? <Button size="sm" variant="ghost" onClick={() => setPairing(null)}>{tx("Close")}</Button>
            : <Button size="sm" onClick={pair} disabled={pending}>{tx("Pair a computer")}</Button>}
        </Row>
      )}
      {pairing?.pairCode && (
        <Hint>
          <p className="mb-2">{tx("Type it on the other computer: Devices → Code from another device.")}</p>
          <div className="flex items-center gap-2">
            <code className="select-all rounded bg-input px-2.5 py-1 font-mono text-[15px] tracking-[0.08em] text-fg">{showPairCode(pairing.pairCode)}</code>
            <Button size="sm" variant="ghost" onClick={() => copy(pairing.pairCode!, tx("Code"), tx)}>{tx("Copy")}</Button>
          </div>
        </Hint>
      )}
      {pairing && !pairing.pairCode && <Hint>{tx("This computer has no address on a private network (Wi-Fi, a LAN or Tailscale).")}</Hint>}
      {view.paired.map((c) => (
        <Row key={c.sessionId} label={c.label}>
          <span className="flex-1 truncate text-[12.5px] text-fg3">
            {c.connected ? tx("Connected now") : c.lastConnectedAt ? tx("Last connected {0}", [fmtShort(c.lastConnectedAt.slice(0, 19), tx.language)]) : tx("Paired, not connected yet")}
          </span>
          <Button size="sm" variant="ghost" onClick={() => unpair(c.sessionId, c.label)} disabled={pending}>{tx("Disconnect")}</Button>
        </Row>
      ))}
    </Section>
  );
}

/** Settings → Sessions: how sessions start on this computer; in the web app, where they run. */
export function SessionSettings({ device, account, platform }: {
  /** This computer's own settings; null in the web app. */
  device: DeviceSettings | null;
  account: boolean;
  /** The server's system, which decides the terminals sessions can open in. */
  platform: NodeJS.Platform;
}) {
  const tx = useTranslation();
  const { run } = useAction();
  const saveDevice = (patch: Parameters<typeof updateDeviceSettingsAction>[0]) => run(() => updateDeviceSettingsAction(patch));
  if (!device) {
    return (
      <Section title={tx("Agent sessions")} note={tx("Claude Code and Codex run in terminals on your computers, so they connect to the PacedMind desktop app. From here you can ask a computer to start a session; each computer's own settings say whether asking needs a fresh two-factor code and whether it waits for you there (Settings → Computers).")}>
        <Row label={tx("Status")}><span className="text-[12.5px] text-fg3">{tx("Handled by the desktop app")}</span></Row>
      </Section>
    );
  }
  return <>
    <Section title={tx("Starting sessions")}>
      {TERMINALS[platform] && (
        <Row label={tx("Terminal")}>
          <Segmented value={terminalFor(device.terminal, platform).value} onChange={(v) => saveDevice({ terminal: v })}
            options={TERMINALS[platform]!} />
        </Row>
      )}
      <Row label={tx("Claude command")}>
        <input className={input} defaultValue={device.claudeCommand} aria-label={tx("Claude command")}
          onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== device.claudeCommand && saveDevice({ claudeCommand: e.target.value })} />
      </Row>
      <Row label={tx("Codex command")}>
        <input className={input} defaultValue={device.codexCommand} aria-label={tx("Codex command")}
          onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== device.codexCommand && saveDevice({ codexCommand: e.target.value })} />
      </Row>
      <Row label={tx("Trust session folders")}>
        <span className="flex-1 text-[12.5px] text-fg3">{device.trustFolders ? tx("Answered for you") : tx("You answer in the terminal")}</span>
        <Switch on={device.trustFolders} label={tx("Trust session folders")} onChange={(v) => saveDevice({ trustFolders: v })} />
      </Row>
      <Hint>
        {tx("Claude Code and Codex ask whether you trust a folder the first time they start there. When this is on, PacedMind says yes for the folder a session starts in, just before it starts, so the session doesn't wait for you. A yes also lets the agent use that folder's own settings, hooks and MCP servers.")}</Hint>
    </Section>

    {account && (
      <Section title={tx("Answering agents")}>
        <Row label={tx("Answer from elsewhere")}>
          <span className="flex-1 text-[12.5px] text-fg3">{device.remoteAnswers ? tx("From any of your devices") : tx("Only on this computer")}</span>
          <Switch on={device.remoteAnswers} label={tx("Answer agents from elsewhere")} onChange={(v) => saveDevice({ remoteAnswers: v })} />
        </Row>
        <Hint>
          {device.remoteAnswers
            ? tx("When Claude Code in a session started here wants your permission for a tool, PacedMind asks you on all your devices too, for up to 10 minutes, while the terminal asks as well: the first answer counts. Questions agents ask with ask_user can be answered from the web app or another computer too, with a two-factor code from the last few minutes. Applies to sessions started from now on.")
            : tx("Agents' questions and permission requests are answered here: in this window, or in the agent's terminal. Turn this on to answer them from your phone or another computer too.")}
        </Hint>
      </Section>
    )}
  </>;
}

/** Settings → Projects: each project's agent, and in the desktop app its folder and MCP servers here. */
export function ProjectSettings({ projects, areas, desktop, agents, copies = {}, unmarked = 0 }: {
  projects: Project[]; areas: Area[];
  desktop: boolean;
  /** This computer's copies of the repositories areas' workspaces hold elsewhere, by repository (Area.repo). */
  copies?: Record<string, string[]>;
  /** By project: what agents get in its folder here and which MCP servers its sessions get; null in the web app. */
  agents: Record<string, ProjectAgentsView> | null;
  /** How many linked folders here don't have their pacedmind.md yet. */
  unmarked?: number;
}) {
  const tx = useTranslation();
  const { run } = useAction();
  const { folders } = useExecution();
  const [importing, setImporting] = useState(false);
  const defaultArea = areas.find((a) => a.key === "DEV")?.id ?? areas[0]?.id ?? "";
  const [newProject, setNewProject] = useState({ name: "", areaId: defaultArea, folder: "", agent: "claude" as AgentId | null });
  return <>
    {desktop && unmarked > 0 && (
      <div className="flex items-center gap-3 rounded-lg border border-line2 px-3.5 py-3">
        <Icon name="link" size={14} className="shrink-0 text-mut2" />
        <p className="min-w-0 flex-1 text-[12.5px] leading-relaxed text-fg3">
          {unmarked} {" "}{tx("linked folder")}{unmarked > 1 ? "s" : ""} {" "}{tx("here")}{" "}{unmarked > 1 ? tx("don't") : tx("doesn't")} {tx("have a pacedmind.md yet. It names the project or area, so your other computers find their copy of the folder, even without a repository.")}</p>
        <Button size="sm" onClick={() => run(() => markFoldersAction())}>{tx("Add pacedmind.md")}</Button>
      </div>
    )}
    {desktop && <Section title={tx("Area workspaces")} note={tx("Connect an area to an existing Codex or Claude project by choosing its folder on this computer. Tasks and projects without their own folder inherit it.")}>
      {areas.map((area) => <div key={`${area.id}:${area.folder ?? ""}`} className="border-b border-line px-3.5 py-3 last:border-b-0">
        <AreaWorkspace area={area} found={area.repo ? copies[area.repo] ?? [] : []} />
      </div>)}
    </Section>}
    <Section
      action={desktop && <Button size="sm" variant="ghost" onClick={() => setImporting(true)}><Icon name="download" size={12} />{tx("Import from Claude and Codex")}</Button>}
      note={desktop
        ? tx("A session uses its task's folder, then its project's, then its area's workspace. Without any of these, PacedMind makes an empty folder for the task.")
        : tx("Folders are set in the desktop app, on the computer where the sessions run.")}>
      {projects.map((p) => (
        <div key={p.id} className="flex flex-col gap-2 border-b border-line px-3.5 py-3 last:border-b-0">
          <div className="flex items-center gap-2.5">
            <Dot color={projectColor(p, areas)} size={7} />
            <span className="flex-1 truncate text-[13px] text-fg">{p.name}</span>
            <Menu align="right" width={170}
              trigger={<button type="button" className="flex h-6 items-center gap-1.5 rounded-md px-2 text-[12px] text-mut hover:bg-hover">{p.agent ? tx(AGENT_LABEL[p.agent]) : tx("No agent")}<Icon name="chevronDown" size={11} /></button>}
              items={[{ value: null as AgentId | null, label: tx("No agent") }, { value: "claude" as AgentId | null, label: "Claude Code" }, { value: "codex" as AgentId | null, label: "Codex" }]}
              onSelect={(v) => run(() => updateProjectAction(p.id, { agent: v }), tx("Saved"))} />
          </div>
          {desktop && (() => {
            const areaFolder = areas.find((a) => a.id === p.areaId)?.folder ?? null;
            return <FolderField label={tx("Folder for {0}", [p.name])} value={p.folder} own=""
              inherited={areaFolder ? { folder: areaFolder, from: tx("area's") } : null} empty={tx("PacedMind's folder per task")} emptyTitle="No folder: PacedMind makes an empty folder for each task, in its data folder"
              clear={areaFolder ? tx("Use the area's workspace again") : tx("Remove its folder")} found={folders?.projects[p.id] ?? []}
              onUse={(folder) => run(() => linkFoundFolderAction(p.id, folder))}
              onChange={(folder) => run(() => updateProjectAction(p.id, { folder }), tx("Folder saved"))} />;
          })()}
          {desktop && agents?.[p.id] && (
            <ProjectAgents name={p.name} view={agents[p.id]} onServers={(names) => run(() => setProjectServersAction(p.id, names), tx("Saved"))} />
          )}
        </div>
      ))}
      <div className="flex flex-col gap-2 bg-raised px-3.5 py-3">
        <div className="text-[12px] text-mut2">{tx("New project")}</div>
        <div className="flex gap-2">
          <input className={input} placeholder={tx("Name")} value={newProject.name} onChange={(e) => setNewProject((n) => ({ ...n, name: e.target.value }))} aria-label={tx("Project name")} />
          <Menu width={160}
            trigger={<button type="button" className="flex h-7 items-center gap-1.5 rounded-md border border-line2 px-2 text-[12.5px] text-fg2"><Dot color={areas.find((a) => a.id === newProject.areaId)?.color ?? "var(--color-mut2)"} size={7} />{areas.find((a) => a.id === newProject.areaId)?.name}</button>}
            items={areas.map((a) => ({ value: a.id, label: a.name, icon: <AreaMark area={a} size={13} /> }))}
            onSelect={(v) => setNewProject((n) => ({ ...n, areaId: v }))} />
        </div>
        <div className="flex gap-2">
          {desktop && <div className="min-w-0 flex-1"><FolderField label={tx("Project folder")} value={newProject.folder || null} own="" empty={tx("Folder (optional)")} clear="Remove the folder"
            onChange={(folder) => setNewProject((n) => ({ ...n, folder: folder ?? "" }))} /></div>}
          <Button onClick={() => {
            run(() => createProjectAction({ ...newProject, folder: newProject.folder.trim() || null }), tx("Created {0}", [newProject.name]));
            setNewProject((n) => ({ ...n, name: "", folder: "" }));
          }}>{tx("Add project")}</Button>
        </div>
      </div>
    </Section>
    {importing && <ImportProjects areas={areas} onClose={() => setImporting(false)} />}
  </>;
}

/** Settings → MCP server: its address and token, connecting Claude Code and Codex, and the tools agents get. */
/** Where your own agents reach PacedMind, and what's connected (Settings → MCP server). */
export interface McpView {
  /** PacedMind Cloud's MCP server with an account (agents sign in themselves), else this computer's (with the token). */
  url: string;
  cloud: boolean;
  /** This computer's own server and owner token; null in the web app. */
  local: { url: string; token: string } | null;
  /** The agents you allowed on PacedMind Cloud's server; null without an account. */
  agents: ConnectedAgent[] | null;
  /** The account's computers, one per name and system, for what each agent may ask. */
  computers: AgentComputer[];
  /** Whether this sign-in may give an agent computers, or more of them (established two-factor sign-in). */
  computerAccess: boolean;
  /** How Claude Code and Codex on this computer are set up; null in the web app. */
  links: Record<AgentId, McpLink> | null;
}

const DOCS_CONNECT = "https://pacedmind.com/docs/mcp/connect-cloud";

const LINK_TEXT = (tx: Translator): Record<McpLink, string> => ({
  cloud: tx("Uses PacedMind Cloud"), connected: tx("Uses this computer's PacedMind"), old: tx("Uses this computer's PacedMind (old name)"),
  elsewhere: tx("Set up for another PacedMind"), missing: tx("Not connected"),
});

function connectHelp(agent: AgentId, mcp: McpView, tx: Translator = createTranslator("en")): string {
  const app = agent === "claude" ? tx("The Claude app's Code sessions use it too.") : tx("The Codex CLI and the Codex app share it.");
  if (mcp.cloud && mcp.local) return tx("Connect sets it up for all your projects and opens a terminal where it signs in: allow it in the browser page that opens. {0}", [app]);
  if (mcp.cloud) return tx("Run these in a terminal on your computer. The second opens a browser page where you allow it. {0}", [app]);
  return agent === "claude"
    ? tx("Connect adds PacedMind to Claude Code for all your projects, with your token, without showing it. The Claude app's Code sessions use it too.")
    : tx("The Codex CLI and the Codex app share this file. Sessions started from PacedMind don't need it: they get their own token.");
}


/** One agent allowed on PacedMind Cloud: what it may do, when it was last used, changing that, and disconnecting it. */
function ConnectedAgentRow({ agent: a, mcp, pending, run }: {
  agent: ConnectedAgent; mcp: McpView; pending: boolean; run: ReturnType<typeof useAction>["run"];
}) {
  const tx = useTranslation();
  const [editing, setEditing] = useState<AgentScopeChoice | null>(null);
  const name = a.name || tx("Unnamed agent");
  const used = a.lastUsedAt ? tx("Last used {0}", [tx.date(new Date(a.lastUsedAt), "d MMM yyyy")])
    : a.claimedAt ? tx("Signed in {0}", [tx.date(new Date(a.claimedAt), "d MMM yyyy")]) : tx("Allowed, waiting for it to sign in");
  const save = () => editing && run(async () => {
    const r = await setAgentAccessAction(a.id, editing);
    if (r.ok) setEditing(null);
    return r;
  });
  return (
    <div className="flex flex-col gap-3 border-b border-line p-3.5 last:border-b-0">
      <div className="flex items-start gap-3 max-sm:flex-col max-sm:items-stretch">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-[13px] font-medium text-fg">{name}</span>
          <span className="text-[12px] leading-relaxed text-mut2">
            {[scopeSummary(a, mcp.computers, tx), used, idleSummary(a.idleDays, tx)].join(" · ")}</span>
        </div>
        <div className="flex shrink-0 gap-2">
          {!editing && <Button size="sm" disabled={pending} onClick={() => setEditing({ access: a.access, computers: a.computers, idleDays: a.idleDays })}>
            {tx("Change access")}</Button>}
          <Button size="sm" disabled={pending}
            onClick={() => confirm(tx("Disconnect {0}? It loses access to PacedMind at once.", [a.name || tx("this agent")])) && run(() => disconnectAgentAction(a.id))}>
            {tx("Disconnect")}</Button>
        </div>
      </div>
      {editing && (
        <div className="flex flex-col gap-3 rounded-md border border-line2 p-3">
          <AgentAccessFields value={editing} onChange={setEditing} computers={mcp.computers} canUseComputers={a.mfa} disabled={pending} />
          {!mcp.computerAccess && (editing.access === "computers") && (
            <p className="text-[12px] leading-relaxed text-mut2">
              {tx("This sign-in can take computers away from an agent, not give it more: sign in again with your two-factor code for that.")}</p>
          )}
          <div className="flex justify-end gap-2">
            <Button size="sm" disabled={pending} onClick={() => setEditing(null)}>{tx("Cancel")}</Button>
            <Button size="sm" variant="primary" disabled={pending || !scopeReady(editing)} onClick={save}>{tx("Save")}</Button>
          </div>
        </div>
      )}
    </div>
  );
}

export function McpSettings({ mcp }: { mcp: McpView }) {
  const tx = useTranslation();
  const { run, pending } = useAction();
  const [showToken, setShowToken] = useState(false);
  const token = mcp.local?.token ?? "";
  // Signed in, agents sign in to PacedMind Cloud's server themselves (OAuth); without an account, this computer's with the token.
  const claudeCmd = mcp.cloud
    ? `claude mcp add --transport http --scope user pacedmind ${mcp.url}\nclaude mcp login pacedmind`
    : `claude mcp add --transport http --scope user pacedmind ${mcp.url} --header "Authorization: Bearer ${token}"`;
  // A header rather than bearer_token_env_var: the Codex app has no ORGANIZER_TOKEN to read.
  const codexToml = mcp.cloud
    ? `codex mcp add pacedmind --url ${mcp.url}\ncodex mcp login pacedmind`
    : `# ~/.codex/config.toml\n[mcp_servers.pacedmind]\nurl = "${mcp.url}"\nhttp_headers = { Authorization = "Bearer ${token}" }`;
  const masked = (text: string) => `${text.slice(0, 5)}${"•".repeat(16)}${text.slice(-4)}`;
  const connect = (agent: AgentId) => {
    const what = agent === "claude" ? tx("Claude Code, for all projects") : tx("Codex's config.toml");
    const ask = mcp.cloud
      ? tx("Set up {0} to use PacedMind Cloud ({1})? A terminal opens where it signs in; allow it in the browser. Sessions you start yourself, and those in the {2}, will report to your account.", [what, mcp.url, tx(APP_LABEL[agent])])
      : tx("Add PacedMind ({0}) to {1}, with your token? Sessions you start yourself, and those in the {2}, will report to this PacedMind.", [mcp.url, what, tx(APP_LABEL[agent])]);
    if (confirm(ask)) run(() => connectAgentAction(agent));
  };
  const tokenRow = (label: string) => (
    <Row label={label}>
      <span className="flex-1 truncate font-mono text-[12px] text-fg2">{showToken ? token : masked(token)}</span>
      <Button size="sm" onClick={() => setShowToken((s) => !s)}>{showToken ? tx("Hide") : tx("Show")}</Button>
      <Button size="sm" onClick={() => copy(token, tx("Token"), tx)}>{tx("Copy")}</Button>
      <Button size="sm" onClick={() => confirm(tx("Make a new token? Agents set up with the old one lose access until you connect them again.")) && run(() => rotateMcpTokenAction())}>{tx("New token")}</Button>
    </Row>
  );
  return <>
    <Section note={mcp.cloud
      ? tx("Claude Code, Codex and other agents use PacedMind Cloud's MCP server to read and plan your tasks and to report on their work. Each one signs in with your account, and you allow it once in the browser. Sessions PacedMind starts in a terminal use their computer's own server, with a token that works only for their task.")
      : tx("Claude Code and Codex use this to read your tasks and to tell PacedMind when a session picks up a task and when it's finished. Sessions PacedMind starts in a terminal get their own token, which works only for their task and only while they run.")}>
      <Row label={tx("Address")}>
        <span className="flex-1 truncate font-mono text-[12px] text-fg2">{mcp.url}</span>
        <Button size="sm" onClick={() => copy(mcp.url, tx("Address"), tx)}>{tx("Copy")}</Button>
      </Row>
      {mcp.local && !mcp.cloud && tokenRow(tx("Your token"))}
    </Section>

    <Section title={tx("Connect your agents")} note={mcp.cloud
      ? <>{tx("For Claude Code and Codex you start yourself, and for sessions in their desktop apps. Each signs in with your account in the browser; no token goes into their settings.")}{" "}<a href={DOCS_CONNECT} target="_blank" rel="noreferrer" className="underline hover:text-fg2">{tx("How to connect other agents")}</a>.</>
      : tx("For Claude Code and Codex you start yourself, and for sessions in their desktop apps. Anyone with your token can use PacedMind from this computer, so keep it out of shared files.")}>
      {(["claude", "codex"] as AgentId[]).map((agent) => {
        const text = agent === "claude" ? claudeCmd : codexToml;
        return (
          <div key={agent} className="flex flex-col gap-2.5 border-b border-line p-3.5 last:border-b-0">
            <div className="flex items-center gap-2.5">
              <AgentIcon agent={agent} size={14} className="text-fg3" />
              <span className="text-[13px] font-medium text-fg">{tx(AGENT_LABEL[agent])}</span>
              <span className="min-w-0 flex-1 truncate text-[12px] text-mut2">{mcp.links ? LINK_TEXT(tx)[mcp.links[agent]] : null}</span>
              {mcp.local && <Button size="sm" disabled={pending} onClick={() => connect(agent)}>{tx("Connect")}</Button>}
              <Button size="sm" onClick={() => copy(text, mcp.cloud || agent === "claude" ? tx("Commands") : tx("Config"), tx)}>
                {mcp.cloud ? tx("Copy commands") : agent === "claude" ? tx("Copy command") : tx("Copy config")}
              </Button>
            </div>
            {(mcp.cloud || agent === "codex") && (
              <pre className="whitespace-pre-wrap break-all rounded-md border border-line bg-input px-3 py-2.5 font-mono text-[11.5px] leading-relaxed text-fg3">
                {showToken || mcp.cloud ? text : text.replace(token, "•".repeat(16))}
              </pre>
            )}
            <p className="text-[12px] text-mut2">{connectHelp(agent, mcp, tx)}</p>
          </div>
        );
      })}
      {mcp.cloud && (
        <div className="flex flex-col gap-1.5 p-3.5">
          <span className="text-[13px] font-medium text-fg">{tx("Other agents")}</span>
          <p className="text-[12px] leading-relaxed text-mut2">
            {tx("Any MCP client that can sign in with OAuth, like a custom connector in Claude or ChatGPT: add the address above, then allow it when it asks.")}</p>
        </div>
      )}
    </Section>

    {mcp.agents && (
      <Section title={tx("Connected agents")} note={tx("Agents you allowed to use PacedMind Cloud. Each stays connected while it's used, and does only what you let it. Disconnecting one ends its sign-in at once; to use PacedMind again it signs in and you allow it again.")}>
        {mcp.agents.length ? mcp.agents.map((a) => (
          <ConnectedAgentRow key={a.id} agent={a} mcp={mcp} pending={pending} run={run} />
        )) : (
          <p className="px-3.5 py-3 text-[12.5px] text-mut2">{tx("No agents yet. Connect one above; it shows here once you allow it.")}</p>
        )}
      </Section>
    )}

    {mcp.cloud && mcp.local && (
      <Section title={tx("This computer's MCP server")} note={tx("For an agent on this computer that can't sign in with OAuth: it reaches your account through this PacedMind, with this token. Anyone with the token can use PacedMind from this computer, so keep it out of shared files.")}>
        <Row label={tx("Address")}>
          <span className="flex-1 truncate font-mono text-[12px] text-fg2">{mcp.local.url}</span>
          <Button size="sm" onClick={() => copy(mcp.local!.url, tx("Address"), tx)}>{tx("Copy")}</Button>
        </Row>
        {tokenRow(tx("Token"))}
      </Section>
    )}

    <Section title={tx("Tools agents can use")}
      note={<>{tx("Sessions started from PacedMind may read, add and update tasks, and report on their own task; nothing else, whatever they're asked.")}{" "}{mcp.cloud
        ? tx("Your own agents can use every tool. A session they ask for goes to one of your computers, which starts it, asks you or refuses, as its own settings say; one that takes requests only with your two-factor code, and sending a session back with changes, give you a link instead. Folders they ask for wait for you on that computer.")
        : tx("Starting a session or sending one back with changes over MCP, and a folder an agent asks for, wait for you to allow them here.")} {" "}{tx("Run")}{" "}<span className="font-mono">npm run skills</span> {" "}{tx("to install the PacedMind skills for Claude Code and Codex.")}</>}>
      {TOOL_GROUPS(tx).map(([group, names]) => (
        <div key={group} className="flex items-start gap-3 border-b border-line px-3.5 py-2.5 last:border-b-0">
          <span className="w-[72px] shrink-0 text-[12.5px] text-mut2">{tx(group)}</span>
          <span className="min-w-0 flex-1 font-mono text-[11.5px] leading-relaxed text-fg3">{names.join(", ")}</span>
        </div>
      ))}
    </Section>
  </>;
}
