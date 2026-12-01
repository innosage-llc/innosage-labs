"""Inspect the actual editorial files; requires only Python, ffprobe and ffmpeg."""

import argparse
import json
import subprocess
from pathlib import Path


def streams(path):
    args = [
        "ffprobe",
        "-v",
        "error",
        "-show_entries",
        "stream=codec_name,codec_type,width,height,r_frame_rate,nb_frames,sample_rate:format=duration",
        "-of",
        "json",
        str(path),
    ]
    return json.loads(subprocess.check_output(args))


def check(media):
    for name, frames in [("paper-street", 401), ("mountain-cat", 359)]:
        movie = media / (name + ".mp4")
        facts = streams(movie)
        (video,) = [s for s in facts["streams"] if s["codec_type"] == "video"]
        (audio,) = [s for s in facts["streams"] if s["codec_type"] == "audio"]
        expected = ("h264", 1080, 1920, "30/1", frames, "aac", "48000")
        observed = (
            video["codec_name"],
            video["width"],
            video["height"],
            video["r_frame_rate"],
            int(video["nb_frames"]),
            audio["codec_name"],
            audio["sample_rate"],
        )
        if (
            observed != expected
            or abs(float(facts["format"]["duration"]) - frames / 30) > 0.04
        ):
            raise ValueError(f"{movie.name} does not match the expected edit: {facts}")
        subprocess.run(
            ["ffmpeg", "-v", "error", "-xerror", "-i", str(movie), "-f", "null", "-"],
            check=True,
        )
        (cover,) = streams(media / (name + "-cover.jpg"))["streams"]
        if (cover["codec_name"], cover["width"], cover["height"]) != (
            "mjpeg",
            1080,
            1440,
        ):
            raise ValueError(f"Invalid cover for {name}")
        print(f"{name}: {frames} decoded frames, 1080 × 1920, AAC, 3:4 cover")


if __name__ == "__main__":
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument(
        "--media", type=Path, default=Path(__file__).resolve().parent / "media"
    )
    check(args.parse_args().media)
