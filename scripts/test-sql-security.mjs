// npm run test:sql. No Docker, credentials, network or persisted database are used.
// See supabase/tests/auth-fixture.sql for the intentionally limited Auth fixture contract.
import { PGlite } from "@electric-sql/pglite";
import { readFile, readdir } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const read = (relative) => readFile(new URL(relative, root), "utf8");
const db = new PGlite();

function checkLegacyResults(message) {
  if (!message.startsWith("RESULTS (rolled back)\n") || /\b(?:FAIL|ERROR)\b/.test(message)) {
    throw new Error(message);
  }
  // The original SQL suite rolls back with an exception carrying observations. Check EVERY
  // `(want ...)`, including multiple expectations on one line and expected error codes.
  const expected = [...message.matchAll(/(\S+) \(want ([^)]+)\)/g)];
  const markers = [...message.matchAll(/\(want /g)].length;
  if (expected.length !== markers || markers < 100 || !message.includes("13b account rows left=0 (want 0)")) {
    throw new Error("The legacy SQL suite returned incomplete or unrecognized results.");
  }
  for (const [observation, token, want] of expected) {
    const actual = token.includes("=") ? token.slice(token.lastIndexOf("=") + 1) : token;
    if (actual !== want) throw new Error(`SQL security regression: ${observation}`);
  }
  const lines = message.trim().split("\n").filter((line) => /^\d/.test(line));
  return `${lines.length} result lines; ${expected.length} expected values matched; no FAIL/ERROR`;
}

try {
  await db.exec(await read("supabase/tests/auth-fixture.sql"));
  const migrations = (await readdir(new URL("supabase/migrations/", root))).filter((name) => name.endsWith(".sql")).sort();
  for (const name of migrations) {
    try {
      await db.exec(await read(`supabase/migrations/${name}`));
    } catch (error) {
      throw new Error(`Migration ${name} failed: ${error.message}`, { cause: error });
    }
  }
  console.log(`Applied ${migrations.length} migrations to isolated PostgreSQL WASM.`);

  let legacyResult;
  try {
    await db.exec(await read("supabase/tests/security.sql"));
  } catch (error) {
    legacyResult = checkLegacyResults(error.message);
  }
  if (!legacyResult) throw new Error("security.sql did not produce its rollback result.");
  console.log(`security.sql: ${legacyResult}.`);

  await db.exec(await read("supabase/tests/optional_mfa.sql"));
  console.log("optional_mfa.sql: all assertions passed; fixtures rolled back.");
  await db.exec(await read("supabase/tests/task_notes.sql"));
  console.log("task_notes.sql: display ownership, queue isolation, agent scope, delivery and quota assertions passed; fixtures rolled back.");
  await db.exec(await read("supabase/tests/hidden_projects.sql"));
  await db.exec(await read("supabase/tests/google_calendar.sql"));
  console.log("google_calendar.sql: account isolation, agent denial, CAS and reset safety passed.");
  console.log("hidden_projects.sql: visibility, account isolation, preserved tasks and copy restoration passed; fixtures rolled back.");
  await db.exec(await read("supabase/tests/workspaces.sql"));
  console.log("workspaces.sql: membership isolation, invitations, domains, roles, keys, assignees, billing, leaving, account deletion, copies and webhooks passed; fixtures rolled back.");
  await db.exec(await read("supabase/tests/work_email.sql"));
  console.log("work_email.sql: proof access, rate limits, replay, expiry, team admission and private areas passed.");
  await db.exec(await read("supabase/tests/execute_pairing.sql"));
  console.log("execute_pairing.sql: share and thread-area reports, fresh codes, the two computers alone, answered once, quotas and the network passed.");
  await db.exec(await read("supabase/tests/update_requests.sql"));
  console.log("update_requests.sql: fresh codes, the computer asked alone, started and finished once, withdrawing, quotas and accounts passed.");
  await db.exec(await read("supabase/tests/agent_session_control.sql"));
  console.log("agent_session_control.sql: continue and stop requests, the agent's name, recovery and agents' answers passed.");
  await db.exec(await read("supabase/tests/agent_scopes.sql"));
  console.log("agent_scopes.sql: read-only, plan and computers access, the computers picked, unused connections, allowing and changing passed.");
  await db.exec(await read("supabase/tests/area_computer.sql"));
  console.log("area_computer.sql: an area's computer, personal and of the same account, and a computer's homes for areas passed.");
  await db.exec(await read("supabase/tests/shared_task_people.sql"));
  console.log("shared_task_people.sql: creator integrity, avatar choices and team isolation passed.");
  await db.exec(await read("supabase/tests/notes.sql"));
  console.log("notes.sql: account isolation, references, links to tasks, agents' notes, read-only agents, leaving a workspace and the limit passed.");
  const { rows } = await db.query("select count(*)::int as accounts from auth.users");
  if (rows[0].accounts !== 0) throw new Error("SQL test fixtures were not rolled back.");
  console.log("Auth HTTP/OAuth integration and hosted security advisors still require a Supabase test stack.");
} finally {
  await db.close();
}
