"""Make a private relative model from ten seconds of one exported camera."""

import argparse
import base64
import hashlib
import json
import math
import os
import re
from pathlib import Path
import struct
import subprocess
import tempfile

import cv2 as cv
import numpy as np
import pycolmap as col


def require(ok, message):
    if not ok:
        raise ValueError(message)


def fingerprint(paths):
    ids = []
    for path in paths:
        require(
            path.is_file() and path.suffix.lower() in (".mp4", ".mov", ".m4v", ".webm"),
            "Choose original video files for drive matching.",
        )
        size = path.stat().st_size
        require(size > 0, "A selected clip is empty.")
        value = hashlib.sha256(f"road-atlas/clip/v1/{size}/".encode())
        chunk = 65536
        with path.open("rb") as file:
            if size <= 5 * chunk:
                value.update(file.read())
            else:
                for i in range(5):
                    file.seek((size - chunk) * i // 4)
                    value.update(file.read(chunk))
        ids.append(value.hexdigest())
    require(len(set(ids)) == len(ids) <= 4, "Choose at most four different files.")
    return hashlib.sha256(("road-atlas/drive/v1/" + "/".join(sorted(ids))).encode()).hexdigest()


def extract(args, folder, frames):
    path = args.input.resolve(strict=True)
    require(
        path.is_file() and path.suffix.lower() in (".mp4", ".mov", ".m4v", ".webm"),
        "Use an exported MP4, MOV, M4V or WebM file.",
    )
    inputs = ["-v", "error", "-protocol_whitelist", "file", "-format_whitelist", "mov,matroska,webm"]
    probe = subprocess.check_output(
        [
            "ffprobe",
            *inputs,
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=width,height",
            "-of",
            "json",
            str(path),
        ]
    )
    streams = json.loads(probe)["streams"]
    require(streams, "Export a video track first.")
    width, height = (streams[0][k] for k in ["width", "height"])
    require(
        min(width, height) >= 360 and width * height <= 50_000_000, "Use a clear landscape export up to 8K."
    )
    if args.panorama:
        require(
            abs(width / height - 2) < 0.02 and width >= 1920,
            "Stitch both lenses into a level 2:1 panorama at least 1920 pixels wide first.",
        )
        require(args.fov is None and -180 <= args.yaw <= 180, "Use --yaw from -180 to 180 for panoramas.")
        vf = f"v360=equirect:flat:yaw={args.yaw}:h_fov=90:v_fov=64.01077:w=960:h=600"
    else:
        require(
            1 <= width / height < 1.98 and args.yaw == 0,
            "Use one landscape camera or add --panorama for a stitched 2:1 export.",
        )
        require(args.fov is None or 55 <= args.fov <= 125, "Check horizontal --fov in degrees (55 to 125).")
        vf = f"scale={min(width, 1280) // 2 * 2}:-2"
    start = max(args.at - 5, 0)
    clip = folder / "Scene.mp4"
    subprocess.run(
        [
            "ffmpeg",
            "-nostdin",
            *inputs,
            "-ss",
            str(start),
            "-i",
            str(path),
            "-t",
            "10",
            "-map",
            "0:v:0",
            "-map_metadata",
            "-1",
            "-map_chapters",
            "-1",
            "-sn",
            "-an",
            "-dn",
            "-vf",
            "fps=24," + vf + ",setsar=1,format=yuv420p",
            "-c:v",
            "libx264",
            "-crf",
            "15",
            "-threads",
            "5",
            "-movflags",
            "+faststart",
            str(clip),
        ],
        check=True,
    )
    video = cv.VideoCapture(str(clip))
    images = {}
    for i in range(240):
        if not video.grab():
            break
        if i % 2:
            continue
        ok, frame = video.retrieve()
        require(ok, "Frame decoding failed. Try an H.264 export.")
        images[i] = cv.cvtColor(frame, cv.COLOR_BGR2GRAY)
        if i % 4 == 0:
            require(
                cv.imwrite(str(frames / f"{i:03d}.jpg"), frame, [cv.IMWRITE_JPEG_QUALITY, 96]),
                "Check space for temporary frames.",
            )
    video.release()
    require(len(images) == 120, "Choose a moment with ten seconds available around it.")
    h, w = images[0].shape
    mask = np.zeros((h, w), np.uint8)
    mask[int(0.09 * h) : int(0.8 * h), int(0.04 * w) : int(0.96 * w)] = 255
    cv.imwrite(str(frames.parent / "mask.png"), mask)
    motion = []
    for i in range(0, 228, 12):
        gray = images[i]
        pts = cv.goodFeaturesToTrack(gray, 500, 0.01, 8, mask=mask)
        if pts is not None and len(pts) > 60:
            tracked, valid, _ = cv.calcOpticalFlowPyrLK(gray, images[i + 12], pts, None)
            if valid.sum() > 50:
                motion.append(np.median(np.linalg.norm((tracked - pts)[valid > 0], axis=1)))
    require(
        len(motion) >= 10 and np.median(motion) >= 2,
        "Too little motion or texture. Try a moving daylight stretch with buildings or signs.",
    )
    return images, mask, start


def solve(args, frames, mask):
    h, w = mask.shape
    f = w / 2 if args.panorama else w / (2 * math.tan(math.radians(args.fov or 98) / 2))
    reader = col.ImageReaderOptions()
    reader.camera_model = "SIMPLE_PINHOLE" if args.panorama else "SIMPLE_RADIAL"
    reader.camera_params = f"{f},{w / 2},{h / 2}" + ("" if args.panorama else ",-0.05")
    reader.camera_mask_path = str(frames.parent / "mask.png")
    db = frames.parent / "features.db"
    features = col.FeatureExtractionOptions()
    features.num_threads = 5
    features.sift.peak_threshold = 0.003
    features.sift.max_num_features = 3000
    col.extract_features(
        db,
        frames,
        camera_mode=col.CameraMode.SINGLE,
        reader_options=reader,
        extraction_options=features,
        device=col.Device.cpu,
    )
    pairs = col.SequentialPairingOptions()
    pairs.overlap = 8
    pairs.quadratic_overlap = False
    matcher = col.FeatureMatchingOptions()
    matcher.num_threads = 5
    col.match_sequential(db, matching_options=matcher, pairing_options=pairs, device=col.Device.cpu)
    options = col.IncrementalPipelineOptions()
    options.num_threads = 5
    options.min_model_size = 10
    options.mapper.init_min_num_inliers = 40
    options.mapper.init_min_tri_angle = 4
    options.mapper.init_max_forward_motion = 1
    options.mapper.abs_pose_min_num_inliers = 15
    options.mapper.abs_pose_min_inlier_ratio = 0.1
    options.ba_refine_focal_length = not (args.panorama or args.fov)
    options.ba_refine_extra_params = not args.panorama
    output = frames.parent / "maps"
    output.mkdir()
    models = col.incremental_mapping(db, frames, output, options=options)
    require(models, "No consistent camera solution. Choose a different moving section or check --fov.")
    model = max(models.values(), key=lambda m: m.num_reg_images())
    views = sorted(model.images.values(), key=lambda im: im.name)
    ids = np.array([int(Path(im.name).stem) for im in views])
    print(f"Registered {len(views)}/60 views, {model.num_points3D()} landmarks.", flush=True)
    require(
        len(views) >= 48 and ids[0] <= 12 and ids[-1] >= 224 and np.diff(ids).max() <= 12,
        "Too many lost views. Try a smoother ten seconds without stops, cuts or heavy occlusion.",
    )
    camera = model.cameras[views[0].camera_id]
    f, cx, cy, *extra = camera.params
    k = extra[0] if extra else 0.0
    require(
        0.19 <= f / w <= 1.25 and -0.4 <= k <= 0.4, "Unstable lens. Check your camera projection and --fov."
    )
    views = [im.cam_from_world().inverse() for im in views]
    centers = np.array([v.translation for v in views])
    rotation = np.array([v.rotation.matrix() for v in views])
    points = np.array(
        [
            [*p.xyz, *p.color, p.error]
            for p in model.points3D.values()
            if p.track.length() >= 3 and p.error < 2.5
        ]
    )
    require(
        len(points) >= 350 and np.median(points[:, 6]) < 1.3,
        "Too few reliable landmarks. Choose a sharper, better lit section.",
    )
    return ids, centers, rotation, points, (float(f), float(cx), float(cy), float(k))


def unit(x):
    return x / np.maximum(1e-12, np.linalg.norm(x, axis=-1, keepdims=True))


def orient(centers, rotation, points):
    steps = np.linalg.norm(np.diff(centers, axis=0), axis=1)
    travel = steps.sum()
    require(travel > 0 and steps.max() < 0.14 * travel, "Camera jumps. Try a different section.")
    up = unit(-rotation[:, :, 1].mean(0))
    right = unit(np.cross(centers[-1] - centers[0], up))
    basis = np.stack([right, np.cross(up, right), up])
    require(
        np.linalg.det(basis) > 0.99 and np.min((rotation[:-1] * rotation[1:]).sum((1, 2))) > 2.75,
        "Camera orientation changed too quickly. Try a steadier view.",
    )
    origin = centers[0]
    points[:, :3] = (points[:, :3] - origin) @ basis.T * (50 / travel)
    return (centers - origin) @ basis.T * (50 / travel), basis @ rotation


def project(xyz, center, rotation, lens):
    f, cx, cy, k = lens
    local = (xyz - center) @ rotation
    xy = local[:, :2] / np.maximum(local[:, 2:], 1e-8)
    return xy * f * (1 + k * (xy * xy).sum(1, keepdims=True)) + [cx - 0.5, cy - 0.5]


def details(images, mask, solution, frames):
    ids, centers, rotation, _, lens = solution
    f, cx, cy, k = lens
    intrinsics = np.array([[f, 0, cx - 0.5], [0, f, cy - 0.5], [0, 0, 1]])
    dist = np.array([k, 0.0, 0.0, 0.0])
    batches, checks = [], []
    for j in range(0, len(ids) - 4):
        view = ids[j : j + 5]
        if view[-1] - view[0] != 16:
            continue
        xy = cv.goodFeaturesToTrack(images[view[0]], 16500, 0.0012, 3, mask=mask)
        if xy is None:
            continue
        uv = [xy.reshape(-1, 2)]
        for a, b in zip(view[:-1], view[1:]):
            end, ok, err = cv.calcOpticalFlowPyrLK(images[a], images[b], uv[-1], None)
            keep = (
                (ok[:, 0] == 1)
                & (err[:, 0] < 18)
                & (end > 1).all(1)
                & (end < np.array(mask.shape[::-1]) - 2).all(1)
            )
            uv = [p[keep] for p in uv] + [end[keep]]
            if keep.sum() < 50:
                break
        if len(uv) < 5 or len(uv[-1]) < 50:
            continue
        rays = np.array(
            [
                unit(
                    np.c_[cv.undistortPoints(p, intrinsics, dist).reshape(-1, 2), np.ones(len(p))]
                    @ rotation[j + n].T
                )
                for n, p in enumerate(uv)
            ]
        )
        mat = np.eye(3) - rays[:, :, :, None] * rays[:, :, None, :]
        rhs = np.einsum("nmij,nj->mi", mat, centers[j : j + 5])
        xyz = np.linalg.solve(mat.sum(0) + np.eye(3) * 1e-10, rhs[:, :, None])[:, :, 0]
        depth = ((xyz[None, :, :] - centers[j : j + 5, None, :]) * rays).sum(2)
        error = np.array(
            [
                np.linalg.norm(project(xyz, centers[j + n], rotation[j + n], lens) - p, axis=1)
                for n, p in enumerate(uv)
            ]
        )
        keep = (
            (depth.min(0) > 1)
            & (depth.max(0) < 115)
            & (np.linalg.norm(rays[0] - rays[-1], axis=1) > 0.04)
            & (error.max(0) < 2.2)
            & (error.mean(0) < 0.95)
        )
        if keep.sum() < 25:
            continue
        xyz = xyz[keep]
        # Pixels from halfway between two registered frames never enter the fit.
        mid = view[2] + 2
        held, ok, err = cv.calcOpticalFlowPyrLK(images[view[2]], images[mid], uv[2][keep], None)
        predicted = project(xyz, centers[j + 2 : j + 4].mean(0), rotation[j + 2 : j + 4].mean(0), lens)
        valid = (ok[:, 0] > 0) & (err[:, 0] < 15)
        if valid.sum() >= 20:
            checks.append(float(np.median(np.linalg.norm(predicted[valid] - held[valid], axis=1))))
        x, y = np.rint(uv[2][keep]).astype(int).T
        batches.append(np.c_[xyz, cv.imread(str(frames / f"{view[2]:03d}.jpg"))[y, x, ::-1]])
    require(
        len(checks) >= 6 and np.median(checks) <= 4 and np.quantile(checks, 0.9) <= 8,
        "Withheld frames disagree with the camera estimate. Try steadier footage or check the lens.",
    )
    return np.vstack(batches), checks


def shape(points):
    # One occupancy bit per cell. No texture, camera poses, tracks or metric scale.
    xyz = points[:, :3]
    middle = np.array([0.0, 25.0, 0.0])
    extent = max(8.0, float(np.percentile(np.abs(xyz - middle).max(1), 89)))
    cells = np.floor((xyz - middle) * (15 / extent) + [16, 16, 6]).astype(int)
    x, y, z = cells[((cells >= 0) & (cells < 32)).all(1)].T
    counts = np.bincount(x + 32 * y + 1024 * z, minlength=32768)
    occupied = counts >= 2
    if not 100 <= occupied.sum() <= 7000:
        return None
    raw = np.packbits(occupied, bitorder="little").tobytes()
    # Match the viewer's conservative plain-text marker rejection.
    return None if re.search(rb"[ -~]{14}", raw) else base64.b64encode(raw).decode()


def export(folder, args, start, solution, mask, checks, points):
    ids, centers, rotation, sparse, lens = solution
    f, cx, cy, k = lens
    h, w = mask.shape
    route = []
    dx, dy, _ = np.gradient(centers, axis=0).T
    heading = np.degrees(np.unwrap(np.arctan2(-dx, dy)))
    distance = np.r_[0.0, np.linalg.norm(np.diff(centers, axis=0), axis=1).cumsum()]
    for i, idx in enumerate(ids):
        x, y, z = centers[i]
        rx, ry, rz = np.clip(rotation[i, :, 0], -1, 1)
        fx, fy, fz = np.clip(rotation[i, :, 2], -1, 1)
        route.append(
            dict(
                t=float(idx) / 24,
                x=x,
                y=y,
                z=z,
                heading=heading[i],
                distance=distance[i],
                speed=0,
                rx=rx,
                ry=ry,
                rz=rz,
                fx=fx,
                fy=fy,
                fz=fz,
            )
        )
    window = dict(
        start=route[0]["t"], end=route[-1]["t"], f=f / w, cx=cx / w, cy=cy / h, k1=k, k2=0, aspect=w / h
    )
    for i, t in [(0, 0), (-1, 10)]:
        if route[i]["t"] != t:
            sample = {key: route[i][key] for key in ["x", "y", "z", "speed", "distance", "heading"]}
            route.insert(0 if i == 0 else len(route), dict(t=t, **sample))
    require(window["start"] <= args.at - start <= window["end"], "Choose a moment inside the solved section.")
    header = json.dumps(dict(route=route, segments=[window]), allow_nan=False, separators=(",", ":")).encode()
    header += b" " * (-len(header) % 4)
    points = np.vstack([sparse[:, :6], points])
    points = points[(np.linalg.norm(points[:, :3] - [0, 25, 0], axis=1) < 125)]
    points = points[np.unique(np.floor(points[:, :3] / 0.045), axis=0, return_index=True)[1]]
    require(len(points) >= 350, "Insufficient local geometry. Try a different camera or moment.")
    np.random.default_rng(34).shuffle(points, axis=0)
    vertices = np.zeros((len(points), 16), np.uint8)
    vertices[:, :12] = np.ascontiguousarray(points[:, :3], dtype="<f4").view(np.uint8)
    vertices[:, 12:15] = points[:, 3:6]
    vertices[:, 15] = 255
    video = folder / "Scene.mp4"
    require(video.stat().st_size <= 64 * 1024**2, "Use a smaller export.")
    with (folder / "Scene.roadatlas").open("wb") as output:
        output.write(b"RAT2" + hashlib.sha256(video.read_bytes()).digest() + b"RAT1")
        output.write(struct.pack("<I", len(header)) + header + vertices.tobytes())
    bits = shape(points)
    if bits:
        binding = fingerprint([args.input, *args.also])
        payload = dict(
            schema="road-atlas/shape/1",
            fingerprint=binding,
            start=start + window["start"],
            end=start + window["end"],
            bits=bits,
        )
        (folder / "Scene.atlas-shape.json").write_text(json.dumps(payload, separators=(",", ":")))
    report = dict(
        units="relative",
        startSeconds=start,
        camera="projected" if args.panorama else "single",
        yaw=args.yaw if args.panorama else None,
        registered=len(ids),
        points=len(points),
        medianLandmarkPx=round(float(np.median(sparse[:, 6])), 2),
        withheldFrames=len(checks),
        medianWithheldPx=round(float(np.median(checks)), 2),
        p90WithheldPx=round(float(np.quantile(checks, 0.9)), 2),
        shapeAvailable=bool(bits),
    )
    (folder / "quality.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report))
    if not bits:
        print("Local model only. Too little usable grid detail for a member preview.")
    print("Open Scene.mp4 and Scene.roadatlas together in Open footage.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path, help="One landscape view or stitched panorama")
    parser.add_argument(
        "--at", type=float, default=5, help="Moment in elapsed seconds, ideally five seconds from either end"
    )
    parser.add_argument(
        "--also",
        type=Path,
        action="append",
        default=[],
        help="Another clip in this registered drive, for matching only",
    )
    parser.add_argument("--panorama", action="store_true", help="Project a level stitched 2:1 panorama")
    parser.add_argument("--yaw", type=float, default=0, help="Viewing direction on the panorama, in degrees")
    parser.add_argument("--fov", type=float, help="Initial horizontal field of view in degrees, if known")
    args = parser.parse_args()
    require(len(args.also) <= 3, "Choose one camera and up to three matching files.")
    require(0 <= args.at <= 86400, "Choose a moment within this recording.")
    os.umask(0o077)
    col.logging.minloglevel = col.logging.ERROR
    cv.setNumThreads(4)
    root = Path(__file__).resolve().parents[1] / ".local"
    root.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=root, prefix="working-") as tmp:
        temp = Path(tmp)
        frames = temp / "frames"
        frames.mkdir()
        images, mask, start = extract(args, temp, frames)
        print("Estimating camera poses on this computer…", flush=True)
        solution = solve(args, frames, mask)
        ids, centers, rotation, sparse, lens = solution
        centers, rotation = orient(centers, rotation, sparse)
        solution = ids, centers, rotation, sparse, lens
        dense, checks = details(images, mask, solution, frames)
        export(temp, args, start, solution, mask, checks, dense)
        destination = Path(tempfile.mkdtemp(dir=root, prefix="model-"))
        for item in temp.iterdir():
            if item.suffix in [".mp4", ".roadatlas", ".json"]:
                item.rename(destination / item.name)
        print(f"Saved privately at .local/{destination.name}/")


if __name__ == "__main__":
    try:
        main()
    except (OSError, subprocess.CalledProcessError, ValueError, RuntimeError, cv.error) as error:
        raise SystemExit(f"No model exported. {error}\nYou can still replay the original video locally.")
