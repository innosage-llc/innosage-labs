#!/usr/bin/env python3
"""Deterministic code-generated Hero Fixture ("Sunny Park & Birthday") for Photo Curator v2.1.

Zero third-party Python dependencies (stdlib + ffmpeg + bundled sound-example.wav).
Generates ~14 synthetic, human-recognizable media files (~1-2 MB) in ~3-5 seconds with
valid EXIF DateTimeOriginal, offline EXIF/QuickTime ISO 6709 GPS (>2 km split),
Apple Live Photo ContentIdentifier UUID + .AAE sidecar, and speech/silent videos.
"""
import argparse
import datetime as dt
import math
import os
import shutil
import struct
import subprocess
import tempfile
from pathlib import Path

EXAMPLE_DIR = Path(__file__).resolve().parent.parent
SOUND_EXAMPLE = EXAMPLE_DIR / 'skill' / 'is-photo-curator' / 'assets' / 'sound-example.wav'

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
    # Torso & shoulders
    c.circle(cx, cy + 88 * s, 56 * s, shirt)
    c.rect(cx - 56 * s, cy + 88 * s, cx + 56 * s, cy + 160 * s, shirt)
    if wave:
        c.rect(cx + 42 * s, cy + 20 * s, cx + 62 * s, cy + 92 * s, shirt)
        c.circle(cx + 52 * s, cy + 14 * s, 13 * s, (242, 204, 174))
    # Hair back
    c.circle(cx, cy - 8 * s, 46 * s, (58, 42, 34))
    # Face
    c.circle(cx, cy, 41 * s, (246, 211, 182))
    # Hair fringe
    c.rect(cx - 38 * s, cy - 46 * s, cx + 38 * s, cy - 22 * s, (58, 42, 34))
    # Eyes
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
    # Mouth
    if smile == 'big':
        c.arc_smile(cx, cy + 10 * s, 16 * s, 11 * s, (186, 72, 72), thickness=max(2, int(4 * s)), upward=True)
    elif smile == 'neutral':
        c.rect(cx - 10 * s, cy + 15 * s, cx + 10 * s, cy + 18 * s, (160, 88, 82))
    else:
        c.arc_smile(cx, cy + 12 * s, 12 * s, 6 * s, (176, 80, 78), thickness=max(2, int(3 * s)), upward=True)


def _draw_park_backdrop(c: Canvas, sun_x=395):
    c.rect(0, 0, c.w, 215, (148, 206, 246))           # Sunny sky
    c.rect(0, 155, c.w, 215, (182, 224, 248))         # Horizon glow
    c.circle(sun_x, 62, 32, (255, 228, 122))          # Sun
    c.rect(0, 215, c.w, c.h, (98, 174, 102))          # Park lawn
    c.rect(0, 275, c.w, c.h, (78, 150, 86))           # Foreground grass
    # Park tree on left
    c.rect(58, 150, 84, 245, (124, 86, 56))
    c.circle(72, 130, 52, (62, 138, 72))
    c.circle(106, 146, 38, (76, 154, 84))
    # Park bench on right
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
    # Open notebook
    c.rect(112, 72, 368, 304, (248, 246, 238))
    c.rect(238, 72, 242, 304, (196, 190, 178))
    for y in range(104, 286, 22):
        c.rect(132, y, 226, y + 2, (178, 198, 220))
        c.rect(256, y, 348, y + 2, (178, 198, 220))
    # Handwritten-style strokes
    c.rect(136, 118, 205, 124, (58, 76, 102))
    c.rect(136, 140, 188, 146, (58, 76, 102))
    c.rect(260, 118, 330, 124, (58, 76, 102))
    # Coffee mug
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
    # Main card UI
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
    # Warm dining room wall & window
    c.rect(0, 0, c.w, 220, (246, 224, 194))
    c.rect(348, 24, 456, 150, (252, 240, 212))
    # Tablecloth
    c.rect(0, 220, c.w, c.h, (228, 186, 142))
    c.rect(0, 220, c.w, 234, (214, 164, 118))
    if wide:
        # Balloons
        c.circle(78, 72, 28, (232, 94, 98))
        c.circle(122, 90, 24, (86, 168, 226))
        _draw_person(c, 164, 152, 0.72, shirt=(218, 98, 92), eyes='open', smile=smile)
        _draw_person(c, 336, 154, 0.72, shirt=(62, 138, 108), eyes='open', smile=smile)
        cake_cx, cake_y, scale = 250, 248, 0.75
    else:
        cake_cx, cake_y, scale = 240, 226, 1.15
    # Cake plate + frosting layers
    s = scale
    c.rect(cake_cx - 76 * s, cake_y + 42 * s, cake_cx + 76 * s, cake_y + 54 * s, (244, 244, 248))
    c.rect(cake_cx - 60 * s, cake_y - 12 * s, cake_cx + 60 * s, cake_y + 42 * s, (252, 244, 234))
    c.rect(cake_cx - 60 * s, cake_y - 12 * s, cake_cx + 60 * s, cake_y + 4 * s, (238, 124, 142))
    # Three candles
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

    # Build IFD0 + ExifIFD + optional GPSIFD offsets cleanly in two passes.
    ifd0_count = 3 if gps else 2
    exif_count = 2 if asset_id else 1
    gps_count = 4 if gps else 0

    # Layout after 8-byte TIFF header:
    # IFD0: 2 + ifd0_count*12 + 4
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
    # IFD0 (ascending tags: 0x0132, 0x8769, [0x8825])
    tiff.extend(struct.pack('>H', ifd0_count))
    tiff.extend(entry(0x0132, 2, len(dt_bytes), dt0_off))
    tiff.extend(entry(0x8769, 4, 1, exif_off))
    if gps:
        tiff.extend(entry(0x8825, 4, 1, gps_off))
    tiff.extend(struct.pack('>I', 0))

    # ExifIFD (ascending tags: 0x9003, [0x927C])
    tiff.extend(struct.pack('>H', exif_count))
    tiff.extend(entry(0x9003, 2, len(dt_bytes), dto_off))
    if mn_bytes:
        tiff.extend(entry(0x927C, 7, len(mn_bytes), mn_off))
    tiff.extend(struct.pack('>I', 0))

    # GPSIFD (ascending tags: 0x0001..0x0004)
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
    for i in range(50):  # 10.0s @ 5fps (fast & clean)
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
    for i in range(20):  # 4.0s @ 5fps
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


def main():
    parser = argparse.ArgumentParser(description='Generate the Photo Curator v2.1 Hero Fixture.')
    parser.add_argument('--out', required=True, help='Output directory for the synthetic Hero Fixture')
    args = parser.parse_args()
    summary = build_hero_fixture(args.out)
    print(f"Generated {len(summary['files'])} Hero Fixture files in {summary['out_dir']}")


if __name__ == '__main__':
    main()
