"""Synthetic Moonrise print, 2560x1920. Never reads external media."""

from math import cos, sin
from PIL import Image, ImageDraw, ImageStat
import io, json, random

ids = ("a001", "a002")
centers = ((1200, 784), (1360, 816))
rows = [
    dict(id=k, kind="photo", durationMs=0, available=True, day=0, minute=882, file=k + ".jpg", motion=None)
    for k in ids
]


def draw(slot, crisp, path):
    cx, cy = centers[slot]
    rng = random.Random(224 + slot)
    width, height = 2560, 1920
    im = Image.new("RGB", (width, height), "#693d2d")
    pen = ImageDraw.Draw(im)

    def box(x, y, w, h, c):
        pen.rectangle((cx + x, cy + y, cx + x + w - 1, cy + y + h - 1), c)

    for y in range(height):
        t = round(20 * cos(y / 65) + 10 * sin(y / 26) + rng.uniform(-8, 8))
        pen.line((0, y, width, y), fill=(114 + t, 65 + t, 43 + t))
    box(-1040, -648, 2130, 1690, "#533327")
    box(-1080, -688, 2160, 1680, "#f5e5c9")
    box(-1000, -608, 2000, 1504, "#163035")
    box(-985, -593, 1970, 1474, "#c79261")
    for y in range(-584, 874):
        u = min(1, (y + 584) / 1040)
        box(-976, y, 1952, 1, (round(12 + 30 * u), round(35 + 70 * u), round(60 + 50 * u)))

    def disk(x, y, r, c):
        pen.ellipse((cx + x - r, cy + y - r, cx + x + r - 1, cy + y + r - 1), fill=c)

    rng = random.Random(224)
    for i in range(96):
        x, y = rng.randrange(-935, 936), rng.randrange(-543, 170)
        if x * x + y * y > 460**2:
            disk(x, y, rng.choice((2, 3, 4, 6)), "#efc17c")
    for i in range(96):
        a = i * 6.283185307 / 96
        end = 485 if i % 4 == 0 else 446
        pen.line([(cx + t * cos(a), cy + t * sin(a)) for t in (419, end)], fill="#e3ad73", width=4)
    disk(0, 0, 410, "#dfa25d")
    disk(0, 0, 403, "#193038")
    disk(0, 0, 393, "#acacac")
    # The two focus conditions preserve mean reflectance.
    amp = 74 if crisp else 3
    for x in range(-384, 384, 8):
        for y in range(-384, 384, 8):
            if (x + 4) ** 2 + (y + 4) ** 2 > 384**2:
                continue
            for dx, m in enumerate((-1, -1, 1, 1, 1, 1, -1, -1)):
                box(x + dx, y, 1, 8, (172 + m * amp,) * 3)
    for shape, shade in [
        (
            [
                (-976, 121),
                (-728, -57),
                (-512, 209),
                (-175, 421),
                (192, 457),
                (585, 199),
                (763, 63),
                (976, 173),
            ],
            "#e1965c",
        ),
        (
            [
                (-976, 326),
                (-684, 176),
                (-572, 308),
                (-162, 481),
                (212, 438),
                (687, 245),
                (848, 118),
                (976, 263),
            ],
            "#aa5540",
        ),
        (
            [
                (-976, 217),
                (-828, 295),
                (-642, 357),
                (-203, 510),
                (121, 510),
                (542, 390),
                (800, 376),
                (976, 317),
            ],
            "#142e37",
        ),
    ]:
        pen.polygon([(cx + x, cy + y) for x, y in shape + [(976, 860), (-976, 860)]], shade)
    box(-976, 512, 1952, 360, "#24646a")
    for y in range(522, 860, 11):
        for i in range(12):
            x = rng.randrange(-952, 902)
            box(x, y, min(960 - x, rng.randrange(12, 173)), 4, rng.choice(("#4e8e8b", "#193e4b")))
        w = rng.randrange(36, 160)
        box(-w // 2 + rng.randrange(-43, 43), y, w, 5, "#ecbf7e")
    im.save(path, quality=96, subsampling=0, optimize=True)


def make(root, variants=(0, 1)):
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    for rev in variants:
        folder = root / str(rev)
        folder.mkdir(exist_ok=True)
        for s, row in enumerate(rows):
            draw(s, s != rev, folder / row["file"])
        (folder / "manifest.json").write_text(json.dumps(rows))


def contrast(blob, slot, crop=None):
    # Fixed central swatch, well inside the disc in source coordinates.
    x, y = centers[slot]
    a, b, w, h = crop or (0, 0, 1, 1)
    left, top, right, bottom = ((x - 144) / 2560, (y - 144) / 1920, (x + 144) / 2560, (y + 144) / 1920)
    if not (a <= left and b <= top and a + w >= right and b + h >= bottom):
        return None
    with Image.open(io.BytesIO(blob)) as im:
        bounds = [
            round((u - c) * n / f)
            for u, c, n, f in [
                (left, a, im.width, w),
                (top, b, im.height, h),
                (right, a, im.width, w),
                (bottom, b, im.height, h),
            ]
        ]
        return round(ImageStat.Stat(im.convert("L").crop(bounds)).stddev[0], 2)
