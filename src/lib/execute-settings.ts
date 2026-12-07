import type { AreaIcon } from "./area-icons";

/**
 * Execute's settings (its T3 Code fork's own pages, /settings/<slug> in its app) as pages of PacedMind's Settings,
 * /settings/execute-<slug>: the Execute group of Settings' menu, in T3's order. The page shows Execute's settings
 * frame (settings-frame.tsx), whose app opens that page without its own menu; the Execute page's gear opens them
 * here too (the fork's pacedmind.ts). Voice and SnapShots aren't here: the frame has no microphone and no T3 desktop
 * app to take snapshots with.
 */
export const EXECUTE_SETTINGS = [
  { group: 0, slug: "general", label: "General", icon: "settings" },
  { group: 0, slug: "appearance", label: "Appearance", icon: "palette" },
  { group: 0, slug: "chat", label: "Chat", icon: "message-square" },
  { group: 0, slug: "diffs", label: "Diffs & pull requests", icon: "git-pull-request" },
  { group: 0, slug: "keybindings", label: "Keybindings", icon: "keyboard" },
  { group: 1, slug: "providers", label: "Providers", icon: "bot" },
  { group: 1, slug: "threads", label: "Threads", icon: "messages-square" },
  { group: 1, slug: "browser", label: "Browser", icon: "globe" },
  { group: 1, slug: "devices", label: "Devices", icon: "smartphone" },
  { group: 1, slug: "scheduled-tasks", label: "Scheduled tasks", icon: "alarm-clock" },
  { group: 2, slug: "projects", label: "Projects", icon: "layout-dashboard" },
  { group: 2, slug: "source-control", label: "Source control", icon: "git-branch" },
  { group: 2, slug: "worktrees", label: "Worktrees", icon: "folder-open" },
  { group: 3, slug: "connections", label: "Environments", icon: "server" },
  { group: 3, slug: "access", label: "Sharing & access", icon: "shield-check" },
  { group: 4, slug: "maintenance", label: "Maintenance", icon: "wrench" },
  { group: 4, slug: "labs", label: "Labs", icon: "flask-conical" },
  { group: 4, slug: "about", label: "Version and licenses", icon: "scroll-text" },
  { group: 4, slug: "archived", label: "Archive", icon: "archive" },
] as const satisfies readonly { group: number; slug: string; label: string; icon: AreaIcon }[];

export type ExecuteSettingsSlug = (typeof EXECUTE_SETTINGS)[number]["slug"];
export type ExecuteSettingsSection = `execute-${ExecuteSettingsSlug}`;

/** The headings of the Execute part's groups, by `group` above; the first and last have none, as in T3's menu. */
export const EXECUTE_SETTINGS_GROUPS = [null, "Agents", "Code", "Connections", null] as const;

// Pages of Execute's settings that its menu reaches through another: they show under that one here.
const DETAIL_PARENTS: Record<string, ExecuteSettingsSlug> = { diagnostics: "maintenance", "open-source-licenses": "about" };

const SLUGS = new Set<string>(EXECUTE_SETTINGS.map((p) => p.slug));

export const isExecuteSettings = (section: string | null | undefined): section is ExecuteSettingsSection =>
  !!section && section.startsWith("execute-") && SLUGS.has(section.slice("execute-".length));

export const executeSettingsSlug = (section: ExecuteSettingsSection) => section.slice("execute-".length) as ExecuteSettingsSlug;

const T3_PATH = /^\/settings\/([a-z0-9-]+)(?:[?#].*)?$/;

/** A settings address of Execute's app (/settings/diagnostics?project=…#anchor) must look like one, nothing else. */
export const isExecuteSettingsHref = (href: unknown): href is string => typeof href === "string" && href.length <= 500 && T3_PATH.test(href);

/** The page of Settings' menu that shows this address of Execute's app: its own, its menu's parent, else General. */
export function executeSettingsPageOf(href: string): ExecuteSettingsSlug {
  const slug = T3_PATH.exec(href)?.[1] ?? "general";
  return SLUGS.has(slug) ? (slug as ExecuteSettingsSlug) : DETAIL_PARENTS[slug] ?? "general";
}

/**
 * The address in Settings for an address of Execute's settings: /settings/execute-<page>, with the exact address in
 * `at` when it's not the page itself (a detail page, a scope or an anchor).
 */
export function settingsHrefFor(href: string): string {
  const page = executeSettingsPageOf(href);
  const plain = `/settings/${page}`;
  return `/settings/execute-${page}${href === plain ? "" : `?at=${encodeURIComponent(href)}`}`;
}
