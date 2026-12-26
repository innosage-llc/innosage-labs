"""Prepare the inspectable, authorized evidence sent to a single turn."""

import base64
import json
import math
import struct

from .. import protocol as v1

MAX_BYTES = 28 * 1024 * 1024
MAX_IMAGES = 160
BASE = {"photo": {"preview"}, "video": {"frames"}, "live": {"preview", "frames"}}


def _levels(pcm, start):
    """Half-second windows of mono PCM16. No recording, transcript or classification."""
    windows = []
    for offset in range(0, len(pcm), 16000):
        samples = [s for s, in struct.iter_unpack("<h", pcm[offset:offset + 16000])]
        windows.append({
            "atMs": start + offset // 32,
            "peak": max(map(abs, samples)),
            "rms": math.isqrt(sum(s * s for s in samples) // len(samples)),
        })
    return windows


def _index(assets):
    v1.require(type(assets) is list and 1 <= len(assets) <= 8)
    by_id = {}
    for asset in assets:
        v1.fields(asset, "id", "kind", "day", "minute", "available", "durationMs", "audioEnabled")
        v1.alias(asset["id"])
        v1.require(asset["id"] not in by_id and asset["kind"] in BASE)
        v1.require(asset["available"] is True and type(asset["audioEnabled"]) is bool)
        v1.integer(asset["day"], 0, 30)
        v1.integer(asset["minute"], 0, 1439)
        v1.integer(asset["durationMs"])
        v1.require((asset["kind"] == "photo") == (asset["durationMs"] == 0))
        by_id[asset["id"]] = asset
    return by_id


def _prior(previous, assets):
    v1.require(type(previous) is list and len(previous) <= 128)
    context = []
    for choice in previous:
        v1.alias(choice["asset"])
        v1.text(choice["event"], 150)
        v1.text(choice["scene"], 150)
        v1.require(type(choice["locked"]) is bool and type(choice["pick"]) is bool)
        v1.require(not choice["locked"] or choice["asset"] not in assets)
        context.append({key: choice[key] for key in ("asset", "event", "scene", "locked", "pick")})
    return context


def _check_base(request, asset):
    v1.fields(request, "asset", "kind", "startMs", "endMs", "timesMs")
    v1.require(request["kind"] in BASE[asset["kind"]])
    v1.integer(request["startMs"], 0, 0)
    v1.integer(request["endMs"], 0, 0)
    times = request["timesMs"]
    if request["kind"] == "preview":
        v1.require(times == [])
    else:
        v1.require(type(times) is list and 3 <= len(times) <= 9 and times == sorted(set(times)))
        for at in times:
            v1.integer(at, 0, asset["durationMs"] - 1)


def prepare(assets, evidence, instruction, previous, remaining, targets=None):
    by_id = _index(assets)
    v1.integer(remaining, 0, 9)
    if instruction != "":
        v1.text(instruction, 500)
    context = _prior(previous, by_id)
    v1.require(type(evidence) is list and 1 <= len(evidence) <= 5 * len(by_id))
    seen = {name: set() for name in by_id}
    manifest, images, ids = [], [], set()
    size = 0
    for row in evidence:
        item = row.copy()
        data, ref = item.pop("data"), item.pop("id")
        name, kind = item["asset"], item["kind"]
        v1.alias(ref)
        v1.require(ref not in ids and name in by_id and kind not in seen[name])
        ids.add(ref)
        seen[name].add(kind)
        if kind in ("frames", "preview"):
            _check_base(item, by_id[name])
        else:
            v1.check_request(item, by_id[name])
        v1.require(type(data) is list and len(data) == (len(item["timesMs"]) or 1))
        v1.require(all(type(blob) is bytes and 0 < len(blob) <= v1.MAX_IMAGE for blob in data))
        size += sum(map(len, data))
        v1.require(size <= MAX_BYTES)
        item["id"] = ref
        if kind == "audio":
            v1.require(len(data[0]) == 32 * (item["endMs"] - item["startMs"]))
            item["levels"] = _levels(data[0], item["startMs"])
        else:
            v1.require(len(images) + len(data) <= MAX_IMAGES)
            encoded = [base64.b64encode(blob).decode("ascii") for blob in data]
            v1.decode_upload(item, encoded)  # Verify metadata, dimensions and actual JPEGs.
            item["imageNumbers"] = list(range(len(images) + 1, len(images) + len(data) + 1))
            images.extend("data:image/jpeg;base64," + part for part in encoded)
        manifest.append(item)
    for name, asset in by_id.items():
        v1.require(BASE[asset["kind"]] <= seen[name])
    prompt = dict(assets=assets, evidence=manifest, instruction=instruction,
                  previous=context, remaining=remaining)
    if targets:
        prompt["comparisonTargets"] = targets
    return json.dumps(prompt, separators=(",", ":"), ensure_ascii=False), images
