import { getTranslation } from "@/server/i18n";
import { cookies, headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Sidebar } from "@/components/sidebar";
import { ModeStage } from "@/components/mode-stage";
import { AppHeader } from "@/components/app-header";
import { ExecutionProvider } from "@/components/execution-context";
import { QuickAdd } from "@/components/quick-add";
import { ActivityEditor } from "@/components/activity-editor";
import { CommandPalette } from "@/components/command-palette";
import { LiveRefresh } from "@/components/live-refresh";
import { GoogleCalendarPoll } from "@/components/google-calendar-poll";
import { Approvals } from "@/components/approvals";
import { BrowserUseAsk } from "@/components/browser-use-ask";
import { MacPermissionsAsk } from "@/components/mac-permissions";
import { DevicesPanelHost } from "@/components/devices-panel";
import { TaskNoteLayout } from "@/components/task-note-layout";
import { TaskNoteDisplayPicker } from "@/components/task-note-display-picker";
import { RemoteStart } from "@/components/remote-start";
import { ImportOffer } from "@/components/import-projects";
import { CloudConnectOffer } from "@/components/cloud-connect-offer";
import { AgentConnectCard } from "@/components/agent-connect-card";
import { LinkOffer, type Linkable } from "@/components/link-offer";
import { Toaster } from "@/components/ui";
import { BillingBanner } from "@/components/billing";
import * as repo from "@/server/repo";
import { deviceConfig } from "@/server/device";
import { localTools, mcpLinks, thisDevice } from "@/server/devices";
import { folderHints } from "@/server/folder-hints";
import { mcpUrl } from "@/server/launcher";
import { MODE, authState } from "@/server/supabase";
import { cloudMcpUrl } from "@/server/supabase-config";
import { nextStep } from "@/server/auth-flow";
import { approvalItems } from "@/server/requests";
import { readPlan } from "@/server/billing";
import { usage } from "@/server/views";
import { dateOnly, todayStr } from "@/lib/dates";
import { CONNECT_CARD_COOKIE, JOIN_PROMPT_COOKIE, type FoundFolder } from "@/lib/types";
import { JoinPrompt } from "@/components/workspace-settings";
import { isNativeCompanion } from "@/lib/native-client";
import { executeHere } from "@/server/execute/here";

export const dynamic = "force-dynamic";

/**
 * The app's frame. Signed in to PacedMind Cloud, enrolled accounts verify their second factor; other accounts
 * can plan and connect MCP while deferring enrollment. Without an account, the desktop app shows its own
 * data once "Continue without an account" was chosen on the sign-in screen, and until then the screen itself.
 */
export default async function AppLayout({ children }: LayoutProps<"/">) {
  const tx = await getTranslation();
  await connection();
  const nativeCompanion = MODE === "web" && isNativeCompanion((await headers()).get("user-agent"));
  const state = await authState();
  const step = state || MODE === "web" ? nextStep(state) : deviceConfig().withoutAccount ? null : "/login";
  if (step) redirect(step);
  const user = state?.user ?? null;
  // The web app shows how to connect an agent until the account has one, or this browser said Not now.
  const askConnect = MODE === "web" && !(await cookies()).get(CONNECT_CARD_COOKIE);
  const [areas, projects, tasks, waiting, all, plan, agentsIn, userId, teams, joinable] = await Promise.all([
    repo.listAreas(), repo.listProjects(), repo.listTasks(), repo.listSessions({ status: ["finished"] }), repo.listDevices(), readPlan(),
    askConnect ? repo.listConnectedAgents().catch(() => null) : null,
    repo.currentUserId().catch(() => null), repo.listWorkspaces().catch(() => []),
    // Team workspaces the account's confirmed email domain lets it join, until this browser said Not now.
    state && !(await cookies()).get(JOIN_PROMPT_COOKIE) ? repo.joinableWorkspaces().catch(() => []) : [],
  ]);
  // Where "Start on a computer" can send a session: in the desktop app, the other computers.
  const me = MODE === "desktop" ? deviceConfig().deviceId : null;
  const devices = all.filter((d) => d.id !== me);
  const here = MODE === "desktop" ? await thisDevice() : null;
  const executionDevices = [...(here ? [{ ...here, otherSessions: all.find((d) => d.id === here.id)?.otherSessions ?? [] }] : []), ...all.filter((d) => !d.revokedAt && d.id !== here?.id)];
  // Which projects and areas without a folder here have a copy on this computer (desktop app).
  const folders = await folderHints(areas, projects);
  const today = todayStr();
  const open = (t: (typeof tasks)[number]) => t.status !== "done" && t.status !== "canceled";
  const counts = {
    inbox: tasks.filter((t) => !t.areaId && !t.projectId && open(t)).length,
    today: tasks.filter((t) => open(t) && ((t.dueDate && dateOnly(t.dueDate) <= today) || t.plannedDate === today)).length,
    sessions: waiting.length,
    assigned: tasks.filter((t) => open(t) && t.assigneeId !== null && t.assigneeId === userId).length,
    teams: teams.length > 0,
  };
  const approvals = MODE === "desktop" ? approvalItems(tasks, new Set(projects.map((p) => p.id)), new Set(areas.map((a) => a.id))) : [];
  // An agent in Execute waiting for your yes to work in your own browser (computer use).
  const browserAsk = executeHere() ? (await import("@/server/execute/computer")).pendingBrowserAsk() : null;
  // On a Mac with computer use on: Accessibility and Screen Recording, asked for once when the app opens.
  const computerUse = MODE === "desktop" && process.platform === "darwin" && executeHere() ? (await import("@/server/execute/computer")).computerUseView() : null;
  const macAsk = !!computerUse?.available && computerUse.on;
  // Signed in on the desktop, after the import's first offer: the agents here not yet on PacedMind Cloud's MCP server.
  const offer = MODE === "desktop" && state && deviceConfig().importOffered && !deviceConfig().cloudConnectOffered;
  const found = offer ? localTools() : null;
  const links = offer ? mcpLinks(mcpUrl(), true) : null;
  const cloudOffer = found && links ? (["claude", "codex"] as const).filter((a) => found[a].cli && links[a] !== "cloud") : [];
  // Signed in, after the import's first offer: your projects and areas from other computers whose copy is surely here
  // (their pacedmind.md or their repository, and only one such folder), to link in one click.
  const seen = new Set(MODE === "desktop" ? deviceConfig().linkOfferSeen : []);
  const sure = (list: FoundFolder[] | undefined) =>
    list?.[0] && list[0].how !== "name" && list.filter((f) => f.how === list[0].how).length === 1 ? list[0] : null;
  const linkable: Linkable[] = folders && state && deviceConfig().importOffered ? [
    ...projects.flatMap((p) => { const f = sure(folders.projects[p.id]); return f && !seen.has(`${p.id}>${f.folder}`) ? [{ kind: "project" as const, id: p.id, name: p.name, folder: f.folder, how: f.how }] : []; }),
    ...areas.flatMap((a) => { const f = sure(folders.areas[a.id]); return f && !seen.has(`${a.id}>${f.folder}`) ? [{ kind: "area" as const, id: a.id, name: a.name, folder: f.folder, how: f.how }] : []; }),
  ] : [];
  const paletteTasks = tasks.map((t) => ({
    key: t.key, title: t.title, status: t.status,
    href: t.projectId ? `/project/${t.projectId}?task=${t.key}` : t.areaId ? `/area/${t.areaId}?task=${t.key}` : `/inbox?task=${t.key}`,
  }));
  return (
    <ExecutionProvider devices={executionDevices} hereId={here?.id ?? null} desktop={MODE === "desktop"} folders={folders}>
    <div className="flex h-full flex-col">
      {/* The mobile app has its own header over each page (mobile/web.jsx). */}
      {!nativeCompanion && <AppHeader email={user?.email ?? null} userId={user?.id ?? null} />}
      {state && !state.mfaEnabled && <div role="status" className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-panel px-4 py-2 text-[12px] text-fg3">
        <span>{tx("Your planner and MCP are ready. Set up two-factor sign-in when you want to start sessions on your computers.")}</span>
        <Link href="/login/setup?next=%2Fsettings%2Fsecurity" className="shrink-0 text-fg2 underline underline-offset-2">{tx("Set up 2FA")}</Link>
      </div>}
      {plan?.enforced && <BillingBanner plan={plan} desktop={MODE === "desktop"} nativeCompanion={nativeCompanion} />}
      {joinable.length > 0 && <JoinPrompt workspaces={joinable} />}
      <ModeStage sidebar={<Sidebar areas={areas} projects={projects} counts={counts} usage={usage(areas, projects, tasks)} desktop={MODE === "desktop"} execute={executeHere()} />}>
        {children}
      </ModeStage>
      {approvals.length > 0 && <Approvals items={approvals} />}
      {browserAsk && <BrowserUseAsk ask={browserAsk} />}
      {macAsk && <MacPermissionsAsk />}
      {/* The panels the buttons at the foot of both sidebars open (sidebar-tools.tsx), and the task notes' screen choice. */}
      <DevicesPanelHost />
      <TaskNoteLayout />
      <TaskNoteDisplayPicker />
      <RemoteStart devices={devices} tasks={tasks.map((t) => ({
        id: t.id, key: t.key, title: t.title, needs: t.needs, runsOn: t.deviceId ?? projects.find((p) => p.id === t.projectId)?.deviceId ?? null,
      }))} />
      <QuickAdd areas={areas} projects={projects} />
      <ActivityEditor areas={areas} />
      <CommandPalette tasks={paletteTasks} projects={projects.map((p) => ({ id: p.id, name: p.name }))} />
      <Toaster />
      <LiveRefresh />
      {MODE === "web" && <GoogleCalendarPoll />}
      {/* The first time PacedMind opens on a computer, it offers to bring the Claude Code and Codex projects there over. */}
      {MODE === "desktop" && !deviceConfig().importOffered && <ImportOffer areas={areas} />}
      {/* Once signed in, it offers (once) to connect the agents here to PacedMind Cloud's MCP server. */}
      {cloudOffer.length > 0 && <CloudConnectOffer agents={cloudOffer} />}
      {/* One card at a time: the agents' connection first. */}
      {!cloudOffer.length && linkable.length > 0 && <LinkOffer items={linkable} areas={areas} />}
      {/* The web app, until an agent is connected: the steps for each one, as on pacedmind.com/connect. */}
      {agentsIn?.length === 0 && <AgentConnectCard url={cloudMcpUrl()} />}
    </div>
    </ExecutionProvider>
  );
}
