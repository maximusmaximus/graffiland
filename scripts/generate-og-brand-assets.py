#!/usr/bin/env python3
"""Generate compact, pre-rasterized real SPRAY.LAND brand logo and antialiased
Audiowide font atlases for zero-dependency Cloudflare Worker + Node OG PNG rendering.

Sources (all committed in repo under brand/):
  - brand/png/sprayland-lockup-transparent-2048.png (official lockup)
  - brand/font/Audiowide-Regular.ttf (SIL Open Font License 1.1)

Output:
  - shared/ogBrandAssets.mjs
"""

from __future__ import annotations

import base64
import json
import os
import zlib
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
LOCKUP_PATH = ROOT / "brand" / "png" / "sprayland-lockup-transparent-2048.png"
FONT_PATH = ROOT / "brand" / "font" / "Audiowide-Regular.ttf"
OUT_PATH = ROOT / "shared" / "ogBrandAssets.mjs"

# Printable ASCII 32..126 + clean typographic symbols used in OG banners
CHARSET = "".join(chr(c) for c in range(32, 127)) + "\u00b7\u00d7\u2014\u2013\u2026\u2022\u00b0\u2019\u201c\u201d"


def build_lockup_sprite(target_width: int = 660) -> tuple[int, int, str]:
    im = Image.open(LOCKUP_PATH).convert("RGBA")
    bbox = im.getbbox()
    if bbox:
        pad = 6
        x0 = max(0, bbox[0] - pad)
        y0 = max(0, bbox[1] - pad)
        x1 = min(im.width, bbox[2] + pad)
        y1 = min(im.height, bbox[3] + pad)
        im = im.crop((x0, y0, x1, y1))
    ratio = im.height / im.width
    target_height = max(1, round(target_width * ratio))
    # Premultiply RGB before Lanczos downsampling to eliminate dark halos around white edges
    src = im.tobytes()
    prem = bytearray(len(src))
    for i in range(0, len(src), 4):
        a = src[i + 3]
        if a == 255:
            prem[i : i + 4] = src[i : i + 4]
        elif a > 0:
            prem[i] = (src[i] * a + 127) // 255
            prem[i + 1] = (src[i + 1] * a + 127) // 255
            prem[i + 2] = (src[i + 2] * a + 127) // 255
            prem[i + 3] = a
    im_prem = Image.frombytes("RGBA", im.size, bytes(prem))
    im_small = im_prem.resize((target_width, target_height), Image.Resampling.LANCZOS)
    raw_prem = im_small.tobytes()
    # Un-premultiply back to straight RGBA so runtime alpha blending is crisp & clean
    out = bytearray(len(raw_prem))
    for i in range(0, len(raw_prem), 4):
        a = raw_prem[i + 3]
        if a == 255:
            out[i : i + 4] = raw_prem[i : i + 4]
        elif a > 1:
            out[i] = min(255, (raw_prem[i] * 255 + a // 2) // a)
            out[i + 1] = min(255, (raw_prem[i + 1] * 255 + a // 2) // a)
            out[i + 2] = min(255, (raw_prem[i + 2] * 255 + a // 2) // a)
            out[i + 3] = a
    # Quantize tiny alpha dust <= 2 to 0 for cleaner deflate compression
    for i in range(3, len(out), 4):
        if out[i] <= 2:
            out[i - 3] = out[i - 2] = out[i - 1] = out[i] = 0
    # Store row-filtered (Sub-by-4) bytes for ~30% tighter zlib size
    stride = target_width * 4
    filtered = bytearray(len(out))
    for y in range(target_height):
        row_off = y * stride
        filtered[row_off : row_off + 4] = out[row_off : row_off + 4]
        for x in range(4, stride):
            filtered[row_off + x] = (out[row_off + x] - out[row_off + x - 4]) & 0xFF
    compressed = zlib.compress(bytes(filtered), level=9)
    return target_width, target_height, base64.b64encode(compressed).decode("ascii")


def build_font_atlas(font_size: int, atlas_width: int = 1024, pad: int = 2) -> dict:
    font = ImageFont.truetype(str(FONT_PATH), font_size)
    ascent, descent = font.getmetrics()
    line_height = ascent + descent

    rendered: list[tuple[str, int, int, int, Image.Image | None]] = []
    for ch in CHARSET:
        adv = max(1, round(font.getlength(ch)))
        if ch == " ":
            rendered.append((ch, adv, 0, 0, None))
            continue
        bbox = font.getbbox(ch, anchor="ls")
        if not bbox or bbox[2] <= bbox[0] or bbox[3] <= bbox[1]:
            rendered.append((ch, adv, 0, 0, None))
            continue
        bx0, by0, bx1, by1 = bbox
        gw = bx1 - bx0 + 2
        gh = by1 - by0 + 2
        tile = Image.new("L", (gw, gh), 0)
        draw = ImageDraw.Draw(tile)
        draw.text((1 - bx0, 1 - by0), ch, font=font, fill=255, anchor="ls")
        rendered.append((ch, adv, bx0 - 1, by0 - 1, tile))

    # Pack tiles into rows
    cur_x = pad
    cur_y = pad
    row_h = 0
    placements: dict[str, list[int]] = {}
    placed_tiles: list[tuple[int, int, Image.Image]] = []
    for ch, adv, ox, oy, tile in rendered:
        if tile is None:
            placements[ch] = [0, 0, 0, 0, ox, oy, adv]
            continue
        gw, gh = tile.size
        if cur_x + gw + pad > atlas_width:
            cur_x = pad
            cur_y += row_h + pad
            row_h = 0
        placements[ch] = [cur_x, cur_y, gw, gh, ox, oy, adv]
        placed_tiles.append((cur_x, cur_y, tile))
        cur_x += gw + pad
        if gh > row_h:
            row_h = gh

    atlas_height = cur_y + row_h + pad
    atlas = Image.new("L", (atlas_width, atlas_height), 0)
    for px, py, tile in placed_tiles:
        atlas.paste(tile, (px, py))

    raw = atlas.tobytes()
    compressed = zlib.compress(raw, level=9)
    return {
        "size": font_size,
        "ascent": ascent,
        "descent": descent,
        "lineHeight": line_height,
        "width": atlas_width,
        "height": atlas_height,
        # [x, y, w, h, ox, oy, adv]
        "glyphs": placements,
        "deflateB64": base64.b64encode(compressed).decode("ascii"),
    }


def main() -> None:
    if not LOCKUP_PATH.exists():
        raise FileNotFoundError(f"Missing lockup PNG: {LOCKUP_PATH}")
    if not FONT_PATH.exists():
        raise FileNotFoundError(f"Missing Audiowide TTF: {FONT_PATH}")

    lw, lh, lockup_b64 = build_lockup_sprite(target_width=660)
    title_atlas = build_font_atlas(font_size=46, atlas_width=1024, pad=2)
    meta_atlas = build_font_atlas(font_size=24, atlas_width=768, pad=2)

    lockup_json = json.dumps({"width": lw, "height": lh, "deflateB64": lockup_b64})
    title_json = json.dumps(title_atlas, separators=(",", ":"))
    meta_json = json.dumps(meta_atlas, separators=(",", ":"))

    content = f"""// Auto-generated by scripts/generate-og-brand-assets.py — do not hand-edit.
// Sources: brand/png/sprayland-lockup-transparent-2048.png & brand/font/Audiowide-Regular.ttf (OFL-1.1).

export const OG_BRAND_LOCKUP_DATA = {lockup_json};

export const OG_FONT_TITLE_DATA = {title_json};

export const OG_FONT_META_DATA = {meta_json};
"""
    with open(OUT_PATH, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(content)
    total_kb = os.path.getsize(OUT_PATH) / 1024
    print(
        f"Wrote {OUT_PATH.relative_to(ROOT)} ({total_kb:.1f} KB): "
        f"lockup={lw}x{lh} ({len(lockup_b64)/1024:.1f} KB b64), "
        f"titleFont={title_atlas['width']}x{title_atlas['height']} ({len(title_atlas['deflateB64'])/1024:.1f} KB b64), "
        f"metaFont={meta_atlas['width']}x{meta_atlas['height']} ({len(meta_atlas['deflateB64'])/1024:.1f} KB b64)"
    )


if __name__ == "__main__":
    main()
