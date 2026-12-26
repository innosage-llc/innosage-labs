"""Materialize only the MIT Sunny Park synthetic assets, never scan a library."""
import argparse
import importlib.util
import json
from pathlib import Path
import shutil

SOURCE = Path(__file__).resolve().parents[2] / "is-photo-curator-v2.1/skill/is-photo-curator"
SAMPLE = [
    ("IMG_0001.jpg", 560, 0), ("IMG_0002.jpg", 560, 0),
    ("IMG_0003.jpg", 560, 0), ("IMG_0004.jpg", 561, 0),
    ("IMG_0005.jpg", 564, 2000), ("CLIP_0006.mp4", 566, 2200),
    ("IMG_0007.jpg", 675, 0), ("IMG_0008.jpg", 900, 0),
    ("IMG_0009.jpg", 901, 0), ("VID_0010.mp4", 903, 10000),
    ("VID_0011.mp4", 905, 4000),
]


def manifest(case="small"):
    rows = SAMPLE.copy()
    if case == "scale":
        photos = [r for r in SAMPLE if r[0].endswith(".jpg") and r[2] == 0]
        videos = [r for r in SAMPLE if r[0].endswith(".mp4")]
        rows += [(name, 910 + index, duration)
                 for index, (name, _, duration) in enumerate(
                     [photos[i % 7] for i in range(92)] + [videos[i % 3] for i in range(7)])]
    if case == "missing":
        rows.append(("missing.jpg", 915, 0))
    result = []
    for index, (name, minute, duration) in enumerate(rows, 1):
        kind = "live" if name == "IMG_0005.jpg" else "video" if duration else "photo"
        result.append(dict(id=f"a{index:03}", day=0, minute=minute, durationMs=duration,
                           kind=kind, available=name != "missing.jpg", file=name,
                           motion="IMG_0005.mov" if kind == "live" else None))
    return result


def generate(directory, case):
    directory.mkdir(parents=True, exist_ok=False)
    source = SOURCE / "scripts/hero_sample.py"
    spec = importlib.util.spec_from_file_location("hero_sample", source)
    hero = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(hero)
    if not hero.SOUND_EXAMPLE.is_file() or not shutil.which("ffmpeg"):
        raise RuntimeError("Install ffmpeg and check out the adjacent v2.1 example")
    hero.build_hero_fixture(directory)
    rows = manifest(case)
    for row in rows[len(SAMPLE):]:
        if row["available"]:
            target = row["id"] + Path(row["file"]).suffix
            shutil.copyfile(directory / row["file"], directory / target)
            row["file"] = target
    (directory / "manifest.json").write_text(json.dumps(rows, indent=2) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("directory", type=Path, help="fresh synthetic directory")
    parser.add_argument("--case", default="small", choices=["small", "scale", "missing"])
    args = parser.parse_args()
    generate(args.directory, args.case)
