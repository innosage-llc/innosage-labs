"""Compose two original vertical films from the verified Labs examples. See README.md."""

import argparse
import os
import subprocess
import tempfile
import wave
from functools import lru_cache
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont, ImageOps

from check import check

W, H, FPS = 1080, 1920, 30
GREEN, INK, CREAM, RUST = "#243f34", "#283c32", "#f5ecdc", "#a14632"
R = Image.Resampling.LANCZOS
SONG = os.getenv("CJK_SERIF", "/System/Library/Fonts/Supplemental/Songti.ttc")
SANS = os.getenv("CJK_SANS", "/System/Library/Fonts/STHeiti Light.ttc")
LATIN = os.getenv("LATIN_FONT", "/System/Library/Fonts/Supplemental/Georgia.ttf")


@lru_cache(maxsize=60)
def font(t, n):
    path = {"song": SONG, "sans": SANS, "en": LATIN}[t]
    return ImageFont.truetype(
        path, n, index=1 if t == "song" and path.endswith("Songti.ttc") else 0
    )


def text(im, x, y, words, size, color, face="sans"):
    ImageDraw.Draw(im).text(
        (x, y), words, font=font(face, size), fill=color, anchor="lt"
    )


def gentle(t):
    t = max(0, min(1, t))
    return t * t * (3 - 2 * t)


def crop(im, w, h, cx=0.5, cy=0.5, zoom=1):
    s = min(im.width / w, im.height / h) / zoom
    x = (im.width - s * w) * cx
    y = (im.height - s * h) * cy
    return im.resize((w, h), R, box=(x, y, x + s * w, y + s * h))


def desk():
    rng = np.random.default_rng(204)
    y, x = np.mgrid[:H, :W]
    light = (1 - (x / W * 0.3 + y / H * 0.7)) * 7
    n = rng.normal(0, 1.5, (H, W))
    return Image.fromarray(
        np.clip(
            np.stack([light + n + c for c in [232, 223, 205]], axis=-1), 0, 255
        ).astype("uint8")
    )


def darken(im, alpha):
    overlay = Image.new("RGB", im.size, "#141d1b")
    return Image.composite(overlay, im, alpha)


def tag(im, label, color, width=86):
    text(im, 76, 115, label, 27, color)
    ImageDraw.Draw(im).line((76, 174, 76 + width, 174), fill=color, width=3)


def wrapped_image(im, w, angle):
    scaled = im.convert("RGBA").resize((w, round(w * im.height / im.width)), R)
    rot = scaled.rotate(angle, resample=Image.Resampling.BICUBIC, expand=True)
    bg = Image.new("RGBA", (rot.width + 80, rot.height + 80))
    shadow = Image.new("RGBA", rot.size, (34, 31, 24, 0))
    shadow.putalpha(rot.getchannel("A").point(lambda x: int(x * 0.32)))
    bg.alpha_composite(shadow, (44, 47))
    bg = bg.filter(ImageFilter.GaussianBlur(13))
    bg.alpha_composite(rot, (29, 27))
    return bg


def paste(im, layer, x, y):
    im.paste(layer, (round(x), round(y)), layer)


def frames(path, start, count):
    cmd = [
        "ffmpeg",
        "-loglevel",
        "error",
        "-ss",
        str(start),
        "-i",
        str(path),
        "-an",
        "-frames:v",
        str(count),
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "-",
    ]
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE)
    try:
        for i in range(count):
            raw = p.stdout.read(720 * 1280 * 3)
            if len(raw) != 720 * 1280 * 3:
                raise ValueError("Incomplete clip " + str(path) + " at frame " + str(i))
            yield Image.frombytes("RGB", (720, 1280), raw)
    finally:
        p.stdout.close()
        p.wait()


def encode(path, gen, wav):
    cmd = [
        "ffmpeg",
        "-loglevel",
        "error",
        "-y",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "-s",
        "1080x1920",
        "-r",
        "30",
        "-i",
        "pipe:0",
        "-i",
        str(wav),
        "-map",
        "0:v",
        "-map",
        "1:a",
        "-c:v",
        "libx264",
        "-preset",
        "fast",
        "-crf",
        "18",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-movflags",
        "+faststart",
        "-shortest",
        str(path),
    ]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    try:
        for item in gen:
            proc.stdin.write(item.tobytes())
        proc.stdin.close()
        if proc.wait():
            raise RuntimeError("FFmpeg export failed")
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait()


def sound(path, length, kind, movie=None):
    sr = 48000
    n = round(sr * length)
    out = np.zeros(n)
    rng = np.random.default_rng(204)

    def rustle(when, duration, level):
        start = round(when * sr)
        nn = min(n - start, round(duration * sr))
        t = np.arange(nn) / sr
        noise = rng.standard_normal(nn + 13)
        mid = np.convolve(noise, np.ones(7) / 7, "valid")[:nn]
        detail = 0.45 * np.diff(noise)[:nn] + mid
        env = np.sin(np.pi * np.arange(nn) / max(1, nn - 1)) ** 2 * (
            0.40 + 0.60 * np.sin(t * 27) ** 2
        )
        out[start : start + nn] += level * detail * env

    def tone(when, f, duration, amp):
        start = round(when * sr)
        nn = min(n - start, round(duration * sr))
        t = np.arange(nn) / sr
        fade = (
            (1 - np.exp(-t / 0.025))
            * np.exp(-t / (duration * 0.35))
            * np.minimum(1, (nn - np.arange(nn)) / (sr * 0.09))
        )
        y = (
            np.sin(2 * np.pi * f * t)
            + 0.22 * np.sin(2 * np.pi * (f * 2.008) * t)
            + 0.10 * np.sin(2 * np.pi * (f * 3.004) * t)
        )
        out[start : start + nn] += amp * y * fade

    if kind == "paper":
        for at, du, amp in [
            (1.55, 0.55, 0.10),
            (2.1, 0.9, 0.10),
            (5.52, 0.50, 0.065),
            (6.65, 0.44, 0.16),
            (7.03, 0.63, 0.10),
            (9.15, 0.5, 0.10),
            (10.05, 0.42, 0.08),
        ]:
            rustle(at, du, amp)
        for at, f, du, amp in [
            (0, 246.94, 1.3, 0.12),
            (2.75, 329.63, 1.7, 0.13),
            (3.30, 493.88, 1.6, 0.055),
            (4.98, 392, 1.7, 0.12),
            (6.7, 246.94, 1.2, 0.08),
            (9.39, 220, 1.5, 0.13),
            (10.44, 329.63, 1.9, 0.09),
            (12.0, 440, 1.7, 0.075),
        ]:
            tone(at, f, du, amp)
    else:
        tone(0.12, 293.66, 1.4, 0.10)
        raw = subprocess.check_output(
            [
                "ffmpeg",
                "-v",
                "error",
                "-i",
                str(movie),
                "-vn",
                "-ar",
                str(sr),
                "-ac",
                "1",
                "-f",
                "f32le",
                "-",
            ]
        )
        a = np.frombuffer(raw, dtype="<f4")
        pos = round(1.6 * sr)
        out[pos : pos + min(len(a), n - pos)] += a[: n - pos] * 0.95
        tone(9.67, 587.33, 2.0, 0.11)
    np.clip(out, -0.86, 0.86, out=out)
    with wave.open(str(path), "wb") as target:
        target.setparams((1, 2, sr, 0, "NONE", "not compressed"))
        target.writeframes((out * 32767).astype("<i2").tobytes())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--out", type=Path, required=True, help="Directory for the two MP4s and covers."
    )
    args = parser.parse_args()
    workflow = Path(__file__).resolve().parent
    lab = workflow.parents[1] / "examples"
    dest = args.out.resolve()
    dest.mkdir(parents=True, exist_ok=True)
    first = lab / "paper-street"
    second = lab / "double-exposure"
    p_sample = first / "public/sample"
    s_sample = second / "public/sample"
    street = Image.open(first / "assets/breakfast.jpg").convert("RGB")
    ferry = Image.open(workflow / "ferry.jpg").convert("RGB")
    panel = desk()
    with tempfile.TemporaryDirectory(prefix=".fold-light-cut-", dir=dest) as scratch:
        tx = Path(scratch)
        ready = tx / "encoded"
        ready.mkdir()
        subprocess.run(
            [
                "npm",
                "run",
                "render",
                "--",
                "--photo",
                str(workflow / "ferry.jpg"),
                "--title",
                "最后一班渡船",
                "--out",
                str(tx / "ferry"),
            ],
            cwd=first,
            check=True,
        )
        subprocess.run(
            [
                "pdftoppm",
                "-scale-to",
                "1490",
                "-png",
                str(p_sample / "paper-street.pdf"),
                str(tx / "card"),
            ],
            check=True,
        )
        sheets = [
            wrapped_image(Image.open(tx / ("card-%d.png" % n)), w, deg)
            for n, w, deg in [(1, 565, 4), (2, 575, -6)]
        ]
        # A real print proof is laid over the paper surface. All letters and
        # shapes on these two sheets come from the downloadable PDF.
        proof = panel.copy()
        tag(proof, "纸上街巷  /  纸样", RUST)
        text(proof, 72, 270, "原来是两张 A4。", 82, INK, "song")
        text(proof, 76, 413, "实线剪开，虚线压折。", 39, INK)
        text(proof, 76, 1650, "合起来只有 118 × 76 mm。", 44, INK, "song")
        source = crop(ferry, 928, 456, 0.49, 0.51)
        custom = panel.copy()
        tag(custom, "纸上街巷  /  换一张照片", RUST)
        text(custom, 72, 238, "最后一班渡船", 82, INK, "song")
        text(custom, 78, 375, "用同一套折法，把江边的黄昏也留下。", 35, INK)
        custom.paste(source, (76, 500))
        text(custom, 77, 970, "原始照片", 26, INK)
        text(custom, 76, 1744, "你想把哪家店折起来？", 51, INK, "song")
        alpha = np.linspace(0, 1, H)
        top = (
            np.maximum(0, (0.54 - alpha) / 0.54) ** 0.7 * 0.74
            + np.maximum(0, (alpha - 0.69) / 0.31) * 0.22
        ) * 255
        mask = Image.fromarray(np.repeat(top.astype("uint8")[:, None], W, axis=1))

        def opener(u):
            im = darken(crop(street, W, H, 0.30 + 0.016 * u, 0.44, 1 + 0.035 * u), mask)
            tag(im, "纸上街巷  /  PAPER STREET", CREAM)
            text(im, 69, 285, "我把早餐铺", 101, "#fff2d8", "song")
            text(im, 69, 435, "折进了明信片。", 101, "#fff2d8", "song")
            return im

        def paper_frames():
            for i in range(51):
                yield opener(i / 50)
            for fr in frames(p_sample / "paper-street.mp4", 0, 150):
                yield fr.resize((W, H), R)
            for i in range(78):
                u = gentle(i / 21)
                im = proof.copy()
                paste(im, sheets[0], 19 - 65 * (1 - u), 568 + 90 * (1 - u))
                paste(im, sheets[1], 473 + 70 * (1 - u), 653 + 104 * (1 - u))
                yield im
            for fr in frames(tx / "ferry/paper-street.mp4", 0.15, 122):
                im = custom.copy()
                tile = fr.crop((0, 290, 720, 822)).resize((928, 685), R)
                im.paste(tile, (76, 1025))
                yield im

        plen = (51 + 150 + 78 + 122) / FPS
        pw = tx / "paper.wav"
        sound(pw, plen, "paper")
        encode(ready / "paper-street.mp4", paper_frames(), pw)
        cover = ImageOps.fit(opener(0.35), (1080, 1440), method=R, centering=(0.5, 0))
        cover.save(ready / "paper-street-cover.jpg", quality=93, subsampling=0)
        gallery = {
            n: Image.open(s_sample / (n + ".jpg")).convert("RGB")
            for n in ["cat", "turn", "mountain"]
        }
        catpanel = gallery["cat"].crop((617, 77, 1152, 681))

        def shadow_open(u):
            im = panel.copy()
            tag(im, "山眠  /  一物两影", RUST)
            text(im, 72, 260, "这只猫转过来，", 86, INK, "song")
            text(im, 72, 402, "会变成什么？", 86, INK, "song")
            tile = crop(catpanel, 890, 1022, 0.5, 0.52, 1 + 0.035 * u)
            im.paste(tile, (94, 633))
            text(im, 95, 1699, "先看影子。", 36, INK)
            return im

        finish = panel.copy()
        tag(finish, "山眠  /  投影实验", RUST)
        text(finish, 71, 254, "原来是「山」。", 87, INK, "song")
        text(finish, 75, 395, "一个高 6 厘米的模型，灯始终在同一个位置。", 34, INK)
        # The two cards show the same candidate under the fixed parallel lamp.
        for name, y, labtxt in [("cat", 559, "0°　猫"), ("mountain", 1092, "90°　山")]:
            tile = gallery[name].resize((826, 489), R)
            finish.paste(tile, (127, y))
            text(finish, 127, y + 501, labtxt, 27, INK)
        text(finish, 74, 1741, "下一道影子，你想藏什么？", 46, INK, "song")

        def shadow_frames():
            for i in range(48):
                yield shadow_open(i / 47)
            for fr in frames(s_sample / "double-exposure.mp4", 0, 240):
                yield fr.resize((W, H), R)
            for _ in range(71):
                yield finish

        slen = (48 + 240 + 71) / FPS
        sw = tx / "shadow.wav"
        sound(sw, slen, "shadow", s_sample / "double-exposure.mp4")
        encode(ready / "mountain-cat.mp4", shadow_frames(), sw)
        # Lay out the three-quarter cover independently so the full cat fits.
        cv = panel.crop((0, 0, 1080, 1440))
        tag(cv, "山眠  /  一物两影", RUST)
        text(cv, 72, 232, "这只猫转过来，", 86, INK, "song")
        text(cv, 72, 366, "会变成什么？", 86, INK, "song")
        cv.paste(crop(catpanel, 770, 840, 0.50, 0.52), (155, 522))
        cv.save(ready / "mountain-cat-cover.jpg", quality=93, subsampling=0)
        check(ready)
        for artifact in sorted(ready.iterdir()):
            os.replace(artifact, dest / artifact.name)
    print("Created both 1080×1920 posts and 3:4 covers in", dest)


if __name__ == "__main__":
    main()
