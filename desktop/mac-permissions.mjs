// What macOS lets PacedMind do for Execute's agents, and asking for it once, up front. Computer use (Cua Driver)
// runs as PacedMind's child, so macOS checks PacedMind's own permissions, and the driver never asks by itself:
// without Accessibility an agent can see the screen but not click or type. Only the person (or an MDM profile) can
// switch these on, so the app shows what's missing when it opens, and each button puts PacedMind in the list and
// opens the right pane of System Settings.
import { desktopCapturer, shell, systemPreferences } from "electron";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const MAC = process.platform === "darwin";
const PANE = "x-apple.systempreferences:com.apple.preference.security";
const PANES = {
  accessibility: `${PANE}?Privacy_Accessibility`,
  screen: `${PANE}?Privacy_ScreenCapture`,
  disk: `${PANE}?Privacy_AllFiles`,
  apps: `${PANE}?Privacy_AppBundles`,
};

/**
 * Whether PacedMind has Full Disk Access: only an app that has it may open the user's own permission database, and
 * trying never shows a prompt. Null when that can't be told.
 */
function fullDiskAccess() {
  try {
    fs.closeSync(fs.openSync(path.join(os.homedir(), "Library", "Application Support", "com.apple.TCC", "TCC.db"), "r"));
    return true;
  } catch (error) {
    return error?.code === "EPERM" || error?.code === "EACCES" ? false : null;
  }
}

/**
 * Accessibility and Screen Recording (computer use needs both), and the optional Full Disk Access and App Management
 * (updating or replacing apps in Applications), which macOS never says: always null. Null off macOS.
 */
export function macPermissions() {
  if (!MAC) return null;
  return {
    accessibility: systemPreferences.isTrustedAccessibilityClient(false),
    screen: systemPreferences.getMediaAccessStatus("screen") === "granted",
    disk: fullDiskAccess(),
    apps: null,
  };
}

/**
 * Asks for one: puts PacedMind in that list in System Settings (the system shows its own dialog the first time) and
 * opens the pane with its switch. App Management has no way in: there you add PacedMind with +. Returns what
 * PacedMind has now.
 */
export async function requestMacPermission(kind) {
  if (!MAC || !Object.hasOwn(PANES, kind)) return macPermissions();
  const now = macPermissions();
  if (now[kind] === true) return now;
  if (kind === "accessibility") systemPreferences.isTrustedAccessibilityClient(true);
  if (kind === "screen" && systemPreferences.getMediaAccessStatus("screen") === "not-determined") {
    // Asking for a picture of the screen is what adds an app to the list.
    await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 1, height: 1 } }).catch(() => {});
  }
  await shell.openExternal(PANES[kind]).catch(() => {});
  return macPermissions();
}
