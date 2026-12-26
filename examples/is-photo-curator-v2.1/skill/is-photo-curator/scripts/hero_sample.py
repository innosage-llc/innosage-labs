#!/usr/bin/env python3
"""Self-contained Hero Fixture builder & zero-token golden preview replay for Photo Curator v2.1.

Lives inside skill/is-photo-curator/scripts/ so `workspace.py sample --mode preview|live`
works identically from both a repository checkout and an installed ~/.agents/skills/is-photo-curator/.
Zero third-party Python dependencies (stdlib + ffmpeg + bundled assets/sound-example.wav).
"""
import argparse
import datetime as dt
import hashlib
import importlib
import json
import math
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import time
from pathlib import Path

PACKAGE = Path(__file__).resolve().parents[1]
SOUND_EXAMPLE = PACKAGE / 'assets' / 'sound-example.wav'
DEFAULT_TRANSCRIPT = PACKAGE / 'references' / 'hero-transcript.json'

LIVE_ASSET_UUID = 'HERO-LIVE-20261005-0005'
GPS_PARK = (31.2304, 121.4737)       # Morning Park (Cluster A)
GPS_BIRTHDAY = (31.2550, 121.4950)   # Afternoon Birthday Table (~3.4 km NE, Cluster B)


class Canvas:
    """Tiny pure-Python RGB rasterizer for crisp, human-recognizable synthetic scenes."""

    def __init__(self, width=480, height=360, bg=(240, 245, 248)):
        self.w = width
        self.h = height
        self.buf = bytearray(bytes(bg) * (width * height))

    def rect(self, x0, y0, x1, y1, color):
        x0, x1 = max(0, int(x0)), min(self.w, int(x1))
        y0, y1 = max(0, int(y0)), min(self.h, int(y1))
        if x0 >= x1 or y0 >= y1:
            return
        row = bytes(color) * (x1 - x0)
        stride = self.w * 3
        for y in range(y0, y1):
            start = y * stride + x0 * 3
            self.buf[start:start + len(row)] = row

    def circle(self, cx, cy, r, color):
        r2 = r * r
        y0, y1 = max(0, int(cy - r)), min(self.h, int(cy + r) + 1)
        x0, x1 = max(0, int(cx - r)), min(self.w, int(cx + r) + 1)
        c0, c1, c2 = color
        stride = self.w * 3
        for y in range(y0, y1):
            dy2 = (y - cy) * (y - cy)
            dx_max = int(math.sqrt(max(0.0, r2 - dy2)))
            lx = max(x0, int(cx) - dx_max)
            rx = min(x1, int(cx) + dx_max + 1)
            if lx < rx:
                row = bytes((c0, c1, c2)) * (rx - lx)
                start = y * stride + lx * 3
                self.buf[start:start + len(row)] = row

    def arc_smile(self, cx, cy, rx, ry, color, thickness=4, upward=True):
        c0, c1, c2 = color
        stride = self.w * 3
        for deg in range(20, 161, 2):
            rad = math.radians(deg)
            px = int(cx + rx * math.cos(rad))
            py = int(cy + (ry if upward else -ry) * math.sin(rad))
            for ty in range(-thickness // 2, thickness // 2 + 1):
                for tx in range(-thickness // 2, thickness // 2 + 1):
                    x, y = px + tx, py + ty
                    if 0 <= x < self.w and 0 <= y < self.h:
                        idx = y * stride + x * 3
                        self.buf[idx:idx + 3] = bytes((c0, c1, c2))

    def motion_blur_x(self, radius=12):
        """Fast horizontal box blur to make motion-blurred burst shots visually unmistakable."""
        w, h, stride = self.w, self.h, self.w * 3
        out = bytearray(len(self.buf))
        span = 2 * radius + 1
        src = self.buf
        for y in range(h):
            base = y * stride
            for ch in range(3):
                acc = sum(src[base + min(w - 1, max(0, x)) * 3 + ch] for x in range(-radius, radius + 1))
                for x in range(w):
                    out[base + x * 3 + ch] = acc // span
                    rem = max(0, x - radius)
                    add = min(w - 1, x + radius + 1)
                    acc += src[base + add * 3 + ch] - src[base + rem * 3 + ch]
        self.buf = out

    def to_ppm(self) -> bytes:
        return f'P6\n{self.w} {self.h}\n255\n'.encode('ascii') + bytes(self.buf)


def _draw_person(c: Canvas, cx, cy, scale=1.0, *, shirt=(54, 128, 198), eyes='open', smile='big', wave=False):
    s = scale
    c.circle(cx, cy + 88 * s, 56 * s, shirt)
    c.rect(cx - 56 * s, cy + 88 * s, cx + 56 * s, cy + 160 * s, shirt)
    if wave:
        c.rect(cx + 42 * s, cy + 20 * s, cx + 62 * s, cy + 92 * s, shirt)
        c.circle(cx + 52 * s, cy + 14 * s, 13 * s, (242, 204, 174))
    c.circle(cx, cy - 8 * s, 46 * s, (58, 42, 34))
    c.circle(cx, cy, 41 * s, (246, 211, 182))
    c.rect(cx - 38 * s, cy - 46 * s, cx + 38 * s, cy - 22 * s, (58, 42, 34))
    ex = int(15 * s)
    ey = int(cy - 6 * s)
    if eyes == 'open':
        c.circle(cx - ex, ey, max(3, int(5 * s)), (36, 32, 30))
        c.circle(cx + ex, ey, max(3, int(5 * s)), (36, 32, 30))
        c.circle(cx - ex - 1, ey - 1, max(1, int(2 * s)), (255, 255, 255))
        c.circle(cx + ex - 1, ey - 1, max(1, int(2 * s)), (255, 255, 255))
    else:
        c.rect(cx - ex - 7 * s, ey - 2, cx - ex + 7 * s, ey + 2, (58, 42, 34))
        c.rect(cx + ex - 7 * s, ey - 2, cx + ex + 7 * s, ey + 2, (58, 42, 34))
    if smile == 'big':
        c.arc_smile(cx, cy + 10 * s, 16 * s, 11 * s, (186, 72, 72), thickness=max(2, int(4 * s)), upward=True)
    elif smile == 'neutral':
        c.rect(cx - 10 * s, cy + 15 * s, cx + 10 * s, cy + 18 * s, (160, 88, 82))
    else:
        c.arc_smile(cx, cy + 12 * s, 12 * s, 6 * s, (176, 80, 78), thickness=max(2, int(3 * s)), upward=True)


def _draw_park_backdrop(c: Canvas, sun_x=395):
    c.rect(0, 0, c.w, 215, (148, 206, 246))
    c.rect(0, 155, c.w, 215, (182, 224, 248))
    c.circle(sun_x, 62, 32, (255, 228, 122))
    c.rect(0, 215, c.w, c.h, (98, 174, 102))
    c.rect(0, 275, c.w, c.h, (78, 150, 86))
    c.rect(58, 150, 84, 245, (124, 86, 56))
    c.circle(72, 130, 52, (62, 138, 72))
    c.circle(106, 146, 38, (76, 154, 84))
    c.rect(342, 208, 444, 222, (164, 112, 68))
    c.rect(354, 222, 364, 248, (112, 76, 46))
    c.rect(424, 222, 434, 248, (112, 76, 46))


def _draw_park_portrait(*, eyes='open', smile='big', blur=False, two_people=False):
    c = Canvas()
    _draw_park_backdrop(c)
    if two_people:
        _draw_person(c, 185, 166, 0.85, shirt=(54, 128, 198), eyes='open', smile='big')
        _draw_person(c, 310, 174, 0.82, shirt=(224, 112, 86), eyes='open', smile='big', wave=True)
    else:
        _draw_person(c, 248, 162, 1.0, shirt=(46, 126, 194), eyes=eyes, smile=smile)
    if blur:
        c.motion_blur_x(radius=14)
    return c


def _draw_desk_notebook():
    c = Canvas(bg=(198, 156, 114))
    c.rect(0, 0, c.w, 60, (172, 132, 92))
    c.rect(112, 72, 368, 304, (248, 246, 238))
    c.rect(238, 72, 242, 304, (196, 190, 178))
    for y in range(104, 286, 22):
        c.rect(132, y, 226, y + 2, (178, 198, 220))
        c.rect(256, y, 348, y + 2, (178, 198, 220))
    c.rect(136, 118, 205, 124, (58, 76, 102))
    c.rect(136, 140, 188, 146, (58, 76, 102))
    c.rect(260, 118, 330, 124, (58, 76, 102))
    c.circle(68, 235, 34, (240, 240, 242))
    c.circle(68, 235, 25, (112, 68, 42))
    return c


def _draw_screenshot():
    c = Canvas(bg=(242, 245, 248))
    c.rect(0, 0, c.w, 42, (36, 44, 58))
    c.circle(22, 21, 6, (238, 96, 85))
    c.circle(42, 21, 6, (244, 190, 78))
    c.circle(62, 21, 6, (92, 196, 98))
    c.rect(0, 42, 116, c.h, (226, 232, 239))
    for i in range(5):
        y = 66 + i * 38
        c.rect(16, y, 98, y + 20, (54, 118, 196) if i == 1 else (196, 206, 218))
    c.rect(136, 64, 456, 168, (255, 255, 255))
    c.rect(154, 82, 312, 98, (46, 56, 72))
    c.rect(154, 112, 420, 122, (148, 160, 174))
    c.rect(154, 134, 386, 144, (148, 160, 174))
    c.rect(136, 188, 456, 332, (255, 255, 255))
    c.rect(154, 210, 268, 244, (34, 134, 84))
    c.rect(284, 210, 392, 244, (222, 228, 236))
    return c


def _draw_birthday_scene(*, wide=False, lit=True, smile='big', glow=0):
    c = Canvas(bg=(248, 232, 206))
    c.rect(0, 0, c.w, 220, (246, 224, 194))
    c.rect(348, 24, 456, 150, (252, 240, 212))
    c.rect(0, 220, c.w, c.h, (228, 186, 142))
    c.rect(0, 220, c.w, 234, (214, 164, 118))
    if wide:
        c.circle(78, 72, 28, (232, 94, 98))
        c.circle(122, 90, 24, (86, 168, 226))
        _draw_person(c, 164, 152, 0.72, shirt=(218, 98, 92), eyes='open', smile=smile)
        _draw_person(c, 336, 154, 0.72, shirt=(62, 138, 108), eyes='open', smile=smile)
        cake_cx, cake_y, scale = 250, 248, 0.75
    else:
        cake_cx, cake_y, scale = 240, 226, 1.15
    s = scale
    c.rect(cake_cx - 76 * s, cake_y + 42 * s, cake_cx + 76 * s, cake_y + 54 * s, (244, 244, 248))
    c.rect(cake_cx - 60 * s, cake_y - 12 * s, cake_cx + 60 * s, cake_y + 42 * s, (252, 244, 234))
    c.rect(cake_cx - 60 * s, cake_y - 12 * s, cake_cx + 60 * s, cake_y + 4 * s, (238, 124, 142))
    for dx in (-28, 0, 28):
        cx = int(cake_cx + dx * s)
        c.rect(cx - 4, cake_y - 44 * s, cx + 4, cake_y - 12 * s, (94, 164, 230))
        if lit:
            if glow > 0:
                c.circle(cx, cake_y - 54 * s, 14 + glow, (255, 226, 138))
            c.circle(cx, cake_y - 54 * s, 7, (255, 168, 42))
            c.circle(cx, cake_y - 52 * s, 4, (255, 244, 186))
    return c


def _apple_makernote(asset_id: str) -> bytes:
    raw = asset_id.encode('ascii') + b'\x00'
    return b'Apple iOS\x00\x00\x01MM' + struct.pack('>HHHI', 1, 17, 2, len(raw)) + struct.pack('>II', 32, 0) + raw


def _deg_to_dms_rationals(deg: float) -> bytes:
    val = abs(deg)
    d = int(val)
    rem = (val - d) * 60.0
    m = int(rem)
    s = int(round((rem - m) * 60.0 * 10000))
    return struct.pack('>IIIIII', d, 1, m, 1, s, 10000)


def _build_exif_app1(captured: str, *, gps=None, asset_id=None) -> bytes:
    """Build a minimal, standards-compliant big-endian EXIF APP1 segment for macOS ImageIO & Pillow."""
    dt_bytes = captured.encode('ascii') + b'\x00'
    assert len(dt_bytes) == 20, f'Expected YYYY:MM:DD HH:MM:SS, got {captured!r}'

    ifd0_count = 3 if gps else 2
    exif_count = 2 if asset_id else 1
    gps_count = 4 if gps else 0

    ifd0_off = 8
    exif_off = ifd0_off + 2 + ifd0_count * 12 + 4
    gps_off = exif_off + 2 + exif_count * 12 + 4
    data_off = gps_off + (2 + gps_count * 12 + 4 if gps else 0)

    payload = bytearray()

    def alloc(raw: bytes) -> int:
        off = data_off + len(payload)
        payload.extend(raw)
        if len(raw) % 2:
            payload.append(0)
        return off

    dt0_off = alloc(dt_bytes)
    dto_off = alloc(dt_bytes)
    mn_bytes = _apple_makernote(asset_id) if asset_id else None
    mn_off = alloc(mn_bytes) if mn_bytes else 0
    lat_off = lon_off = 0
    if gps:
        lat_off = alloc(_deg_to_dms_rationals(gps[0]))
        lon_off = alloc(_deg_to_dms_rationals(gps[1]))

    def entry(tag, typ, count, val):
        return struct.pack('>HHII', tag, typ, count, val)

    def ascii_inline(ch: str) -> int:
        b = (ch.encode('ascii') + b'\x00\x00\x00')[:4]
        return struct.unpack('>I', b)[0]

    tiff = bytearray(b'MM\x00\x2a' + struct.pack('>I', ifd0_off))
    tiff.extend(struct.pack('>H', ifd0_count))
    tiff.extend(entry(0x0132, 2, len(dt_bytes), dt0_off))
    tiff.extend(entry(0x8769, 4, 1, exif_off))
    if gps:
        tiff.extend(entry(0x8825, 4, 1, gps_off))
    tiff.extend(struct.pack('>I', 0))

    tiff.extend(struct.pack('>H', exif_count))
    tiff.extend(entry(0x9003, 2, len(dt_bytes), dto_off))
    if mn_bytes:
        tiff.extend(entry(0x927C, 7, len(mn_bytes), mn_off))
    tiff.extend(struct.pack('>I', 0))

    if gps:
        lat_ref = 'N' if gps[0] >= 0 else 'S'
        lon_ref = 'E' if gps[1] >= 0 else 'W'
        tiff.extend(struct.pack('>H', gps_count))
        tiff.extend(entry(0x0001, 2, 2, ascii_inline(lat_ref)))
        tiff.extend(entry(0x0002, 5, 3, lat_off))
        tiff.extend(entry(0x0003, 2, 2, ascii_inline(lon_ref)))
        tiff.extend(entry(0x0004, 5, 3, lon_off))
        tiff.extend(struct.pack('>I', 0))

    tiff.extend(payload)
    body = b'Exif\x00\x00' + bytes(tiff)
    return b'\xff\xe1' + struct.pack('>H', len(body) + 2) + body


def _write_jpeg(path: Path, canvas: Canvas, *, captured: str, gps=None, asset_id=None):
    with tempfile.NamedTemporaryFile(suffix='.ppm', delete=False) as tmp:
        tmp.write(canvas.to_ppm())
        ppm_path = Path(tmp.name)
    try:
        raw_jpg = path.with_suffix('.raw.jpg')
        subprocess.run(
            ['ffmpeg', '-v', 'error', '-y', '-i', str(ppm_path), '-q:v', '4', str(raw_jpg)],
            check=True,
        )
        data = raw_jpg.read_bytes()
        raw_jpg.unlink()
    finally:
        ppm_path.unlink(missing_ok=True)
    assert data[:2] == b'\xff\xd8', f'Expected JPEG SOI for {path.name}'
    app1 = _build_exif_app1(captured, gps=gps, asset_id=asset_id)
    path.write_bytes(data[:2] + app1 + data[2:])
    _set_mtime(path, captured)


def _write_png(path: Path, canvas: Canvas, *, captured: str):
    with tempfile.NamedTemporaryFile(suffix='.ppm', delete=False) as tmp:
        tmp.write(canvas.to_ppm())
        ppm_path = Path(tmp.name)
    try:
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', str(ppm_path), str(path)], check=True)
    finally:
        ppm_path.unlink(missing_ok=True)
    _set_mtime(path, captured)


def _set_mtime(path: Path, captured: str):
    ts = dt.datetime.strptime(captured, '%Y:%m:%d %H:%M:%S').timestamp()
    os.utime(path, (ts, ts))


def _iso_location(gps):
    lat, lon = gps
    return f'{lat:+.4f}{lon:+.4f}/'


def _encode_frames_video(path: Path, frames, *, fps=10, creation_time: str, gps=None, live_id=None, audio_args=None, mtime_str=None):
    with tempfile.TemporaryDirectory(prefix='pc-hero-vid-') as td:
        tdir = Path(td)
        for idx, canvas in enumerate(frames):
            (tdir / f'f_{idx:04d}.ppm').write_bytes(canvas.to_ppm())
        cmd = [
            'ffmpeg', '-v', 'error', '-y',
            '-framerate', str(fps),
            '-i', str(tdir / 'f_%04d.ppm'),
        ]
        if audio_args:
            cmd.extend(audio_args)
        cmd.extend(['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '26', '-preset', 'ultrafast'])
        if audio_args:
            cmd.extend(['-c:a', 'aac', '-b:a', '64k', '-shortest'])
        cmd.extend(['-movflags', '+faststart+use_metadata_tags'])
        cmd.extend(['-metadata', f'com.apple.quicktime.creationdate={creation_time}'])
        cmd.extend(['-metadata', f'creation_time={creation_time}'])
        if gps:
            cmd.extend(['-metadata', f'location={_iso_location(gps)}'])
        if live_id:
            cmd.extend(['-metadata', f'com.apple.quicktime.content.identifier={live_id}'])
        cmd.append(str(path))
        subprocess.run(cmd, check=True)
    if mtime_str:
        _set_mtime(path, mtime_str)


def build_hero_fixture(out_dir):
    """Build the 1-day 'Sunny Park & Birthday' Hero Fixture cleanly inside out_dir."""
    if not shutil.which('ffmpeg'):
        raise RuntimeError('ffmpeg is required to generate the Hero Fixture.')
    out = Path(out_dir).resolve()
    out.mkdir(parents=True, exist_ok=True)

    # 1. Morning Park (GPS Cluster A, 09:20-09:26)
    _write_jpeg(out / 'IMG_0001.jpg', _draw_park_portrait(eyes='open', smile='big'),
                captured='2026:10:05 09:20:00', gps=GPS_PARK)
    _write_jpeg(out / 'IMG_0002.jpg', _draw_park_portrait(eyes='open', smile='big', blur=True),
                captured='2026:10:05 09:20:02', gps=GPS_PARK)
    _write_jpeg(out / 'IMG_0003.jpg', _draw_park_portrait(eyes='closed', smile='small'),
                captured='2026:10:05 09:20:04', gps=GPS_PARK)
    _write_jpeg(out / 'IMG_0004.jpg', _draw_park_portrait(two_people=True),
                captured='2026:10:05 09:21:10', gps=GPS_PARK)

    # Paired Apple Live Photo: blink/neutral cover still + sharp peak smile in motion frames + .AAE sidecar
    _write_jpeg(out / 'IMG_0005.jpg', _draw_park_portrait(eyes='closed', smile='neutral'),
                captured='2026:10:05 09:24:00', gps=GPS_PARK, asset_id=LIVE_ASSET_UUID)
    live_frames = []
    for i in range(20):  # 2.0s @ 10fps
        if i < 6:
            live_frames.append(_draw_park_portrait(eyes='closed', smile='neutral'))
        elif i < 9:
            live_frames.append(_draw_park_portrait(eyes='open', smile='small'))
        else:
            live_frames.append(_draw_park_portrait(eyes='open', smile='big'))
    _encode_frames_video(
        out / 'IMG_0005.mov', live_frames, fps=10,
        creation_time='2026-10-05T09:24:00Z', gps=GPS_PARK, live_id=LIVE_ASSET_UUID,
        audio_args=['-f', 'lavfi', '-i', 'sine=frequency=523:duration=2.0'],
        mtime_str='2026:10:05 09:24:00',
    )
    (out / 'IMG_0005.AAE').write_text(
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n'
        '<plist version="1.0"><dict><key>adjustmentFormatIdentifier</key>'
        '<string>com.apple.photo</string><key>adjustmentFormatVersion</key><string>1.4</string></dict></plist>\n',
        encoding='utf-8',
    )
    _set_mtime(out / 'IMG_0005.AAE', '2026:10:05 09:24:00')

    # Short Park clip (2.2s @ 10fps = 22 frames)
    park_clip_frames = []
    for i in range(22):
        c = Canvas(width=320, height=240)
        _draw_park_backdrop(c, sun_x=250 + i)
        _draw_person(c, 160, 118, 0.65, shirt=(54, 128, 198), eyes='open', smile='big', wave=(i >= 10))
        park_clip_frames.append(c)
    _encode_frames_video(
        out / 'CLIP_0006.mp4', park_clip_frames, fps=10,
        creation_time='2026-10-05T09:26:00Z', gps=GPS_PARK,
        audio_args=['-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono:d=2.2'],
        mtime_str='2026:10:05 09:26:00',
    )

    # 2. Midday (11:15, no GPS): isolated desk notebook + UI screenshot
    _write_jpeg(out / 'IMG_0007.jpg', _draw_desk_notebook(), captured='2026:10:05 11:15:00')
    _write_png(out / 'Screenshot_2026-10-05.png', _draw_screenshot(), captured='2026:10:05 11:20:00')

    # 3. Afternoon Birthday Table (GPS Cluster B, >3 km from Park, 15:00-15:05)
    _write_jpeg(out / 'IMG_0008.jpg', _draw_birthday_scene(wide=False, lit=True),
                captured='2026:10:05 15:00:00', gps=GPS_BIRTHDAY)
    _write_jpeg(out / 'IMG_0009.jpg', _draw_birthday_scene(wide=True, lit=True, smile='big'),
                captured='2026:10:05 15:01:30', gps=GPS_BIRTHDAY)

    # 10s Birthday video: 0-4s calm table (unlit), 4-7s candle glow + smile + bundled "生日快乐" speech, 7-10s hold
    bday_frames = []
    for i in range(50):
        t = i / 5.0
        if t < 4.0:
            c = _draw_birthday_scene(wide=True, lit=False, smile='neutral')
        elif t < 7.0:
            glow = int(4 + 6 * math.sin((t - 4.0) * math.pi / 3.0))
            c = _draw_birthday_scene(wide=True, lit=True, smile='big', glow=glow)
        else:
            c = _draw_birthday_scene(wide=True, lit=True, smile='small', glow=3)
        bday_frames.append(c)

    if SOUND_EXAMPLE.is_file():
        bday_audio = [
            '-i', str(SOUND_EXAMPLE),
            '-filter_complex', '[1:a]adelay=4200|4200,apad=whole_dur=10[aout]',
            '-map', '0:v:0', '-map', '[aout]',
        ]
    else:
        bday_audio = ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=10.0']
    _encode_frames_video(
        out / 'VID_0010.mp4', bday_frames, fps=5,
        creation_time='2026-10-05T15:03:00Z', gps=GPS_BIRTHDAY,
        audio_args=bday_audio,
        mtime_str='2026:10:05 15:03:00',
    )

    # 4s Silent scenic clip (proves silence never justifies discarding a clip)
    silent_frames = []
    for i in range(20):
        c = Canvas(width=320, height=240, bg=(248, 206, 152))
        c.rect(0, 0, 320, 130, (242, 186, 134))
        c.circle(160, 118 - i // 4, 28, (255, 232, 148))
        c.rect(0, 130, 320, 240, (92, 134, 174))
        silent_frames.append(c)
    _encode_frames_video(
        out / 'VID_0011.mp4', silent_frames, fps=5,
        creation_time='2026-10-05T15:05:00Z', gps=GPS_BIRTHDAY,
        audio_args=None,
        mtime_str='2026:10:05 15:05:00',
    )

    return {
        'fixture': 'sunny-park-and-birthday',
        'out_dir': str(out),
        'files': sorted(p.name for p in out.iterdir() if p.is_file()),
        'live_asset_uuid': LIVE_ASSET_UUID,
        'gps_clusters': {'park': list(GPS_PARK), 'birthday': list(GPS_BIRTHDAY)},
    }


def load_transcript(path: Path | None = None) -> dict:
    src = Path(path) if path is not None else DEFAULT_TRANSCRIPT
    return json.loads(src.read_text(encoding='utf-8'))


def assert_safe_sample_dir(out_dir: Path) -> Path:
    """Refuse writing disposable samples into symlinks, non-empty/non-dir paths, or package/repo trees."""
    raw = Path(out_dir)
    if raw.is_symlink():
        raise ValueError(
            'Sample output path cannot be a symlink. Omit --out or pass a new/empty directory.'
        )
    resolved = raw.resolve()
    forbidden = [PACKAGE.resolve()]
    # When running from a repo checkout (examples/is-photo-curator-v2.1/skill/is-photo-curator),
    # also protect the example directory and repository root.
    if (PACKAGE.parent.parent / 'promises').is_dir():
        forbidden.append(PACKAGE.parent.parent.resolve())
    for parent in PACKAGE.resolve().parents:
        if (parent / '.git').exists():
            forbidden.append(parent.resolve())
            break
    for protected in forbidden:
        if resolved == protected or protected in resolved.parents:
            raise ValueError(
                'Sample output directory must be a disposable folder outside the skill package and repository.'
            )
    if resolved.exists():
        if not resolved.is_dir():
            raise ValueError(
                'Sample output path already exists and is not a directory. Omit --out or pass a new/empty directory.'
            )
        if any(resolved.iterdir()):
            raise ValueError(
                'Sample output directory is not empty. Omit --out or pass a new/empty directory to protect existing files.'
            )
    return resolved


def load_deployed_runtime(runtime: Path):
    """Import deployed runtime scripts in isolation and return (modules_dict, restore_fn)."""
    saved_path = list(sys.path)
    saved_mods = {}
    mod_names = [
        'platform_io', 'journal', 'operations', 'portable_images', 'burst_gif',
        'scan', 'cleanup', 'highlights', 'event_desk', 'video_review',
        'audio_setup', 'qwen_local', 'video_speech', 'video_ambience',
        'video_context', 'video_analysis', 'video_segments', 'video_screen',
        'video_jobs', 'video_progress', 'video_previews', 'video_detail',
        'video_waveform', 'video_export', 'preview_media', 'live_preview',
        'live_covers', 'merge_review', 'workflow', 'feedback', 'feedback_evidence',
        'review_usage', 'codex_review_usage', 'review_sheets', 'review_help', 'curation', 'curation_control', 'curation_batch',
        'curation_diagnostics', 'video_grids', 'library_export', 'asset_manifest',
        'event_movie', 'movie_brief', 'movie_assist', 'movie_score', 'movie_styles',
        'app_v2',
    ]
    for name in mod_names:
        if name in sys.modules:
            saved_mods[name] = sys.modules.pop(name)
    sys.path.insert(0, str(runtime))
    loaded = {}
    try:
        for name in (
            'platform_io', 'journal', 'scan', 'workflow', 'merge_review',
            'live_covers', 'video_review', 'video_context', 'event_desk',
            'curation', 'curation_control', 'curation_batch', 'highlights', 'review_usage', 'codex_review_usage',
        ):
            loaded[name] = importlib.import_module(name)
    except Exception:
        sys.path[:] = saved_path
        sys.modules.update(saved_mods)
        raise

    def restore():
        for name in mod_names:
            sys.modules.pop(name, None)
        sys.modules.update(saved_mods)
        sys.path[:] = saved_path

    return loaded, restore


def build_stub_cues(stub_spec: dict, *, prefix: str):
    cues = []
    if prefix == 'L':
        idx = 1
        for row in stub_spec.get('speech', []):
            cues.append({
                'id': f'L{idx}', 'kind': 'speech',
                'at': row['at'], 'end': row['end'], 'text': row['text'],
            })
            idx += 1
        for row in stub_spec.get('ambient', []):
            cues.append({
                'id': f'L{idx}', 'kind': 'ambient',
                'at': row['at'], 'end': row['end'], 'text': row['text'],
                'score': row.get('score', 0.85),
            })
            idx += 1
        return cues
    for idx, row in enumerate(stub_spec.get('speech', []), 1):
        cues.append({
            'id': f'S{idx}', 'kind': 'speech',
            'at': row['at'], 'end': row['end'], 'text': row['text'],
        })
    for idx, row in enumerate(stub_spec.get('ambient', []), 1):
        cues.append({
            'id': f'A{idx}', 'kind': 'ambient',
            'at': row['at'], 'end': row['end'], 'text': row['text'],
            'score': row.get('score', 0.85),
        })
    return cues


def seed_deterministic_audio(mods, runtime: Path, data: dict, video_view: dict, stub_specs: dict):
    """Write deterministic local cue caches matching v2.1's exact context schema (0 model downloads)."""
    vc = mods['video_context']
    journal = mods['journal']

    for item in video_view.get('items', []):
        name = Path(item['path']).name
        plan = item.get('segment_plan') or {}
        spec = stub_specs.get(name, {})
        speech_rows = spec.get('speech', [])
        ambient_rows = spec.get('ambient', [])
        cues = build_stub_cues(spec, prefix='V')
        entry = {
            'version': vc.VERSION,
            'id': item['id'],
            'sha256': item['sha256'],
            'plan': plan.get('key', ''),
            'duration': item['analysis']['duration'],
            'audio': True,
            'mode': 'audio_visual',
            'speech': {
                'status': 'ok' if speech_rows else 'empty',
                'engine': 'deterministic-stub',
                'lines': speech_rows,
            },
            'ambient': {
                'status': 'ok' if ambient_rows else 'empty',
                'engine': 'deterministic-stub',
                'events': ambient_rows,
            },
            'cues': cues,
        }
        entry['key'] = vc._hash(entry)
        path = vc._index(item)
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        journal.save(path, entry)

    for pair in vc._pairs(data):
        photo, _motion = pair
        name = Path(photo['path']).name
        spec = stub_specs.get(name)
        if not spec:
            continue
        cues = build_stub_cues(spec, prefix='L')
        entry = {
            'version': 1,
            'pair': vc._pair_key(pair),
            'id': photo['id'],
            'audio': True,
            'speech': {'status': 'empty', 'engine': 'deterministic-stub', 'lines': []},
            'ambient': {'status': 'ok', 'engine': 'deterministic-stub', 'events': spec.get('ambient', [])},
            'cues': cues,
        }
        entry['key'] = vc._hash(entry)
        path = vc._sound_file(pair)
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        journal.save(path, entry)


def build_preview_workspace(out_dir, ws_pkg, transcript: dict | None = None):
    """Build Hero media + verified .photo-curator/v2.1/ preview workspace (0 LLM tokens)."""
    root = assert_safe_sample_dir(Path(out_dir))
    transcript_data = transcript if transcript is not None else load_transcript()
    golden = transcript_data['golden']

    t0 = time.monotonic()
    build_hero_fixture(root)
    originals_before = {
        p.name: hashlib.sha256(p.read_bytes()).hexdigest()
        for p in sorted(root.iterdir()) if p.is_file()
    }

    runtime = ws_pkg.runtime_for(root, create=True)
    ws_pkg.deploy(runtime)

    mods, restore = load_deployed_runtime(runtime)
    try:
        journal = mods['journal']
        workflow = mods['workflow']
        merge_review = mods['merge_review']
        live_covers = mods['live_covers']
        vr = mods['video_review']
        cur = mods['curation']
        control = mods['curation_control']
        batch = mods['curation_batch']

        control.set_audio(runtime, True)

        t_scan = time.monotonic()
        workflow.scan_workspace()
        workflow.make_grids()
        scan_s = max(0.1, round(time.monotonic() - t_scan, 2))

        t_prep = time.monotonic()
        vr.prepare()
        data = journal.load(vr.PHOTO_STATE)
        video_view = vr.mixed_view(data)
        seed_deterministic_audio(mods, runtime, data, video_view, transcript_data['stub_audio_cues'])
        prep_s = max(0.1, round(time.monotonic() - t_prep, 2))

        data = journal.load(vr.PHOTO_STATE)
        index = journal.load(runtime / 'grids' / 'index.json')
        num_by_name = {
            Path(next(x for x in data['items'] if x['id'] == entry['id'])['path']).name: entry['number']
            for entry in index
        }

        now = time.time()
        run_state = {
            'run': 'hero20261005',
            'scope': 'all',
            'desk': 'unified',
            'audio': True,
            'status': 'review',
            'started': now,
            'updated': now,
            'folder': root.name,
            'runtime_sha256': ws_pkg.revision(),
            'rows': {},
            'counts': {},
        }

        mods['review_usage'].begin(run_state)
        run_state['usage_record']['simulated'] = True

        def sync_pending(final=False):
            pending = cur.inspect(run_state, final=final)
            if not pending and final:
                run_state['status'] = 'ready'
            control.record_requirements(run_state, pending, final=final)
            return pending

        def claim_and_begin():
            pending = sync_pending()
            claimed = control.claim(runtime, run_state, pending)
            task_num = claimed['task']['number']
            begun = batch.begin(
                run_state, task_num,
                lambda st: cur.inspect(st),
                cur.review_report,
                None, None, None,
            )
            return task_num, begun

        with tempfile.TemporaryDirectory(prefix='pc-sample-sub-') as sub_td:
            sub_dir = Path(sub_td)

            def write_sub(name, payload):
                p = sub_dir / name
                p.write_text(json.dumps(payload, ensure_ascii=False), encoding='utf-8')
                return p

            # 1. Photos
            p_num, p_begun = claim_and_begin()
            assert p_begun['requirement'] == 'photos', p_begun
            golden_photo_decisions = [
                {
                    'numbers': [num_by_name[fname]],
                    'keep': spec['keep'],
                    'reason': spec['reason'],
                    'observations': list(spec['observations']),
                }
                for fname, spec in golden['photos'].items()
            ]
            golden_groups = [[num_by_name[f] for f in grp] for grp in golden['photo_groups']]
            batch.submit(
                run_state, p_num,
                write_sub('photos.json', {'decisions': golden_photo_decisions, 'groups': golden_groups}),
                lambda st: cur.inspect(st),
            )

            # 2. Live Photo best moment + live_review
            live_num = num_by_name[golden['live_best_moment']['file']]
            cur_data = journal.load(vr.PHOTO_STATE)
            moment_sheet = live_covers.agent_samples(cur_data, live_num, None)
            best_frame = moment_sheet['frames'][-2]
            live_covers.agent_samples(
                cur_data, live_num,
                (moment_sheet['motion'], best_frame, golden['live_best_moment']['reason']),
            )
            journal.save(vr.PHOTO_STATE, cur_data)

            lr_num, lr_begun = claim_and_begin()
            assert lr_begun['requirement'] == 'live_review', lr_begun
            lr_items = []
            for row in lr_begun['items']:
                fname = Path(next(x['path'] for x in data['items'] if x['id'] == row['id'])).name
                spec = golden['live_review'].get(fname)
                if spec and row.get('cues'):
                    lr_items.append({
                        'number': row['number'],
                        'cue': row['cues'][0]['id'],
                        'verdict': spec['verdict'],
                        'reason': spec['reason'],
                    })
                else:
                    lr_items.append({'number': row['number'], 'cue': None})
            batch.submit(
                run_state, lr_num,
                write_sub('live-review.json', {'items': lr_items}),
                lambda st: cur.inspect(st),
            )

            # 3. Group coherence + scene boundary checks + finish
            while True:
                checks = workflow.review_checks(journal.load(vr.PHOTO_STATE))
                if not checks['groups'] and not checks['edges']:
                    break
                patch_payload = {}
                if checks['groups']:
                    patch_payload['scene_coherence'] = [
                        {
                            'numbers': grp,
                            'subject': '公园草坪单人肖像连拍',
                            'continuity': '同一人物在同一草坪机位连续拍摄 3 张。',
                        }
                        for grp in checks['groups'][:10]
                    ]
                if checks['edges']:
                    patch_payload['scene_separations'] = [
                        {
                            'numbers': edge['numbers'],
                            'reason': '拍摄主体、构图或场景位置发生变化，属于独立画面。',
                        }
                        for edge in checks['edges'][:10]
                    ]
                merge_review.merge(patch_payload)

            f_num, f_begun = claim_and_begin()
            assert f_begun['requirement'] == 'finish', f_begun
            batch.submit(run_state, f_num, None, lambda st: cur.inspect(st))

            # 4. Videos
            while True:
                pending = sync_pending()
                if 'video' not in pending:
                    break
                v_num, v_begun = claim_and_begin()
                assert v_begun['requirement'] == 'video', v_begun
                clip_info = v_begun['video']
                batch.prepare_video_evidence(v_begun, lambda: None)
                ev = clip_info['evidence']
                vid_item = next(x for x in vr.read()['items'] if x['id'] == clip_info['id'])
                vname = Path(vid_item['path']).name
                vspec = golden['videos'][vname]
                dur = clip_info['duration']

                highlight_obj = None
                plan_events = (vid_item.get('segment_plan') or {}).get('events') or []
                avail_ids = {
                    f['id'] for f in (ev.get('grid_frames', []) + ev.get('extra_frames', []))
                    if isinstance(f, dict) and 'id' in f
                }
                if vspec.get('highlight_kind') and plan_events:
                    h0 = plan_events[0]
                    if len(h0.get('frames', [])) == 3 and all(fid in avail_ids for fid in h0['frames']):
                        highlight_obj = {
                            'id': h0['id'],
                            'frames': list(h0['frames']),
                            'phases': vspec['highlight_phases'],
                            'kind': vspec['highlight_kind'],
                            'reason': vspec['highlight_reason'],
                        }

                picks = []
                moments = []
                if vspec['retention_mode'] == 'excerpts' and vname == 'VID_0010.mp4':
                    dframes = [
                        f for f in ev.get('detail_frames', [])
                        if vspec['pick_at'] <= f['at'] < vspec['pick_end']
                    ]
                    pick_obj = {
                        'at': vspec['pick_at'],
                        'end': vspec['pick_end'],
                        'kind': vspec['pick_kind'],
                        'sources': ['speech'],
                        'cues': ['S1'],
                        'reason': vspec['pick_reason'],
                        'use': vspec['pick_use'],
                    }
                    if ev.get('detail_id') and len(dframes) >= 1:
                        pick_obj['sources'] = ['visual', 'speech']
                        pick_obj['detail'] = ev['detail_id']
                        pick_obj['frames'] = [dframes[0]['id']]
                    picks.append(pick_obj)
                    moments.append({'pick': 'D1', 'at': 5.0, 'label': '生日快乐'})

                golden_v_payload = {
                    'decision': {
                        'recommendation': vspec['recommendation'],
                        'event': vspec['event'],
                        'reason': vspec['reason'],
                        'highlight': highlight_obj,
                        'highlight_note': vspec['highlight_note'],
                    },
                    'selection': {
                        'retention': {'mode': vspec['retention_mode'], 'reason': vspec['retention_reason']},
                        'picks': picks,
                    },
                    'overview': {
                        'summary': vspec['summary'],
                        'moments': moments,
                        'sections': [{'at': 0, 'end': dur, 'speed': 'normal', 'label': vspec['event'][:22]}],
                    },
                }
                batch.submit(
                    run_state, v_num,
                    write_sub(f'video-{vname}.json', golden_v_payload),
                    lambda st: cur.inspect(st),
                )

            # 5. Events
            e_num, e_begun = claim_and_begin()
            assert e_begun['requirement'] == 'events', e_begun
            ev_num_by_name = {row['name']: row['number'] for row in e_begun['items']}
            golden_events = []
            for ev_spec in golden['events']:
                ev_obj = {
                    'title': ev_spec['title'],
                    'summary': ev_spec['summary'],
                    'scenes': [
                        {
                            'title': sc['title'],
                            'numbers': [ev_num_by_name[f] for f in sc['files']],
                            'advice': sc['advice'],
                        }
                        for sc in ev_spec['scenes']
                    ],
                }
                if ev_spec.get('daily'):
                    ev_obj['daily'] = True
                else:
                    ev_obj['idea'] = ev_spec['idea']
                golden_events.append(ev_obj)
            batch.submit(
                run_state, e_num,
                write_sub('events.json', {'events': golden_events}),
                lambda st: cur.inspect(st),
            )

            # 6. Final verification & persist curation-progress.json so workbench shows verified status
            final_pending = sync_pending(final=True)
            assert final_pending == {}, f'Unexpected remaining work: {final_pending}'
            assert control.verified(run_state), f'Run failed final verification: {run_state}'
            total_s = max(0.2, round(time.monotonic() - t0, 2))
            run_state['updated'] = time.time()
            run_state['timing'] = {
                'active': 'checking',
                'totals': {
                    'scan': scan_s,
                    'prepare': prep_s,
                    'photos': round(max(0.1, total_s * 0.25), 2),
                    'videos': round(max(0.1, total_s * 0.25), 2),
                    'events': round(max(0.1, total_s * 0.15), 2),
                    'checking': 0.1,
                },
                'intervals': [],
            }
            journal.save(runtime / 'curation-progress.json', run_state)

        originals_after = {
            name: hashlib.sha256((root / name).read_bytes()).hexdigest()
            for name in originals_before
        }
        assert originals_before == originals_after, 'Original Hero Fixture files were modified!'
        return {
            'fixture': 'sunny-park-and-birthday',
            'root': str(root),
            'runtime': str(runtime),
            'verification': run_state['verification'],
            'originals_total': len(originals_before),
            'originals_untouched': True,
        }
    finally:
        restore()


def main():
    parser = argparse.ArgumentParser(description='Generate the Photo Curator v2.1 Hero Fixture.')
    parser.add_argument('--out', required=True, help='Output directory for the synthetic Hero Fixture')
    args = parser.parse_args()
    summary = build_hero_fixture(args.out)
    print(f"Generated {len(summary['files'])} Hero Fixture files in {summary['out_dir']}")


if __name__ == '__main__':
    main()
