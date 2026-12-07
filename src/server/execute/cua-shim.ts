/**
 * The shim between an agent in Execute and Cua Driver's MCP server (computer.ts writes it next to the driver and
 * starts the driver through it). It speaks MCP's stdio framing (one JSON message per line) and passes everything
 * through, except for five things:
 *
 * - PacedMind's rules for agents (computer-rules.ts, in the file `--instructions` names): added to the driver's own
 *   instructions when the agent connects (its `initialize`, or `server/discover` from MCP 2026-07-28);
 * - the person keeps their computer: input reaches windows in the background only (Cua's default delivery, which never
 *   raises a window or moves the pointer). Calls that would take the person's focus, pointer or keyboard (foreground
 *   delivery, bring_to_front, desktop-scope input, input aimed at no window, which would land in whatever the person
 *   is using) get an error the agent can act on, and never reach the driver;
 * - the agent cursor's look: once a session exists (the connection's own, or a label the agent names), it asks the
 *   driver to move that session's cursor PacedMind's way and to draw it with PacedMind's cursor in the agent's color
 *   (`--theme`, which computer.ts installs: Cua's own `set_agent_cursor_motion` and `set_agent_cursor_theme`), on its
 *   own request ids, whose replies it keeps to itself;
 * - the glow: while the agent acts, and for a moment after (while its turn in Execute goes on, a minute, so the glow
 *   doesn't go out between steps: `turns.json` there, from engine.ts), it keeps a file named after its process in `--active`:
 *   which agent, the windows it works in (the ones its calls name, from the last minute and a half) and the windows on
 *   screen with their bounds and stacking (Cua's `list_windows`, asked twice a second while it acts), or that it looks
 *   at the whole screen. The desktop app's overlay (desktop/computer-overlay.mjs) draws from it;
 * - your own browser: attaching to it (`browser_prepare` on a running browser, with the accounts signed in to it) waits
 *   for your yes, which PacedMind keeps in `--consent` (computer.ts). Without an answer yet, it leaves an ask there for
 *   the window and holds the call until you answer, or tells the agent to try again; "Not now" or a no is an error the
 *   agent can act on. Once you allowed it, the attach may bring the browser to the front for a moment (the driver puts
 *   your app back).
 *
 * Plain CommonJS for Node or Electron's Node, with no dependencies. No backticks or template placeholders in it: it's
 * kept here as a string.
 */
export const CUA_SHIM_SOURCE = String.raw`"use strict";
// PacedMind's shim between an agent and Cua Driver's MCP server. Written by PacedMind
// (src/server/execute/cua-shim.ts), which replaces it when it changes: edit it there.
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const argv = process.argv.slice(2);
const split = argv.indexOf("--");
const opts = {};
for (let i = 0; i + 1 < split; i += 2) opts[argv[i].replace(/^--/, "")] = argv[i + 1];
const [driver, ...driverArgs] = argv.slice(split + 1);

const THEME = opts.theme || "";
// PacedMind's cursor rings a click itself: the driver's own ripple only with Cua's cursor.
const MOTION = { style: "comet_swoop", effects: { glow: "on", trail: "on", ripple: THEME ? "off" : "on", squish: "on" } };
const OURS = "pacedmind-";
// PacedMind's rules for agents, added to the driver's own instructions when an agent connects.
let RULES = "";
try {
  if (opts.instructions) RULES = fs.readFileSync(opts.instructions, "utf8").trim();
} catch (e) {
  RULES = "";
}
// The agent's requests whose answer carries the server's instructions.
const introductions = new Set();
// After the agent's last call, how long it still counts as acting (the overlay fades out after it).
const LINGER_MS = 2500;
// The same while its turn goes on (turns.json in --active, which PacedMind's server writes): it thinks between steps,
// and the glow shouldn't go out and back each time.
const TURN_LINGER_MS = 60000;
// A window the agent named this recently is still one it works in.
const TARGET_MS = 90000;
// After the agent looks at the whole desktop, the glow covers every screen this long.
const SCREEN_MS = 10000;
const POLL_MS = 500;

const child = spawn(driver, driverArgs, { stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
child.on("error", (e) => {
  process.stderr.write("PacedMind: couldn't start Cua Driver: " + e.message + "\n");
  process.exit(1);
});
child.stdin.on("error", () => {});
const toDriver = (msg) => child.stdin.write(JSON.stringify(msg) + "\n");
const toAgent = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const isObject = (v) => !!v && typeof v === "object";

// Requests of our own, on our own ids, whose replies stay here.
let seq = 0;
const ownReplies = new Map();
// The agent's per-request MCP metadata. From protocol 2026-07-28 a client sends no initialize: every request carries
// its protocol version, client and capabilities in _meta, and the driver refuses a request without them. Ours repeat
// the agent's latest; an older client initialized the connection, and then there are none to repeat.
const META = "io.modelcontextprotocol/";
let agentMeta = null;
function noteMeta(msg) {
  const meta = isObject(msg.params) && isObject(msg.params._meta) ? msg.params._meta : null;
  if (!meta) return;
  const kept = {};
  for (const k of Object.keys(meta)) if (k.indexOf(META) === 0) kept[k] = meta[k];
  if (Object.keys(kept).length > 0) agentMeta = kept;
}
function ask(name, args, then) {
  const id = OURS + ++seq;
  ownReplies.set(id, then);
  const params = { name, arguments: args };
  if (agentMeta) params._meta = agentMeta;
  toDriver({ jsonrpc: "2.0", id, method: "tools/call", params });
}
const failed = (reply) => !reply || reply.error || (reply.result && reply.result.isError);

// --- The person keeps their computer.
const INPUT = new Set(["click", "double_click", "right_click", "drag", "type_text", "press_key", "hotkey", "set_value", "scroll"]);
const KEEPS = "PacedMind keeps this computer free for the person while you work, so you act on windows in the background only.";
function deep(v, test, depth) {
  if (!isObject(v) || depth > 6) return false;
  if (!Array.isArray(v) && test(v)) return true;
  for (const k of Object.keys(v)) if (deep(v[k], test, depth + 1)) return true;
  return false;
}
const foreground = (o) => o.delivery_mode === "foreground" || o.foreground_fallback === true;
const desktopScope = (o) => o.scope === "desktop" || o.kind === "desktop";
const aimed = (a) => a.pid != null || a.window_id != null || typeof a.element_token === "string" || (isObject(a.target) && a.target.kind === "window");
function refusal(name, a) {
  if (deep(a, foreground, 0)) return KEEPS + " Foreground delivery would take their focus, so delivery_mode \"foreground\" and foreground_fallback are off here. If this app ignores background input, tell the person: they can do that step themselves.";
  if (name === "bring_to_front") return KEEPS + " bring_to_front would take their focus: act on the window where it is, by pid and window_id.";
  if (deep(a, desktopScope, 0)) return KEEPS + " Desktop-scope input moves their own pointer: aim at the window instead (pid and window_id, or target kind \"window\"). move_cursor without scope \"desktop\" moves only your agent cursor.";
  if (INPUT.has(name) && !aimed(a)) return KEEPS + " Input aimed at no window would land in whatever the person is using: pass pid and window_id, or an element_token.";
  return null;
}

// --- Your own browser: attaching to it waits for the person's yes (computer.ts keeps it in --consent).
const CONSENT = opts.consent || "";
const askFile = CONSENT ? path.join(CONSENT, "ask-" + process.pid + ".json") : null;
// An ask stays up this long; a call waits this long for the answer (Codex gives a tool a minute); after "Not now",
// attaching is refused without asking again this long.
const ASK_MS = 300000;
const HOLD_MS = 50000;
const NOT_NOW_MS = 120000;
let askedAt = 0;
let notNowAt = 0;
// A driver-owned browser with a throwaway or named profile of its own needs no yes: anything else that attaches does.
const attaches = (name, a) => name === "browser_prepare" && (isObject(a.strategy) || !(isObject(a.profile) && /^isolated_/.test(String(a.profile.mode || ""))));
function browserAnswer() {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(CONSENT, "browser.json"), "utf8"));
    return isObject(v) && typeof v.allowed === "boolean" ? v.allowed : null;
  } catch {
    return null;
  }
}
const ALT = " Work through the browser window itself instead (get_window_state and input aimed at it), or ask the person.";
const BROWSER_OFF = "The person switched off agents' use of their own browser on this computer (PacedMind: Settings, This computer, General, Computer use), so you can't attach to it." + ALT;
const BROWSER_NOT_NOW = "The person said not now to letting you use their own browser. Don't call browser_prepare on it again unless they ask you to." + ALT;
const BROWSER_WAITING = "PacedMind is asking the person, in its window, to let agents use their own browser, and they haven't answered yet. Tell them it's waiting there; once they allow it, call browser_prepare again.";
function askBrowser(a) {
  const id = num(a.window_id);
  const pid = num(a.pid);
  const w = windows.find((o) => (id != null && o.id === id) || (id == null && pid != null && o.pid === pid && o.title)) || null;
  const partial = askFile + ".tmp";
  try {
    fs.mkdirSync(CONSENT, { recursive: true });
    fs.writeFileSync(partial, JSON.stringify({ agent: opts.agent || null, app: w ? w.app : null, title: w ? w.title : null, at: askedAt }));
    fs.renameSync(partial, askFile);
  } catch {}
}
function clearAsk() {
  if (!askedAt) return;
  askedAt = 0;
  try { fs.rmSync(askFile, { force: true }); } catch {}
}
// Calls go() once the person allowed it, else no(text) with what to tell the agent.
function gate(a, go, no) {
  const verdict = browserAnswer();
  if (verdict !== null) clearAsk();
  if (verdict === true) return go();
  if (verdict === false) return no(BROWSER_OFF);
  const now = Date.now();
  if (now - notNowAt < NOT_NOW_MS) return no(BROWSER_NOT_NOW);
  if (askedAt && now - askedAt < ASK_MS && !fs.existsSync(askFile)) {
    // The person said "Not now" since the last call (that removes the ask).
    askedAt = 0;
    notNowAt = now;
    return no(BROWSER_NOT_NOW);
  }
  if (!askedAt || now - askedAt >= ASK_MS) {
    askedAt = now;
    askBrowser(a);
  }
  const since = now;
  const wait = () => {
    const v = browserAnswer();
    if (v !== null) clearAsk();
    if (v === true) return go();
    if (v === false) return no(BROWSER_OFF);
    if (!askedAt || !fs.existsSync(askFile)) {
      if (askedAt) notNowAt = Date.now();
      askedAt = 0;
      return no(BROWSER_NOT_NOW);
    }
    if (Date.now() - askedAt >= ASK_MS) {
      clearAsk();
      return no(BROWSER_WAITING);
    }
    if (Date.now() - since >= HOLD_MS) return no(BROWSER_WAITING);
    setTimeout(wait, 400);
  };
  setTimeout(wait, 400);
}

// --- Where the agent works.
const file = opts.active ? path.join(opts.active, process.pid + ".json") : null;
const inFlight = new Set();
const launching = new Set();
const targets = new Map();
let activity = 0;
let screenAt = 0;
let windows = [];
let listing = false;
let polling = false;
let beat = null;

function aimAt(t) {
  if (t.window_id != null && t.pid != null) targets.delete("p" + t.pid);
  const key = t.window_id != null ? "w" + t.window_id : t.pid != null ? "p" + t.pid : "a" + t.app + "|" + t.title;
  targets.set(key, Object.assign({}, t, { at: Date.now() }));
}
const WINDOWED = new Set(["get_window_state", "verify_state", "set_window_frame", "invoke_menu", "zoom", "run_steps", "move_cursor", "browser_prepare", "get_browser_state", "page"]);
for (const n of INPUT) WINDOWED.add(n);
function aim(name, a, depth) {
  if (name === "get_desktop_state") {
    screenAt = Date.now();
    return;
  }
  if (!WINDOWED.has(name) || !isObject(a) || depth > 3) return;
  const t = isObject(a.target) ? a.target : {};
  const windowId = num(t.window_id) != null ? num(t.window_id) : num(a.window_id);
  const pid = num(t.pid) != null ? num(t.pid) : num(a.pid);
  if (windowId != null) aimAt({ window_id: windowId, pid });
  else if (pid != null) aimAt({ pid });
  else if (typeof a.app === "string" && a.app) aimAt({ app: a.app.toLowerCase(), title: typeof a.window === "string" ? a.window.toLowerCase() : "" });
  if (Array.isArray(a.steps)) for (const s of a.steps) if (isObject(s)) aim("run_steps", isObject(s.args) ? s.args : s, depth + 1);
}
function launched(result) {
  const sc = result && result.structuredContent;
  if (!isObject(sc)) return;
  const pid = num(sc.pid);
  let any = false;
  for (const w of Array.isArray(sc.windows) ? sc.windows : []) {
    const id = isObject(w) ? num(w.window_id) : null;
    if (id == null) continue;
    aimAt({ window_id: id, pid: num(w.pid) != null ? num(w.pid) : pid });
    any = true;
  }
  if (!any && pid != null) aimAt({ pid });
}

// Windows on screen, from Cua's list (bounds in its coordinates: pixels on Windows, points on macOS).
function shape(w) {
  if (!isObject(w) || w.minimized || w.is_on_screen === false) return null;
  const b = isObject(w.bounds) ? w.bounds : w;
  const x = num(b.x), y = num(b.y), width = num(b.width), height = num(b.height);
  if (x == null || y == null || !width || !height || num(w.window_id) == null) return null;
  return { id: num(w.window_id), pid: num(w.pid), app: String(w.app_name || ""), title: String(w.title || ""), x, y, w: width, h: height, z: num(w.z_index) || 0 };
}
// A packaged app's window (Calculator, Settings) sits inside ApplicationFrameHost's, which has its place on screen.
const HOST = /applicationframehost/i;
const frameOf = (w) => (HOST.test(w.app) ? w : windows.find((o) => HOST.test(o.app) && o.title === w.title) || w);
function resolve(now) {
  const ids = [];
  const live = Array.from(targets.values()).filter((t) => now - t.at < TARGET_MS).sort((a, b) => b.at - a.at);
  for (const t of live) {
    for (const w of windows) {
      const hit = t.window_id != null ? w.id === t.window_id
        : t.pid != null ? w.pid === t.pid && !!w.title
        : w.app.toLowerCase().indexOf(t.app) >= 0 && (!t.title || w.title.toLowerCase().indexOf(t.title) >= 0);
      if (!hit) continue;
      const f = frameOf(w);
      if (ids.indexOf(f.id) < 0) ids.push(f.id);
    }
  }
  return { ids, any: live.length > 0 };
}
// Windows that never show anything (input hosts, overlays) don't count as covering the agent's.
const UNSEEN = /^(textinputhost|cua-driver|nvidia overlay|shellexperiencehost|searchhost|startmenuexperiencehost|lockapp)(\.exe)?$/i;

function turnGoing() {
  try {
    return JSON.parse(fs.readFileSync(path.join(opts.active, "turns.json"), "utf8")).working === true;
  } catch {
    return false;
  }
}

function note() {
  if (!file) return;
  // Between steps the glow stays on what the last one left (its windows, or the whole screen), so a pause doesn't
  // change it; the windows' places still follow.
  const at = inFlight.size > 0 ? Date.now() : activity;
  const r = resolve(at);
  const screen = at - screenAt < SCREEN_MS || !r.any;
  const shown = screen ? [] : windows.filter((w) => r.ids.indexOf(w.id) >= 0 || (w.title && !UNSEEN.test(w.app)));
  try {
    fs.mkdirSync(opts.active, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ agent: opts.agent || null, busy: inFlight.size > 0, at: activity, screen, targets: r.ids, windows: shown }));
  } catch {}
}
function list() {
  if (listing) return;
  listing = true;
  ask("list_windows", { on_screen_only: true }, (reply) => {
    listing = false;
    const found = !failed(reply) && isObject(reply.result.structuredContent) && reply.result.structuredContent.windows;
    if (Array.isArray(found)) windows = found.map(shape).filter(Boolean);
    note();
  });
}
function poll() {
  if (polling) return;
  polling = true;
  const tick = () => {
    if (inFlight.size === 0 && Date.now() - activity > (turnGoing() ? TURN_LINGER_MS : LINGER_MS) + POLL_MS) {
      polling = false;
      note();
      return;
    }
    list();
    setTimeout(tick, POLL_MS);
  };
  tick();
}
function started(id) {
  inFlight.add(id);
  activity = Date.now();
  note();
  if (!beat) beat = setInterval(() => { activity = Date.now(); note(); }, 1000);
  poll();
}
function finished(id) {
  if (!inFlight.delete(id)) return;
  activity = Date.now();
  if (inFlight.size === 0 && beat) {
    clearInterval(beat);
    beat = null;
  }
  note();
}
function gone() {
  if (file) try { fs.rmSync(file, { force: true }); } catch {}
  if (askFile) clearAsk();
}

// --- The cursor's look, once per session, after the agent's first call in it (a session the agent starts exists then).
const styled = new Set();
const waitingStyle = new Map();
function style(session) {
  if (styled.has(session)) return;
  styled.add(session);
  ask("set_agent_cursor_motion", Object.assign({ session }, MOTION), (reply) => { if (failed(reply)) styled.delete(session); });
  // The driver starts with it (computer.ts): this also gives it to sessions the agent starts itself.
  if (THEME) ask("set_agent_cursor_theme", { session, theme_id: THEME, reduced_motion: "auto" }, () => {});
}
function styleOwn() {
  if (styled.has("")) return;
  styled.add("");
  ask("get_agent_cursor_state", {}, (reply) => {
    const session = !failed(reply) && reply.result.structuredContent && reply.result.structuredContent.session;
    if (typeof session === "string" && session) style(session);
    else styled.delete("");
  });
}

function lines(stream, onLine, onEnd) {
  let buf = "";
  stream.setEncoding("utf8");
  stream.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      onLine(line);
    }
  });
  stream.on("end", () => {
    if (buf) onLine(buf);
    buf = "";
    if (onEnd) onEnd();
  });
}
const parse = (line) => { try { return JSON.parse(line); } catch { return null; } };

const refuse = (id, text) => toAgent({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }], isError: true } });
function call(msg, line, name, args) {
  aim(name, args, 0);
  if (name === "launch_app") launching.add(msg.id);
  if (name !== "set_agent_cursor_motion") waitingStyle.set(msg.id, typeof args.session === "string" ? args.session : "");
  started(msg.id);
  child.stdin.write(line + "\n");
}

lines(process.stdin, (line) => {
  const msg = parse(line);
  if (msg) noteMeta(msg);
  if (msg && RULES && (msg.method === "initialize" || msg.method === "server/discover") && msg.id !== undefined && msg.id !== null) {
    introductions.add(msg.id);
  }
  if (msg && msg.method === "tools/call" && msg.id !== undefined && msg.id !== null) {
    const params = isObject(msg.params) ? msg.params : {};
    const name = String(params.name || "");
    const args = isObject(params.arguments) ? params.arguments : {};
    // Once allowed, an attach may come to the front for a moment (its delivery_mode), which refusal() keeps from other
    // calls.
    if (CONSENT && attaches(name, args)) return gate(args, () => call(msg, line, name, args), (text) => refuse(msg.id, text));
    const no = refusal(name, args);
    if (no) return refuse(msg.id, no);
    return call(msg, line, name, args);
  }
  child.stdin.write(line + "\n");
}, () => child.stdin.end());

lines(child.stdout, (line) => {
  const msg = parse(line);
  if (msg && typeof msg.id === "string" && ownReplies.has(msg.id)) {
    const then = ownReplies.get(msg.id);
    ownReplies.delete(msg.id);
    then(msg);
    return;
  }
  if (msg && msg.id !== undefined && msg.id !== null && (msg.result !== undefined || msg.error !== undefined)) {
    if (launching.delete(msg.id) && !failed(msg)) launched(msg.result);
    finished(msg.id);
    if (waitingStyle.has(msg.id)) {
      const session = waitingStyle.get(msg.id);
      waitingStyle.delete(msg.id);
      if (session) style(session);
      else styleOwn();
    }
    if (introductions.delete(msg.id) && isObject(msg.result)) {
      const own = typeof msg.result.instructions === "string" ? msg.result.instructions.trim() : "";
      msg.result.instructions = own ? own + "\n\n" + RULES : RULES;
      line = JSON.stringify(msg);
    }
  }
  process.stdout.write(line + "\n");
});

child.on("exit", (code) => {
  gone();
  process.exit(code === null ? 1 : code);
});
process.on("exit", gone);
`;
