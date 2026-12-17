import "server-only";
import { noteSessionEvent } from "./attention";
import { isAttention } from "@/lib/dates";
import { usesCloud } from "./scope";
import * as cloud from "./store/cloud";
import * as local from "./store/local";
import { hiddenAreaIds, hiddenProjectIds, taskIsVisible } from "@/lib/project-visibility";
import type { Project, Task } from "@/lib/types";
import type { NoteFilter, SessionFilter, TaskFilter } from "./store/shared";

/*
 * The app's data: the signed-in account's in PacedMind Cloud (store/cloud.ts), or without an account this
 * computer's own (store/local.ts, the free One device plan). Both answer every call the same way, so the rest
 * of the app never asks which one it has; each call goes to the one in use at that moment (scope.ts).
 */

export {
  CODEX_ENV, DEFAULT_SETTINGS, cleanDeviceName, cleanDoneWhen, codexEnvProblem, repoOf,
  type AskInput, type FolderRequestInput, type LaunchRequestFilter, type LaunchRequestInput, type PushSubscriptionRow, type ReportInput, type SessionFilter,
  type TaskFilter, type TaskInput, type TaskPatch, type NoteFilter, type NoteInput, type NotePatch,
} from "./store/shared";

type Store = typeof cloud;

// This computer's store must answer everything the account's does, with the same types.
const stores: { cloud: Store; local: Store } = { cloud, local };

export const getTaskNoteDisplays = via("getTaskNoteDisplays");
export const saveTaskNoteDisplays = via("saveTaskNoteDisplays");
export const listTaskNoteRequests = via("listTaskNoteRequests");
export const createTaskNoteRequest = via("createTaskNoteRequest");
export const settleTaskNoteRequest = via("settleTaskNoteRequest");

/** A store function that runs on whichever store is in use when it's called. */
function via<K extends keyof Store>(name: K): Store[K] {
  const call = async (...args: unknown[]) => {
    const store = (await usesCloud()) ? stores.cloud : stores.local;
    return (store[name] as (...a: unknown[]) => Promise<unknown>)(...args);
  };
  return call as unknown as Store[K];
}

/* ---------- areas and projects ---------- */
export const listAllAreas = via("listAreas");
export async function listAreas() {
  return (await listAllAreas()).filter((a) => !a.hidden);
}
export const areaPicture = via("areaPicture");
export const createArea = via("createArea");
export const updateArea = via("updateArea");
export const deleteArea = via("deleteArea");
/** Complete data for settings, transfers and background operations, including hidden work. */
export const listAllProjects = via("listProjects");
export async function listProjects() {
  const [projects, areas] = await Promise.all([listAllProjects(), listAllAreas()]);
  const hidden = hiddenAreaIds(areas);
  return projects.filter((p) => !p.hidden && !hidden.has(p.areaId));
}
export async function isProjectVisible(project: Pick<Project, "hidden" | "areaId">) {
  return !project.hidden && !(await listAllAreas()).some((a) => a.id === project.areaId && a.hidden);
}
async function visibility() {
  const [projects, areas] = await Promise.all([listAllProjects(), listAllAreas()]);
  const hiddenAreas = hiddenAreaIds(areas);
  return { areas: hiddenAreas, projects: hiddenProjectIds(projects, hiddenAreas) };
}
export const getProject = via("getProject");
export const createProject = via("createProject");
export const updateProject = via("updateProject");
export const deleteProject = via("deleteProject");
export const setProjectRepo = via("setProjectRepo");
export const setAreaRepo = via("setAreaRepo");
export const mergeProject = via("mergeProject");

/* ---------- tasks ---------- */
export const listAllTasks = via("listTasks");
export async function listTasks(filter: TaskFilter = {}) {
  const [tasks, hidden] = await Promise.all([listAllTasks(filter), visibility()]);
  return tasks.filter((t) => taskIsVisible(t, hidden.projects, hidden.areas));
}
export async function isTaskVisible(task: Pick<Task, "projectId" | "areaId">) {
  const hidden = await visibility();
  return taskIsVisible(task, hidden.projects, hidden.areas);
}
export const getTask = via("getTask");
export const createTask = via("createTask");
export const updateTask = via("updateTask");
export const deleteTask = via("deleteTask");
export const addSubtask = via("addSubtask");
export const setSubtaskDone = via("setSubtaskDone");
export const deleteSubtask = via("deleteSubtask");

/* ---------- calendar events ---------- */
export const getCalendarConnection = via("getCalendarConnection");
export const putCalendarConnection = via("putCalendarConnection");
export const deleteCalendarConnection = via("deleteCalendarConnection");
export const listAllEvents = via("listEvents");
export async function listEvents() {
  const [events, areas] = await Promise.all([listAllEvents(), listAllAreas()]);
  const hidden = hiddenAreaIds(areas);
  return events.filter((e) => !e.areaId || !hidden.has(e.areaId));
}
export const createEvent = via("createEvent");
export const getEvent = via("getEvent");
export const updateEvent = via("updateEvent");
export const deleteEvent = via("deleteEvent");
export const setEventDone = via("setEventDone");
const allOccurrences = via("occurrences");
export async function occurrences(from: string, to: string) {
  const [events, areas] = await Promise.all([allOccurrences(from, to), listAllAreas()]);
  const hidden = hiddenAreaIds(areas);
  return events.filter((e) => !e.areaId || !hidden.has(e.areaId));
}

/* ---------- sessions ---------- */
export const listAllSessions = via("listSessions");
export async function listSessions(filter: SessionFilter = {}) {
  const [sessions, hidden] = await Promise.all([listAllSessions(filter), visibility()]);
  if (!hidden.projects.size && !hidden.areas.size) return sessions;
  const tasks = await listAllTasks();
  const hiddenTasks = new Set(tasks.filter((t) => !taskIsVisible(t, hidden.projects, hidden.areas)).map((t) => t.id));
  return sessions.filter((s) => !hiddenTasks.has(s.taskId));
}
export const getSession = via("getSession");
export const latestSession = via("latestSession");
export const createSession = via("createSession");
export const updateSession = via("updateSession");
const addEvent = via("addSessionEvent");
/** Adds to a session's history. Every event goes through here, so what the session waits for you about stays current (attention.ts). */
export async function addSessionEvent(sessionId: string, kind: string, text = "") {
  await addEvent(sessionId, kind, text);
  noteSessionEvent(sessionId, kind);
  // The moments a session needs you reach your other devices too (push.ts, which uses this module: loaded when needed).
  if (isAttention(kind) || kind === "finished") void import("./push").then((m) => m.pushEvent(sessionId, kind, text)).catch(() => {});
}
export const sessionEvents = via("sessionEvents");
export const sessionEventsFor = via("sessionEventsFor");
export const doneTimes = via("doneTimes");

/* ---------- reports and their images ---------- */
export const countSessionImages = via("countSessionImages");
export const attachmentFile = via("attachmentFile");
export const addAttachment = via("addAttachment");
export const pendingImages = via("pendingImages");
export const createReport = via("createReport");
export const setReportChanges = via("setReportChanges");
export const deleteReport = via("deleteReport");
export const reportsForTasks = via("reportsForTasks");
export const reportBriefs = via("reportBriefs");
export const reportsForSessions = via("reportsForSessions");
export const latestReport = via("latestReport");
export const latestSessionReport = via("latestSessionReport");
export const heldOutcomes = via("heldOutcomes");

/* ---------- dependencies (the Timeline's arrows) ---------- */
export const listEdges = via("listEdges");
export const createEdge = via("createEdge");
export const deleteEdge = via("deleteEdge");

/* ---------- settings, and preferences for agents ---------- */
export const getSettings = via("getSettings");
export const setSettings = via("setSettings");
export const listPreferences = via("listPreferences");
export const addPreference = via("addPreference");
export const updatePreference = via("updatePreference");
export const deletePreference = via("deletePreference");

/* ---------- notes (thoughts kept before they're tasks; floating task notes are task-notes.ts) ---------- */
export const listAllNotes = via("listNotes");
/** The notes, newest first, without those sorted into hidden areas and projects. */
export async function listNotes(filter: NoteFilter = {}) {
  const [notes, hidden] = await Promise.all([listAllNotes(filter), visibility()]);
  return notes.filter((n) => taskIsVisible(n, hidden.projects, hidden.areas));
}
export const getNote = via("getNote");
export const addNote = via("addNote");
export const updateNote = via("updateNote");
export const deleteNote = via("deleteNote");
export const linkNoteTask = via("linkNoteTask");

/* ---------- computers and requests to start sessions (PacedMind Cloud's) ---------- */
export const saveDeviceTools = via("saveDeviceTools");
export const listDevices = via("listDevices");
export const getDevice = via("getDevice");
export const registerDevice = via("registerDevice");
export const claimDevice = via("claimDevice");
export const revokeDevice = via("revokeDevice");
export const renameDevice = via("renameDevice");
export const setDefaultDevice = via("setDefaultDevice");
export const updateDeviceRow = via("updateDeviceRow");
export const listLaunchRequests = via("listLaunchRequests");
export const createLaunchRequest = via("createLaunchRequest");
export const settleLaunchRequest = via("settleLaunchRequest");
export const listExecuteShares = via("listExecuteShares");
export const saveExecuteShare = via("saveExecuteShare");
export const listExecuteThreadAreas = via("listExecuteThreadAreas");
export const saveExecuteThreadAreas = via("saveExecuteThreadAreas");
export const createExecutePairRequest = via("createExecutePairRequest");
export const listExecutePairRequests = via("listExecutePairRequests");
export const answerExecutePairRequest = via("answerExecutePairRequest");
export const createUpdateRequest = via("createUpdateRequest");
export const listUpdateRequests = via("listUpdateRequests");
export const answerUpdateRequest = via("answerUpdateRequest");
export const listExecuteNetwork = via("listExecuteNetwork");
export const setExecuteNetworkActive = via("setExecuteNetworkActive");
export const createFolderRequest = via("createFolderRequest");
export const listFolderRequests = via("listFolderRequests");
export const settleFolderRequest = via("settleFolderRequest");

/* ---------- what a running session waits for you to answer (asks.ts), and web push (push.ts) ---------- */
export const createAsk = via("createAsk");
export const getAsk = via("getAsk");
export const listAsks = via("listAsks");
export const answerAsk = via("answerAsk");
export const settleAsk = via("settleAsk");
export const pushKeys = via("pushKeys");
export const savePushKeys = via("savePushKeys");
export const listPushSubscriptions = via("listPushSubscriptions");
export const addPushSubscription = via("addPushSubscription");
export const removePushSubscription = via("removePushSubscription");

/* ---------- agents signed in to PacedMind Cloud's MCP server ---------- */
export const listConnectedAgents = via("listConnectedAgents");
export const disconnectAgent = via("disconnectAgent");
export const setAgentAccess = via("setAgentAccess");

/* ---------- team workspaces (PacedMind Cloud's; this computer's store has none) ---------- */
export const currentUserId = via("currentUserId");
export const listWorkspaces = via("listWorkspaces");
export const listWorkspaceMembers = via("listWorkspaceMembers");
export const profileAvatar = via("profileAvatar");
export const setProfileAvatar = via("setProfileAvatar");
export const getWorkspace = via("getWorkspace");
export const createWorkspace = via("createWorkspace");
export const renameWorkspace = via("renameWorkspace");
export const inviteMember = via("inviteMember");
export const revokeInvite = via("revokeInvite");
export const inviteDetails = via("inviteDetails");
export const acceptInvite = via("acceptInvite");
export const joinableWorkspaces = via("joinableWorkspaces");
export const joinWorkspace = via("joinWorkspace");
export const setMemberRole = via("setMemberRole");
export const removeMember = via("removeMember");
export const addWorkspaceDomain = via("addWorkspaceDomain");
export const removeWorkspaceDomain = via("removeWorkspaceDomain");
export const shareArea = via("shareArea");
export const listWebhooks = via("listWebhooks");
export const setWebhook = via("setWebhook");
export const deleteWebhook = via("deleteWebhook");

/* ---------- live refresh ---------- */
export const stateVersion = via("stateVersion");
