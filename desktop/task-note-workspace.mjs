import { noteCapacity, noteCorner, noteLayout, noteMinimum } from "./task-note-layout.mjs";

export const NOTE_COLORS = { blue: "#6A8DC3", teal: "#68AAB9", green: "#70B192", sand: "#C8A565", rose: "#B97C97", violet: "#9485C0" };
export const DEFAULT_LAYOUT = { size: "medium", group: "none", arrangement: "grid", order: "manual", color: "none", emphasis: true, animation: "shuffle", regions: {}, fills: {} };
const choices = { size: ["xs", "small", "medium", "large"], group: ["none", "focus", "project", "area", "priority", "status", "deadline"], arrangement: ["grid", "columns", "rows"], order: ["manual", "relevance", "deadline"], color: ["none", "project", "area", ...Object.keys(NOTE_COLORS)], animation: ["shuffle", "right", "diagonal", "together", "cascade", "center", "none"] };
export function noteColor(meta, mode) {
  const color = mode === "project" ? meta?.projectColor ?? meta?.areaColor : mode === "area" ? meta?.areaColor : NOTE_COLORS[mode];
  return typeof color === "string" && /^#[\da-f]{6}$/i.test(color) ? color : null;
}
export const refOf = (n) => `${n.id}:${n.createdAt}`;
export function layoutSettings(raw) {
  const result = { ...DEFAULT_LAYOUT, regions: {}, fills: {} };
  for (const [key, values] of Object.entries(choices)) if (values.includes(raw?.[key])) result[key] = raw[key];
  if (typeof raw?.emphasis === "boolean") result.emphasis = raw.emphasis;
  for (const [key, r] of Object.entries(raw?.regions ?? {}).slice(0, 100)) {
    if (key.length <= 180 && validRegion(r)) result.regions[key] = { x: r.x, y: r.y, width: r.width, height: r.height };
  }
  for (const [key, fill] of Object.entries(raw?.fills ?? {}).slice(0, 100)) {
    if (key.length <= 180 && ["auto", "top-left", "top-right", "bottom-left", "bottom-right"].includes(fill?.corner) && ["horizontal", "vertical"].includes(fill?.axis)) result.fills[key] = { corner: fill.corner, axis: fill.axis };
  }
  return result;
}
export function validRegion(r) {
  return r && [r.x, r.y, r.width, r.height].every(Number.isFinite) && r.x >= 0 && r.y >= 0 &&
    r.width > 0 && r.height > 0 && r.x + r.width <= 1.001 && r.y + r.height <= 1.001;
}
const rank = { urgent: 4, high: 3, medium: 2, low: 1, none: 0 };
function day(now) { return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`; }
export function importance(meta, now = new Date()) {
  if (!meta || ["done", "canceled"].includes(meta.status)) return "quiet";
  const today = day(now);
  if (rank[meta.priority] >= 3 || (meta.dueDate && meta.dueDate.slice(0, 10) <= today) || meta.plannedDate === today) return "strong";
  return meta.priority === "low" || meta.status === "backlog" ? "quiet" : "normal";
}
export function noteGroups(notes, settings, now = new Date()) {
  const groups = new Map();
  for (const n of notes) {
    const m = n.meta ?? {}, mode = settings.group;
    let key = "all", name = "All notes";
    if (mode === "project") {
      key = m.projectId ? `project:${m.projectId}` : `area:${m.areaId ?? "none"}:todos`;
      name = m.projectName || m.areaName || "Inbox";
    }
    if (mode === "area") { key = `area:${m.areaId ?? "none"}`; name = m.areaName || "Inbox"; }
    if (mode === "priority") { key = `priority:${m.priority ?? "none"}`; name = ({ urgent: "Urgent", high: "High priority", medium: "Medium priority", low: "Low priority", none: "No priority" })[m.priority ?? "none"]; }
    if (mode === "focus") {
      const focus = importance(m, now) === "strong";
      key = focus ? "focus" : ["in_progress", "in_review"].includes(m.status) ? "progress" : "later";
      name = { focus: "Focus", progress: "In progress", later: "Later" }[key];
    }
    if (mode === "status") { key = `status:${m.status ?? "todo"}`; name = ({ backlog: "Backlog", todo: "To do", in_progress: "In progress", in_review: "In review", done: "Done", canceled: "Canceled" })[m.status] ?? "To do"; }
    if (mode === "deadline") {
      const due = m.dueDate?.slice(0, 10), today = day(now), week = new Date(now); week.setDate(week.getDate() + 7);
      key = !due ? "no-date" : due < today ? "overdue" : due === today ? "today" : due <= day(week) ? "week" : "later";
      name = { "no-date": "No deadline", overdue: "Overdue", today: "Today", week: "Next 7 days", later: "Later" }[key];
    }
    if (!groups.has(key)) groups.set(key, { key, name, notes: [] });
    groups.get(key).notes.push(n);
  }
  for (const g of groups.values()) {
    if (settings.order === "deadline") g.notes.sort((a, b) => (a.meta?.dueDate ?? "9999").localeCompare(b.meta?.dueDate ?? "9999") || a.id - b.id);
    if (settings.order === "relevance") g.notes.sort((a, b) =>
      Number(importance(b.meta, now) === "strong") - Number(importance(a.meta, now) === "strong") ||
      (rank[b.meta?.priority] ?? 0) - (rank[a.meta?.priority] ?? 0) || (a.meta?.dueDate ?? "9999").localeCompare(b.meta?.dueDate ?? "9999") || a.id - b.id);
  }
  const sequence = settings.group === "focus" ? ["focus", "progress", "later"] : settings.group === "status" ? ["status:backlog", "status:todo", "status:in_progress", "status:in_review", "status:done", "status:canceled"] : settings.group === "deadline" ? ["overdue", "today", "week", "later", "no-date"] : null;
  return [...groups.values()].sort((a, b) => sequence ? sequence.indexOf(a.key) - sequence.indexOf(b.key) : settings.group === "priority" ? (rank[b.key.split(":")[1]] ?? 0) - (rank[a.key.split(":")[1]] ?? 0) :
    (settings.group === "project" ? (a.notes[0].meta?.areaName ?? "").localeCompare(b.notes[0].meta?.areaName ?? "") : 0) || a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
}
export function pixelRegion(area, r) {
  return { x: area.x + Math.round(r.x * area.width), y: area.y + Math.round(r.y * area.height), width: Math.floor(r.width * area.width), height: Math.floor(r.height * area.height) };
}
export function normalRegion(area, r) {
  return { x: (r.x - area.x) / area.width, y: (r.y - area.y) / area.height, width: r.width / area.width, height: r.height / area.height };
}
const overlaps = (a, b) => a.x < b.x + b.width - .001 && b.x < a.x + a.width - .001 && a.y < b.y + b.height - .001 && b.y < a.y + a.height - .001;

/** Partition along whole rows/columns, choosing only splits that keep every group readable. */
function partition(groups, area, size, budget = { left: 3000, failed: new Set() }) {
  if (--budget.left < 0) return null;
  const total = groups.reduce((s, g) => s + g.notes.length, 0);
  if (total > noteCapacity(area, size)) return null;
  if (groups.length === 1) return [{ group: groups[0], area }];
  const cacheKey = `${groups[0].key}:${groups.length}:${area.width}:${area.height}`;
  if (budget.failed.has(cacheKey)) return null;
  for (const axis of (area.width > area.height ? ["x", "y"] : ["y", "x"])) {
    const dimension = axis === "x" ? "width" : "height";
    for (let split = 1; split < groups.length; split++) {
      const left = groups.slice(0, split), right = groups.slice(split);
      const ratio = left.reduce((s, g) => s + g.notes.length, 0) / total;
      // Try exact card boundaries too: proportional splits often waste a whole
      // column when one project has many more cards than its neighbours.
      const cell = noteMinimum(size)[dimension] + 12;
      const cuts = [ratio, .5].map(f => Math.round(area[dimension] * f));
      for (let i = 1; i * cell + 20 < area[dimension]; i++) cuts.push(i * cell + 20, area[dimension] - i * cell - 20);
      for (const distance of new Set(cuts)) {
        const minimum = noteMinimum(size)[dimension] + 32;
        if (distance < minimum || area[dimension] - distance < minimum) continue;
        const a = { ...area, [dimension]: distance }, b = { ...area, [axis]: area[axis] + distance, [dimension]: area[dimension] - distance };
        const first = partition(left, a, size, budget);
        if (!first) continue;
        const last = partition(right, b, size, budget);
        if (last) return [...first, ...last];
      }
    }
  }
  budget.failed.add(cacheKey);
  return null;
}

function strips(groups, area, size, arrangement) {
  const axis = arrangement === "columns" ? "x" : "y", dimension = axis === "x" ? "width" : "height";
  // Keep equal spaces when they fit; otherwise give the larger groups more room.
  const minima = groups.map(g => {
    let low = noteMinimum(size)[dimension] + 32, high = area[dimension];
    if (g.notes.length > noteCapacity(area, size)) return high + 1;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (noteCapacity({ ...area, [dimension]: mid }, size) >= g.notes.length) high = mid;
      else low = mid + 1;
    }
    return low;
  });
  if (minima.reduce((sum, n) => sum + n, 0) > area[dimension]) return null;
  const lengths = [...minima];
  let remaining = area[dimension], pending = groups.map((_, i) => i);
  while (pending.length) {
    const share = remaining / pending.length;
    const fixed = pending.filter(i => minima[i] > share);
    if (!fixed.length) { pending.forEach(i => { lengths[i] = share; }); break; }
    for (const i of fixed) remaining -= minima[i];
    pending = pending.filter(i => !fixed.includes(i));
  }
  let edge = 0;
  return groups.map((group, i) => {
    const start = Math.round(edge); edge += lengths[i];
    return { group, area: { ...area, [axis]: area[axis] + start, [dimension]: Math.round(edge) - start } };
  });
}
export function workspaceLayout(area, notes, settings) {
  if (!notes.length) return { groups: [], placements: [] };
  const groups = noteGroups(notes, settings);
  const explicit = groups.every(g => settings.regions[g.key]);
  let regions = explicit ? groups.map(group => ({ group, area: pixelRegion(area, settings.regions[group.key]) })) :
    (["columns", "rows"].includes(settings.arrangement) ? strips(groups, area, settings.size, settings.arrangement) : null) ?? partition(groups, area, settings.size);
  const wrapped = !explicit && ["columns", "rows"].includes(settings.arrangement) && regions?.some(r => settings.arrangement === "columns" ? r.area.height !== area.height : r.area.width !== area.width);
  if (!regions) {
    if (groups.some(g => settings.regions[g.key])) return null;
    const layout = noteLayout(area, notes.length, settings.size);
    if (!layout) return null;
    return { groups: [], placements: groups.flatMap(g => g.notes).map((n, i) => ({ note: n, bounds: layout[i] })), compact: true, wrapped: false };
  }
  regions = regions.map(({ group, area: a }) => ({ group, area: settings.regions[group.key] ? pixelRegion(area, settings.regions[group.key]) : a }));
  if (regions.some((r, i) => regions.slice(i + 1).some(other => overlaps(r.area, other.area)))) return null;
  const placements = [];
  for (const r of regions) {
    const fill = settings.fills[r.group.key];
    const corner = noteCorner(area, r.area, fill?.corner, regions.length);
    const layout = noteLayout(r.area, r.group.notes.length, settings.size, settings.arrangement, corner, fill?.axis ?? (settings.arrangement === "columns" ? "vertical" : "horizontal"));
    if (!layout) return null;
    r.group.notes.forEach((note, i) => placements.push({ note, bounds: layout[i] }));
  }
  return { groups: regions.map(r => ({ key: r.group.key, name: r.group.name, count: r.group.notes.length, ...normalRegion(area, r.area) })), placements, wrapped: !!wrapped };
}

/** Whole wave stays under 180 ms even on a monitor with dozens of notes. */
export function animationDelays(notes, mode, random = Math.random) {
  const list = [...notes];
  if (mode === "shuffle") for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [list[i], list[j]] = [list[j], list[i]]; }
  const spatial = ["right", "diagonal", "cascade", "center"].includes(mode);
  const positions = spatial ? new Map(list.map(n => [n, n.window.getBounds()])) : null;
  const bounds = n => positions.get(n);
  if (mode === "right") list.sort((a, b) => bounds(b).x - bounds(a).x || bounds(a).y - bounds(b).y);
  if (mode === "diagonal") list.sort((a, b) => bounds(a).x + bounds(a).y - bounds(b).x - bounds(b).y);
  if (mode === "cascade") list.sort((a, b) => bounds(a).y - bounds(b).y || bounds(a).x - bounds(b).x);
  if (mode === "center" && list.length) {
    const points = list.map(bounds), x = points.reduce((sum, b) => sum + b.x, 0) / points.length, y = points.reduce((sum, b) => sum + b.y, 0) / points.length;
    const distance = n => (bounds(n).x - x) ** 2 + (bounds(n).y - y) ** 2;
    list.sort((a, b) => distance(a) - distance(b));
  }
  return new Map(list.map((n, i) => [n, ["none", "together"].includes(mode) ? 0 : Math.round(i * Math.min(32, 180 / Math.max(1, list.length - 1)))]));
}
