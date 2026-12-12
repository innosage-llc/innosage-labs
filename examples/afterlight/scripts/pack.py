"""Build a local player from two camera solves. Keep sensitive input and output outside the repository."""
import argparse
import base64
import filecmp
import json
import os
from pathlib import Path
import shutil

import numpy as np


def normalized(v):
    length = np.linalg.norm(v)
    if length < 1e-8 or not np.isfinite(length):
        raise ValueError("Degenerate camera axis or quaternion")
    return v / length


def rotation(q):
    w, x, y, z = normalized(q)
    return [
        [1-2*y*y-2*z*z, 2*x*y-2*z*w, 2*x*z+2*y*w],
        [2*x*y+2*z*w, 1-2*x*x-2*z*z, 2*y*z-2*x*w],
        [2*x*z-2*y*w, 2*y*z+2*x*w, 1-2*x*x-2*y*y],
    ]


def load_rows(path, columns):
    rows = np.loadtxt(path, delimiter=",", skiprows=1, usecols=range(columns), ndmin=2)
    if not len(rows) or not np.isfinite(rows).all():
        raise ValueError(f"Expected nonempty, finite rows in {path.name}")
    return rows


def view(spec, root, trace):
    lens = [float(value) for value in spec["lens"]]
    if len(lens) != 3 or not np.isfinite(lens).all() or lens[0] <= 0:
        raise ValueError("Expected a positive focal length and two radial coefficients")
    cameras = load_rows(root / spec["poses"], 8)
    if len(cameras) < 3 or np.any(np.diff(cameras[:, 0]) <= 0):
        raise ValueError("Expected at least three poses in increasing time order")

    # Recover an approximate metric scale, then rotate each solve into its own
    # frame with Z up. The camera basis conversion is COLMAP to Three.js.
    rotations = np.array([rotation(p[4:8]) for p in cameras])
    centers = cameras[:, 1:4]
    meters = np.interp(cameras[[0, -1], 0], trace[:, 0], trace[:, 2])
    forward = normalized(centers[-1] - centers[0])
    if meters[1] <= meters[0]:
        raise ValueError("Distance must increase across each solve")
    scale = (meters[1] - meters[0]) / np.linalg.norm(np.diff(centers, axis=0), axis=1).sum()
    default_up = np.cross(-rotations[:, :, 0].mean(0), forward)
    up = normalized(np.array(spec.get("up", default_up), dtype=float))
    right = normalized(np.cross(forward, up))
    basis = np.stack([right, np.cross(up, right), up])

    def local(v):
        return (v - centers[0]) @ basis.T * scale

    axes = np.array([(basis @ r @ np.diag([1, -1, -1])).T.ravel() for r in rotations])
    poses = np.c_[cameras[:, 0], local(centers), axes]
    samples = np.vstack([load_rows(root / p, 6) for p in spec["layers"]])
    if np.any((samples[:, 3:] < 0) | (samples[:, 3:] > 255)):
        raise ValueError("Expected RGB channels in the range 0 to 255")
    # A stable shuffle makes a truncated mobile draw representative of all layers.
    np.random.default_rng(82).shuffle(samples)
    xyz = local(samples[:, :3])
    inside = np.max(np.abs(xyz), axis=1) < 320
    if not inside.any():
        raise ValueError("No samples near the camera path")
    packed = np.zeros(inside.sum(), dtype=[("xyz", "<i2", (3,)), ("rgb", "u1", (3,))])
    packed["xyz"] = np.rint(100 * xyz[inside])
    packed["rgb"] = samples[inside, 3:6]
    print(f"{len(poses)} views, {len(packed)} samples, scale {scale:.4f}")
    return dict(lens=lens, poses=poses.round(6).tolist(),
                points=base64.b64encode(packed.tobytes()).decode("ascii"))


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("manifest", type=Path)
    cli.add_argument("output", type=Path)
    args = cli.parse_args()
    here = Path(__file__).resolve().parents[1]
    out = args.output.resolve()
    if out.is_relative_to(here.parents[1]):
        raise ValueError("Choose a private folder outside this repository")
    root = args.manifest.resolve().parent
    conf = json.loads(args.manifest.read_text())
    duration = float(conf["duration"])
    trace = load_rows(root / conf["trace"], 5)
    if (len(trace) < 3 or np.any(np.diff(trace[:, 0]) <= 0)
            or np.any(np.diff(trace[:, 2]) < 0) or (trace[:, 1:3] < 0).any()):
        raise ValueError("Expected an increasing timeline with nonnegative speed and cumulative distance")
    views = [view(v, root, trace) for v in conf["views"]]
    stamps = [p["poses"][i][0] for p in views for i in (0, -1)]
    if (not np.isfinite(duration) or len(views) != 2 or min(np.diff([0, *stamps])) <= 0
            or stamps[-1] > duration):
        raise ValueError("Supply two disjoint, ordered passages within the drive")
    payload = dict(duration=duration, trace=trace.round(4).tolist(), views=views)
    template = (here / "dist/index.html").read_text()
    marker = "__AFTERLIGHT_PACKAGE__"
    if template.count(marker) != 1:
        raise ValueError("Expected one package slot. Rebuild the player with npm run build.")
    out.mkdir(parents=True, exist_ok=True)
    source = root / conf["atlas"]
    video, page = out / "views.mp4", out / "Afterlight.html"
    if page.is_symlink() or video.is_symlink():
        raise ValueError("Remove output symlinks or choose a fresh directory")
    if not video.exists():
        # The atlas is a disposable proxy. Avoid duplicating a large video on the same volume.
        try:
            os.link(source, video)
        except OSError:
            shutil.copyfile(source, video)
    elif not source.samefile(video) and not filecmp.cmp(source, video, shallow=False):
        raise FileExistsError("A different views.mp4 already exists. Choose a fresh directory.")
    page.write_text(template.replace(marker, json.dumps(payload, allow_nan=False, separators=(",", ":"))))


if __name__ == "__main__":
    main()
