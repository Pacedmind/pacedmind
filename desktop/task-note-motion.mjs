// One scheduler for all native windows. Replacing an operation starts at the current frame.
export function createNoteMotion({ enabled = () => true, now = () => performance.now(), schedule = tick => setInterval(tick, 16), unschedule = clearInterval } = {}) {
  const jobs = new Map();
  let timer = null;
  const sameBounds = (a, b) => a === b || !!a && !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
  const stopTimer = () => { if (!jobs.size && timer !== null) { unschedule(timer); timer = null; } };
  const applyBounds = (window, bounds, previous) => {
    if (sameBounds(bounds, previous)) return;
    if (bounds.width === previous.width && bounds.height === previous.height && window.setPosition) window.setPosition(bounds.x, bounds.y);
    else window.setBounds(bounds);
  };
  const tick = () => {
    const time = now();
    for (const [note, job] of jobs) {
      if (note.window.isDestroyed()) { jobs.delete(note); continue; }
      if (time < job.start) continue;
      const t = Math.max(0, Math.min(1, (time - job.start) / job.duration));
      const ease = 1 - (1 - t) ** 3;
      if (job.bounds) {
        // Resize once, then move the native surface. Resizing every frame also
        // relayouts and repaints each card's renderer while it is travelling.
        const b = { x: Math.round(job.from.x + (job.bounds.x - job.from.x) * ease), y: Math.round(job.from.y + (job.bounds.y - job.from.y) * ease), width: job.bounds.width, height: job.bounds.height };
        applyBounds(note.window, b, job.lastBounds);
        job.lastBounds = b;
      }
      if (job.opacity !== undefined) {
        const opacity = job.fromOpacity + (job.opacity - job.fromOpacity) * ease;
        if (opacity !== job.lastOpacity) note.window.setOpacity?.(opacity);
        job.lastOpacity = opacity;
      }
      if (t === 1) { jobs.delete(note); job.done?.(); }
    }
    stopTimer();
  };
  return {
    has: note => jobs.has(note),
    cancel(note) { jobs.delete(note); stopTimer(); },
    run(note, { bounds, opacity, delay = 0, immediate = false, done }) {
      if (note.window.isDestroyed()) { jobs.delete(note); stopTimer(); return; }
      const pending = jobs.get(note);
      const instant = immediate || !enabled() || note.reducedMotion || !note.ready;
      if (!instant && pending && sameBounds(pending.bounds, bounds) && pending.opacity === opacity) { if (done) pending.done = done; return; }
      jobs.delete(note);
      const from = bounds ? note.window.getBounds() : null;
      const fromOpacity = opacity !== undefined ? note.window.getOpacity?.() ?? 1 : undefined;
      if (instant || (!bounds || sameBounds(bounds, from)) && (opacity === undefined || opacity === fromOpacity)) {
        if (bounds) applyBounds(note.window, bounds, from);
        if (opacity !== undefined && opacity !== fromOpacity) note.window.setOpacity?.(opacity);
        done?.(); stopTimer(); return;
      }
      jobs.set(note, { from, fromOpacity, lastBounds: from, lastOpacity: fromOpacity, bounds, opacity, start: now() + delay, duration: 240, done });
      if (timer === null) { timer = schedule(tick); timer?.unref?.(); }
    },
  };
}
