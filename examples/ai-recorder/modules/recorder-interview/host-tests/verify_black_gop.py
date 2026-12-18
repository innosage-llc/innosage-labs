#!/usr/bin/env python3
"""Validate the generated (never sensor-derived) Android black template with FFmpeg.

Regenerate in the module directory if geometry or profile changes (do not replace with other media):
ffmpeg -v error -f lavfi -i color=black:s=1280x720:r=30 -t 1 -vf lutyuv=y=0:u=128:v=128 \
  -c:v libx264 -threads 1 -preset medium -profile:v baseline -level:v 3.1 -bf 0 -refs 1 \
  -pix_fmt yuv420p -g 30 -keyint_min 30 -sc_threshold 0 -colorspace bt709 -color_trc bt709 \
  -color_primaries bt709 -color_range tv -bsf:v filter_units=remove_types=6 \
  -y android/src/enabled/res/raw/interview_generated_black.mp4
"""
import argparse
import json
from decimal import Decimal
from pathlib import Path
import subprocess

args = argparse.ArgumentParser(description="Verify the shipped synthetic GOP and optionally an exported test take.")
args.add_argument("--movie", type=Path, help="local synthetic no-camera export from the Android fast path")
args.add_argument("--duration-ms", type=int, help="known Stop time for this synthetic take")
args = args.parse_args()
if bool(args.movie) != bool(args.duration_ms) or (args.duration_ms is not None and args.duration_ms <= 0):
    raise SystemExit("--movie requires a positive --duration-ms")

file = Path(__file__).resolve().parents[1] / "android/src/enabled/res/raw/interview_generated_black.mp4"
probe = subprocess.check_output(["ffprobe", "-v", "error", "-show_streams", "-show_packets",
                                 "-show_data", "-of", "json", str(file)])
media = json.loads(probe)
assert len(media["streams"]) == 1
v, = media["streams"]
assert (v["profile"], v["codec_name"], v["level"], v["has_b_frames"], v["pix_fmt"], v["width"], v["height"]) == (
    "Constrained Baseline", "h264", 31, 0, "yuv420p", 1280, 720)
packets = media["packets"]
assert len(packets) == 30 and v["r_frame_rate"] == "30/1"
assert [i for i, p in enumerate(packets) if "K" in p["flags"]] == [0]
assert all(abs(float(p["pts_time"]) - i / 30) < .000002 for i, p in enumerate(packets))
assert sum(int(p["size"]) for p in packets) < 4096

# Parse AVCC packets: only one IDR slice at group start; all other packets are
# non-IDR VCL pictures. No in-band config, reference-changing SEI or extra AUs.
for i, p in enumerate(packets):
    raw = b"".join(bytes.fromhex(line.split(":", 1)[1].split("  ", 1)[0].strip())
                   for line in p["data"].splitlines() if line)
    length = int.from_bytes(raw[:4], "big")
    assert len(raw) == 4 + length and raw[4] & 31 == (5 if i == 0 else 1)

# Decode three complete GOPs across two joins, check every sample in all planes.
cmd = ["ffmpeg","-nostdin","-v","error","-stream_loop","2","-i",str(file),"-map","0:v:0",
       "-pix_fmt","yuv420p","-fps_mode","passthrough","-f","rawvideo","-"]
proc = subprocess.Popen(cmd,stdout=subprocess.PIPE)
y = 1280*720
try:
    for _ in range(90):
        frame = proc.stdout.read(y*3//2)
        assert len(frame)==y*3//2
        assert frame[:y].count(frame[0])==y and frame[0]<=16
        assert frame[y:].count(128)==y//2
    assert proc.stdout.read(1)==b'' and proc.wait()==0
finally:
    if proc.poll() is None: proc.kill(); proc.wait()
print("PASS: 3 closed 30-frame GOPs, 90 decoded black pictures and all 3 planes; single independent IDR per GOP.")

if args.movie:
    # Compare on-disk AVC packet hashes (including sync flags) to the generated
    # source independently of Android MediaExtractor. Stream: no movie-size RAM.
    def packets(path):
        return subprocess.Popen(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_packets",
            "-show_data_hash", "sha256", "-show_entries", "packet=pts_time,flags,data_hash",
            "-of", "csv=p=0", str(path)], stdout=subprocess.PIPE, text=True)
    with packets(file) as ref:
        expected = [row.strip().split(",")[1:] for row in ref.stdout]
        assert len(expected) == 30 and ref.wait() == 0
    count = 0
    with packets(args.movie) as actual:
        for row in actual.stdout:
            pts, *unit = row.strip().split(",")
            assert unit == expected[count % 30], f"changed or missing video packet at {count}"
            expected_us = (count * 1000 // 30)*1000
            assert abs(Decimal(pts)*1_000_000 - expected_us) <= 12, f"bad timestamp at {count}"
            count += 1
        assert actual.wait() == 0
    assert count == (args.duration_ms * 30 + 999) // 1000
    streams = json.loads(subprocess.check_output(["ffprobe","-v","error","-show_streams","-of","json",
        str(args.movie)]))["streams"]
    assert len(streams)==2
    vt=next(s for s in streams if s["codec_type"]=="video")
    at=next(s for s in streams if s["codec_type"]=="audio")
    assert (vt["codec_tag_string"],vt["width"],vt["height"],vt["level"],vt["profile"],vt["has_b_frames"]) == (
        "avc1",1280,720,31,"Constrained Baseline",0)
    assert (at["codec_tag_string"],at["sample_rate"],at["channels"],at["profile"]) == ("mp4a","48000",1,"LC")
    assert abs(Decimal(vt["duration"])*1000-args.duration_ms)<=2
    assert abs(Decimal(at["duration"])*1000-args.duration_ms)<=75
    print(f"PASS: {count} identical video packets incl. all key flags and presentation timestamps; AVC/AAC timings.")
