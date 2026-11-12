#!/usr/bin/env python3
"""Generates docs/brand/app-icon.svg (and, with --png, app-icon-1024.png).

The pitch is described on the GROUND PLANE, in units of the centre-circle
radius, and every ground shape goes through the same pinhole camera:

    q = 1 + Y * sin(TILT) / DIST
    u = PRINCIPAL_X + SCALE * X / q
    v = PRINCIPAL_Y - SCALE * Y * cos(TILT) / q

So the mowing stripes, the white line and the "C" circle share one
perspective. The camera was fitted to the ellipse of the original raster
(docs/brand/app-icon-v0-originale.png): see the constants below.

Usage:
    python tools/brand/gen_app_icon.py            # writes the SVG
    python tools/brand/gen_app_icon.py --png      # also renders the 1024 PNG
                                                  # (headless Chrome or Edge)
    python tools/brand/gen_app_icon.py --pwa      # also writes the web icons:
        web/public/icons/icon-{192,512}.png, icon-maskable-{192,512}.png,
        apple-touch-icon.png, favicon.svg, badge-96.png, email-logo.png,
        web/public/favicon.ico and docs/brand/bimi.svg; favicon.svg and
        favicon.ico also go to landing/ (the static landing page)
"""

from __future__ import annotations

import argparse
import math
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np

REPO = Path(__file__).resolve().parents[2]
OUT_DIR = REPO / "docs" / "brand"

SIZE = 1024
CORNER_RADIUS = 218  # original: 233 px on a 1096 px tile

# --- camera -----------------------------------------------------------------
# Fitted so that the projected centre line of the ring reproduces the ellipse
# measured on the original (semi-axes 236.7 x 188.7 px, axis-aligned), then
# rescaled from the original 1096 px tile to 1024.
TILT = math.radians(37.2)  # camera axis off the vertical: cos = 188.7 / 236.7
# The ellipse fixes tilt, scale and aim, not the distance: that is a choice.
# 12.7 radii gives a scale ratio of ~1.32 between the bottom and the top edge
# of the tile (the original's line taper suggests a slightly weaker ~1.25).
# Changing DIST alone bends the ellipse: refit TILT, SCALE and PRINCIPAL_Y
# against check_ellipse().
DIST = 12.7
SCALE = 220.9  # px per ground unit at the principal point
PRINCIPAL_X = 519.9
PRINCIPAL_Y = 481.8  # the circle centre projects here: the camera aims at it

# --- pitch, on the ground (unit = centre-circle radius, Y = away from camera)
RING_WIDTH = 0.254
GAP_HALF_ANGLE = 30.0  # the opening of the "C", centred on +X (to the right)
SPOT_RADIUS = 0.105
LINE_ANGLE = -50.0  # direction of the line and of the stripes
LINE_WIDTH = 0.17
# A true halfway line, through the centre spot (the original raster's line
# missed the spot by -0.305).
LINE_OFFSET = 0.0
# Grass left between each end of the line and the outer edge of the ring, so
# the "C" keeps its own outline. 0 runs the line into the ring.
LINE_RING_GAP = 0.12
STRIPE_WIDTH = 1.0  # every stripe is as wide as the circle radius
# A stripe boundary runs along the centre of the white line.

# --- palette, sampled from the original -------------------------------------
GRASS_LIGHT = "#3c9e01"
GRASS_DARK = "#024d01"
WHITE = "#f1eded"
PIN = "#fe542d"
PIN_HIGHLIGHT = "#fe8755"
PIN_SHADE = "#dc3f10"

# --- grass grain -------------------------------------------------------------
# Fine felt-like noise on the green bands only (markings and pin stay smooth).
# On the original a flat patch of grass deviates by about 5 levels of green on
# the light bands and 4 on the dark ones, with a grain of 2-3 px. The noise
# both scales the grass colour (GRAIN_GAIN) and shifts it (GRAIN_LIFT), which
# is what gives the two bands those two different amounts.
GRAIN_FREQUENCY = 0.33  # feTurbulence base frequency, in 1/px
GRAIN_GAIN = 0.24
GRAIN_LIFT = 0.035


def project(points: np.ndarray) -> np.ndarray:
    """Ground (X, Y) -> image (u, v), for an (n, 2) array."""
    x, y = points[:, 0], points[:, 1]
    q = 1 + y * math.sin(TILT) / DIST
    return np.c_[PRINCIPAL_X + SCALE * x / q, PRINCIPAL_Y - SCALE * y * math.cos(TILT) / q]


def unproject(points: np.ndarray) -> np.ndarray:
    """Image (u, v) -> ground (X, Y)."""
    vp = (PRINCIPAL_Y - points[:, 1]) / SCALE
    y = vp / (math.cos(TILT) - vp * math.sin(TILT) / DIST)
    q = 1 + y * math.sin(TILT) / DIST
    return np.c_[(points[:, 0] - PRINCIPAL_X) / SCALE * q, y]


def path(points: np.ndarray, close: bool = True, decimals: int = 2) -> str:
    cmds = " L".join(f"{u:.{decimals}f} {v:.{decimals}f}" for u, v in points)
    return f"M{cmds}" + (" Z" if close else "")


def arc(radius: float, start_deg: float, end_deg: float, step: float = 1.0) -> np.ndarray:
    n = max(2, int(round(abs(end_deg - start_deg) / step)) + 1)
    t = np.radians(np.linspace(start_deg, end_deg, n))
    return np.c_[radius * np.cos(t), radius * np.sin(t)]


LINE_DIR = np.array([math.cos(math.radians(LINE_ANGLE)), math.sin(math.radians(LINE_ANGLE))])
# Normal pointing to the far/right side of the line (the light stripe side).
LINE_NORMAL = np.array([-LINE_DIR[1], LINE_DIR[0]])


def band(offset_from: float, offset_to: float, along_from: float, along_to: float) -> np.ndarray:
    """A ground rectangle parallel to the line: offsets are measured across it
    from the circle centre, `along` runs in the line's direction."""
    corners = [
        (along_from, offset_from),
        (along_to, offset_from),
        (along_to, offset_to),
        (along_from, offset_to),
    ]
    return np.array([a * LINE_DIR + o * LINE_NORMAL for a, o in corners])


# A view is the square of the master's pixel space that one output shows:
# (x0, y0, width). The master shows the whole tile; the other formats move and
# scale the same scene by changing only this window (the viewBox).
Window = tuple[float, float, float]
MASTER_WINDOW: Window = (0.0, 0.0, float(SIZE))


def ground_extent(window: Window = MASTER_WINDOW) -> tuple[float, float, float, float]:
    """How far the window reaches on the ground, along and across the line."""
    x0, y0, w = window
    corners = unproject(np.array([[x0, y0], [x0 + w, y0], [x0 + w, y0 + w], [x0, y0 + w]], float))
    along = corners @ LINE_DIR
    across = corners @ LINE_NORMAL
    pad = 0.5
    return along.min() - pad, along.max() + pad, across.min() - pad, across.max() + pad


def stripes(window: Window = MASTER_WINDOW, decimals: int = 2, width: float = STRIPE_WIDTH) -> list[str]:
    """Dark bands only: they sit on a full-tile light base, so no seams."""
    a0, a1, o0, o1 = ground_extent(window)
    out = []
    k_min = math.floor((o0 - LINE_OFFSET) / width)
    k_max = math.ceil((o1 - LINE_OFFSET) / width)
    for k in range(k_min, k_max + 1):
        if k % 2 == 0:
            continue  # band 0, just beyond the line, is light
        lo = LINE_OFFSET + k * width
        out.append(path(project(band(lo, lo + width, a0, a1)), decimals=decimals))
    return out


def line_segments(
    window: Window = MASTER_WINDOW,
    width: float = LINE_WIDTH,
    ring_width: float = RING_WIDTH,
    decimals: int = 2,
    gap: float = LINE_RING_GAP,
) -> list[str]:
    """The white line, as a ground rectangle, hidden inside the circle or, with
    a gap, masked by the ring's outer edge offset outwards by that gap."""
    a0, a1, _, _ = ground_extent(window)
    half = width / 2
    outer = 1 + ring_width / 2
    lo, hi = LINE_OFFSET - half, LINE_OFFSET + half
    if gap > 0:
        # A circle concentric with the ring is subtracted from the line, so
        # each end is concave and the grass between it and the ring is equally
        # wide all along. The arc is sampled on the ground, like the ring's.
        mask = outer + gap
        t = np.linspace(math.asin(lo / mask), math.asin(hi / mask), 13)
        along, across = mask * np.cos(t), mask * np.sin(t)
        ends = (
            np.r_[[(a0, lo)], np.c_[-along, across], [(a0, hi)]],
            np.r_[[(a1, hi)], np.c_[along, across][::-1], [(a1, lo)]],
        )
        return [
            path(project(end[:, :1] * LINE_DIR + end[:, 1:] * LINE_NORMAL), decimals=decimals)
            for end in ends
        ]
    # Stop each segment inside the ring's thickness, where the ring covers it.
    reach = math.sqrt(max(outer**2 - (abs(LINE_OFFSET) + half) ** 2, 0)) - ring_width / 2
    return [
        path(project(band(lo, hi, a0, -reach)), decimals=decimals),
        path(project(band(lo, hi, reach, a1)), decimals=decimals),
    ]


def ring_outline(width: float = RING_WIDTH, step: float = 1.0) -> np.ndarray:
    """The "C" in the image: a projected annulus, open on the right."""
    inner, outer = 1 - width / 2, 1 + width / 2
    g = GAP_HALF_ANGLE
    return project(np.r_[arc(outer, g, 360 - g, step), arc(inner, 360 - g, g, step)])


def ring(width: float = RING_WIDTH, step: float = 1.0, decimals: int = 2) -> str:
    """The centre circle as a projected annulus, open on the right: the "C"."""
    return path(ring_outline(width, step), decimals=decimals)


def spot(radius: float = SPOT_RADIUS, step: float = 3, decimals: int = 2) -> str:
    return path(project(arc(radius, 0, 359, step)), decimals=decimals)


def pin_tip() -> tuple[float, float]:
    """The pin stands on the centre spot, its tip a little above the spot centre."""
    spot_centre = project(np.array([[0.0, 0.0]]))[0]
    return spot_centre[0], spot_centre[1] - 26


def pin(tip_x: float, tip_y: float) -> str:
    """Handcrafted, not projected: it stands upright on the centre spot."""
    r, d, hole = 100.0, 220.0, 38.5
    cx, cy = tip_x, tip_y - d
    alpha = math.asin(r / d)
    tx, ty = r * math.cos(alpha), r * math.sin(alpha)
    body = (
        f"M{tip_x:.2f} {tip_y:.2f} "
        f"L{cx + tx:.2f} {cy + ty:.2f} "
        f"A{r} {r} 0 1 0 {cx - tx:.2f} {cy + ty:.2f} "
        "Z"
    )
    hy = cy + 3
    hole_path = (
        f"M{cx - hole:.2f} {hy:.2f} a{hole} {hole} 0 1 0 {2 * hole} 0 "
        f"a{hole} {hole} 0 1 0 {-2 * hole} 0 Z"
    )
    # Inner wall of the hole: the crescent left between the rim and the same
    # circle seen a little higher up.
    wall = (
        f"M{cx - hole:.2f} {hy:.2f} a{hole} {hole} 0 1 0 {2 * hole} 0 "
        f"a{hole} {hole} 0 1 0 {-2 * hole} 0 Z "
        f"M{cx - hole + 3:.2f} {hy - 7:.2f} a{hole - 3} {hole - 3} 0 1 0 {2 * hole - 6} 0 "
        f"a{hole - 3} {hole - 3} 0 1 0 {-2 * hole + 6} 0 Z"
    )
    return f"""
    <g id="pin">
      <path d="{body} {hole_path}" fill="url(#pin-body)" fill-rule="evenodd"/>
      <path d="{body} {hole_path}" fill="url(#pin-gloss)" fill-rule="evenodd"/>
      <clipPath id="pin-hole"><path d="{hole_path}"/></clipPath>
      <path d="{wall}" fill="url(#pin-wall)" fill-rule="evenodd" clip-path="url(#pin-hole)"/>
      <circle cx="{cx:.2f}" cy="{hy:.2f}" r="{hole + 1.5}" fill="none" stroke="#ffb08f" stroke-opacity=".55" stroke-width="2"/>
    </g>"""


def shadow(tip_x: float, tip_y: float) -> str:
    """Soft cast shadow, lying on the grass to the right of the tip."""
    # A unit circle carrying a radial gradient, stretched into a flat ellipse:
    # no blur filter, so the file stays plain vector.
    return (
        f'<circle r="1" fill="url(#shadow-fade)" '
        f'transform="translate({tip_x + 112:.2f} {tip_y + 2:.2f}) rotate(-4) scale(132 40)"/>'
    )


def box(window: Window) -> str:
    """Attributes of a rect covering the window (no x/y for the master's)."""
    x0, y0, w = window
    at = f'x="{x0:g}" y="{y0:g}" ' if (x0, y0) != (0, 0) else ""
    return f'{at}width="{w:g}" height="{w:g}"'


def view_box(window: Window) -> str:
    x0, y0, w = window
    return f"{x0:g} {y0:g} {w:g} {w:g}"


def build_svg(
    window: Window = MASTER_WINDOW,
    corner_radius: float = CORNER_RADIUS,
    px: int = SIZE,
    grain: tuple[float, float, float] = (GRAIN_FREQUENCY, GRAIN_GAIN, GRAIN_LIFT),
    line_ring_gap: float = LINE_RING_GAP,
) -> str:
    """The full-detail icon. With the defaults it is the master; another window
    reframes the same scene (the stripes and the line are recomputed so the
    grass reaches every edge of it), and corner_radius 0 makes it full-bleed."""
    grain_frequency, grain_gain, grain_lift = grain
    tip_x, tip_y = pin_tip()
    dark = "\n      ".join(f'<path d="{d}"/>' for d in stripes(window))
    lines = "\n      ".join(f'<path d="{d}"/>' for d in line_segments(window, gap=line_ring_gap))
    rx = f' rx="{corner_radius:g}"' if corner_radius else ""
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<!-- Generated by tools/brand/gen_app_icon.py: edit the script, not this file. -->
<svg xmlns="http://www.w3.org/2000/svg" viewBox="{view_box(window)}" width="{px}" height="{px}">
  <defs>
    <clipPath id="tile">
      <rect {box(window)}{rx}/>
    </clipPath>
    <radialGradient id="pin-body" gradientUnits="userSpaceOnUse" cx="{tip_x - 45:.2f}" cy="{tip_y - 245:.2f}" r="250">
      <stop offset="0" stop-color="#ff6a40"/>
      <stop offset=".55" stop-color="{PIN}"/>
      <stop offset="1" stop-color="{PIN_SHADE}"/>
    </radialGradient>
    <radialGradient id="pin-gloss" gradientUnits="userSpaceOnUse" cx="{tip_x - 52:.2f}" cy="{tip_y - 278:.2f}" r="78">
      <stop offset="0" stop-color="#ffd2bd" stop-opacity=".85"/>
      <stop offset=".45" stop-color="{PIN_HIGHLIGHT}" stop-opacity=".45"/>
      <stop offset="1" stop-color="{PIN_HIGHLIGHT}" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="pin-wall" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="{PIN_SHADE}"/>
      <stop offset="1" stop-color="#f04a22"/>
    </linearGradient>
    <radialGradient id="shadow-fade" cx="0" cy="0" r="1" fx="-.3" fy=".1">
      <stop offset="0" stop-color="#001400" stop-opacity=".96"/>
      <stop offset=".3" stop-color="#001400" stop-opacity=".78"/>
      <stop offset=".65" stop-color="#001400" stop-opacity=".32"/>
      <stop offset="1" stop-color="#001400" stop-opacity="0"/>
    </radialGradient>
    <!-- Grain: grass * (1 + gain * (n - 1/2)) + lift * (n - 1/2), where n is
         the noise, kept out of the blue channel so the specks stay grass-coloured. -->
    <filter id="grain" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB">
      <feTurbulence type="fractalNoise" baseFrequency="{grain_frequency:.4g}" numOctaves="2" seed="7"/>
      <feColorMatrix values="0 1 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 0 1" result="noise"/>
      <feComposite in="SourceGraphic" in2="noise" operator="arithmetic" k1="{grain_gain:.4g}" k2="{1 - grain_gain / 2:.4g}" k3="{grain_lift:.4g}" k4="{-grain_lift / 2:.4g}"/>
    </filter>
  </defs>
  <g clip-path="url(#tile)">
    <g id="grass" filter="url(#grain)">
      <rect {box(window)} fill="{GRASS_LIGHT}"/>
      <g id="stripes" fill="{GRASS_DARK}">
        {dark}
      </g>
    </g>
    <g id="markings" fill="{WHITE}">
      {lines}
      <path d="{ring()}"/>
    </g>
    {shadow(tip_x, tip_y)}
    <path id="spot" d="{spot()}" fill="{WHITE}"/>{pin(tip_x, tip_y)}
  </g>
</svg>
"""


# --- the other formats (--pwa) ----------------------------------------------
# Every format below is the same scene seen through another window, or the
# same geometry drawn flat; none of them resizes the master PNG.

WEB_PUBLIC = REPO / "web" / "public"
LANDING_DIR = REPO / "landing"  # gets the same favicon.svg and favicon.ico
ICONS_DIR = WEB_PUBLIC / "icons"

# Full-bleed framings: the window is centred on the circle enclosing the mark
# (C, spot, pin, shadow) and sized so that circle's radius is this fraction of
# the side. The maskable safe zone is a circle of radius 0.40; 0.30 also stays
# inside Android's own 66/108 dp safe zone (0.306). iOS only rounds the corners,
# so the apple icon can show the mark larger.
SAFE_ZONE_RATIO = 0.40
MASKABLE_MARK_RATIO = 0.30
APPLE_MARK_RATIO = 0.34

# Flat design for the small sizes (favicon, ICO, BIMI) and the badge: no grain,
# no gradients, no shadow; a thicker ring, a wider line and spot, a bigger pin.
FLAT_RING_WIDTH = 0.42
FLAT_LINE_WIDTH = 0.30
FLAT_SPOT_RADIUS = 0.16
FLAT_PIN_SCALE = 1.2
FLAT_HOLE_SCALE = 1.25  # the hole grows a bit more than the pin, to stay open
FLAT_STRIPE_WIDTH = 1.5  # fewer, wider bands than the master's
FAVICON_FILL = 0.80  # the mark's bounding box over the favicon tile's side
# The 16 px ICO frame is drawn on its own: chunkier ring and pin, no hole, no
# spot, two bands at most. At 16 px legibility beats fidelity.
TINY_RING_WIDTH = 0.56
TINY_PIN_SCALE = 1.35
TINY_STRIPE_WIDTH = 2.4
TINY_FILL = 0.86
BIMI_MARK_RATIO = 0.36  # inboxes crop the square to a circle of radius 0.5
BIMI_TITLE = "C'èCampo"  # BRAND_SERVICE_NAME in server/.env
# The 512 px PNGs carry half the grain, so they stay under ~250 KB.
GRAIN_512 = (GRAIN_FREQUENCY, GRAIN_GAIN * 0.5, GRAIN_LIFT * 0.5)
BADGE_FILL = 0.80  # 10% padding on every side
BADGE_RING_WIDTH = 0.36
BADGE_GAP = 0.035  # clearance cut around the pin where it crosses the ring, x side


def ellipse_points(cx: float, cy: float, rx: float, ry: float, rotate_deg: float = 0.0, n: int = 72) -> np.ndarray:
    t = np.linspace(0, 2 * math.pi, n, endpoint=False)
    x, y = rx * np.cos(t), ry * np.sin(t)
    a = math.radians(rotate_deg)
    return np.c_[cx + x * math.cos(a) - y * math.sin(a), cy + x * math.sin(a) + y * math.cos(a)]


def mark_points() -> np.ndarray:
    """Outline points of everything that must stay visible in the full-detail
    icon: the C, the spot, the pin (head circle and tip) and the whole shadow."""
    tip_x, tip_y = pin_tip()
    return np.r_[
        ring_outline(),
        project(arc(SPOT_RADIUS, 0, 359, 3)),
        ellipse_points(tip_x, tip_y - 220, 100, 100),
        [[tip_x, tip_y]],
        # shadow(): unit circle, rotate(-4), scale(132 40), translate.
        ellipse_points(tip_x + 112, tip_y + 2, 132, 40, -4),
    ]


def enclosing_circle(points: np.ndarray, iterations: int = 20000) -> tuple[np.ndarray, float]:
    """Smallest circle around the points (Badoiu-Clarkson iteration)."""
    c = points.mean(axis=0)
    for i in range(1, iterations + 1):
        far = points[np.argmax(((points - c) ** 2).sum(axis=1))]
        c = c + (far - c) / (i + 1)
    return c, float(np.sqrt(((points - c) ** 2).sum(axis=1)).max())


def circle_window(points: np.ndarray, ratio: float) -> Window:
    c, r = enclosing_circle(points)
    w = r / ratio
    return (round(float(c[0]) - w / 2, 2), round(float(c[1]) - w / 2, 2), round(w, 2))


def box_window(points: np.ndarray, fill: float) -> Window:
    lo, hi = points.min(axis=0), points.max(axis=0)
    c, w = (lo + hi) / 2, float((hi - lo).max()) / fill
    return (round(float(c[0]) - w / 2, 2), round(float(c[1]) - w / 2, 2), round(w, 2))


def safe_zone_ratio(window: Window, points: np.ndarray) -> float:
    """Farthest mark point from the window centre, over the window side."""
    x0, y0, w = window
    centre = np.array([x0 + w / 2, y0 + w / 2])
    return float(np.sqrt(((points - centre) ** 2).sum(axis=1)).max()) / w


def flat_pin(scale: float, hole: bool, decimals: int = 1, arcs: bool = True) -> tuple[str, str]:
    """The pin's body (with its hole as an evenodd subpath) and its bare body
    outline, scaled about the tip. arcs=False draws the round parts as
    polylines, for SVG Tiny-PS (BIMI), which has no arc command."""
    tip_x, tip_y = pin_tip()
    r, d, h = 100.0 * scale, 220.0 * scale, 38.5 * scale * FLAT_HOLE_SCALE
    cx, cy = tip_x, tip_y - d
    alpha = math.asin(r / d)
    tx, ty = r * math.cos(alpha), r * math.sin(alpha)
    f = f".{decimals}f"
    if arcs:
        body = (
            f"M{tip_x:{f}} {tip_y:{f}}L{cx + tx:{f}} {cy + ty:{f}}"
            f"A{r:{f}} {r:{f}} 0 1 0 {cx - tx:{f}} {cy + ty:{f}}Z"
        )
        hole_path = f"M{cx - h:{f}} {cy:{f}}a{h:{f}} {h:{f}} 0 1 0 {2 * h:{f}} 0a{h:{f}} {h:{f}} 0 1 0 {-2 * h:{f}} 0Z"
    else:
        # From the right tangent point over the top to the left one (image
        # angles, y down), then the hole as a full circle.
        start = math.degrees(math.atan2(ty, tx))
        head = arc(r, start, -180 - start, 3) + [cx, cy]
        body = path(np.r_[[[tip_x, tip_y]], head], decimals=decimals)
        hole_path = path(arc(h, 0, 357, 3) + [cx, cy], decimals=decimals)
    if not hole:
        return body, body
    return body + hole_path, body


def flat_mark_points(ring_width: float = FLAT_RING_WIDTH, pin_scale: float = FLAT_PIN_SCALE) -> np.ndarray:
    tip_x, tip_y = pin_tip()
    s = pin_scale
    return np.r_[
        ring_outline(ring_width, 6),
        ellipse_points(tip_x, tip_y - 220 * s, 100 * s, 100 * s),
        [[tip_x, tip_y]],
    ]


def build_flat(
    window: Window,
    corner_radius: float,
    *,
    ring_width: float = FLAT_RING_WIDTH,
    stripe_width: float = FLAT_STRIPE_WIDTH,
    pin_scale: float = FLAT_PIN_SCALE,
    line: bool = False,
    hole: bool = True,
    with_spot: bool = True,
    bimi: bool = False,
) -> str:
    """The simplified design: flat fills only, coarse arcs, one decimal. The
    content is translated so the viewBox starts at 0 0 (BIMI wants it plain)."""
    x0, y0, w = window
    side = round(w, 1)
    dark = "".join(f'<path d="{d}"/>' for d in stripes(window, decimals=1, width=stripe_width))
    lines = (
        "".join(f'<path d="{d}"/>' for d in line_segments(window, FLAT_LINE_WIDTH, ring_width, decimals=1))
        if line
        else ""
    )
    spot_d = f'<path d="{spot(FLAT_SPOT_RADIUS, 20, 1)}"/>' if with_spot else ""
    pin_d, _ = flat_pin(pin_scale, hole, arcs=not bimi)
    tile = f'<rect x="{x0:.1f}" y="{y0:.1f}" width="{side}" height="{side}"'
    if bimi:
        head = (
            '<svg xmlns="http://www.w3.org/2000/svg" version="1.2" baseProfile="tiny-ps" '
            f'viewBox="0 0 {side} {side}">\n<title>{BIMI_TITLE}</title>\n'
        )
        clip_open, clip_close, defs = "", "", ""
    else:
        head = f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {side} {side}">\n'
        defs = f'<defs><clipPath id="t">{tile} rx="{corner_radius:.1f}"/></clipPath></defs>\n'
        clip_open, clip_close = '<g clip-path="url(#t)">', "</g>"
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        "<!-- Generated by tools/brand/gen_app_icon.py: edit the script, not this file. -->\n"
        f"{head}{defs}"
        f'<g transform="translate({-x0:.1f} {-y0:.1f})">{clip_open}\n'
        f'{tile} fill="{GRASS_LIGHT}"/>\n'
        f'<g fill="{GRASS_DARK}">{dark}</g>\n'
        f'<g fill="{WHITE}">{lines}<path d="{ring(ring_width, 6, 1)}"/>{spot_d}</g>\n'
        f'<path d="{pin_d}" fill="{PIN}" fill-rule="evenodd"/>\n'
        f"{clip_close}</g>\n</svg>\n"
    )


def build_badge(window: Window) -> str:
    """Notification badge: a white silhouette of the C and the pin, the ring
    cut back around the pin so the two shapes stay apart."""
    x0, y0, w = window
    pin_d, body = flat_pin(FLAT_PIN_SCALE, hole=True)
    gap = BADGE_GAP * w
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{view_box(window)}" width="{{px}}" height="{{px}}">\n'
        f'<defs><mask id="gap" maskUnits="userSpaceOnUse" {box(window)}>'
        f'<rect {box(window)} fill="#fff"/>'
        f'<path d="{body}" stroke="#000" stroke-width="{2 * gap:.1f}" stroke-linejoin="round"/></mask></defs>\n'
        f'<path d="{ring(BADGE_RING_WIDTH, 3, 1)}" fill="#fff" mask="url(#gap)"/>\n'
        f'<path d="{pin_d}" fill="#fff" fill-rule="evenodd"/>\n'
        "</svg>\n"
    )


def render(svg: str, px: int) -> "Image.Image":
    """Renders SVG text at px x px (never below 512, so headless Chrome's
    minimum window size does not get in the way)."""
    from PIL import Image

    with tempfile.TemporaryDirectory() as tmp:
        svg_path, png_path = Path(tmp) / "icon.svg", Path(tmp) / "icon.png"
        svg_path.write_text(svg, encoding="utf-8")
        screenshot(svg_path, png_path, px)
        with Image.open(png_path) as image:
            image.load()
            if image.size != (px, px):
                sys.exit(f"Unexpected render size {image.size}.")
            return image.convert("RGBA")


def downsample(image: "Image.Image", size: int) -> "Image.Image":
    from PIL import Image

    # Premultiplied, so the transparent (black) corners do not darken the edge.
    return image.convert("RGBa").resize((size, size), Image.LANCZOS).convert("RGBA")


def snap_to_palette(image: "Image.Image") -> "Image.Image":
    """Hand-tuning for 16 px: every pixel takes the nearest of the four flat
    colours, so the ring and the pin get hard edges instead of grey and brown
    blends. Only the tile's rounded corners keep their antialiased alpha."""
    from PIL import Image

    palette = Image.new("P", (1, 1))
    colours = [int(c[i : i + 2], 16) for c in (GRASS_LIGHT, GRASS_DARK, WHITE, PIN) for i in (1, 3, 5)]
    # Pad by repeating the four colours, so no stray black entry can win.
    palette.putpalette(colours * 64)
    # Straight (unpremultiplied) colour, so a half-transparent corner pixel
    # snaps to the green it really is rather than to a darkened one.
    snapped = image.convert("RGB").quantize(palette=palette, dither=Image.Dither.NONE).convert("RGBA")
    snapped.putalpha(image.getchannel("A"))
    return snapped


def opaque(image: "Image.Image", name: str) -> "Image.Image":
    if image.getchannel("A").getextrema()[0] != 255:
        sys.exit(f"{name}: the full-bleed render is not opaque.")
    return image.convert("RGB")


def save_png(image: "Image.Image", path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    image.save(path, optimize=True)
    print(f"wrote {path} ({path.stat().st_size / 1024:.1f} KB)")


def write_ico(images: list["Image.Image"], path: Path) -> None:
    """A multi-size ICO whose frames are our own per-size renders (Pillow's
    ICO writer would resample a single image instead)."""
    import io
    import struct

    blobs = []
    for image in images:
        buf = io.BytesIO()
        image.save(buf, format="PNG", optimize=True)
        blobs.append(buf.getvalue())
    header = struct.pack("<HHH", 0, 1, len(images))
    offset = len(header) + 16 * len(images)
    entries = b""
    for image, blob in zip(images, blobs):
        w, h = image.size
        entries += struct.pack("<BBBBHHII", w % 256, h % 256, 0, 0, 1, 32, len(blob), offset)
        offset += len(blob)
    path.write_bytes(header + entries + b"".join(blobs))
    print(f"wrote {path} ({path.stat().st_size / 1024:.1f} KB)")


def write_pwa() -> None:
    from PIL import Image

    points = mark_points()

    # "any": the master framing, rounded tile with transparent corners.
    for size, grain in ((512, GRAIN_512), (192, None)):
        master = render(build_svg(grain=grain) if grain else build_svg(), SIZE)
        if master.getpixel((0, 0))[3] != 0:
            sys.exit("The tile corner is not transparent.")
        save_png(downsample(master, size), ICONS_DIR / f"icon-{size}.png")
    email = downsample(render(build_svg(px=512), 512), 128)
    save_png(email, ICONS_DIR / "email-logo.png")

    # maskable: full-bleed, the mark well inside the 80% safe circle.
    window = circle_window(points, MASKABLE_MARK_RATIO)
    ratio = safe_zone_ratio(window, points)
    assert ratio < SAFE_ZONE_RATIO, ratio
    print(f"maskable window {window}: mark radius {ratio:.3f} of the side (safe zone {SAFE_ZONE_RATIO})")
    for size, grain in ((512, GRAIN_512), (192, None)):
        svg = build_svg(window, 0, grain=grain) if grain else build_svg(window, 0)
        maskable = opaque(render(svg, SIZE), "maskable")
        save_png(maskable.resize((size, size), Image.LANCZOS), ICONS_DIR / f"icon-maskable-{size}.png")

    # apple-touch-icon: full-bleed and opaque, iOS rounds it itself.
    window = circle_window(points, APPLE_MARK_RATIO)
    print(f"apple window {window}: mark radius {safe_zone_ratio(window, points):.3f} of the side")
    apple = opaque(render(build_svg(window, 0, px=720), 720), "apple-touch-icon")
    save_png(apple.resize((180, 180), Image.LANCZOS), ICONS_DIR / "apple-touch-icon.png")

    # favicon.svg: a browser tab shows it at 16 px (32 on a dense screen), so
    # it is the tiny design: chunky ring and pin, no hole, no spot.
    tiny_window = box_window(flat_mark_points(TINY_RING_WIDTH, TINY_PIN_SCALE), TINY_FILL)
    tiny = build_flat(
        tiny_window,
        CORNER_RADIUS / SIZE * tiny_window[2],
        ring_width=TINY_RING_WIDTH,
        stripe_width=TINY_STRIPE_WIDTH,
        pin_scale=TINY_PIN_SCALE,
        hole=False,
        with_spot=False,
    )
    for favicon_path in (ICONS_DIR / "favicon.svg", LANDING_DIR / "favicon.svg"):
        favicon_path.write_text(tiny, encoding="utf-8", newline="\n")
        print(f"wrote {favicon_path} ({len(tiny.encode()) / 1024:.1f} KB)")
    small = render(tiny.replace("<svg ", '<svg width="512" height="512" ', 1), 512)

    # favicon.ico: the 16 px frame is the tiny design snapped to the palette;
    # 32 and 48 have the pixels for the flat design with its hole and spot.
    flat_points = flat_mark_points()
    window = box_window(flat_points, FAVICON_FILL)
    flat = build_flat(window, CORNER_RADIUS / SIZE * window[2])
    big = render(flat.replace("<svg ", '<svg width="512" height="512" ', 1), 512)
    frames = [snap_to_palette(downsample(small, 16)), downsample(big, 32), downsample(big, 48)]
    for ico_path in (WEB_PUBLIC / "favicon.ico", LANDING_DIR / "favicon.ico"):
        write_ico(frames, ico_path)

    # BIMI: the flat design, full-bleed square, mark centred for a circle crop.
    window = circle_window(flat_points, BIMI_MARK_RATIO)
    bimi = build_flat(window, 0, bimi=True)
    bimi_path = OUT_DIR / "bimi.svg"
    bimi_path.write_text(bimi, encoding="utf-8", newline="\n")
    print(f"wrote {bimi_path} ({len(bimi.encode()) / 1024:.1f} KB)")

    # Notification badge: white silhouette, alpha is all Android uses.
    badge_points = np.r_[ring_outline(BADGE_RING_WIDTH, 3), flat_mark_points()[-73:]]
    window = box_window(badge_points, BADGE_FILL)
    badge = downsample(render(build_badge(window).replace("{px}", "768"), 768), 96)
    white = Image.new("L", badge.size, 255)
    badge = Image.merge("RGBA", (white, white, white, badge.getchannel("A")))
    save_png(badge, ICONS_DIR / "badge-96.png")


def check_ellipse() -> None:
    """Fits a conic to the projected ring centre line and reports it, so the
    match with the original's ellipse can be verified after any change."""
    p = project(arc(1.0, 0, 359))
    x, y = p[:, 0], p[:, 1]
    a_mat = np.c_[x * x, x * y, y * y, x, y, np.ones_like(x)]
    a, b, c, d, e, f = np.linalg.svd(a_mat)[2][-1]
    m = np.array([[a, b / 2], [b / 2, c]])
    centre = np.linalg.solve(2 * m, [-d, -e])
    k = -(f + 0.5 * (d * centre[0] + e * centre[1]))
    axes = np.sort(1 / np.sqrt(np.linalg.eigvalsh(m / k)))[::-1]
    print(
        f"projected circle: centre ({centre[0]:.1f}, {centre[1]:.1f}), "
        f"semi-axes {axes[0]:.1f} x {axes[1]:.1f} "
        "(target from the original, at 1024: centre (519.9, 490.2), 221.2 x 176.3)"
    )


def find_browser() -> str | None:
    candidates = [
        shutil.which("chrome"),
        shutil.which("google-chrome"),
        shutil.which("chromium"),
        shutil.which("msedge"),
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    ]
    return next((c for c in candidates if c and Path(c).exists()), None)


def screenshot(svg_path: Path, png_path: Path, px: int = SIZE) -> None:
    browser = find_browser()
    if browser is None:
        sys.exit("No Chrome/Edge found: cannot render the PNG.")
    with tempfile.TemporaryDirectory() as tmp:
        subprocess.run(
            [
                browser,
                "--headless=new",
                "--disable-gpu",
                "--hide-scrollbars",
                "--force-device-scale-factor=1",
                f"--window-size={px},{px}",
                "--default-background-color=00000000",
                f"--user-data-dir={tmp}",
                f"--screenshot={png_path}",
                svg_path.as_uri(),
            ],
            check=True,
            capture_output=True,
            timeout=120,
        )


def render_png(svg_path: Path, png_path: Path) -> None:
    from PIL import Image

    screenshot(svg_path, png_path)
    with Image.open(png_path) as image:
        if image.size != (SIZE, SIZE):
            sys.exit(f"Unexpected PNG size {image.size}.")
        if image.convert("RGBA").getpixel((0, 0))[3] != 0:
            sys.exit("The PNG corner is not transparent.")
    print(f"wrote {png_path}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--png", action="store_true", help="also render app-icon-1024.png")
    parser.add_argument("--out-dir", type=Path, default=OUT_DIR)
    parser.add_argument(
        "--line-ring-gap",
        type=float,
        default=LINE_RING_GAP,
        help="grass between the line's ends and the ring, in circle radii (to try a value, with --out-dir)",
    )
    parser.add_argument(
        "--pwa",
        action="store_true",
        help="also write the web icons (web/public), the favicon and docs/brand/bimi.svg",
    )
    args = parser.parse_args()

    args.out_dir.mkdir(parents=True, exist_ok=True)
    svg_path = args.out_dir / "app-icon.svg"
    svg_path.write_text(build_svg(line_ring_gap=args.line_ring_gap), encoding="utf-8", newline="\n")
    print(f"wrote {svg_path}")
    check_ellipse()
    if args.png:
        render_png(svg_path, args.out_dir / "app-icon-1024.png")
    if args.pwa:
        write_pwa()


if __name__ == "__main__":
    main()
