"""Writes smaller WebP variants of the project screenshots into public/ (name-<width>w.webp).
Run from the repo root after adding or changing a screenshot: python scripts/make-image-variants.py
index.html lists the variants in each image's srcset."""
from pathlib import Path
from PIL import Image

PUBLIC = Path("public")
WIDTHS = {
    "achievia-admin": [480, 960],
    "clinforce-ai": [480, 960],
    "ibaan-gis": [480, 960],
    "pili-adheseal": [480, 960],
    "pilotforms": [480, 960],
    "smartvend-home": [480, 960],
    "bangkokfinds": [640, 1200],
    "lesgo-courier-home": [430, 686],
    "fpl4flight-mobile": [240, 480],
}

for name, widths in WIDTHS.items():
    source = Image.open(PUBLIC / f"{name}.webp")
    for width in widths:
        if width >= source.width:
            continue
        height = round(source.height * width / source.width)
        out = PUBLIC / f"{name}-{width}w.webp"
        source.resize((width, height), Image.LANCZOS).save(out, "WEBP", quality=80, method=6)
        print(f"{out.name}: {out.stat().st_size // 1024} KiB")
