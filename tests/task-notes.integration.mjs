import { app, BrowserWindow, ipcMain, session } from "electron";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes, createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createTaskWindows } from "../desktop/task-windows.mjs";
import { nodeExecutable } from "../desktop/node-executable.mjs";
import { registerTaskNoteControls } from "../desktop/task-note-controls.mjs";
import { createTaskNoteOpener } from "../desktop/task-note-opener.mjs";

const root = path.resolve(import.meta.dirname, "..");
fs.mkdirSync(path.join(root, "dist"), { recursive: true });
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "pacedmind-note-check-"));
const dirs = Object.fromEntries(["data", "home", "appdata", "claude", "codex", "electron"].map((d) => [d, path.join(temp, d)]));
for (const dir of Object.values(dirs)) fs.mkdirSync(dir, { recursive: true });
const key = randomBytes(32).toString("base64url");
const ownerToken = `pm_${randomBytes(32).toString("hex")}`;
const limitedToken = `pm_${randomBytes(32).toString("hex")}`;
const limitedSession = "11111111-1111-4111-8111-111111111111";
fs.writeFileSync(path.join(dirs.data, "device.json"), JSON.stringify({ name: "Notes test", withoutAccount: true, importOffered: true, ownerToken,
  sessionTokens: { [createHash("sha256").update(limitedToken).digest("hex")]: { sessionId: limitedSession, taskId: 4, issuedAt: new Date().toISOString(), expires: Date.now() + 600000 } },
}));
app.setPath("userData", dirs.electron);
app.commandLine.appendSwitch("force-device-scale-factor", "1");
app.on("window-all-closed", () => {});
const origin = "http://127.0.0.1:4361";
const serverLog = fs.openSync(path.join(temp, "server.log"), "a");
const child = spawn(nodeExecutable(), [path.join(root, "node_modules/next/dist/bin/next"), "start", "-p", "4361", "-H", "127.0.0.1"], {
  cwd: root, windowsHide: true, stdio: ["pipe", serverLog, serverLog],
  env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", ORGANIZER_MODE: "desktop", ORGANIZER_DATA_KEY: "", ORGANIZER_DB: path.join(dirs.data, "organizer.db"), ORGANIZER_SEED: "empty", ORGANIZER_UI_SECRET: key,
    ORGANIZER_EXIT_WITH_PARENT: "1", USERPROFILE: dirs.home, HOME: dirs.home, APPDATA: dirs.appdata, CLAUDE_CONFIG_DIR: dirs.claude, CODEX_HOME: dirs.codex, NODE_ENV: "production" },
});
fs.closeSync(serverLog);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const headers = { "x-pacedmind-ui": key };
async function until(fn, label, ms = 25000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await sleep(200);
  }
  throw new Error(`Timed out: ${label}`);
}
let rpcId = 0;
let mcpSession;
let rpcToken = ownerToken;
async function rpc(method, params, expectError = false) {
  const response = await fetch(`${origin}/api/mcp`, { method: "POST", headers: {
    Authorization: `Bearer ${rpcToken}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream",
    ...(mcpSession ? { "Mcp-Session-Id": mcpSession } : {}),
  }, body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }) });
  if (response.headers.get("mcp-session-id")) mcpSession = response.headers.get("mcp-session-id");
  const raw = await response.text();
  const messages = raw.startsWith("{") ? [JSON.parse(raw)] : raw.split("\n").filter((l) => l.startsWith("data:")).map((l) => JSON.parse(l.slice(5)));
  const reply = messages.find((m) => m.id === rpcId);
  assert.ok(response.ok && reply && !reply.error, `MCP ${method}: ${raw}`);
  assert.equal(!!reply.result?.isError, expectError, `MCP ${method}: ${JSON.stringify(reply.result)}`);
  return reply.result;
}
const call = (name, args) => rpc("tools/call", { name, arguments: args });
const body = (win) => win.webContents.executeJavaScript("document.body.innerText");
const click = (win, label) => win.webContents.executeJavaScript(`(() => { const b = [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === ${JSON.stringify(label)} || b.textContent.trim() === ${JSON.stringify(label)}); if (!b || b.disabled) return false; b.click(); return true; })()`);
async function screenshot(win, name) {
  await win.webContents.executeJavaScript("document.fonts.ready.then(() => true)");
  await sleep(350);
  fs.writeFileSync(path.join(root, "dist", name), (await win.webContents.capturePage()).toPNG());
}
// Real Electron windows, invisible and click-through so tests never interrupt the user's desktop.
function TestWindow(options) {
  const window = new BrowserWindow({ ...options, opacity: 0, focusable: false, skipTaskbar: true });
  window.setIgnoreMouseEvents(true);
  // Production animations may adjust opacity; fixtures must remain invisible throughout.
  window.setOpacity = () => {};
  return window;
}
app.whenReady().then(async () => {
let db;
let notePoll;
try {
  await until(async () => fetch(`${origin}/api/state`, { headers }).then((r) => r.ok, () => false), "server");
  if (process.platform === "darwin") {
    const applications = execFileSync("/usr/bin/lsappinfo", ["list"], { encoding: "utf8" }).split(/(?=^\s*\d+\) )/m);
    const serverApp = applications.find((entry) => entry.includes(`pid = ${child.pid} `));
    assert.ok(!serverApp?.includes('type="Foreground"'), "The server must not add a foreground Dock icon");
    await app.dock.show();
  }
  await rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "note-check", version: "1" } });
  await call("create_task", { title: "Prepare the release checklist", agent: "codex", subtasks: ["Review the changes", "Check the installer"] });
  await call("create_task", { title: "Write the daily project update", agent: "human", repeat: "day", planned_date: "2026-10-04" });
  db = new DatabaseSync(path.join(dirs.data, "organizer.db"));
  const tasks = db.prepare("SELECT id, key, title, created_at FROM tasks ORDER BY id").all();
  assert.equal(tasks.length, 2);
  let theme = "dark";
  const preferred = new Map();
  const layouts = new Map();
  const planner = new TestWindow({ show: false, width: 1280, height: 850, webPreferences: { sandbox: true, contextIsolation: true, preload: path.join(root, "desktop/preload.cjs"), additionalArguments: ["--pacedmind-theme=dark"] } });
  const notes = createTaskWindows({ BrowserWindow: TestWindow, screen: (await import("electron")).screen, origin,
    readLayout: (scope, display) => layouts.get(`${scope}:${display}`), writeLayout: (scope, display, settings) => layouts.set(`${scope}:${display}`, settings),
    preload: path.join(root, "desktop/preload.cjs"), theme: () => ({ name: theme, background: theme === "dark" ? "#010101" : "#f5f5f6" }),
    icon: path.join(root, "desktop/icon.ico"), showMain: (url) => { void planner.loadURL(url); },
    preferredDisplay: (scope) => preferred.get(scope) ?? null, rememberDisplay: (scope, display) => preferred.set(scope, display),
    onChange: (state) => { if (!planner.isDestroyed()) planner.webContents.send("pacedmind:task-notes-changed", state); },
  });
  notes.bindPlanner(planner);
  planner.on("close", (event) => { event.preventDefault(); planner.hide(); });
  let scopeUnavailable = false;
  const readScope = async () => scopeUnavailable ? undefined : (await fetch(`${origin}/api/desktop/task-notes?scope=1`, { headers }).then((r) => r.json())).scope;
  const openNotes = createTaskNoteOpener({ ipcMain, taskWindows: notes, planner: () => planner, origin, readScope });
  registerTaskNoteControls({ ipcMain, taskWindows: notes, planner: () => planner, origin,
    readScope,
    openNotes: async (event, scope) => {
      const data = await fetch(`${origin}/api/desktop/task-notes`, { headers }).then((r) => r.json());
      assert.equal(data.scope, scope);
      return openNotes(event, data.tasks, scope);
    },
  });
  ipcMain.handle("pacedmind:float-task", (e, id, scope, createdAt) => openNotes(e, [{ id, createdAt }], scope));
  ipcMain.handle("pacedmind:close-task-note", (e) => notes.close(e));
  ipcMain.handle("pacedmind:show-floating-task", (e, href) => notes.showInPlanner(e, href));
  ipcMain.on("pacedmind:set-theme", (event, next) => { if (event.sender !== planner.webContents) return; theme = next; notes.setTheme(next, next === "light" ? "#f5f5f6" : "#010101"); });
  // Match the production main process: on Windows, notes refresh through this IPC notification.
  ipcMain.on("pacedmind:set-language", async (event, language) => {
    if (!["en", "pl"].includes(language) || event.sender !== planner.webContents || event.senderFrame !== planner.webContents.mainFrame) return;
    try { if (new URL(event.senderFrame.url).origin !== origin) return; } catch { return; }
    await session.defaultSession.cookies.set({ url: origin, name: "pm_language", value: language, sameSite: "lax", expirationDate: Date.now() / 1000 + 31536000 });
    for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed()) window.webContents.send("pacedmind:language-changed", language);
  });
  // The production main process performs this once for all notes; renderers never poll /api/state.
  let polling = false;
  let autoPoll = true;
  const pollNotes = async () => {
    if (polling || !autoPoll) return;
    polling = true;
    try {
      const r = await fetch(`${origin}/api/desktop/task-notes`, { method: "POST", headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ scope: "local", displays: notes.displays("local"), results: [], receive: false, notes: notes.tasks("local") }) });
      const state = await r.json();
      notes.updateVersions("local", state.versions);
    } finally { polling = false; }
  };
  notePoll = setInterval(() => { void pollNotes().catch(console.error); }, 1000);
  const requests = [];
  let holdLanguageRefresh = false;
  let delayedLanguageRequests = 0;
  let actionId;
  session.defaultSession.webRequest.onBeforeSendHeaders((details, callback) => {
    requests.push({ url: details.url, webContentsId: details.webContentsId, method: details.method });
    if (details.url.includes("/floating/task/")) actionId = Object.entries(details.requestHeaders).find(([name]) => name.toLowerCase() === "next-action")?.[1] ?? actionId;
    const serverRender = Object.entries(details.requestHeaders).some(([name, value]) => name.toLowerCase() === "rsc" && String(value) === "1");
    if (holdLanguageRefresh && serverRender && /\/(settings\/appearance|floating\/task\/)/.test(new URL(details.url).pathname)) {
      delayedLanguageRequests++;
      setTimeout(() => callback({ requestHeaders: details.requestHeaders }), 1500);
    } else callback({ requestHeaders: details.requestHeaders });
  });
  // Verify server rendering before renderer interaction, with the real protected server and isolated data.
  for (const language of ["pl", "en"]) {
    for (const [route, polishLabel, englishLabel] of [
      ["/today", "Dzisiaj", "Today"], ["/inbox", "Skrzynka", "Inbox"], ["/upcoming", "Nadchodzące", "Upcoming"],
      ["/calendar", "Kalendarz", "Calendar"], ["/calendar/week", "Kalendarz", "Calendar"],
      ["/timeline", "Oś czasu", "Timeline"], ["/roadmap", "Plan projektów", "Roadmap"], ["/projects", "Projekty", "Projects"],
      ["/sessions", "Sesje", "Sessions"], ["/settings/appearance", "Język", "Language"], ["/settings/planning", "Planowanie", "Planning"],
      ["/settings/computers", "Komputery", "Computers"], ["/login", "Zaloguj się", "Sign in"],
    ]) {
      const response = await fetch(origin + route, { headers: { ...headers, Cookie: `pm_language=${language}` } });
      assert.equal(response.status, 200, route);
      const html = await response.text();
      assert.match(html, new RegExp(`<html[^>]*lang="${language}"`), route);
      assert.ok(html.includes(language === "pl" ? polishLabel : englishLabel), route + " locale " + language);
      if (route === "/inbox") assert.ok(html.includes("Prepare the release checklist"), "User titles must not be translated");
    }
  }
  console.log("PASS: Polish and English protected server rendering, planner/settings/sign-in routes and unchanged user content");
  await session.defaultSession.cookies.set({ url: origin, name: "pm_ui", value: key, httpOnly: true, sameSite: "strict" });
  await planner.loadURL(`${origin}/inbox`);
  await until(() => planner.webContents.executeJavaScript("document.querySelectorAll('button[aria-label=\"Float task\"]').length === 2"), "two float buttons");
  preferred.set("local", "-99999999"); // A missing saved monitor must offer the in-app chooser even on a one-screen test host.
  assert.equal(await click(planner, "Float task"), true);
  await until(() => planner.webContents.executeJavaScript("!!document.querySelector('dialog[open]')"), "in-app screen picker");
  await screenshot(planner, "task-note-display-picker.png");
  await click(planner, "Cancel");
  await until(() => planner.webContents.executeJavaScript("!document.querySelector('dialog[open]') && !document.querySelector('button[aria-label=\"Float task\"]').disabled"), "screen choice canceled");
  assert.equal(BrowserWindow.getAllWindows().length, 1);
  assert.equal(preferred.get("local"), "-99999999");
  await click(planner, "Float task");
  await until(() => planner.webContents.executeJavaScript("!!document.querySelector('dialog[open]')"), "screen picker reopened");
  const selectedScreen = notes.displays("local").displays[0].id;
  await click(planner, `Use screen ${selectedScreen}`);
  await planner.webContents.executeJavaScript("document.querySelector('dialog input[type=checkbox]').click(); document.querySelector('dialog button[type=submit]').click()");
  await until(() => BrowserWindow.getAllWindows().length === 2, "first note");
  assert.equal(preferred.get("local"), selectedScreen);
  assert.equal(await planner.webContents.executeJavaScript("!!document.querySelector('dialog[open]')"), false);
  console.log("PASS: in-app display chooser, cancellation, disconnected saved screen and explicit local preference");
  const first = BrowserWindow.getAllWindows().find((w) => w !== planner);
  await until(async () => (await body(first)).includes(tasks[0].title), "first note content");
  assert.equal(first.isAlwaysOnTop(), true);
  assert.equal(first.getParentWindow(), null);
  await click(planner, "Float task");
  await sleep(300);
  assert.equal(BrowserWindow.getAllWindows().length, 2);
  await planner.webContents.executeJavaScript("document.querySelectorAll('button[aria-label=\"Float task\"]')[1].click()");
  await until(() => BrowserWindow.getAllWindows().length === 3, "second note");
  const second = BrowserWindow.getAllWindows().find((w) => w !== planner && w !== first);
  await until(async () => (await body(second)).includes(tasks[1].title), "second note content");
  planner.hide();
  assert.equal(first.isVisible(), true);
  assert.equal(second.isVisible(), true);
  assert.equal(second.isAlwaysOnTop(), true);
  if (process.platform === "darwin") {
    assert.equal(first.isVisibleOnAllWorkspaces(), true);
    assert.equal(second.isVisibleOnAllWorkspaces(), true);
    assert.equal(app.dock.isVisible(), true, "Task notes must not hide the planner's Dock icon");
    console.log("PASS: background server has no Dock icon; Mac notes cover Spaces and preserve the app icon");
  }
  console.log("PASS: real renderer buttons, independent topmost windows, duplicate prevention, main window hidden");
  const noteDisplay = notes.displays("local").displays.find((d) => d.openCount > 0).id;
  first.setAlwaysOnTop(false);
  first.hide();
  assert.equal(notes.show(tasks[0].id, "local", tasks[0].created_at, noteDisplay).status, "opened");
  assert.equal(first.isVisible(), true);
  assert.equal(first.isAlwaysOnTop(), true);
  first.setAlwaysOnTop(false);
  first.minimize();
  await until(() => first.isMinimized(), "minimized note");
  assert.equal(notes.show(tasks[0].id, "local", tasks[0].created_at, noteDisplay).status, "opened");
  await until(() => !first.isMinimized() && first.isVisible(), "restored note");
  assert.equal(first.isAlwaysOnTop(), true);
  assert.equal(BrowserWindow.getAllWindows().length, 3);
  console.log("PASS: hidden and minimized notes regain always-on-top when reopened, without creating duplicates");
  await until(() => planner.webContents.executeJavaScript("!!document.querySelector('button[aria-label=\"Hide task notes\"]:not(:disabled)')"), "hide notes header button");
  const beforeHide = [first, second].map((w) => w.getBounds());
  const beforeTasks = db.prepare("SELECT id, status FROM tasks ORDER BY id").all();
  scopeUnavailable = true;
  assert.equal(await click(planner, "Hide task notes"), true);
  await until(() => !first.isVisible() && !second.isVisible(), "all notes hidden from header");
  scopeUnavailable = false;
  await until(() => planner.webContents.executeJavaScript("!!document.querySelector('button[aria-label=\"Show task notes\"]:not(:disabled)')"), "show notes header button");
  assert.equal(await click(planner, "Show task notes"), true);
  await until(() => first.isVisible() && second.isVisible(), "same notes shown from header");
  assert.deepEqual([first, second].map((w) => w.getBounds()), beforeHide);
  assert.equal(BrowserWindow.getAllWindows().length, 3);
  assert.equal(await first.webContents.executeJavaScript("window.pacedMindDesktop.toggleTaskNotes()"), null);
  planner.close();
  assert.equal(first.isVisible(), false);
  assert.equal(second.isVisible(), false);
  assert.equal(planner.isDestroyed(), false);
  planner.showInactive();
  await until(() => planner.webContents.executeJavaScript("!!document.querySelector('button[aria-label=\"Show task notes\"]:not(:disabled)')"), "show notes after planner close");
  assert.equal(await click(planner, "Show task notes"), true);
  await until(() => first.isVisible() && second.isVisible(), "notes restored after planner close");
  await until(() => planner.webContents.executeJavaScript("document.querySelector('button[aria-label=\"Hide task notes\"]')?.textContent === 'Hide notes2'"), "header counts both notes");
  await screenshot(planner, "task-notes-header.png");
  assert.ok([first, second].every((w) => w.isAlwaysOnTop()));
  assert.deepEqual(db.prepare("SELECT id, status FROM tasks ORDER BY id").all(), beforeTasks);
  console.log("PASS: header hides and restores all notes, closing planner hides cards, note controls cannot toggle the group, task statuses unchanged");
  // Programmatic click() bypasses Electron's title-bar hit testing. A native click
  // reaches this control only when its rectangle is excluded from the drag region.
  assert.equal(await planner.webContents.executeJavaScript("getComputedStyle(document.querySelector('button[aria-label=\"Task note layout\"]')).getPropertyValue('-webkit-app-region')"), "no-drag", "Layout must receive mouse clicks instead of dragging the window");
  await click(planner, "Task note layout");
  await until(async () => (await body(planner)).includes("Card size"), "layout popover");
  await click(planner, "xs task notes");
  await until(() => first.webContents.executeJavaScript("document.documentElement.dataset.noteSize === 'xs' && document.querySelector('.task-note-xs').getBoundingClientRect().height > 0"), "XS title-only renderer");
  await sleep(600);
  assert.ok(first.getBounds().height < 100);
  assert.equal(await first.webContents.executeJavaScript("document.querySelector('.task-note-content').getClientRects().length"), 0);
  await screenshot(first, "task-note-xs.png");
  assert.equal(await click(planner, "large task notes"), true);
  await until(() => first.webContents.executeJavaScript("document.documentElement.dataset.noteSize === 'large'"), "large card styles");
  await sleep(500);
  assert.ok(first.getBounds().width >= 280 && first.getBounds().height >= 200);
  const select = (label, value) => planner.webContents.executeJavaScript(`(() => { const s = document.querySelector('select[aria-label=${JSON.stringify(label)}]'); s.value=${JSON.stringify(value)}; s.dispatchEvent(new Event('change',{bubbles:true})); })()`);
  const noteBackground = () => first.webContents.executeJavaScript("getComputedStyle(document.querySelector('.task-note-surface')).backgroundColor");
  const originalSurface = await noteBackground();
  const originalBounds = first.getBounds();
  await select("Note colors", "rose");
  await until(() => first.webContents.executeJavaScript("document.documentElement.dataset.noteColored === 'true' && document.documentElement.style.getPropertyValue('--note-tint') === '#B97C97'"), "pastel color reaches open note");
  await sleep(400);
  assert.notEqual(await noteBackground(), originalSurface);
  assert.deepEqual(first.getBounds(), originalBounds, "color preferences must not move notes");
  await screenshot(first, "task-note-pastel-dark.png");
  await screenshot(planner, "task-note-colors-menu.png");
  notes.setTheme("light", "#f5f5f6");
  await until(() => first.webContents.executeJavaScript("document.documentElement.dataset.theme === 'light'"), "pastel light theme");
  await sleep(500);
  await screenshot(first, "task-note-pastel-light.png");
  notes.setTheme("dark", "#010101");
  await until(() => first.webContents.executeJavaScript("document.documentElement.dataset.theme === 'dark'"), "pastel dark round trip");
  await select("Note colors", "none");
  await until(() => first.webContents.executeJavaScript("document.documentElement.dataset.noteColored === 'false' && !document.documentElement.style.getPropertyValue('--note-tint')"), "colors switched off");
  await sleep(500);
  assert.equal(await noteBackground(), originalSurface, "off restores the previous appearance exactly");
  await planner.loadURL(`${origin}/settings/appearance`);
  await until(async () => (await body(planner)).includes("Colors for Show notes"), "appearance note preferences");
  await select("Task note color screen", noteDisplay);
  await select("Note colors", "blue");
  await until(() => first.webContents.executeJavaScript("document.documentElement.style.getPropertyValue('--note-tint') === '#6A8DC3'"), "appearance setting updates open notes");
  await screenshot(planner, "task-note-color-preferences.png");
  await planner.loadURL(`${origin}/settings/appearance`);
  await until(() => planner.webContents.executeJavaScript("!!document.querySelector('select[aria-label=\"Note colors\"]')"), "appearance preference after reload");
  await select("Task note color screen", noteDisplay);
  assert.equal(await planner.webContents.executeJavaScript("document.querySelector('select[aria-label=\"Note colors\"]').value"), "blue");
  await select("Note colors", "none");
  await until(() => first.webContents.executeJavaScript("document.documentElement.dataset.noteColored === 'false'"), "preference off after reload");
  await click(planner, "Task note layout");
  await until(async () => (await body(planner)).includes("Card size"), "layout reopened after preferences");
  console.log("PASS: color preferences in layout and Appearance, live dark/light pastel rendering, saved choice, unchanged bounds and exact off appearance");
  await click(planner, "Group by Focus");
  await until(() => notes.workspace("local").displays.find(d => d.id === noteDisplay).settings.group === "focus", "group persisted");
  await click(planner, "Arrange in columns");
  await until(() => notes.workspace("local").displays.find(d => d.id === noteDisplay).settings.arrangement === "columns", "columns persisted");
  await sleep(500); assert.equal(first.getBounds().x, second.getBounds().x); assert.notEqual(first.getBounds().y, second.getBounds().y);
  await click(planner, "Arrange in rows");
  await until(() => notes.workspace("local").displays.find(d => d.id === noteDisplay).settings.arrangement === "rows", "rows persisted");
  await sleep(500); assert.equal(first.getBounds().y, second.getBounds().y); assert.notEqual(first.getBounds().x, second.getBounds().x);
  await click(planner, "Arrange in grid");
  await select("Task note animation", "diagonal");
  await until(() => notes.workspace("local").displays.find(d => d.id === noteDisplay).settings.animation === "diagonal", "animation persisted");
  await screenshot(planner, "task-note-layout-menu.png");
  const another = notes.displays("local").displays.find(d => d.id !== noteDisplay && d.capacity >= 2);
  if (another) {
    await select("Task note screen", another.id);
    await until(() => notes.workspace("local").displays.find(d => d.id === another.id).openCount === 2, "moved both notes to selected monitor");
    await sleep(600);
    assert.ok([first, second].every(w => { const r = w.getBounds(); return r.x >= another.x && r.x + r.width <= another.x + another.width; }));
    assert.equal(preferred.get("local"), another.id);
    await select("Task note screen", noteDisplay);
    await until(() => preferred.get("local") === noteDisplay, "original display restored");
  }
  await click(planner, "Arrange spaces");
  await until(() => planner.webContents.executeJavaScript("!!document.querySelector('[aria-label=\"Arrange task spaces\"]')"), "space editor");
  await screenshot(planner, "task-note-spaces-editor.png");
  const chooseFirstItem = () => planner.webContents.executeJavaScript("document.querySelector('button[aria-label^=\"Move \"]').click()");
  const editPercent = async (label, value) => {
    await planner.webContents.executeJavaScript(`(() => { const input = document.querySelector('input[aria-label=${JSON.stringify(label)}]'); input.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(String(value))}); input.dispatchEvent(new Event('input', {bubbles:true})); })()`);
    await sleep(80);
    await planner.webContents.executeJavaScript(`document.querySelector('input[aria-label=${JSON.stringify(label)}]').dispatchEvent(new FocusEvent('focusout', {bubbles:true}))`);
  };
  await chooseFirstItem();
  await until(() => planner.webContents.executeJavaScript("document.querySelectorAll('[data-note-preview]').length === 2 && !!document.querySelector('section[aria-label=\"Saved presets\"] input')"), "card boxes and presets immediately shown");
  assert.equal(await planner.webContents.executeJavaScript("/Free to edges:|room for|Arrow keys move|Saved for this account/.test(document.querySelector('[aria-label=\"Arrange task spaces\"]').innerText)"), false, "editor omits extra explanatory text");
  const lastValidRegions = JSON.stringify(layouts.get(`local:${noteDisplay}`).regions);
  await editPercent("Width percent", 5);
  await until(() => planner.webContents.executeJavaScript("document.querySelectorAll('[data-preview-overflow=true]').length === 2 && document.body.innerText.includes('cards need more room.')"), "undersized space shows both overflowing cards");
  assert.equal(JSON.stringify(layouts.get(`local:${noteDisplay}`).regions), lastValidRegions, "invalid preview must leave native layout alone");
  await planner.webContents.executeJavaScript("document.documentElement.dataset.theme='light'");
  await screenshot(planner, "task-note-space-overflow-light.png");
  await planner.webContents.executeJavaScript("document.documentElement.dataset.theme='dark'");
  await editPercent("Width percent", 90);
  await until(() => planner.webContents.executeJavaScript("document.querySelectorAll('[data-preview-overflow=true]').length === 0 && !document.body.innerText.includes('cards need more room.')"), "enlarging space clears overflow preview");
  await screenshot(planner, "task-note-space-card-boxes.png");
  assert.equal(await planner.webContents.executeJavaScript(`document.querySelectorAll('button[aria-label^="Resize "]').length`), 8);
  await select("Space starting corner", "bottom-left");
  await select("Space fill direction", "vertical");
  await until(() => Object.values(layouts.get(`local:${noteDisplay}`).fills).some(f => f.corner === "bottom-left" && f.axis === "vertical"), "space fill direction saved");
  await editPercent("Width percent", 90);
  await until(() => Object.values(layouts.get(`local:${noteDisplay}`).regions).some(r => r.width === .9), "space resized through editor");
  const edge = await planner.webContents.executeJavaScript(`(() => { const b = document.querySelector('button[aria-label$="from top edge"]'); b.scrollIntoView({block:'center'}); const r = b.getBoundingClientRect(); return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}; })()`);
  planner.webContents.sendInputEvent({ type: "mouseMove", ...edge });
  planner.webContents.sendInputEvent({ type: "mouseDown", ...edge, button: "left", clickCount: 1 });
  planner.webContents.sendInputEvent({ type: "mouseMove", x: edge.x, y: edge.y + 20 });
  planner.webContents.sendInputEvent({ type: "mouseUp", x: edge.x, y: edge.y + 20, button: "left", clickCount: 1 });
  await until(() => Object.values(layouts.get(`local:${noteDisplay}`).regions).some(r => r.y > 0 && r.height < 1), "top edge resized with native pointer events");
  await planner.webContents.executeJavaScript(`(() => { const input=document.querySelector('input[aria-label="Preset name"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Review layout'); input.dispatchEvent(new Event('input',{bubbles:true})); })()`);
  await sleep(100);
  await click(planner, "Save preset");
  await until(() => layouts.get(`local:${noteDisplay}`).presets?.some(p => p.name === "Review layout"), "preset saved from editor");
  await click(planner, "Reset spaces");
  await until(() => Object.keys(layouts.get(`local:${noteDisplay}`).regions).length === 0, "spaces reset");
  await click(planner, "Apply preset: Review layout");
  await until(() => Object.values(layouts.get(`local:${noteDisplay}`).fills).some(f => f.corner === "bottom-left"), "preset restored fill and geometry");
  await screenshot(planner, "task-note-spaces-presets.png");
  await planner.webContents.executeJavaScript("document.documentElement.dataset.theme='light'");
  await screenshot(planner, "task-note-spaces-presets-light.png");
  await planner.webContents.executeJavaScript("document.documentElement.dataset.theme='dark'");
  await click(planner, "Delete preset: Review layout");
  await until(() => !layouts.get(`local:${noteDisplay}`).presets?.some(p => p.name === "Review layout"), "preset deleted from tile");
  await click(planner, "Reset spaces");
  await until(() => Object.keys(layouts.get(`local:${noteDisplay}`).regions).length === 0, "restored spaces reset");
  await select("Edit spaces or cards", "cards");
  await chooseFirstItem();
  await editPercent("Left percent", 25);
  await until(() => Object.values(layouts.get(`local:${noteDisplay}`).positions).some(r => Math.abs(r.x - .25) < .001), "card moved through editor and saved");
  await click(planner, "Rearrange cards");
  await until(() => Object.keys(layouts.get(`local:${noteDisplay}`).positions).length === 0, "one-click card rearrange clears manual placement");
  await click(planner, "Done");
  assert.equal(await first.webContents.executeJavaScript("window.pacedMindDesktop.setTaskNoteLayout({displayId:'1',move:true})"), null);
  assert.deepEqual(db.prepare("SELECT id, status FROM tasks ORDER BY id").all(), beforeTasks);
  console.log("PASS: native layout menu, large card renderer, grouping, persisted animation, screen change, editor and note IPC isolation");
  await sleep(4300);
  await call("start_task", { task: tasks[0].key, agent: "codex" });
  await call("report_progress", { task: tasks[0].key, message: "Checking the last installer details before the release.", plan: [{ step: "Review the release checklist", done: true }, { step: "Verify the installer", done: false }] });
  await until(async () => (await body(first)).includes("Checking the last installer") && (await body(first)).includes("1 / 2"), "agent live progress");
  await call("update_task", { task: tasks[0].key, priority: "high" });
  await until(() => first.webContents.executeJavaScript("document.documentElement.dataset.noteEmphasis === 'strong'"), "agent priority change emphasizes card");
  await until(() => first.getBounds().x < second.getBounds().x, "agent priority change automatically moves focus card to left space");
  await screenshot(first, "task-note-dark.png");
  theme = "light";
  await planner.webContents.executeJavaScript("localStorage.setItem('pacedmind-theme', 'light'); document.documentElement.dataset.theme='light'; window.dispatchEvent(new Event('pacedmind:theme'))");
  await until(() => first.webContents.executeJavaScript("document.documentElement.dataset.theme === 'light'"), "theme storage sync");
  await screenshot(first, "task-note-light.png");
  const surface = w => w.webContents.executeJavaScript("(() => { const s = getComputedStyle(document.querySelector('.task-note-surface')); return { background: s.backgroundColor, shadow: s.boxShadow }; })()");
  const [important, ordinary] = await Promise.all([surface(first), surface(second)]);
  assert.notEqual(important.background, ordinary.background);
  assert.notEqual(important.shadow, "none");
  await call("report_progress", { task: tasks[0].key, kind: "issue", message: "The installer needs one final adjustment." });
  await until(async () => (await body(first)).includes("one final adjustment"), "agent issue");
  await call("report_progress", { task: tasks[0].key, kind: "question", message: "Ready for your review?" });
  await until(async () => (await body(first)).includes("Has a question"), "agent attention");
  await call("finish_task", { task: tasks[0].key, summary: "The release checklist is ready for your review." });
  await until(async () => (await body(first)).includes("Finished · review") && (await body(first)).includes("In review"), "agent finish status");
  assert.equal(await click(first, "Mark as done"), true);
  await until(async () => (await body(first)).includes("Reopen task"), "completion from note");
  assert.equal(db.prepare("SELECT status FROM tasks WHERE id = ?").get(tasks[0].id).status, "done");
  assert.equal(db.prepare("SELECT status FROM sessions WHERE task_id = ?").get(tasks[0].id).status, "done");
  assert.ok(actionId);
  for (const [scope, stamp] of [["11111111-1111-4111-8111-111111111111", tasks[0].created_at], [null, tasks[0].created_at], ["local", "2000-01-01T00:00:00"]]) {
    const rejectedWrite = await fetch(`${origin}/floating/task/${tasks[0].id}?scope=local&createdAt=${encodeURIComponent(tasks[0].created_at)}`, {
      method: "POST", headers: { ...headers, "Next-Action": actionId, "Content-Type": "text/plain;charset=UTF-8", Origin: origin },
      body: JSON.stringify([tasks[0].id, scope, stamp, false]),
    }).then((r) => r.text());
    assert.ok(rejectedWrite.includes('"ok":false'), rejectedWrite);
    assert.equal(db.prepare("SELECT status FROM tasks WHERE id = ?").get(tasks[0].id).status, "done");
  }
  console.log("PASS: stale note actions cannot write after a scope change or task replacement");
  console.log("PASS: MCP progress, plan, question, finished report, theme sync, completing task and session");
  assert.equal(await click(first, "Open in PacedMind"), true);
  await until(async () => (await body(planner)).includes("Task details") || await planner.webContents.executeJavaScript("!!document.querySelector('aside[aria-label=\"Task details\"]')"), "completed task details");
  assert.equal(await click(second, "Mark as done"), true);
  await until(() => db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE title = ?").get(tasks[1].title).n === 2, "repeating task");
  await until(async () => (await body(second)).includes("Reopen task"), "repeat completion rendered");
  assert.equal(await click(second, "Close note"), true);
  await until(() => second.isDestroyed(), "close second");
  assert.equal(first.isDestroyed(), false);
  assert.equal(db.prepare("SELECT status FROM tasks WHERE id = ?").get(tasks[1].id).status, "done");
  console.log("PASS: open completed inbox details, repeated task created once, closing one note leaves the other");
  const wrongScope = `${origin}/floating/task/${tasks[0].id}?scope=11111111-1111-4111-8111-111111111111&createdAt=${encodeURIComponent(tasks[0].created_at)}`;
  const rejected = await fetch(wrongScope, { headers }).then((r) => r.text());
  assert.ok(!rejected.includes(tasks[0].title));
  await call("delete_task", { task: tasks[0].key });
  await until(async () => (await body(first)).includes("This task is no longer available"), "deleted task");
  notes.keepScope(null);
  autoPoll = false;
  await until(() => !polling, "last automatic note poll");
  await until(() => first.isDestroyed(), "scope closes note");
  console.log("PASS: mismatched account cannot read the note, deleted tasks clear the note, scope change closes notes");
  // A fresh app has no cards. Show notes must still work and must exclude finished tasks.
  assert.equal((await fetch(`${origin}/api/desktop/task-notes`, { headers: { Cookie: `pm_ui=${key}` } })).status, 403);
  assert.equal((await fetch(`${origin}/api/desktop/task-notes`, { headers: { ...headers, Origin: origin } })).status, 403);
  const expectedOpen = db.prepare("SELECT id FROM tasks WHERE status NOT IN ('done', 'canceled') ORDER BY id").all().map((t) => t.id);
  await until(() => planner.webContents.executeJavaScript("!!document.querySelector('button[aria-label=\"Show task notes\"]:not(:disabled)')"), "enabled Show notes without cards");
  assert.equal(await click(planner, "Show task notes"), true);
  await until(() => notes.state().count === expectedOpen.length, "fresh set opened from header");
  assert.deepEqual(notes.tasks("local").map((t) => t.id).sort((a, b) => a - b), expectedOpen);
  assert.ok(expectedOpen.length > 0);
  notes.keepScope(null);
  console.log("PASS: Show notes opens unfinished tasks after all cards close; main-process list rejects browser credentials");
  await call("create_task", { title: "Agent note delivery", agent: "codex" });
  const agentTask = db.prepare("SELECT * FROM tasks WHERE title = 'Agent note delivery'").get();
  const exchange = async (patch = {}, extraHeaders = headers) => {
    const response = await fetch(`${origin}/api/desktop/task-notes`, { method: "POST", headers: { ...extraHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ scope: "local", displays: notes.displays("local"), results: [], ...patch }) });
    return { status: response.status, ...(response.ok ? await response.json() : {}) };
  };
  preferred.clear(); // This scenario starts before a monitor choice, unlike the layout menu scenario.
  const snap = notes.displays("local");
  const chosen = snap.displays[0].id;
  // Simulated monitor inventory, delivered through the real main-process route and MCP tools.
  const three = { ...snap, displays: [snap.displays[0], ...[1, 2].map((i) => ({ ...snap.displays[0], id: String(9000000 + i), label: `Test display ${i + 1}`, x: i * 1920, primary: false }))] };
  assert.equal((await exchange({ displays: three })).status, 200);
  const choices = await call("list_task_note_displays", {});
  assert.match(JSON.stringify(choices), /Test display 3/);
  await rpc("tools/call", { name: "show_task_note", arguments: { task: agentTask.key } }, true);
  assert.equal(db.prepare("SELECT count(*) n FROM task_note_requests").get().n, 0);
  await rpc("tools/call", { name: "show_task_note", arguments: { task: agentTask.key, display: chosen } }, true);
  await call("show_task_note", { task: agentTask.key, display: chosen, remember: true });
  assert.equal((await exchange({}, { Cookie: `pm_ui=${key}` })).status, 403);
  assert.equal((await exchange({}, { ...headers, Origin: origin })).status, 403);
  assert.equal((await exchange({ scope: "11111111-1111-4111-8111-111111111111" })).requests.length, 0);
  assert.equal(db.prepare("SELECT status FROM task_note_requests").get().status, "pending");
  const delivery = await exchange();
  assert.equal(delivery.requests.length, 1);
  const item = delivery.requests[0];
  assert.equal(db.prepare("SELECT status FROM task_note_requests WHERE id = ?").get(item.id).status, "dispatched");
  assert.equal((await exchange()).requests.length, 0); // Never repeat an in-flight delivery.
  const shown = notes.show(item.taskId, "local", item.taskCreatedAt, item.displayId, item.remember);
  assert.equal(shown.status, "opened");
  const agentWindow = BrowserWindow.getAllWindows().find((w) => w !== planner);
  await until(async () => (await body(agentWindow)).includes(agentTask.title), "note opened by agent request");
  assert.equal(agentWindow.isAlwaysOnTop(), true);
  await exchange({ receive: false, results: [{ id: item.id, ...shown }] });
  assert.equal(db.prepare("SELECT status FROM task_note_requests WHERE id = ?").get(item.id).status, "opened");
  assert.equal(preferred.get("local"), chosen);
  assert.match(JSON.stringify(await call("list_task_note_displays", {})), /opened/);
  agentWindow.close();
  // Closing a native window can finish after the bridge exchange, especially on macOS.
  await until(() => agentWindow.isDestroyed(), "close agent note");
  assert.equal((await exchange()).requests.length, 0);
  assert.equal(BrowserWindow.getAllWindows().length, 1);
  // The saved choice avoids another monitor question; replaced tasks and expiry fail closed.
  await call("show_task_note", { task: agentTask.key });
  db.prepare("UPDATE tasks SET created_at = '2000-01-01T00:00:00' WHERE id = ?").run(agentTask.id);
  assert.equal((await exchange()).requests.length, 0);
  assert.equal(db.prepare("SELECT status FROM task_note_requests ORDER BY requested_at DESC LIMIT 1").get().status, "failed");
  await call("show_task_note", { task: agentTask.key });
  db.prepare("UPDATE task_note_requests SET expires_at = '2000-01-01T00:00:00Z' WHERE status = 'pending'").run();
  assert.equal((await exchange()).requests.length, 0);
  assert.equal(db.prepare("SELECT status FROM task_note_requests ORDER BY requested_at DESC LIMIT 1").get().status, "expired");
  console.log("PASS: MCP screen choice, explicit remember answer, Electron delivery, receipts, saved choice, protected bridge, at-most-once delivery, stale tasks and expiry");
  assert.equal(agentTask.id, 4);
  db.prepare("INSERT INTO sessions (id, task_id, agent, status, started_at) VALUES (?, ?, 'codex', 'running', ?)").run(limitedSession, agentTask.id, new Date().toISOString());
  rpcToken = limitedToken; mcpSession = undefined;
  await rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "limited-note-check", version: "1" } });
  await rpc("tools/call", { name: "show_task_note", arguments: { task: tasks[1].key } }, true);
  await call("show_task_note", { task: agentTask.key });
  rpcToken = ownerToken; mcpSession = undefined;
  console.log("PASS: a launched session can show only its own task note");
  await rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "note-performance", version: "1" } });
  await call("create_tasks", { tasks: Array.from({ length: 46 }, (_, i) => ({ title: `Performance note ${i + 1}`, agent: "human" })) });
  const performanceTasks = db.prepare("SELECT id, key, title, created_at FROM tasks WHERE title LIKE 'Performance note %' ORDER BY id").all();
  const { screen } = await import("electron");
  const display = screen.getPrimaryDisplay();
  // Hidden real renderers exercise the same code without covering the user's desktop during the load test.
  const noteWindows = [];
  const nativeMotionCalls = { bounds: 0, position: 0, opacity: 0 };
  function HiddenNote(options) {
    const window = new TestWindow(options);
    window.showInactive = () => {};
    window.moveTop = () => {};
    const setBounds = window.setBounds.bind(window), setPosition = window.setPosition.bind(window);
    window.setBounds = (...args) => { nativeMotionCalls.bounds++; return setBounds(...args); };
    window.setPosition = (...args) => { nativeMotionCalls.position++; return setPosition(...args); };
    // Track logical fades without making the load-test windows visible.
    let opacity = 0;
    window.getOpacity = () => opacity;
    window.setOpacity = value => { nativeMotionCalls.opacity++; opacity = value; };
    noteWindows.push(window);
    return window;
  }
  const many = createTaskWindows({ BrowserWindow: HiddenNote, screen: {
    getPrimaryDisplay: () => display, getAllDisplays: () => [{ ...display, workArea: { x: 0, y: 0, width: 2560, height: 1392 } }],
    getDisplayMatching: () => display,
  }, origin, preload: path.join(root, "desktop/preload.cjs"), theme: () => ({ name: theme, background: "#f5f5f6" }), showMain() {} });
  for (const t of performanceTasks) assert.equal(many.show(t.id, "local", t.created_at, String(display.id)).status, "opened");
  assert.equal(noteWindows.length, 46);
  await until(async () => (await Promise.all(noteWindows.map((w) => body(w).catch(() => "")))).every((text) => text.includes("Mark as done")), "46 loaded renderers", 90000);
  assert.ok(noteWindows.every((w) => !w.isVisible()), "load-test windows must stay hidden from the user's desktop");
  const readVersions = async () => (await exchange({ receive: false, notes: many.tasks("local") })).versions;
  const initialVersions = await readVersions();
  many.updateVersions("local", initialVersions);
  await sleep(1500);
  const resetMotionCalls = () => { nativeMotionCalls.bounds = 0; nativeMotionCalls.position = 0; nativeMotionCalls.opacity = 0; };
  resetMotionCalls();
  assert.equal(many.configure("local", { displayId: String(display.id), rearrange: true, settings: { animation: "together" } }).ok, true);
  await sleep(300);
  assert.deepEqual(nativeMotionCalls, { bounds: 0, position: 0, opacity: 0 }, "rearranging stationary native cards must do no frame work");
  const firstCard = many.workspace("local").displays[0].notes[0];
  const movedCard = { ...firstCard, x: firstCard.x > .02 ? firstCard.x - .02 : firstCard.x + .02, width: firstCard.width + .01 };
  resetMotionCalls();
  assert.equal(many.moveNote("local", String(display.id), firstCard.ref, movedCard).ok, true);
  await sleep(350);
  assert.equal(nativeMotionCalls.bounds, 1, "a size change resizes the renderer once");
  assert.ok(nativeMotionCalls.position > 1, "the native window moves through intermediate frames");
  assert.equal(nativeMotionCalls.opacity, 0, "movement does not reset native opacity");
  assert.ok(noteWindows.every(w => !w.isVisible()));
  console.log(`PASS: 46 native notes, stationary rearrange uses zero mutations; movement uses ${nativeMotionCalls.position} position frames and one resize`);
  requests.length = 0;
  await sleep(4500);
  const noteIds = new Set(noteWindows.map((w) => w.webContents.id));
  assert.equal(requests.filter((r) => noteIds.has(r.webContentsId) && r.url.includes("/api/state")).length, 0, "notes must not poll the planner");
  const target = noteWindows.find((w) => new URL(w.webContents.getURL()).pathname.endsWith(`/${performanceTasks[0].id}`));
  const started = Date.now();
  assert.equal(await click(target, "Mark as done"), true);
  await until(async () => (await body(target)).includes("Reopen task"), "completion with 46 notes");
  const elapsed = Date.now() - started;
  assert.ok(requests.some((r) => r.webContentsId === target.webContents.id && r.method === "POST"), "capture the actual renderer action");
  const changedVersions = await readVersions();
  assert.equal(changedVersions.filter((v, i) => v.version !== initialVersions[i].version).length, 1);
  many.updateVersions("local", changedVersions);
  await sleep(1500);
  assert.equal(requests.filter((r) => noteIds.has(r.webContentsId) && r.webContentsId !== target.webContents.id && r.url.includes("/floating/task/")).length, 0,
    "completing one task must not refresh the other 45");
  console.log(`PASS: 46 real notes, zero renderer state polls, only the changed task refreshed, completion ${elapsed} ms (local fixture)`);
  many.keepScope(null);
  await until(() => BrowserWindow.getAllWindows().length === 1, "performance notes closed");
  await planner.loadURL(origin + "/settings/appearance");
  await until(async () => (await body(planner)).includes("Language"), "appearance controls");
  const changeLanguage = (language) => planner.webContents.executeJavaScript(`(() => {
    const select = document.querySelector('select[aria-label="Language"], select[aria-label="Język"]');
    if (!select) return false;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, ${JSON.stringify(language)});
    select.dispatchEvent(new Event('change', { bubbles: true })); return true;
  })()`);
  const localeTask = db.prepare("SELECT id, created_at FROM tasks WHERE title = 'Performance note 2'").get();
  const localeNotes = createTaskWindows({ BrowserWindow: TestWindow, screen, origin, preload: path.join(root, "desktop/preload.cjs"), theme: () => ({ name: theme, background: "#f5f5f6" }), showMain() {} });
  assert.equal(localeNotes.show(localeTask.id, "local", localeTask.created_at, String(display.id)).status, "opened");
  const localeNote = BrowserWindow.getAllWindows().find(w => w !== planner);
  await until(async () => (await body(localeNote)).includes("Always on top"), "English note");
  const beforeLanguage = db.prepare("SELECT id, title, status, description FROM tasks ORDER BY id").all();
  holdLanguageRefresh = true;
  const languageStarted = Date.now();
  assert.equal(await changeLanguage("pl"), true);
  await until(async () => (await body(planner)).includes("Język") && (await body(localeNote)).includes("Zawsze na wierzchu"), "Polish UI before server refresh", 1000);
  assert.ok(Date.now() - languageStarted < 1500, "Client translations must not wait for delayed server rendering");
  await until(() => delayedLanguageRequests > 0, "delayed language server refresh");
  holdLanguageRefresh = false;
  console.log(`PASS: planner and live note translated in ${Date.now() - languageStarted} ms while server rendering was delayed 1500 ms`);
  assert.equal(await planner.webContents.executeJavaScript("document.documentElement.lang"), "pl");
  assert.ok((await body(localeNote)).includes("Performance note 2"), "Preserve the task title");
  assert.equal(localeNote.isAlwaysOnTop(), true);
  await screenshot(planner, "appearance-polish.png");
  await screenshot(localeNote, "task-note-polish.png");
  assert.equal(await changeLanguage("en"), true);
  await until(async () => (await body(planner)).includes("Language") && (await body(localeNote)).includes("Always on top"), "English round trip");
  assert.deepEqual(db.prepare("SELECT id, title, status, description FROM tasks ORDER BY id").all(), beforeLanguage, "Language switching cannot mutate planner data");
  localeNotes.keepScope(null);
  console.log("PASS: real Polski/English selector, live floating-note translation, unchanged data and preserved topmost behavior");
  clearInterval(notePoll);
  console.log(`Artifacts: ${path.join(root, "dist")}`);
  console.log(`Fixture: ${temp}`);
  planner.destroy();
  db.close();
  child.stdin.end();
  child.kill();
  app.exit(0);
} catch (error) {
  clearInterval(notePoll);
  console.error(error);
  console.error(`Fixture: ${temp}`);
  for (const window of BrowserWindow.getAllWindows()) {
    try { console.error(await body(window)); } catch { /* Closed. */ }
  }
  child.stdin.end();
  child.kill();
  app.exit(1);
}
});
