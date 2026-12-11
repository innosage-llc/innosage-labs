#!/usr/bin/env python3
"""Check a synthetic interview export on an independent decoder.
Usage: python3 verify_export.py movie.mp4 10.174 0:0.005 4:4.7 10.021:10.174
Requires only ffmpeg / ffprobe. Never run this CLI on customer media for diagnostics.
"""
import argparse
import json
import subprocess
from decimal import Decimal

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("movie")
parser.add_argument("duration", type=Decimal, help="original elapsed seconds")
parser.add_argument("pause", nargs="*", help="start:end in elapsed seconds")
args = parser.parse_args()
windows = [tuple(map(Decimal, s.split(":"))) for s in args.pause]

def probe(*options):
    cmd = ["ffprobe", "-v", "error", *options, "-of", "json", args.movie]
    return json.loads(subprocess.check_output(cmd))

streams = probe("-show_streams")["streams"]
assert len(streams) == 2
v = next(s for s in streams if s["codec_type"] == "video")
a = next(s for s in streams if s["codec_type"] == "audio")
assert (v["codec_tag_string"], v["profile"], v["pix_fmt"]) == ("avc1", "Constrained Baseline", "yuv420p")
assert 0 < v["level"] <= 31 and v["has_b_frames"] == 0
assert (a["codec_tag_string"], a["profile"], a["sample_rate"], a["channels"]) == ("mp4a", "LC", "48000", 1)
assert abs(Decimal(v["duration"]) - args.duration) <= Decimal("0.002")
assert abs(Decimal(a["duration"]) - args.duration) <= Decimal("0.075")

frames = probe("-select_streams", "v:0", "-show_frames", "-show_entries", "frame=best_effort_timestamp_time")["frames"]
pts = [Decimal(f["best_effort_timestamp_time"]) for f in frames]
assert pts == sorted(set(pts))
for start, end in windows:
    assert 0 <= start < end <= args.duration
    assert any(abs(t - start) <= Decimal("0.000012") for t in pts), f"no frame at {start}"

command = ["ffmpeg", "-nostdin", "-v", "error", "-i", args.movie, "-map", "0:v:0",
           "-an", "-pix_fmt", "rgb24", "-fps_mode", "passthrough", "-f", "rawvideo", "pipe:1"]
n = v["width"] * v["height"] * 3
checked = 0
proc = subprocess.Popen(command, stdout=subprocess.PIPE)
try:
    for t in pts:
        rgb = proc.stdout.read(n)
        assert len(rgb) == n
        if any(start <= t < end for start, end in windows):
            assert rgb.count(0) == n, f"nonblack decoded pixels at {t}s"
            checked += 1
    assert not proc.stdout.read(1) and proc.wait() == 0
finally:
    proc.stdout.close()
    if proc.poll() is None:
        proc.kill()
        proc.wait()
assert checked > 0 or not windows
print(f"PASS: AVC/AAC contract, duration, {len(pts)} frames, {checked} all-zero blackout frames")
