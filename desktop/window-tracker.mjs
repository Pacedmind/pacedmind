import { spawn, execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * Where the windows an agent works in are right now, for the computer use overlay (computer-overlay.mjs) on Windows:
 * the agent's shim reads them through Cua Driver twice a second, which leaves the outline behind when a window moves
 * or is minimized. This asks Windows itself, about sixty times a second, through a small helper compiled from the C#
 * below with the compiler .NET Framework puts on every Windows 10 and 11 (once per version of it, into `dir`).
 *
 * For each window it watches it says whether it shows (not minimized, hidden or on another virtual desktop), its
 * visible frame in pixels (as Cua Driver gives them), and the windows on top of it that overlap it, leaving out the
 * ones it's told to ignore (the overlay's own) and click-through ones. It writes a line only when that changes. It
 * reads nothing but window positions and styles, and ends when its input closes, so it never outlives the app.
 *
 * Elsewhere, or when it can't be built, `createWindowTracker` gives null and the overlay keeps to the shim's windows.
 */

const SOURCE = String.raw`using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

static class PacedMindWindowTracker {
  [StructLayout(LayoutKind.Sequential)] struct Rect { public int L, T, R, B; }
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out Rect r);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] static extern IntPtr GetWindowLongPtr(IntPtr h, int index);
  [DllImport("user32.dll")] static extern IntPtr SetProcessDpiAwarenessContext(IntPtr context);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attribute, out Rect value, int size);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attribute, out int value, int size);

  static long[] watch = new long[0];
  static HashSet<long> ignore = new HashSet<long>();
  static readonly object gate = new object();

  static bool Bounds(IntPtr h, out Rect r) {
    if (DwmGetWindowAttribute(h, 9, out r, 16) == 0) return true;
    return GetWindowRect(h, out r);
  }
  static bool Cloaked(IntPtr h) {
    int v;
    return DwmGetWindowAttribute(h, 14, out v, 4) == 0 && v != 0;
  }
  static bool Shows(IntPtr h) { return IsWindowVisible(h) && !IsIconic(h) && !Cloaked(h); }
  static void Box(StringBuilder sb, long id, Rect r) {
    sb.Append("{\"id\":").Append(id).Append(",\"x\":").Append(r.L).Append(",\"y\":").Append(r.T)
      .Append(",\"w\":").Append(r.R - r.L).Append(",\"h\":").Append(r.B - r.T);
  }

  static void Read() {
    string line;
    while ((line = Console.ReadLine()) != null) {
      string[] parts = line.Split(';');
      var w = new List<long>();
      var ig = new HashSet<long>();
      foreach (string s in parts[0].Split(',')) { long v; if (long.TryParse(s, out v)) w.Add(v); }
      if (parts.Length > 1) foreach (string s in parts[1].Split(',')) { long v; if (long.TryParse(s, out v)) ig.Add(v); }
      lock (gate) { watch = w.ToArray(); ignore = ig; }
    }
    Environment.Exit(0);
  }

  static void Main() {
    try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch (Exception) { }
    var reader = new Thread(Read);
    reader.IsBackground = true;
    reader.Start();
    string last = null;
    while (true) {
      long[] w;
      HashSet<long> ig;
      lock (gate) { w = watch; ig = ignore; }
      var sb = new StringBuilder("[");
      for (int i = 0; i < w.Length; i++) {
        if (i > 0) sb.Append(',');
        IntPtr h = new IntPtr(w[i]);
        Rect r;
        if (!IsWindow(h) || !Bounds(h, out r)) { sb.Append("{\"id\":").Append(w[i]).Append(",\"gone\":true}"); continue; }
        Box(sb, w[i], r);
        bool shows = Shows(h);
        sb.Append(",\"shows\":").Append(shows ? "true" : "false").Append(",\"above\":[");
        if (shows) {
          bool first = true;
          IntPtr p = GetWindow(h, 3);
          for (int n = 0; p != IntPtr.Zero && n < 4000; n++, p = GetWindow(p, 3)) {
            long id = p.ToInt64();
            if (ig.Contains(id) || !Shows(p)) continue;
            if ((GetWindowLongPtr(p, -20).ToInt64() & 0x20) != 0) continue;
            Rect q;
            if (!Bounds(p, out q) || q.R <= q.L || q.B <= q.T) continue;
            if (q.R <= r.L || q.L >= r.R || q.B <= r.T || q.T >= r.B) continue;
            if (!first) sb.Append(',');
            first = false;
            Box(sb, id, q);
            sb.Append('}');
          }
        }
        sb.Append("]}");
      }
      sb.Append(']');
      string now = sb.ToString();
      if (now != last) {
        Console.Out.Write(now + "\n");
        Console.Out.Flush();
        last = now;
      }
      Thread.Sleep(w.Length == 0 ? 250 : 16);
    }
  }
}
`;

const COMPILERS = ["Framework64", "Framework"].map((dir) => path.join(process.env.SystemRoot || "C:\\Windows", "Microsoft.NET", dir, "v4.0.30319", "csc.exe"));
// With nothing to watch for this long, the helper ends; it starts again when an agent next acts.
const IDLE_MS = 60_000;

/** The helper, built once per version of the source; null when it can't be. */
function build(dir) {
  const hash = crypto.createHash("sha256").update(SOURCE).digest("hex").slice(0, 12);
  const exe = path.join(dir, `window-tracker-${hash}.exe`);
  if (fs.existsSync(exe)) return Promise.resolve(exe);
  const compiler = COMPILERS.find((file) => fs.existsSync(file));
  if (!compiler) return Promise.resolve(null);
  fs.mkdirSync(dir, { recursive: true });
  const source = path.join(dir, `window-tracker-${hash}.cs`);
  const partial = `${exe}.${process.pid}.tmp`;
  fs.writeFileSync(source, SOURCE);
  return new Promise((resolve) => {
    execFile(compiler, ["/nologo", "/optimize+", "/target:exe", "/platform:anycpu", `/out:${partial}`, source], { windowsHide: true, timeout: 60_000 }, (error) => {
      fs.rmSync(source, { force: true });
      if (error || !fs.existsSync(partial)) {
        fs.rmSync(partial, { force: true });
        return resolve(null);
      }
      try {
        fs.renameSync(partial, exe);
      } catch {
        fs.rmSync(partial, { force: true });
        if (!fs.existsSync(exe)) return resolve(null);
      }
      // Earlier versions' helpers.
      for (const name of fs.readdirSync(dir)) {
        if (/^window-tracker-[0-9a-f]{12}\.exe$/.test(name) && path.join(dir, name) !== exe) fs.rmSync(path.join(dir, name), { force: true });
      }
      resolve(exe);
    });
  });
}

/**
 * `watch(ids, ignore)` says which windows to follow (Cua Driver's ids, which are HWNDs) and which to leave out of what
 * lies on top; `get(id)` gives what was last seen of one (`{ x, y, w, h, shows, above, gone }` in pixels, or undefined);
 * `onChange` is called when anything changes; `works` is false once it's clear the helper can't run.
 */
export function createWindowTracker({ dir, onChange }) {
  if (process.platform !== "win32") return null;
  let child = null;
  let starting = null;
  let broken = false;
  // Built ahead where computer use is set up, so the first outline needn't wait for the compiler.
  let built = null;
  const helper = () => (built ??= build(dir));
  if (fs.existsSync(dir)) helper().then((exe) => { if (!exe) broken = true; });
  let wanted = "";
  let idleTimer = null;
  let seen = new Map();

  const stopChild = () => {
    if (child) child.kill();
    child = null;
  };
  const start = () => {
    if (child || starting || broken) return;
    starting = helper().then((exe) => {
      starting = null;
      if (!exe) {
        broken = true;
        return;
      }
      const proc = spawn(exe, [], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
      child = proc;
      let buf = "";
      proc.stdout.setEncoding("utf8");
      proc.stdout.on("data", (chunk) => {
        buf += chunk;
        let at;
        let latest = null;
        while ((at = buf.indexOf("\n")) >= 0) {
          latest = buf.slice(0, at);
          buf = buf.slice(at + 1);
        }
        if (latest === null) return;
        try {
          const list = JSON.parse(latest);
          seen = new Map(list.map((w) => [w.id, w]));
        } catch {
          return;
        }
        onChange();
      });
      proc.on("error", () => {});
      proc.on("exit", () => {
        if (child === proc) child = null;
        seen = new Map();
      });
      proc.stdin.on("error", () => {});
      proc.stdin.write(`${wanted}\n`);
    }, () => {
      starting = null;
      broken = true;
    });
  };

  return {
    watch(ids, ignore) {
      const line = `${ids.join(",")};${ignore.join(",")}`;
      if (ids.length > 0) {
        clearTimeout(idleTimer);
        idleTimer = null;
        start();
      } else if (!idleTimer && child) {
        idleTimer = setTimeout(stopChild, IDLE_MS);
      }
      if (line === wanted) return;
      wanted = line;
      // Windows it no longer watches are no longer known.
      const keep = new Set(ids);
      seen = new Map([...seen].filter(([id]) => keep.has(id)));
      if (child) child.stdin.write(`${line}\n`);
    },
    get: (id) => seen.get(id),
    /** Whether it can tell where windows are (until it knows it can't, it's about to). */
    get works() {
      return !broken;
    },
    stop() {
      clearTimeout(idleTimer);
      stopChild();
    },
  };
}
