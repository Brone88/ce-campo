"""Generate placeholder PWA icons (no deps): dark pitch-green square with a lime ball.

Usage: python -I tools/web/gen-icons.py
"""
import struct
import zlib
from pathlib import Path

OUT = Path(__file__).resolve().parents[2] / "web/public/icons"
BG, FG = (0x12, 0x3C, 0x2E), (0xD4, 0xEF, 0x7C)


def png(size: int, maskable: bool) -> bytes:
    r = size * (0.28 if maskable else 0.34)  # maskable keeps the mark inside the safe zone
    c = size / 2
    rows = []
    for y in range(size):
        row = bytearray([0])
        for x in range(size):
            d = ((x + 0.5 - c) ** 2 + (y + 0.5 - c) ** 2) ** 0.5
            a = max(0.0, min(1.0, r - d + 0.5))  # 1px antialias
            row += bytes(round(BG[i] + (FG[i] - BG[i]) * a) for i in range(3))
        rows.append(bytes(row))
    raw = zlib.compress(b"".join(rows), 9)

    def chunk(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)

    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)) + chunk(b"IDAT", raw) + chunk(b"IEND", b"")


OUT.mkdir(parents=True, exist_ok=True)
for s in (192, 512):
    (OUT / f"icon-{s}.png").write_bytes(png(s, False))
(OUT / "icon-maskable-512.png").write_bytes(png(512, True))
(OUT / "apple-touch-icon.png").write_bytes(png(180, False))
print(sorted(p.name for p in OUT.iterdir()))
