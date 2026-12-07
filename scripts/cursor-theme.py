#!/usr/bin/env python3
"""Build the dotLottie source archive for one of PacedMind's Cua Driver cursor themes (one per agent, in its color).
`npm run cursor-themes` (scripts/cursor-themes.mjs) runs it for each agent, compiles the archives with Cua Driver and
writes them into src/server/execute/cursor-themes.ts, which the app installs next to the driver.

Target: Cua Driver 0.38.0, source schema ``cua.cursor-theme/2``, profile
``cua-driver-actions-v2``. The format and the helper structure follow Cua's
own MIT-licensed generator for ``cua.default``
(libs/cua-driver/rust/crates/cursor-overlay/assets/build_default_theme.py at
tag cua-driver-rs-v0.38.0); the artwork here is PacedMind's own.

Standard library only; the archive is deterministic (fixed timestamps, sorted
JSON keys, fixed entry order), so the same script always gives the same bytes
and therefore the same source hash in the compiled theme.

Usage:
  python scripts/cursor-theme.py --agent claude --output claude.lottie
  python scripts/cursor-theme.py --agent codex --still N --output x.lottie   # review aid:
      every action's still_frame becomes min(N, frames-1)
"""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path
from typing import Any, Sequence
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

# The agents' colors, as globals.css has them; --agent picks one, and the theme's id and name.
AGENTS = {"claude": ("Claude", "#d97757"), "codex": ("Codex", "#7b8cff")}
THEME_ID = "com.pacedmind.cursor.claude"
THEME_NAME = "PacedMind (Claude)"
THEME_VERSION = "1.0.0"
THEME_AUTHOR = "PacedMind"
THEME_LICENSE = "AGPL-3.0-only"

CANVAS = 128
FPS = 30


def rgb(hex_color: str) -> list[float]:
    value = hex_color.lstrip("#")
    return [round(int(value[i:i + 2], 16) / 255, 4) for i in (0, 2, 4)] + [1]


INK = rgb("#18181b")       # pointer and glyph body
OUTLINE = rgb("#f4f4f5")   # thin outline for contrast on dark backgrounds
ACCENT = rgb("#d97757")    # the agent's color: glow, click ring, small details

# The tip of the pointer and the theme hotspot. The pointer's axis runs at 45°
# down and to the right of the tip, which is the renderer's resting heading
# (π/4): while it moves, the renderer turns the artwork about this point.
HOTSPOT = (47.0, 38.0)
# Centre of the small action glyphs, up and to the left of the tip.
GLYPH = (23.0, 22.0)
GLYPH_SCALE = 1.15

# Widths in canvas units. The canvas is shown at 42 pt, so 1 unit ≈ 0.33 pt.
POINTER_OUTLINE = 6.6   # stroke under the fill: 3.3 units (≈1.1 pt) outside
GLYPH_CORE = 3.4
GLYPH_OUTLINE = 6.4     # 1.5 units of outline each side of the glyph stroke

Point = tuple[float, float]


# --- Lottie building blocks ---------------------------------------------------

def static(value: Any) -> dict[str, Any]:
    return {"a": 0, "k": value}


def _value(value: Any) -> list[float]:
    if isinstance(value, (int, float)):
        return [value]
    return list(value)


EASE = ({"x": [0.42], "y": [0.0]}, {"x": [0.58], "y": [1.0]})       # ease in-out
EASE_OUT = ({"x": [0.2], "y": [0.0]}, {"x": [0.2], "y": [1.0]})     # quick out


def animated(values: Sequence[tuple[int, Any]], *, ease=EASE, hold: bool = False) -> dict[str, Any]:
    frames: list[dict[str, Any]] = []
    for index, (frame, value) in enumerate(values):
        item: dict[str, Any] = {"t": frame, "s": _value(value)}
        if index + 1 < len(values):
            if hold:
                item["h"] = 1
            else:
                item["e"] = _value(values[index + 1][1])
                item["o"] = ease[0]
                item["i"] = ease[1]
        frames.append(item)
    return {"a": 1, "k": frames}


def path(vertices: Sequence[Point], in_t: Sequence[Point], out_t: Sequence[Point], *, closed: bool, name: str) -> dict[str, Any]:
    return {
        "ty": "sh",
        "nm": name,
        "ks": static({
            "v": [[round(x, 3), round(y, 3)] for x, y in vertices],
            "i": [[round(x, 3), round(y, 3)] for x, y in in_t],
            "o": [[round(x, 3), round(y, 3)] for x, y in out_t],
            "c": closed,
        }),
    }


def polyline(points: Sequence[Point], *, closed: bool = False, name: str) -> dict[str, Any]:
    zero = [(0.0, 0.0)] * len(points)
    return path(points, zero, zero, closed=closed, name=name)


def rounded_polygon(points: Sequence[Point], radii: Sequence[float], *, name: str) -> dict[str, Any]:
    """Closed polygon whose corners are rounded with cubic arcs."""
    k = 0.5523
    vertices: list[Point] = []
    in_t: list[Point] = []
    out_t: list[Point] = []
    count = len(points)
    for index, (corner, radius) in enumerate(zip(points, radii)):
        prev = points[index - 1]
        nxt = points[(index + 1) % count]
        if radius <= 0:
            vertices.append(corner)
            in_t.append((0.0, 0.0))
            out_t.append((0.0, 0.0))
            continue

        def toward(target: Point) -> Point:
            dx, dy = target[0] - corner[0], target[1] - corner[1]
            length = math.hypot(dx, dy)
            return corner[0] + dx / length * radius, corner[1] + dy / length * radius

        start = toward(prev)
        end = toward(nxt)
        vertices += [start, end]
        in_t += [(0.0, 0.0), ((corner[0] - end[0]) * k, (corner[1] - end[1]) * k)]
        out_t += [((corner[0] - start[0]) * k, (corner[1] - start[1]) * k), (0.0, 0.0)]
    return path(vertices, in_t, out_t, closed=True, name=name)


def ellipse(center: Point, size: float, *, name: str) -> dict[str, Any]:
    return {"ty": "el", "nm": name, "p": static(list(center)), "s": static([size, size]), "d": 1}


def rectangle(center: Point, width: float, height: float, roundness: float, *, name: str) -> dict[str, Any]:
    return {"ty": "rc", "nm": name, "p": static(list(center)), "s": static([width, height]), "r": static(roundness), "d": 1}


def stroke(color: list[float], width: float, opacity: float = 100) -> dict[str, Any]:
    return {"ty": "st", "c": static(color), "o": static(opacity), "w": static(width), "lc": 2, "lj": 2, "ml": 4}


def fill(color: list[float], opacity: float = 100) -> dict[str, Any]:
    return {"ty": "fl", "c": static(color), "o": static(opacity), "r": 1}


def identity_transform() -> dict[str, Any]:
    return {
        "ty": "tr",
        "p": static([0, 0]),
        "a": static([0, 0]),
        "s": static([100, 100]),
        "r": static(0),
        "o": static(100),
        "sk": static(0),
        "sa": static(0),
    }


class Motion:
    """Layer transform: optional pivot, offset, scale, rotation and opacity."""

    def __init__(self, *, pivot: Point = (0.0, 0.0), offset=None, scale=None, rotation=None, opacity=None):
        self.pivot = pivot
        self.offset = offset  # animated or static [dx, dy] added to the pivot
        self.scale = scale
        self.rotation = rotation
        self.opacity = opacity

    def ks(self) -> dict[str, Any]:
        px, py = self.pivot
        if self.offset is None:
            position = static([px, py])
        elif self.offset.get("a") == 1:
            keys = []
            for key in self.offset["k"]:
                key = dict(key)
                key["s"] = [px + key["s"][0], py + key["s"][1]]
                if "e" in key:
                    key["e"] = [px + key["e"][0], py + key["e"][1]]
                keys.append(key)
            position = {"a": 1, "k": keys}
        else:
            position = static([px + self.offset["k"][0], py + self.offset["k"][1]])
        return {
            "o": self.opacity or static(100),
            "r": self.rotation or static(0),
            "p": position,
            "a": static([px, py]),
            "s": self.scale or static([100, 100]),
        }


def layer(name: str, shapes: Sequence[dict[str, Any]], frames: int, motion: Motion | None = None) -> dict[str, Any]:
    return {
        "ddd": 0,
        "ty": 4,
        "nm": name,
        "sr": 1,
        "ks": (motion or Motion()).ks(),
        "ao": 0,
        "shapes": [*shapes, identity_transform()],
        "ip": 0,
        "op": frames,
        "st": 0,
        "bm": 0,
    }


def lottie(name: str, frames: int, layers: Sequence[dict[str, Any]]) -> dict[str, Any]:
    # Lottie draws the first layer on top; callers list layers bottom first.
    ordered = list(reversed(layers))
    for index, item in enumerate(ordered, start=1):
        item["ind"] = index
    return {
        "v": "5.12.2",
        "fr": FPS,
        "ip": 0,
        "op": frames,
        "w": CANVAS,
        "h": CANVAS,
        "nm": name,
        "ddd": 0,
        "assets": [],
        "layers": ordered,
        "markers": [],
    }


# --- The pointer ----------------------------------------------------------------

def to_canvas(u: float, v: float) -> Point:
    """Pointer-local coordinates (u along the axis from the tip, v across) to canvas."""
    c = s = math.sqrt(0.5)
    return HOTSPOT[0] + u * c - v * s, HOTSPOT[1] + u * s + v * c


# A slim arrowhead with a shallow notch at the back.
TIP_RADIUS = 2.4
WING_U, WING_V, NOTCH_U = 60.0, 24.0, 44.0
_half_angle = math.atan2(WING_V, WING_U)
# Shift the shape forward so the rounded tip's apex lands on the hotspot.
_TIP_SHIFT = 0.5375 * TIP_RADIUS * math.cos(_half_angle)

POINTER = rounded_polygon(
    [
        to_canvas(-_TIP_SHIFT, 0),
        to_canvas(WING_U - _TIP_SHIFT, WING_V),
        to_canvas(NOTCH_U - _TIP_SHIFT, 0),
        to_canvas(WING_U - _TIP_SHIFT, -WING_V),
    ],
    [TIP_RADIUS, 4.4, 3.4, 4.4],
    name="Pointer",
)

# Soft accent glow: wide, faint strokes of the pointer outline, widest first.
GLOW = [(30.0, 3.2), (24.0, 4.2), (19.0, 5.4), (14.5, 7.0), (10.5, 9.0)]


def pointer_layers(frames: int, motion: Motion | None = None) -> list[dict[str, Any]]:
    layers = [
        layer(f"Pointer glow {width:g}", [POINTER, stroke(ACCENT, width, opacity)], frames, motion)
        for width, opacity in GLOW
    ]
    # Outline stroke first, fill second: the outline only shows outside the body.
    layers.append(layer("Pointer", [POINTER, stroke(OUTLINE, POINTER_OUTLINE), fill(INK)], frames, motion))
    return layers


# --- Glyphs ---------------------------------------------------------------------
# Glyphs are drawn in a 24-unit box around GLYPH and scaled by GLYPH_SCALE;
# stroke widths are not scaled, so the lines stay as crisp as the pointer's.

GX, GY = GLYPH


def g(dx: float, dy: float) -> Point:
    return GX + dx * GLYPH_SCALE, GY + dy * GLYPH_SCALE


def gs(size: float) -> float:
    return size * GLYPH_SCALE


def glyph_layers(name: str, geometry: Sequence[dict[str, Any]], frames: int, motion: Motion | None = None,
                 *, core: list[float] = INK, width: float = GLYPH_CORE) -> list[dict[str, Any]]:
    """A stroked mark: light outline under an ink (or accent) core."""
    return [layer(name, [*geometry, stroke(OUTLINE, width + (GLYPH_OUTLINE - GLYPH_CORE)), stroke(core, width)], frames, motion)]


def dot_layers(name: str, geometry: Sequence[dict[str, Any]], frames: int, motion: Motion | None = None,
               *, color: list[float] | None = None, outline: float | None = 3.0) -> list[dict[str, Any]]:
    """A filled mark (the agent's color unless `color` says otherwise), with a thin light outline unless `outline` is None."""
    color = color or ACCENT
    paints = [fill(color)] if outline is None else [stroke(OUTLINE, outline), fill(color)]
    return [layer(name, [*geometry, *paints], frames, motion)]


def fade(frames: int, start_in: int, full: int, start_out: int, end: int) -> dict[str, Any]:
    keys = [(0, 0), (start_in, 0), (full, 100), (start_out, 100), (end, 0), (frames, 0)]
    unique = [key for index, key in enumerate(keys) if index == 0 or key[0] > keys[index - 1][0]]
    return animated(unique)


def shift(dx: float, dy: float) -> list[float]:
    """An offset in glyph units, for animated glyph positions."""
    return [dx * GLYPH_SCALE, dy * GLYPH_SCALE]


# --- Actions --------------------------------------------------------------------
# Playback (CursorAction in cua-driver-contract): idle rests; observe, scroll,
# transfer and record loop; drag and text are held (they loop until the tool
# ends, then 0.4 s later the cursor returns to idle); click (0.67 s) and key,
# navigate, app and system (1.6 s) play once. 30 fps, so 20 and 48 frames.

def action_idle() -> dict[str, Any]:
    # One still frame: the agent cursor rests without moving.
    return lottie("action_idle", 1, pointer_layers(1))


def action_observe() -> dict[str, Any]:
    frames = 48
    eye = path(
        [g(-11.5, 0), g(11.5, 0)],
        [shift(4.5, 6.2), shift(-4.5, -6.2)],
        [shift(4.5, -6.2), shift(-4.5, 6.2)],
        closed=True,
        name="Eye",
    )
    look = Motion(pivot=GLYPH, offset=animated([(0, shift(-3.5, 0)), (24, shift(3.5, 0)), (48, shift(-3.5, 0))]))
    return lottie("action_observe", frames, [
        *pointer_layers(frames),
        *glyph_layers("Eye", [eye], frames),
        *dot_layers("Pupil", [ellipse(GLYPH, gs(6.4), name="Pupil")], frames, look, outline=None),
    ])


def action_click() -> dict[str, Any]:
    frames = 20
    press = Motion(
        pivot=HOTSPOT,
        scale=animated([(0, [100, 100]), (4, [88, 88]), (10, [104, 104]), (16, [100, 100]), (20, [100, 100])], ease=EASE_OUT),
    )
    ring = Motion(
        pivot=HOTSPOT,
        scale=animated([(0, [30, 30]), (4, [45, 45]), (18, [125, 125]), (20, [125, 125])], ease=EASE_OUT),
        opacity=animated([(0, 0), (4, 100), (10, 90), (18, 0), (20, 0)]),
    )
    return lottie("action_click", frames, [
        layer("Ring", [ellipse(HOTSPOT, 34, name="Ring"), stroke(ACCENT, 3.8)], frames, ring),
        *pointer_layers(frames, press),
    ])


def action_drag() -> dict[str, Any]:
    frames = 48
    move = animated([(0, [0, 0]), (8, [0, 0]), (28, [6, 4]), (38, [6, 4]), (48, [0, 0])])
    grip = [
        ellipse(g(dx, dy), gs(5.0), name=f"Grip {dx} {dy}")
        for dx in (-3.6, 3.6)
        for dy in (-7.0, 0.0, 7.0)
    ]
    return lottie("action_drag", frames, [
        *pointer_layers(frames, Motion(offset=move)),
        *dot_layers("Grip", grip, frames, Motion(offset=move), color=INK, outline=2.8),
    ])


def action_scroll() -> dict[str, Any]:
    frames = 48
    up = polyline([g(-6, -5), g(0, -11), g(6, -5)], name="Up")
    down = polyline([g(-6, 5), g(0, 11), g(6, 5)], name="Down")
    bob = Motion(offset=animated([(0, shift(0, 2.5)), (24, shift(0, -2.5)), (48, shift(0, 2.5))]))
    wheel = Motion(opacity=animated([(0, 100), (24, 55), (48, 100)]))
    return lottie("action_scroll", frames, [
        *pointer_layers(frames),
        *glyph_layers("Chevrons", [up, down], frames, bob),
        *dot_layers("Wheel", [ellipse(GLYPH, gs(4.6), name="Wheel")], frames, wheel, outline=None),
    ])


def action_text() -> dict[str, Any]:
    frames = 48
    beam = [
        polyline([g(0, -10.5), g(0, 10.5)], name="Stem"),
        polyline([g(-4.5, -10.5), g(4.5, -10.5)], name="Top"),
        polyline([g(-4.5, 10.5), g(4.5, 10.5)], name="Bottom"),
    ]
    blink = Motion(opacity=animated([(0, 100), (18, 20), (30, 100), (48, 100)], hold=True))
    return lottie("action_text", frames, [
        *pointer_layers(frames),
        *glyph_layers("I-beam", beam, frames, blink),
    ])


def action_key() -> dict[str, Any]:
    frames = 48
    press_scale = animated(
        [(0, [100, 100]), (6, [86, 86]), (14, [104, 104]), (22, [100, 100]), (48, [100, 100])], ease=EASE_OUT
    )
    cap = Motion(pivot=GLYPH, scale=press_scale, opacity=fade(frames, 0, 3, 36, 46))
    light = Motion(pivot=GLYPH, scale=press_scale, opacity=animated([(0, 0), (6, 100), (36, 100), (46, 0), (48, 0)]))
    return lottie("action_key", frames, [
        *pointer_layers(frames),
        *glyph_layers("Keycap", [rectangle(GLYPH, gs(21), gs(19), gs(5), name="Keycap")], frames, cap),
        layer("Key light", [rectangle(g(0, 3), gs(9), 3.6, 1.8, name="Key light"), fill(ACCENT)], frames, light),
    ])


def action_navigate() -> dict[str, Any]:
    frames = 48
    arrow = [
        polyline([g(-9, 0), g(8, 0)], name="Shaft"),
        polyline([g(2, -6), g(8, 0), g(2, 6)], name="Head"),
    ]
    glide = Motion(
        offset=animated([(0, shift(-5, 0)), (22, shift(1, 0)), (48, shift(3, 0))], ease=EASE_OUT),
        opacity=fade(frames, 0, 6, 32, 44),
    )
    return lottie("action_navigate", frames, [
        *pointer_layers(frames),
        *glyph_layers("Arrow", arrow, frames, glide),
    ])


def action_app() -> dict[str, Any]:
    frames = 48
    grow = Motion(
        pivot=GLYPH,
        scale=animated([(0, [30, 30]), (12, [110, 110]), (20, [100, 100]), (48, [100, 100])], ease=EASE_OUT),
        opacity=fade(frames, 0, 6, 34, 44),
    )
    tile = gs(8.2)
    tiles = [
        rectangle(g(dx, dy), tile, tile, 2.4, name=f"Tile {dx} {dy}")
        for dx, dy in [(-5.4, -5.4), (-5.4, 5.4), (5.4, 5.4)]
    ]
    return lottie("action_app", frames, [
        *pointer_layers(frames),
        *dot_layers("Tiles", tiles, frames, grow, color=INK, outline=3.0),
        *dot_layers("Accent tile", [rectangle(g(5.4, -5.4), tile, tile, 2.4, name="Accent tile")], frames, grow, outline=3.0),
    ])


def action_transfer() -> dict[str, Any]:
    frames = 48
    up = [
        polyline([g(-5, 10), g(-5, -10)], name="Up shaft"),
        polyline([g(-10, -5), g(-5, -10), g(0, -5)], name="Up head"),
    ]
    down = [
        polyline([g(5, -10), g(5, 10)], name="Down shaft"),
        polyline([g(0, 5), g(5, 10), g(10, 5)], name="Down head"),
    ]
    rise = Motion(offset=animated([(0, shift(0, 2)), (24, shift(0, -2)), (48, shift(0, 2))]))
    fall = Motion(offset=animated([(0, shift(0, -2)), (24, shift(0, 2)), (48, shift(0, -2))]))
    return lottie("action_transfer", frames, [
        *pointer_layers(frames),
        *glyph_layers("Up", up, frames, rise),
        *glyph_layers("Down", down, frames, fall, core=ACCENT),
    ])


def action_record() -> dict[str, Any]:
    frames = 48
    pulse = Motion(
        pivot=GLYPH,
        scale=animated([(0, [80, 80]), (24, [108, 108]), (48, [80, 80])]),
        opacity=animated([(0, 70), (24, 100), (48, 70)]),
    )
    return lottie("action_record", frames, [
        *pointer_layers(frames),
        *glyph_layers("Record ring", [ellipse(GLYPH, gs(21), name="Record ring")], frames),
        layer("Record dot", [ellipse(GLYPH, gs(9.5), name="Record dot"), fill(ACCENT)], frames, pulse),
    ])


def action_system() -> dict[str, Any]:
    frames = 48
    appear = fade(frames, 0, 6, 34, 44)
    rails = [
        polyline([g(-10, -5), g(10, -5)], name="Rail 1"),
        polyline([g(-10, 5), g(10, 5)], name="Rail 2"),
    ]
    knob_a = Motion(
        pivot=g(0, -5),
        offset=animated([(0, shift(-5, 0)), (6, shift(-5, 0)), (22, shift(4, 0)), (48, shift(4, 0))]),
        opacity=appear,
    )
    knob_b = Motion(
        pivot=g(0, 5),
        offset=animated([(0, shift(5, 0)), (10, shift(5, 0)), (26, shift(-3, 0)), (48, shift(-3, 0))]),
        opacity=appear,
    )
    return lottie("action_system", frames, [
        *pointer_layers(frames),
        *glyph_layers("Rails", rails, frames, Motion(opacity=appear)),
        *dot_layers("Knob 1", [ellipse(g(0, -5), gs(7.4), name="Knob 1")], frames, knob_a, outline=3.0),
        *dot_layers("Knob 2", [ellipse(g(0, 5), gs(7.4), name="Knob 2")], frames, knob_b, color=INK, outline=3.0),
    ])


# action -> (animation factory, still frame shown under reduced motion)
ACTIONS = {
    "idle": (action_idle, 0),
    "observe": (action_observe, 12),
    "click": (action_click, 7),
    "drag": (action_drag, 0),
    "scroll": (action_scroll, 12),
    "text": (action_text, 0),
    "key": (action_key, 14),
    "navigate": (action_navigate, 22),
    "app": (action_app, 20),
    "transfer": (action_transfer, 12),
    "record": (action_record, 24),
    "system": (action_system, 26),
}


def semantic_manifest(still_override: int | None, frame_counts: dict[str, int]) -> dict[str, Any]:
    actions = {}
    for name, (_, still) in ACTIONS.items():
        if still_override is not None:
            still = min(still_override, frame_counts[name] - 1)
        actions[name] = {"animation": f"action_{name}", "still_frame": still}
    return {
        "schema": "cua.cursor-theme/2",
        "id": THEME_ID,
        "name": THEME_NAME,
        "version": THEME_VERSION,
        "author": THEME_AUTHOR,
        "license": THEME_LICENSE,
        "compatibility": {"profile": "cua-driver-actions-v2", "semantics": 2},
        "canvas": {"width": CANVAS, "height": CANVAS, "fps": FPS},
        "hotspot": {"x": round(HOTSPOT[0]), "y": round(HOTSPOT[1])},
        "actions": actions,
    }


def encoded_json(value: Any) -> bytes:
    return (json.dumps(value, sort_keys=True, separators=(",", ":")) + "\n").encode()


def write_entry(archive: ZipFile, name: str, data: bytes) -> None:
    info = ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
    info.compress_type = ZIP_DEFLATED
    info.external_attr = 0o100644 << 16
    archive.writestr(info, data, compresslevel=9)


def build(output: Path, still_override: int | None) -> None:
    animations = {f"action_{name}": factory() for name, (factory, _) in ACTIONS.items()}
    frame_counts = {name: animations[f"action_{name}"]["op"] for name in ACTIONS}
    standard_manifest = {
        "version": "2",
        "generator": "PacedMind cursor theme generator",
        "animations": [{"id": animation_id, "name": animation_id} for animation_id in animations],
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(output, "w") as archive:
        write_entry(archive, "manifest.json", encoded_json(standard_manifest))
        write_entry(archive, "cua/theme.json", encoded_json(semantic_manifest(still_override, frame_counts)))
        for animation_id, animation in animations.items():
            write_entry(archive, f"a/{animation_id}.json", encoded_json(animation))


def main() -> None:
    global THEME_ID, THEME_NAME, ACCENT
    parser = argparse.ArgumentParser()
    parser.add_argument("--agent", choices=sorted(AGENTS), required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--still", type=int, default=None, help="review aid: override every still_frame")
    args = parser.parse_args()
    name, color = AGENTS[args.agent]
    THEME_ID = f"com.pacedmind.cursor.{args.agent}"
    THEME_NAME = f"PacedMind ({name})"
    ACCENT = rgb(color)
    build(args.output.resolve(), args.still)
    print(args.output.resolve())


if __name__ == "__main__":
    main()
