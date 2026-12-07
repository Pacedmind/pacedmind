import fs from "node:fs";
import path from "node:path";
import { createWindowTracker } from "./window-tracker.mjs";

/**
 * What shows while an agent in Execute uses the computer (computer use, src/server/execute/computer.ts): a black edge
 * shading into each window it works in, with a thin arc of the agent's color going round it,
 * cut away wherever another window lies on top. When the agent looks at the whole
 * desktop, or works in a window that fills a screen, the same edge runs along that screen's edges. On Windows it
 * follows those windows as they move, minimize or go behind others (window-tracker.mjs).
 *
 * The shim between each agent and Cua Driver (src/server/execute/cua-shim.ts) keeps a file in `activeDir` while the
 * agent acts and for a moment after: which agent, its windows and the windows on screen. This draws while one is fresh.
 * Its windows ignore the mouse, never take focus, and are left out of screenshots, so the agent never sees them.
 *
 * The desktop app runs it in its main process; `npm run dev` runs it in an Electron process of its own
 * (scripts/computer-overlay.mjs).
 */

// The agents' colors, as globals.css has them.
const COLORS = { claude: "#d97757", codex: "#7b8cff" };
const FALLBACK = "#7b8cff";
// After an agent's last call, how long it shows: the next step usually comes within it.
const LINGER_MS = 2500;
// While the agent's turn goes on (turns.json, which PacedMind's server writes from Execute's threads, engine.ts), how
// long it shows after the last call: the agent thinks between steps, and the edge shouldn't go out and back each time.
const TURN_LINGER_MS = 60_000;
// A call in flight longer than this without a heartbeat is a shim that went away.
const STALE_MS = 15_000;
const FADE_MS = 350;
// This overlay's windows, and any other PacedMind's (the desktop app's and a development server's): never windows that
// cover the agent's.
const TITLE = "PacedMind computer use";

const page = () => `<!doctype html><html><head><meta charset="utf-8"><title>${TITLE}</title><style>
:root{--c:${FALLBACK}}
@property --a{syntax:"<angle>";inherits:false;initial-value:0deg}
html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent;pointer-events:none;user-select:none}
.fade{position:fixed;inset:0;opacity:0;transition:opacity ${FADE_MS}ms ease}
.on .fade{opacity:1}
.cover{position:absolute;inset:0}
.frame{position:absolute;border-radius:8px;box-shadow:inset 0 0 0 3px rgba(0,0,0,.96),inset 0 0 48px 22px rgba(0,0,0,.86),inset 0 0 170px 64px rgba(0,0,0,.55)}
.ring{position:absolute;border-radius:8px;padding:1px;background:conic-gradient(from var(--a),transparent 0deg,transparent 270deg,color-mix(in srgb,var(--c) 35%,transparent) 320deg,var(--c) 357deg,transparent 360deg);-webkit-mask:linear-gradient(#000 0 0) content-box exclude,linear-gradient(#000 0 0);mask:linear-gradient(#000 0 0) content-box exclude,linear-gradient(#000 0 0);animation:spin 6s linear infinite}
.edge{display:none;position:absolute;inset:0}
.edge.show{display:block}
.shade{position:absolute;inset:0;box-shadow:inset 0 0 0 3px rgba(0,0,0,.96),inset 0 0 56px 26px rgba(0,0,0,.88),inset 0 0 200px 80px rgba(0,0,0,.58)}
.arc{position:absolute;inset:0;padding:1px;background:conic-gradient(from var(--a),transparent 0deg,transparent 270deg,color-mix(in srgb,var(--c) 35%,transparent) 320deg,var(--c) 357deg,transparent 360deg);-webkit-mask:linear-gradient(#000 0 0) content-box exclude,linear-gradient(#000 0 0);mask:linear-gradient(#000 0 0) content-box exclude,linear-gradient(#000 0 0);animation:spin 8s linear infinite}
@keyframes spin{to{--a:360deg}}
@media (prefers-reduced-motion:reduce){.arc,.ring{animation:none}}
</style></head><body><div class="fade"><div id="wins"></div><div class="edge" id="edge"><div class="shade"></div><div class="arc"></div></div></div>
<script>
(function(){
  var wins=document.getElementById("wins"),edge=document.getElementById("edge"),drawn="";
  function px(v){return v+"px";}
  function place(el,r,by){el.style.left=px(r.x-by);el.style.top=px(r.y-by);el.style.width=px(r.w+2*by);el.style.height=px(r.h+2*by);}
  // Per window its line and arc, inside one layer per window lying on top of it, each with that window cut out.
  function draw(frames){
    wins.textContent="";
    for(var i=0;i<frames.length;i++){
      var r=frames[i],host=wins,frame=document.createElement("div"),ring=document.createElement("div");
      frame.className="frame";ring.className="ring";place(frame,r,0);place(ring,r,0);
      // Drawn again as the window moves: the arc goes on where it was.
      ring.style.animationDelay=(-(Date.now()%6000))+"ms";
      for(var j=0;j<r.cuts.length;j++){
        var c=r.cuts[j],cover=document.createElement("div");cover.className="cover";
        cover.style.clipPath='path(evenodd,"M-99999 -99999H99999V99999H-99999Z M'+c.x+" "+c.y+"h"+c.w+"v"+c.h+"h"+(-c.w)+'Z")';
        host.appendChild(cover);host=cover;
      }
      host.appendChild(frame);host.appendChild(ring);
    }
  }
  window.pm=function(s){document.documentElement.style.setProperty("--c",s.color);document.body.classList.toggle("on",!!s.on);edge.classList.toggle("show",!!s.edge);
    var key=JSON.stringify(s.frames);if(key!==drawn){drawn=key;draw(s.frames);}};
})();
</script></body></html>`;

/** The latest agent acting on this computer, as its shim describes it, or null. */
/** Whether an agent's turn goes on in Execute (engine.ts writes turns.json). */
function turnGoing(activeDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(activeDir, "turns.json"), "utf8")).working === true;
  } catch {
    return false;
  }
}

function readActive(activeDir) {
  let names;
  try {
    names = fs.readdirSync(activeDir);
  } catch {
    return null;
  }
  const now = Date.now();
  const linger = turnGoing(activeDir) ? TURN_LINGER_MS : LINGER_MS;
  let newest = null;
  for (const name of names) {
    if (!/^\d+\.json$/.test(name)) continue;
    let s;
    try {
      s = JSON.parse(fs.readFileSync(path.join(activeDir, name), "utf8"));
    } catch {
      continue;
    }
    const at = Number(s?.at) || 0;
    const live = s?.busy ? now - at < STALE_MS : now - at < linger;
    if (!live || (newest && at <= newest.at)) continue;
    newest = {
      agent: Object.hasOwn(COLORS, s.agent) ? s.agent : null, at,
      screen: s.screen !== false,
      targets: Array.isArray(s.targets) ? s.targets.filter(Number.isFinite) : [],
      windows: Array.isArray(s.windows) ? s.windows.filter((w) => w && [w.id, w.x, w.y, w.w, w.h].every(Number.isFinite)) : [],
    };
  }
  return newest;
}

const area = (r) => Math.max(0, r.w) * Math.max(0, r.h);
function overlap(a, b) {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  return { x, y, w: Math.min(a.x + a.w, b.x + b.w) - x, h: Math.min(a.y + a.h, b.y + b.h) - y };
}
const local = (r, d) => ({ x: Math.round(r.x - d.x), y: Math.round(r.y - d.y), w: Math.round(r.w), h: Math.round(r.h) });

/**
 * Watches `activeDir` and shows the outline while an agent acts.
 */
export function createComputerOverlay({ BrowserWindow, screen, activeDir, interval = 250 }) {
  const windows = new Map();
  const sent = new WeakMap();
  let on = false;
  let hideTimer = null;

  // Cua's window ids are the system's (HWND on Windows, CGWindowID on macOS), and so are this overlay's.
  const nativeId = (win) => {
    try {
      if (process.platform === "win32") {
        const handle = win.getNativeWindowHandle();
        return handle.length >= 8 ? Number(handle.readBigUInt64LE(0)) : handle.readUInt32LE(0);
      }
      const match = /^window:(\d+):/.exec(win.getMediaSourceId());
      return match ? Number(match[1]) : null;
    } catch {
      return null;
    }
  };
  // Cua gives pixels on Windows and points (as Electron) on macOS.
  const toDip = (r) => {
    if (process.platform !== "win32" || typeof screen.screenToDipRect !== "function") return r;
    const d = screen.screenToDipRect(null, { x: r.x, y: r.y, width: r.w, height: r.h });
    return { x: d.x, y: d.y, w: d.width, h: d.height };
  };

  const ownIds = () => [...windows.values()].map(nativeId).filter((id) => id !== null);
  // On Windows, where the agent's windows are right now, redrawn as they change; elsewhere the shim's list.
  let current = null;
  const tracker = createWindowTracker({ dir: path.dirname(activeDir), onChange: () => current && show(current) });

  function ensureWindows() {
    const displays = screen.getAllDisplays();
    for (const [id, win] of windows) {
      if (win.isDestroyed() || !displays.some((d) => d.id === id)) {
        if (!win.isDestroyed()) win.destroy();
        windows.delete(id);
      }
    }
    for (const d of displays) {
      const known = windows.get(d.id);
      if (known) {
        known.setBounds(d.bounds);
        continue;
      }
      const win = new BrowserWindow({
        ...d.bounds, transparent: true, frame: false, resizable: false, movable: false, minimizable: false, maximizable: false,
        focusable: false, skipTaskbar: true, hasShadow: false, show: false, fullscreenable: false, enableLargerThanScreen: true,
        backgroundColor: "#00000000", title: TITLE,
        ...(process.platform === "darwin" ? { type: "panel" } : {}),
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: false },
      });
      win.setIgnoreMouseEvents(true);
      // Left out of screenshots (Windows 10 2004 and later, macOS), so the agent never sees it.
      win.setContentProtection(true);
      win.setAlwaysOnTop(true, "screen-saver");
      // A Mac panel covers full-screen apps by itself. Without skipTransformProcessType, Electron hides the Dock icon
      // (app.dock.hide()) to get there, and PacedMind drops out of the Dock and ⌘Tab as if it had quit.
      if (process.platform === "darwin") win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
      win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      win.webContents.on("will-navigate", (e) => e.preventDefault());
      win.webContents.on("did-finish-load", () => {
        sent.delete(win);
        tick();
      });
      win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page())}`);
      windows.set(d.id, win);
    }
  }

  /** What each screen shows for this agent's state. */
  function layout(active) {
    const displays = screen.getAllDisplays();
    const color = COLORS[active.agent] ?? FALLBACK;
    const own = new Set(ownIds());
    const shown = active.windows.filter((w) => !own.has(w.id) && w.title !== TITLE).map((w) => ({ ...w, ...toDip(w) }));
    // Each window and what lies on top of it: as the system has them now, or as the shim last saw them.
    const targets = [];
    for (const id of active.targets) {
      // Where the tracker works, only what it says: the shim's list can be half a second old, and a window that moved
      // since would be outlined where it was. It answers within a few hundredths of a second.
      if (tracker?.works) {
        const live = tracker.get(id);
        if (live && !live.gone && live.shows) targets.push({ ...toDip(live), id, above: live.above.filter((w) => !own.has(w.id)).map(toDip) });
        continue;
      }
      const t = shown.find((w) => w.id === id);
      if (t) targets.push({ ...t, above: shown.filter((w) => w.z > t.z && w.id !== t.id) });
    }
    // A window over a whole screen, taskbar and all, is nearly always an invisible overlay (other apps' like this one,
    // input hosts): a maximized window stops at the taskbar. Those don't cover the agent's windows.
    const overlayLike = (w) => displays.some((d) => area(overlap(w, { x: d.bounds.x, y: d.bounds.y, w: d.bounds.width, h: d.bounds.height })) >= d.bounds.width * d.bounds.height - 4 * (d.bounds.width + d.bounds.height));
    // Where each screen's overlay window actually lies, which Windows may have kept off the taskbar: what it draws is
    // placed from there.
    const origin = (d) => {
      const win = windows.get(d.id);
      const b = win && !win.isDestroyed() ? win.getBounds() : d.bounds;
      return { x: b.x, y: b.y, w: b.width, h: b.height };
    };
    const out = new Map(displays.map((d) => [d.id, { on: true, color, edge: active.screen, frames: [] }]));
    if (!active.screen) {
      for (const t of targets) {
        // What lies on top of this window covers its outline too.
        const above = t.above.filter((w) => !overlayLike(w) && area(overlap(w, t)) > 0);
        for (const d of displays) {
          const b = { x: d.bounds.x, y: d.bounds.y, w: d.bounds.width, h: d.bounds.height };
          const visible = area(overlap(t, b));
          if (visible >= 0.97 * area(b)) {
            out.get(d.id).edge = true;
            continue;
          }
          if (visible <= 0) continue;
          const o = origin(d);
          out.get(d.id).frames.push({ ...local(t, o), cuts: above.map((w) => local(w, o)) });
        }
      }
    }
    return out;
  }

  const last = new WeakMap();
  const send = (win, state) => {
    if (win.isDestroyed()) return;
    last.set(win, state);
    const json = JSON.stringify(state);
    if (sent.get(win) === json) return;
    sent.set(win, json);
    win.webContents.executeJavaScript(`window.pm&&window.pm(${json})`).catch(() => sent.delete(win));
  };

  function show(active) {
    clearTimeout(hideTimer);
    hideTimer = null;
    if (!on) ensureWindows();
    on = true;
    tracker?.watch(active.screen ? [] : active.targets, ownIds());
    const states = layout(active);
    for (const [id, win] of windows) {
      if (win.isDestroyed()) continue;
      // Show desktop (Win+D) and the like minimize every window, this one too: it comes back while the agent acts.
      if (win.isMinimized()) win.restore();
      if (!win.isVisible()) win.showInactive();
      const state = states.get(id);
      if (state) send(win, state);
    }
  }

  function tick() {
    const active = readActive(activeDir);
    current = active;
    if (active) show(active);
    else if (on) {
      tracker?.watch([], []);
      on = false;
      // Fades out as it was.
      for (const win of windows.values()) send(win, { ...(last.get(win) ?? { color: FALLBACK, edge: false, frames: [] }), on: false });
      hideTimer = setTimeout(() => {
        if (on) return;
        for (const win of windows.values()) if (!win.isDestroyed()) win.hide();
      }, FADE_MS + 50);
    }
  }

  // Screens come and go: windows follow them the next time it shows.
  const reset = () => {
    for (const win of windows.values()) if (!win.isDestroyed()) win.destroy();
    windows.clear();
    on = false;
  };
  screen.on("display-added", reset);
  screen.on("display-removed", reset);
  screen.on("display-metrics-changed", reset);
  const timer = setInterval(tick, interval);

  return {
    stop() {
      clearInterval(timer);
      tracker?.stop();
      clearTimeout(hideTimer);
      screen.off("display-added", reset);
      screen.off("display-removed", reset);
      screen.off("display-metrics-changed", reset);
      for (const win of windows.values()) if (!win.isDestroyed()) win.destroy();
      windows.clear();
    },
  };
}
