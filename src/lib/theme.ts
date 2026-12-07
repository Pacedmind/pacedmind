import type { NoteLayoutChange, NoteLayoutReply, NoteStyle } from "./task-note-workspace";
import type { NoteDisplayPrompt } from "./task-notes";
export type Theme = "dark" | "light";
export type ThemePreference = Theme | "system";
export type TaskNotesState = { count: number; visible: boolean; ok?: boolean; error?: string; message?: string };
/** Whether the desktop app starts with the computer (in the tray), and whether it runs headless (desktop/main.mjs). */
export type StartupState = { atLogin: boolean; headless: boolean; mac: boolean };

/**
 * A macOS permission computer use needs (accessibility, screen), or one that spares you macOS's prompts while agents
 * work (disk: Full Disk Access; apps: App Management, for updating or replacing apps in Applications).
 */
export type MacPermission = "accessibility" | "screen" | "disk" | "apps";
/** Whether PacedMind has each; null when macOS doesn't say (App Management never does). */
export type MacPermissions = { accessibility: boolean; screen: boolean; disk: boolean | null; apps: boolean | null };

export const THEME_STORAGE_KEY = "pacedmind-theme";

declare global {
  interface Window {
    pacedMindDesktop?: {
      setLanguage?: (language: import("./i18n").Language) => void;
      onLanguageChanged?: (listener: (language: import("./i18n").Language) => void) => () => void;
      initialTheme: Theme;
      setTheme: (theme: Theme, preference?: ThemePreference) => void;
      /** The system's folder dialog (desktop/preload.cjs); missing in a browser and in apps built before it. */
      pickFolder?: (near?: string | null) => Promise<string | null>;
      /** macOS: what PacedMind may do for computer use (desktop/mac-permissions.mjs); null elsewhere, missing in older builds. */
      macPermissions?: () => Promise<MacPermissions | null>;
      requestMacPermission?: (kind: MacPermission) => Promise<MacPermissions | null>;
      /** Independent, always-on-top task notes; missing in older desktop builds. */
      floatTask?: (id: number, scope: string, createdAt: string) => Promise<boolean | { ok: boolean; error?: string }>;
      closeTaskNote?: () => Promise<boolean>;
      taskNotesState?: () => Promise<TaskNotesState | null>;
      toggleTaskNotes?: () => Promise<TaskNotesState | null>;
      taskNoteLayout?: () => Promise<NoteLayoutReply | null>;
      chooseTaskNoteDisplay?: (requestId: string, answer: { displayId: string; remember: boolean } | null) => Promise<boolean>;
      onTaskNoteDisplayRequest?: (listener: (prompt: NoteDisplayPrompt | null) => void) => () => void;
      setTaskNoteLayout?: (input: NoteLayoutChange) => Promise<NoteLayoutReply | null>;
      reportTaskNote?: (data: Record<string, unknown>) => void;
      onTaskNoteStyle?: (listener: (style: NoteStyle) => void) => () => void;
      onTaskNoteTheme?: (listener: (value: { theme: Theme; duration: number }) => void) => () => void;
      onTaskNotesChanged?: (listener: (state: TaskNotesState) => void) => () => void;
      showFloatingTask?: (href: string) => Promise<boolean>;
      onTaskNoteVersion?: (listener: (version: string) => void) => () => void;
      /** Starting with the computer and headless mode (desktop/main.mjs); missing in older desktop builds. */
      startupState?: () => Promise<StartupState | null>;
      setStartAtLogin?: (on: boolean) => Promise<StartupState | null>;
      setHeadless?: (on: boolean) => Promise<StartupState | null>;
    };
  }
}

// Runs before the first paint, including when local storage is unavailable.
export const THEME_INIT_SCRIPT = `(() => {
  let theme = window.pacedMindDesktop?.initialTheme || 'dark';
  try { const saved = localStorage.getItem('${THEME_STORAGE_KEY}'); if (saved === 'light' || saved === 'dark') theme = saved; if (saved === 'system') theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'; } catch {}
  document.documentElement.dataset.theme = theme;
})();`;
