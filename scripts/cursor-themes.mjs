// Builds PacedMind's agent cursors for Cua Driver, one per agent in its color, into src/server/execute/cursor-themes.ts,
// which the app installs next to the driver (src/server/execute/computer.ts):
//   npm run cursor-themes [-- <path to cua-driver>]
// It needs Python 3 (scripts/cursor-theme.py draws them as dotLottie archives) and Cua Driver, which checks and
// compiles them: the one given, else one PacedMind downloaded (this checkout's data folder, then the desktop app's).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const AGENTS = ["claude", "codex"];
const exe = process.platform === "win32" ? "cua-driver.exe" : "cua-driver";

function findDriver() {
  const given = process.argv[2] || process.env.CUA_DRIVER;
  if (given) return given;
  const appData = process.platform === "win32"
    ? path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "Organizer", "data")
    : path.join(os.homedir(), "Library", "Application Support", "Organizer", "data");
  for (const dir of [path.join(root, "data", "cua-driver"), path.join(appData, "cua-driver")]) {
    if (!fs.existsSync(dir)) continue;
    for (const version of fs.readdirSync(dir).sort().reverse()) {
      const file = path.join(dir, version, exe);
      if (fs.existsSync(file)) return file;
    }
  }
  throw new Error("No Cua Driver found: turn on computer use in the app once, or pass the driver's path.");
}

function python() {
  for (const cmd of process.platform === "win32" ? ["python", "py", "python3"] : ["python3", "python"]) {
    try {
      execFileSync(cmd, ["--version"], { stdio: "ignore" });
      return cmd;
    } catch {}
  }
  throw new Error("Python 3 is needed to draw the cursors.");
}

const driver = findDriver();
const py = python();
const env = { ...process.env, CUA_DRIVER_RS_UPDATE_CHECK: "0", CUA_DRIVER_RS_TELEMETRY_ENABLED: "0" };
const work = fs.mkdtempSync(path.join(os.tmpdir(), "pacedmind-cursors-"));
const themes = {};
try {
  for (const agent of AGENTS) {
    const source = path.join(work, `${agent}.lottie`);
    const built = path.join(work, `${agent}.cua-theme`);
    execFileSync(py, ["-I", path.join(root, "scripts", "cursor-theme.py"), "--agent", agent, "--output", source], { stdio: "ignore" });
    console.log(execFileSync(driver, ["cursor-theme", "validate", source], { env, encoding: "utf8" }).trim());
    execFileSync(driver, ["cursor-theme", "build", source, "--output", built], { env, stdio: "ignore" });
    themes[agent] = { id: `com.pacedmind.cursor.${agent}`, data: fs.readFileSync(built).toString("base64") };
  }
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}

const out = path.join(root, "src", "server", "execute", "cursor-themes.ts");
fs.writeFileSync(out, `// Made by \`npm run cursor-themes\` (scripts/cursor-themes.mjs, drawn by scripts/cursor-theme.py): don't edit.

/** PacedMind's agent cursors for Cua Driver, one per agent in its color: compiled \`.cua-theme\` files, in base64. */
export const CURSOR_THEMES = {
${AGENTS.map((agent) => `  ${agent}: {\n    id: ${JSON.stringify(themes[agent].id)},\n    data: ${JSON.stringify(themes[agent].data)},\n  },`).join("\n")}
} as const;
`);
console.log(`Wrote ${path.relative(root, out)}`);
