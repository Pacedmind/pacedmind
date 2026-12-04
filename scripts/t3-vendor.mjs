#!/usr/bin/env node
// Copies the parts of T3 Code (MIT, github.com/pingdotgg/t3code) that PacedMind's server needs to talk to T3's
// server: its wire contracts and the client reducer that applies its shell events. They go to
// src/server/execute/t3/, server-only, with T3's license and the commit they came from.
//
//   npm run t3:vendor -- <path to a T3 Code checkout>
//
// Vendor from the checkout Execute's UI builds in (npm run execute-ui -- setup), so both sides speak the same
// version. The copy is never edited by hand: change PacedMind's side (src/server/execute/*.ts) or vendor again.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const from = process.argv[2];
if (!from) {
  console.error("Usage: npm run t3:vendor -- <path to a T3 Code checkout>");
  process.exit(1);
}
const root = path.resolve(from);
const out = path.resolve(import.meta.dirname, "..", "src", "server", "execute", "t3");
const git = (...args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
const commit = git("rev-parse", "HEAD");
const tag = (() => { try { return git("describe", "--tags", "--abbrev=0"); } catch { return null; } })();
const dirty = git("status", "--porcelain", "--", "packages/contracts", "packages/shared", "packages/client-runtime") !== "";

// What is copied, and where to.
const files = [
  ...fs.readdirSync(path.join(root, "packages/contracts/src"))
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .map((f) => [`packages/contracts/src/${f}`, `contracts/${f}`]),
  ["packages/client-runtime/src/state/shellReducer.ts", "client-runtime/shellReducer.ts"],
];

// T3's package imports, as paths inside the copy.
function rewrite(text, dest) {
  const rel = (target) => {
    let p = path.relative(path.dirname(path.join(out, dest)), path.join(out, target)).replaceAll("\\", "/");
    return p.startsWith(".") ? p : `./${p}`;
  };
  return text
    .replace(/from "@t3tools\/contracts"/g, `from "${rel("contracts/index.ts")}"`)
    .replace(/from "@t3tools\/contracts\/(settings|relay)"/g, (_, m) => `from "${rel(`contracts/${m}.ts`)}"`)
    .replace(/from "@t3tools\/shared\/([\w-]+)"/g, (_, m) => `from "${rel(`shared/${m}.ts`)}"`);
}

fs.rmSync(out, { recursive: true, force: true });
for (const [src, dest] of files) {
  const text = fs.readFileSync(path.join(root, src), "utf8");
  const target = path.join(out, dest);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const header = `// Vendored from T3 Code (MIT, see LICENSE here), ${src} at ${commit.slice(0, 10)}. Don't edit: npm run t3:vendor.\n`;
  fs.writeFileSync(target, header + rewrite(text, dest));
}
// What's left pointing at T3's other packages would fail at build time: say so now.
const leftover = files.flatMap(([, dest]) => {
  const text = fs.readFileSync(path.join(out, dest), "utf8");
  return [...text.matchAll(/from "(@t3tools\/[^"]+)"/g)].map((m) => `${dest}: ${m[1]}`);
});
fs.copyFileSync(path.join(root, "LICENSE"), path.join(out, "LICENSE"));
fs.writeFileSync(path.join(out, "SOURCE.md"), [
  "# T3 Code, vendored",
  "",
  "Copied by `scripts/t3-vendor.mjs` from a checkout of https://github.com/pingdotgg/t3code (MIT, `LICENSE`).",
  "T3 Code and its names and logos are T3 Tools Inc.'s trademarks: PacedMind doesn't show them.",
  "",
  `- Commit: ${commit}${tag ? ` (${tag})` : ""}${dirty ? ", with local changes in these packages" : ""}`,
  `- Server version it talks to: ${JSON.parse(fs.readFileSync(path.join(root, "apps/server/package.json"), "utf8")).version}`,
  `- Files: ${files.length}`,
  "",
].join("\n"));
console.log(`Copied ${files.length} files from ${commit.slice(0, 10)}${tag ? ` (${tag})` : ""} to ${path.relative(process.cwd(), out)}.`);
if (leftover.length) {
  console.error(`Still importing other T3 packages:\n  ${leftover.join("\n  ")}`);
  process.exit(1);
}
