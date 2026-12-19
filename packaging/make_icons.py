"""Draw the app icon: three cream keys and two black keys under the gold hit line, on the dusk stage colour.

    python packaging/make_icons.py      (needs Pillow; writes the Windows .ico and the Android launcher icons)
"""
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent
DUSK, CREAM, INK, GOLD, TEAL = (15, 17, 21), (242, 237, 228), (24, 26, 32), (201, 162, 75), (79, 145, 148)


def keys(draw: ImageDraw.ImageDraw, x0: float, y0: float, w: float, h: float) -> None:
    """The keyboard and the falling notes, inside the box (x0, y0, w, h), in a 1-unit = w/100 grid."""
    u = w / 100
    line_y = y0 + 44 * u
    # two falling notes above the line: teal for the left hand, gold for the right
    draw.rounded_rectangle((x0 + 22 * u, y0 + 6 * u, x0 + 34 * u, y0 + 36 * u), radius=3 * u, fill=TEAL)
    draw.rounded_rectangle((x0 + 60 * u, y0 + 16 * u, x0 + 72 * u, y0 + 40 * u), radius=3 * u, fill=GOLD)
    draw.rectangle((x0, line_y, x0 + w, line_y + 3.5 * u), fill=GOLD)  # the hit line
    top, bottom = line_y + 6 * u, y0 + h
    kw = w / 3
    for i in range(3):
        draw.rounded_rectangle((x0 + i * kw + 1.4 * u, top, x0 + (i + 1) * kw - 1.4 * u, bottom), radius=4 * u, fill=CREAM)
    for i in (1, 2):
        cx = x0 + i * kw
        draw.rounded_rectangle((cx - 8 * u, top - 1 * u, cx + 8 * u, top + (bottom - top) * 0.58), radius=3 * u, fill=INK)


def square(size: int, rounded: bool) -> Image.Image:
    big = size * 4
    img = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if rounded:
        d.rounded_rectangle((0, 0, big - 1, big - 1), radius=big * 0.2, fill=DUSK)
    else:
        d.rectangle((0, 0, big, big), fill=DUSK)
    m = big * 0.16
    keys(d, m, m, big - 2 * m, big - 2 * m)
    return img.resize((size, size), Image.LANCZOS)


def foreground(size: int) -> Image.Image:
    """Android adaptive icon foreground: 108 dp with the art in the middle 66 dp (the safe zone)."""
    big = size * 4
    img = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    m = big * (21 + 6) / 108
    keys(ImageDraw.Draw(img), m, m, big - 2 * m, big - 2 * m)
    return img.resize((size, size), Image.LANCZOS)


def main() -> None:
    win = ROOT / "windows" / "pianalytics.ico"
    square(256, True).save(win, sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    square(512, True).save(ROOT / "icon-512.png")
    res = ROOT / "android" / "app" / "src" / "main" / "res"
    for name, px in {"mdpi": 108, "hdpi": 162, "xhdpi": 216, "xxhdpi": 324, "xxxhdpi": 432}.items():
        d = res / f"mipmap-{name}"
        d.mkdir(parents=True, exist_ok=True)
        foreground(px).save(d / "ic_launcher_foreground.png")
        legacy = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}[name]
        square(legacy, True).save(d / "ic_launcher.png")
    print("icons written")


if __name__ == "__main__":
    main()
