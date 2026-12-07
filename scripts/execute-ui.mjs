#!/usr/bin/env node
// Execute's UI: PacedMind's fork of T3 Code's web app (MIT, github.com/pingdotgg/t3code).
//
// The fork is T3's own source at the commit in execute-ui/UPSTREAM plus one patch, execute-ui/pacedmind.patch.
// This script builds it in a checkout of its own, outside this repository (T3 is a pnpm monorepo of its own):
//
//   npm run execute-ui -- setup --from <a T3 checkout or its git URL>   clone, check out UPSTREAM, apply the patch, install
//   npm run execute-ui -- save                                          write the checkout's changes back into the patch
//   npm run execute-ui -- build                                         build the web app into execute-ui/dist
//
// Work on the fork in the checkout (setup prints where it is), then save and build. --dir picks another checkout
// folder; the default is pacedmind-execute-ui in the system's temporary folder.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const here = path.join(root, "execute-ui");
const patchFile = path.join(here, "pacedmind.patch");
const distOut = path.join(here, "dist");

const [command, ...rest] = process.argv.slice(2);
const option = (name) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? rest[i + 1] : undefined;
};
const dir = path.resolve(option("dir") ?? process.env.EXECUTE_UI_DIR ?? path.join(os.tmpdir(), "pacedmind-execute-ui"));

const upstream = Object.fromEntries(
  fs.readFileSync(path.join(here, "UPSTREAM"), "utf8").split(/\r?\n/).filter(Boolean).map((l) => l.split(/\s+/, 2)),
);
if (!/^[0-9a-f]{40}$/.test(upstream.commit ?? "")) throw new Error("execute-ui/UPSTREAM needs a full commit id.");

const isWin = process.platform === "win32";
function run(file, args, opts = {}) {
  console.log(`> ${file} ${args.join(" ")}`);
  // pnpm and vp are .cmd shims on Windows, which only a shell can start.
  return execFileSync(file, args, { stdio: "inherit", shell: isWin && !/git(\.exe)?$/.test(file), ...opts });
}
const git = (...args) => run("git", ["-C", dir, ...args]);
const gitOut = (...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", maxBuffer: 1 << 30 });

function setup() {
  const from = option("from") ?? upstream.repo;
  if (!fs.existsSync(path.join(dir, ".git"))) {
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    run("git", ["clone", "--no-checkout", from, dir]);
  } else {
    run("git", ["-C", dir, "fetch", from, upstream.commit]);
  }
  git("checkout", "--force", "--detach", upstream.commit);
  // Back to upstream exactly, keeping the installed packages and builds.
  git("clean", "-fdq", "-e", "node_modules");
  if (fs.existsSync(patchFile) && fs.statSync(patchFile).size > 0) git("apply", "--whitespace=nowarn", patchFile);
  run("pnpm", ["install", "--frozen-lockfile", "--filter", "@t3tools/web...", "--filter", "@t3tools/monorepo"], { cwd: dir });
  console.log(`\nThe fork's checkout: ${dir}\nChange it there, then: npm run execute-ui -- save && npm run execute-ui -- build`);
}

function save() {
  // New files too: mark them for the diff without staging their content.
  git("add", "--intent-to-add", "--all", ".");
  const patch = gitOut("diff", "--binary", upstream.commit);
  fs.writeFileSync(patchFile, patch);
  const files = patch.match(/^diff --git /gm)?.length ?? 0;
  console.log(`Saved ${files} changed file${files === 1 ? "" : "s"} to ${path.relative(root, patchFile)}.`);
}

function build() {
  const web = path.join(dir, "apps", "web");
  if (!fs.existsSync(web)) throw new Error(`No checkout at ${dir}: run setup first.`);
  run("vp", ["build"], {
    cwd: web,
    env: { ...process.env, T3CODE_WEB_BASE: "/execute-app/", T3CODE_WEB_SOURCEMAP: "false", T3CODE_BUILT_DEV: "" },
  });
  fs.rmSync(distOut, { recursive: true, force: true });
  fs.cpSync(path.join(web, "dist"), distOut, { recursive: true });
  console.log(`Built into ${path.relative(root, distOut)}.`);
}

const commands = { setup, save, build };
if (!commands[command]) {
  console.error("Usage: npm run execute-ui -- setup [--from <T3 checkout>] | save | build   [--dir <checkout folder>]");
  process.exit(1);
}
commands[command]();
