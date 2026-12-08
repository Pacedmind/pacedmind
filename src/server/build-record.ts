import "server-only";
import fs from "node:fs";
import path from "node:path";

/**
 * The checkout this desktop app was built from, as its build recorded it next to the app (scripts/build-desktop.mjs,
 * handed over by desktop/main.mjs as ORGANIZER_BUILD_FILE): the folder, its commit, whether it had uncommitted changes,
 * and the variables the build took from its environment. It's this computer's own record, which updates.ts uses to
 * build the app again; nothing in the account names a checkout. Null in a release, in `npm run dev`, or when the
 * folder no longer holds PacedMind's checkout.
 */
export interface BuildRecord {
  checkout: string;
  /** The full commit it was built at; null when the checkout had no git. */
  commit: string | null;
  dirty: boolean;
  env: Record<string, string>;
}

/** The variables a build takes from its environment, and passes on to the next one. */
const ENV = new Set(["ORGANIZER_T3_SERVER", "GOOGLE_CALENDAR_DESKTOP_CREDENTIALS", "EXECUTE_UI_DIR", "PNPM_HOME"]);

let cached: { file: string; record: BuildRecord | null } | null = null;

function read(file: string): BuildRecord | null {
  try {
    const v = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    const checkout = typeof v.checkout === "string" ? v.checkout : "";
    if (!checkout || !path.isAbsolute(checkout) || /[\u0000-\u001f"]/.test(checkout)) return null;
    // Still PacedMind's checkout: its package and the scripts that build it.
    const pkg = JSON.parse(fs.readFileSync(path.join(checkout, "package.json"), "utf8")) as { name?: unknown };
    if (pkg.name !== "organizer" || !fs.existsSync(path.join(checkout, "scripts", "build-desktop.mjs"))
      || !fs.existsSync(path.join(checkout, "scripts", "desktop-continue.mjs")) || !fs.existsSync(path.join(checkout, ".git"))) {
      return null;
    }
    const env: Record<string, string> = {};
    if (v.env && typeof v.env === "object") {
      for (const [k, x] of Object.entries(v.env as Record<string, unknown>)) {
        if (ENV.has(k) && typeof x === "string" && x.length <= 1000 && !/[\u0000-\u001f]/.test(x)) env[k] = x;
      }
    }
    const commit = typeof v.commit === "string" && /^[0-9a-f]{40}$/.test(v.commit) ? v.commit : null;
    return { checkout: path.resolve(checkout), commit, dirty: v.dirty === true, env };
  } catch {
    return null;
  }
}

/** This app's build record, read once per file (the app is replaced, not changed, when it updates). */
export function buildRecord(): BuildRecord | null {
  const file = process.env.ORGANIZER_BUILD_FILE?.trim();
  if (!file || !path.isAbsolute(file)) return null;
  if (cached?.file !== file) cached = { file, record: read(file) };
  return cached.record;
}

/** The commit this app was built at, shortened, with ".dirty" when it had uncommitted changes: "124712d.dirty". */
export function buildTag(): string | null {
  const r = buildRecord();
  return r?.commit ? `${r.commit.slice(0, 7)}${r.dirty ? ".dirty" : ""}` : null;
}
