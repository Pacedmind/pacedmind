#!/usr/bin/env node
// Execute's UI and engine: PacedMind's fork of T3 Code's web app, and T3's own server (MIT, github.com/pingdotgg/t3code).
//
// The fork is T3's own source at the commit in execute-ui/UPSTREAM plus one patch, execute-ui/pacedmind.patch.
// This script builds it in a checkout of its own, outside this repository (T3 is a pnpm monorepo of its own):
//
//   npm run execute-ui -- setup --from <a T3 checkout or its git URL>   clone, check out UPSTREAM, apply the patch, install
//   npm run execute-ui -- save                                          write the checkout's changes back into the patch
//   npm run execute-ui -- build                                         build the web app into execute-ui/dist
//   npm run execute-ui -- engine                                        build T3's server (apps/server/dist/bin.mjs there)
//   npm run execute-ui -- ensure                                        all of it, only what UPSTREAM or the patch changed
//
// `npm run desktop` runs ensure (ensureExecute below) and records the server it built in the app it installs, so the
// UI and the engine always come from the same T3 commit as the contracts in src/server/execute/t3. ensure never
// throws away work in the checkout: changes that aren't in the patch stop it until they're saved or set back.
//
// Work on the fork in the checkout (setup prints where it is), then save and build. --dir picks another checkout
// folder (or EXECUTE_UI_DIR); the default is ~/.pacedmind/t3code. It has to stay: the installed app runs T3's server
// from it. pnpm comes from the PATH, else through npx at the version T3's package.json names.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const here = path.join(root, "execute-ui");
const patchFile = path.join(here, "pacedmind.patch");
const distOut = path.join(here, "dist");
// What the UI in execute-ui/dist and the server were built from.
const distStamp = path.join(distOut, ".source");
const serverStamp = (dir) => path.join(dir, "apps", "server", "dist", ".pacedmind-source");
// What setup last left in the checkout, inside .git so the checkout's own clean never removes it.
const setupStamp = (dir) => path.join(dir, ".git", "pacedmind-execute.json");

export const defaultDir = () => path.resolve(process.env.EXECUTE_UI_DIR || path.join(os.homedir(), ".pacedmind", "t3code"));
/** T3's server in a checkout, which `ORGANIZER_T3_SERVER` can name (src/server/execute/engine.ts runs it with Node). */
export const serverBin = (dir = defaultDir()) => path.join(dir, "apps", "server", "dist", "bin.mjs");

const upstream = Object.fromEntries(
  fs.readFileSync(path.join(here, "UPSTREAM"), "utf8").split(/\r?\n/).filter(Boolean).map((l) => l.split(/\s+/, 2)),
);
if (!/^[0-9a-f]{40}$/.test(upstream.commit ?? "")) throw new Error("execute-ui/UPSTREAM needs a full commit id.");

const isWin = process.platform === "win32";
const sha = (text) => createHash("sha256").update(text).digest("hex");
const readPatch = () => (fs.existsSync(patchFile) ? fs.readFileSync(patchFile, "utf8") : "");
/** Upstream's commit and the patch: what a checkout, a UI build or a server build comes from. */
const sourceKey = () => sha(`${upstream.commit}\n${readPatch()}`);
const readText = (file) => {
  try {
    return fs.readFileSync(file, "utf8").trim();
  } catch {
    return null;
  }
};

function run(file, args, opts = {}) {
  console.log(`> ${file} ${args.join(" ")}`);
  // pnpm, corepack and vp are .cmd shims on Windows, which only a shell can start.
  return execFileSync(file, args, { stdio: "inherit", shell: isWin && !/git(\.exe)?$/.test(file), ...opts });
}
const git = (dir, ...args) => run("git", ["-C", dir, ...args]);
const gitOut = (dir, ...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", maxBuffer: 1 << 30 });

let pnpmCommand;
/**
 * pnpm from the PATH, else the version T3's package.json names through npx (corepack can't start pnpm 12 and later,
 * which ship a native binary).
 */
function pnpm(dir, args, opts = {}) {
  if (!pnpmCommand) {
    try {
      execFileSync("pnpm", ["--version"], { stdio: "ignore", shell: isWin });
      pnpmCommand = ["pnpm"];
    } catch {
      const named = readText(path.join(defaultRoot(dir), "package.json"));
      const version = named && JSON.parse(named).packageManager?.match(/^pnpm@([^+]+)/)?.[1];
      pnpmCommand = ["npx", "--yes", `pnpm@${version ?? "latest"}`];
    }
  }
  const [file, ...pre] = pnpmCommand;
  return run(file, [...pre, ...args], { cwd: dir, ...opts, env: { ...process.env, ...opts.env } });
}
/** The checkout a folder inside it belongs to. */
function defaultRoot(dir) {
  for (let d = dir; ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, ".git")) || path.dirname(d) === d) return d;
  }
}

/** The web app and T3's server, with what they need, nothing else of T3's monorepo. */
const install = (dir) =>
  pnpm(dir, ["install", "--frozen-lockfile", "--filter", "@t3tools/web...", "--filter", "t3...", "--filter", "@t3tools/monorepo"]);

/** The checkout's changes from `commit`, as save writes them into the patch. New files count too. */
function changesFrom(dir, commit) {
  git(dir, "add", "--intent-to-add", "--all", ".");
  // The same format whatever the user's git config says, so a patch reads the same on every computer.
  return gitOut(dir, "-c", "diff.noprefix=false", "-c", "diff.mnemonicPrefix=false", "diff", "--no-ext-diff", "--no-color", "--binary", commit);
}
const readSetup = (dir) => {
  try {
    return JSON.parse(readText(setupStamp(dir)) ?? "null");
  } catch {
    return null;
  }
};

export function setup(dir = defaultDir(), from = upstream.repo) {
  if (!fs.existsSync(path.join(dir, ".git"))) {
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    run("git", ["clone", "--no-checkout", from, dir]);
  } else {
    run("git", ["-C", dir, "fetch", from, upstream.commit]);
  }
  git(dir, "checkout", "--force", "--detach", upstream.commit);
  // Back to upstream exactly, keeping the installed packages and builds.
  git(dir, "clean", "-fdq", "-e", "node_modules");
  const patch = readPatch();
  if (patch) git(dir, "apply", "--whitespace=nowarn", patchFile);
  install(dir);
  // What it applied, and how the checkout looks then, so ensure can tell it apart from work on the fork.
  const tree = sha(changesFrom(dir, upstream.commit));
  fs.writeFileSync(setupStamp(dir), JSON.stringify({ commit: upstream.commit, patch: sha(patch), tree }));
  console.log(`\nThe fork's checkout: ${dir}\nChange it there, then: npm run execute-ui -- save && npm run execute-ui -- build`);
}

export function save(dir = defaultDir()) {
  const patch = changesFrom(dir, upstream.commit);
  fs.writeFileSync(patchFile, patch);
  const files = patch.match(/^diff --git /gm)?.length ?? 0;
  console.log(`Saved ${files} changed file${files === 1 ? "" : "s"} to ${path.relative(root, patchFile)}.`);
}

export function build(dir = defaultDir()) {
  const web = path.join(dir, "apps", "web");
  if (!fs.existsSync(web)) throw new Error(`No checkout at ${dir}: run setup first.`);
  pnpm(web, ["exec", "vp", "build"], {
    env: { T3CODE_WEB_BASE: "/execute-app/", T3CODE_WEB_SOURCEMAP: "false", T3CODE_BUILT_DEV: "" },
  });
  fs.rmSync(distOut, { recursive: true, force: true });
  fs.cpSync(path.join(web, "dist"), distOut, { recursive: true });
  fs.writeFileSync(distStamp, sourceKey());
  console.log(`Built into ${path.relative(root, distOut)}.`);
}

/** T3's server, run by PacedMind's own (engine.ts). Its web client isn't bundled: PacedMind serves the fork's. */
export function engine(dir = defaultDir()) {
  const server = path.join(dir, "apps", "server");
  if (!fs.existsSync(server)) throw new Error(`No checkout at ${dir}: run setup first.`);
  pnpm(server, ["exec", "vp", "pack"]);
  if (!fs.existsSync(serverBin(dir))) throw new Error(`T3's server build left no ${serverBin(dir)}.`);
  fs.writeFileSync(serverStamp(dir), sourceKey());
  console.log(`T3's server: ${serverBin(dir)}`);
}

/**
 * Brings the checkout to UPSTREAM and the patch, then builds the UI and (with `server`) T3's server where what they
 * were built from changed. Returns the server's path, or null without `server`.
 */
export function ensureExecute({ dir = defaultDir(), server = true } = {}) {
  const key = sourceKey();
  if (!fs.existsSync(path.join(dir, ".git"))) {
    setup(dir);
  } else {
    const head = gitOut(dir, "rev-parse", "HEAD").trim();
    const patch = readPatch();
    const last = readSetup(dir);
    const changes = head === last?.commit || head === upstream.commit ? changesFrom(dir, head) : null;
    // As setup left it: nobody worked on the fork since.
    const untouched = last && head === last.commit && sha(changes) === last.tree;
    if (untouched && last.commit === upstream.commit && last.patch === sha(patch)) {
      if (!fs.existsSync(path.join(dir, "apps", "server", "node_modules"))) install(dir); // Set up for the UI alone.
    } else if (untouched) {
      setup(dir); // UPSTREAM or the patch moved on: set it back and apply them again.
    } else if (head === upstream.commit && changes === patch) {
      // Work on the fork, saved into the patch: the checkout already is what the patch says.
      install(dir);
      fs.writeFileSync(setupStamp(dir), JSON.stringify({ commit: head, patch: sha(patch), tree: sha(changes) }));
    } else {
      throw new Error(
        `Execute's checkout ${dir} has changes that aren't in execute-ui/pacedmind.patch. ` +
        "Save them (npm run execute-ui -- save) or set it back (npm run execute-ui -- setup), then build again.",
      );
    }
  }
  const uiBuilt = readText(distStamp) === key && fs.existsSync(path.join(distOut, "index.html"));
  if (!uiBuilt) build(dir);
  else console.log("  Execute's UI is up to date.");
  if (!server) return null;
  const serverBuilt = readText(serverStamp(dir)) === key && fs.existsSync(serverBin(dir));
  if (!serverBuilt) engine(dir);
  else console.log("  T3's server is up to date.");
  return serverBin(dir);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, ...rest] = process.argv.slice(2);
  const option = (name) => {
    const i = rest.indexOf(`--${name}`);
    return i >= 0 ? rest[i + 1] : undefined;
  };
  const dir = option("dir") ? path.resolve(option("dir")) : defaultDir();
  const commands = {
    setup: () => setup(dir, option("from") ?? upstream.repo),
    save: () => save(dir),
    build: () => build(dir),
    engine: () => engine(dir),
    ensure: () => ensureExecute({ dir }),
  };
  if (!commands[command]) {
    console.error("Usage: npm run execute-ui -- setup [--from <T3 checkout>] | save | build | engine | ensure   [--dir <checkout folder>]");
    process.exit(1);
  }
  commands[command]();
}
