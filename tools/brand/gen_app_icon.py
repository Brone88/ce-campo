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
LINE_OFFSET = -0.305  # the original line misses the centre spot by this much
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


def path(points: np.ndarray, close: bool = True) -> str:
    cmds = " L".join(f"{u:.2f} {v:.2f}" for u, v in points)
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


def ground_extent() -> tuple[float, float, float, float]:
    """How far the tile reaches on the ground, along and across the line."""
    corners = unproject(np.array([[0, 0], [SIZE, 0], [SIZE, SIZE], [0, SIZE]], float))
    along = corners @ LINE_DIR
    across = corners @ LINE_NORMAL
    pad = 0.5
    return along.min() - pad, along.max() + pad, across.min() - pad, across.max() + pad


def stripes() -> list[str]:
    """Dark bands only: they sit on a full-tile light base, so no seams."""
    a0, a1, o0, o1 = ground_extent()
    out = []
    k_min = math.floor((o0 - LINE_OFFSET) / STRIPE_WIDTH)
    k_max = math.ceil((o1 - LINE_OFFSET) / STRIPE_WIDTH)
    for k in range(k_min, k_max + 1):
        if k % 2 == 0:
            continue  # band 0, just beyond the line, is light
        lo = LINE_OFFSET + k * STRIPE_WIDTH
        out.append(path(project(band(lo, lo + STRIPE_WIDTH, a0, a1))))
    return out


def line_segments() -> list[str]:
    """The white line, as a ground rectangle, hidden inside the circle."""
    a0, a1, _, _ = ground_extent()
    half = LINE_WIDTH / 2
    outer = 1 + RING_WIDTH / 2
    # Stop each segment inside the ring's thickness, where the ring covers it.
    reach = math.sqrt(max(outer**2 - (abs(LINE_OFFSET) + half) ** 2, 0)) - RING_WIDTH / 2
    lo, hi = LINE_OFFSET - half, LINE_OFFSET + half
    return [
        path(project(band(lo, hi, a0, -reach))),
        path(project(band(lo, hi, reach, a1))),
    ]


def ring() -> str:
    """The centre circle as a projected annulus, open on the right: the "C"."""
    inner, outer = 1 - RING_WIDTH / 2, 1 + RING_WIDTH / 2
    g = GAP_HALF_ANGLE
    outline = np.r_[arc(outer, g, 360 - g), arc(inner, 360 - g, g)]
    return path(project(outline))


def spot() -> str:
    return path(project(arc(SPOT_RADIUS, 0, 359, 3)))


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


def build_svg() -> str:
    spot_centre = project(np.array([[0.0, 0.0]]))[0]
    tip_x, tip_y = spot_centre[0], spot_centre[1] - 26
    dark = "\n      ".join(f'<path d="{d}"/>' for d in stripes())
    lines = "\n      ".join(f'<path d="{d}"/>' for d in line_segments())
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<!-- Generated by tools/brand/gen_app_icon.py: edit the script, not this file. -->
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {SIZE} {SIZE}" width="{SIZE}" height="{SIZE}">
  <defs>
    <clipPath id="tile">
      <rect width="{SIZE}" height="{SIZE}" rx="{CORNER_RADIUS}"/>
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
      <feTurbulence type="fractalNoise" baseFrequency="{GRAIN_FREQUENCY}" numOctaves="2" seed="7"/>
      <feColorMatrix values="0 1 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 0 1" result="noise"/>
      <feComposite in="SourceGraphic" in2="noise" operator="arithmetic" k1="{GRAIN_GAIN}" k2="{1 - GRAIN_GAIN / 2:.4g}" k3="{GRAIN_LIFT}" k4="{-GRAIN_LIFT / 2:.4g}"/>
    </filter>
  </defs>
  <g clip-path="url(#tile)">
    <g id="grass" filter="url(#grain)">
      <rect width="{SIZE}" height="{SIZE}" fill="{GRASS_LIGHT}"/>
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


def render_png(svg_path: Path, png_path: Path) -> None:
    from PIL import Image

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
                f"--window-size={SIZE},{SIZE}",
                "--default-background-color=00000000",
                f"--user-data-dir={tmp}",
                f"--screenshot={png_path}",
                svg_path.as_uri(),
            ],
            check=True,
            capture_output=True,
            timeout=120,
        )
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
    args = parser.parse_args()

    args.out_dir.mkdir(parents=True, exist_ok=True)
    svg_path = args.out_dir / "app-icon.svg"
    svg_path.write_text(build_svg(), encoding="utf-8", newline="\n")
    print(f"wrote {svg_path}")
    check_ellipse()
    if args.png:
        render_png(svg_path, args.out_dir / "app-icon-1024.png")


if __name__ == "__main__":
    main()
