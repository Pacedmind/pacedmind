import type { NoteDisplay, NoteRegion } from "./task-note-workspace";
import { noteCorner, noteSpacePreview } from "../../desktop/task-note-layout.mjs";

export function spaceRegions(display: NoteDisplay, id: string, bounds: NoteRegion) {
  const previous = display.groups.find(g => g.key === id);
  const original = { ...display.settings.regions, ...Object.fromEntries(display.groups.map(g => [g.key, { x: g.x, y: g.y, width: g.width, height: g.height }])) };
  if (!previous) return { ...original, [id]: bounds };
  const close = (a: number, b: number) => Math.abs(a - b) < .001;
  const overlaps = (a: NoteRegion, b: NoteRegion) => a.x < b.x + b.width - .000001 && b.x < a.x + a.width - .000001 && a.y < b.y + b.height - .000001 && b.y < a.y + a.height - .000001;
  const valid = (r: NoteRegion) => r.width >= .01 - .000001 && r.height >= .01 - .000001;
  const moving = close(previous.width, bounds.width) && close(previous.height, bounds.height);
  const resolve = (target: NoteRegion) => {
    const regions = { ...original, [id]: target };
    // Cut only the intruding edge of a neighbour, retaining its far edge. These
    // regions remain subsets of the original spaces, so they cannot collide.
    for (const other of display.groups) {
      if (other.key === id || !overlaps(target, other)) continue;
      const candidates = [
        { ...original[other.key], width: target.x - other.x },
        { ...original[other.key], x: target.x + target.width, width: other.x + other.width - target.x - target.width },
        { ...original[other.key], height: target.y - other.y },
        { ...original[other.key], y: target.y + target.height, height: other.y + other.height - target.y - target.height },
      ].filter(valid).sort((a, b) => b.width * b.height - a.width * a.height);
      if (!candidates.length) return null;
      regions[other.key] = candidates[0];
    }
    // Keep shared dividers connected when they retreat as well. Only expand a
    // neighbour when the expanded area is free, including at four-way corners.
    for (const other of display.groups) {
      if (other.key === id) continue;
      const next = { ...regions[other.key] };
      if (close(other.y, previous.y) && close(other.height, previous.height)) {
        if (close(other.x, previous.x + previous.width)) { const right = next.x + next.width; next.x = target.x + target.width; next.width = right - next.x; }
        if (close(other.x + other.width, previous.x)) next.width = target.x - next.x;
      }
      if (close(other.x, previous.x) && close(other.width, previous.width)) {
        if (close(other.y, previous.y + previous.height)) { const bottom = next.y + next.height; next.y = target.y + target.height; next.height = bottom - next.y; }
        if (close(other.y + other.height, previous.y)) next.height = target.y - next.y;
      }
      if (valid(next) && !display.groups.some(g => g.key !== other.key && overlaps(next, regions[g.key]))) regions[other.key] = next;
    }
    return regions;
  };
  const resolved = resolve(bounds);
  if (resolved) return resolved;
  // A space cannot consume a neighbour completely. Stop at the last position
  // that leaves every region present, preserving the dragged size when moving.
  let low = 0, high = 1, result = original;
  for (let step = 0; step < 30; step++) {
    const ratio = (low + high) / 2;
    const target = { x: previous.x + (bounds.x - previous.x) * ratio, y: previous.y + (bounds.y - previous.y) * ratio, width: moving ? previous.width : previous.width + (bounds.width - previous.width) * ratio, height: moving ? previous.height : previous.height + (bounds.height - previous.height) * ratio };
    const next = resolve(target);
    if (next) { low = ratio; result = next; } else high = ratio;
  }
  return result;
}

export function spacePreviews(display: NoteDisplay, regions: Record<string, NoteRegion> = {}) {
  const screen = { x: 0, y: 0, width: display.width, height: display.height };
  const groups = display.groups.map(g => ({ ...g, region: regions[g.key] ?? g }));
  const notesByGroup = new Map<string, NoteDisplay["notes"]>();
  for (const note of display.notes) {
    if (!notesByGroup.has(note.groupKey)) notesByGroup.set(note.groupKey, []);
    notesByGroup.get(note.groupKey)!.push(note);
  }
  return groups.map(g => {
    const r = g.region, fill = display.settings.fills[g.key];
    const area = { x: Math.round(r.x * display.width), y: Math.round(r.y * display.height), width: Math.floor(r.width * display.width), height: Math.floor(r.height * display.height) };
    const corner = noteCorner(screen, area, fill?.corner, groups.length);
    const preview = noteSpacePreview(area, g.count, display.settings.size, display.settings.arrangement, corner, fill?.axis ?? (display.settings.arrangement === "columns" ? "vertical" : "horizontal"));
    const overlap = groups.some(other => other.key !== g.key && r.x < other.region.x + other.region.width - .001 && other.region.x < r.x + r.width - .001 && r.y < other.region.y + other.region.height - .001 && other.region.y < r.y + r.height - .001);
    return { ...g, preview, overlap, notes: notesByGroup.get(g.key) ?? [] };
  });
}
