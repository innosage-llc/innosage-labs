"""Check observable coverage without equating prose, file names or model taste."""
import contextlib
import json
import os
from pathlib import Path
import sys
import tempfile
import time

from .weekend import SOURCE, manifest

BASELINE = json.loads(Path(__file__).with_name("baseline.json").read_text())
QUALITY = {"blur", "exposure", "composition", "expression", "occlusion", "framing"}


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def validate_completion(job, receipts=None):
    """Independent client check. 'complete' alone earns no credit."""
    assets = {a["id"]: a for a in job["assets"]}
    decisions = job["decisions"]
    require(job["status"] == "complete" and not job["requests"], "pending work")
    require(0 < len(assets) == len(job["assets"]) == job["reviewed"] == len(decisions),
            "coverage mismatch")
    require({d["asset"] for d in decisions} == set(assets), "wrong asset set")
    require(job["originals"] == 0 and (job["audio"] or job["audioBytes"] == 0),
            "unapproved transfer")
    picks = 0
    for d in decisions:
        asset = assets[d["asset"]]
        require(asset["available"] and d["reason"].strip() and d["scene"].strip()
                and d["event"].strip() and set(d["quality"]) <= QUALITY, "missing judgment")
        require(d["evidence"] and len(set(d["evidence"])) == len(d["evidence"]), "no unique evidence")
        start, end = d["startMs"], d["endMs"]
        require(start == end == 0 or (asset["kind"] == "video" and d["pick"]
                                     and 0 <= start < end <= asset["durationMs"]), "invalid range")
        if asset["kind"] != "video":
            picks += int(d["pick"])
        if receipts is not None:
            sources = [receipts.get(key, {}) for key in d["evidence"]]
            require(all(s.get("asset") == d["asset"] for s in sources), "misattribution")
            require(set(d["evidence"]) == {key for key, entry in receipts.items()
                                            if entry["asset"] == d["asset"]}, "omitted evidence")
            if asset["kind"] != "video":
                require(any(s["kind"] == "preview" for s in sources), "missing still")
            if asset["kind"] != "photo":
                require(any(s["kind"] == "frames" and len(set(s["timesMs"])) >= 3 for s in sources),
                        "missing motion")
                if end:
                    require(any(len({t for t in s["timesMs"] if start <= t < end}) >= 3
                                for s in sources if s["kind"] in ("frames", "clip")),
                            "unobserved range")
    require(picks <= 9, "too many photo picks")


def compare(decisions):
    """Return structured differences for matched replay or live data."""
    rows = {d["asset"]: d for d in decisions}
    matches = set(BASELINE["matched"]) & set(rows)
    photos = matches - set(BASELINE["videos"])
    proposed = {a for a in photos if rows[a]["pick"]}
    burst = [c for c in BASELINE["comparisons"]
             if {c["peer"], c["winner"]} <= matches]
    events = {rows[a]["event"] for a in matches}
    groups = sorted(sorted(a for a in matches if rows[a]["event"] == event) for event in events)
    return {
        "matched": len(matches),
        "photoPicks": sorted(proposed),
        "differentPhotos": sorted(proposed ^ (set(BASELINE["photoPicks"]) & photos)),
        "eventCount": len(events),
        "eventMembers": groups,
        "videoPicks": sorted(a for a in matches & set(BASELINE["videos"]) if rows[a]["pick"]),
        "burstComparisons": sum(c["winner"] in proposed and c["peer"] not in proposed
                                and c["tag"] in rows[c["peer"]]["quality"] for c in burst),
        "videoCoverage": sorted(matches & set(BASELINE["videos"])),
        "timedPicks": {a: [rows[a]["startMs"], rows[a]["endMs"]]
                       for a in sorted(matches) if rows[a]["pick"] and rows[a]["endMs"]},
    }


def desktop():
    """Exercise the v2.1 CLI's actual 0-token preview builder without a listener."""
    sys.path.insert(0, str(SOURCE / "scripts"))
    import hero_sample
    import workspace

    started = time.monotonic()
    with tempfile.TemporaryDirectory() as temp, contextlib.redirect_stdout(sys.stderr):
        preview = hero_sample.build_preview_workspace(Path(temp) / "weekend", workspace)
        root = Path(preview["runtime"])
        progress = json.loads((root / "curation-progress.json").read_text())
        scan = json.loads((root / "scan-v5.json").read_text())
        events = json.loads((root / "event-map.json").read_text())["events"]
        ids = {a["file"]: a["id"] for a in manifest()}
        by_id = {a["id"]: ids.get(Path(a["path"]).name) for a in scan["items"]}
        members = [sorted(by_id[i] for scene in event["scenes"] for i in scene["ids"])
                   for event in events]
        picked = sorted(by_id[a["id"]] for a in scan["items"]
                        if a["kind"] == "photo" and a["recommendation"])
        reviewed = scan["visually_reviewed"] + progress["reviewed_videos"]
        require(preview["originals_untouched"] and preview["originals_total"] == 14,
                "desktop source mismatch")
        require(preview["verification"]["result"] == "passed"
                and preview["verification"]["pending_count"] == 0, "desktop pending")
        require(sorted(by_id[i] for i in reviewed) == BASELINE["matched"], "review missing")
        require(picked == BASELINE["photoPicks"] and members == BASELINE["events"], "selection drift")
        videos = {ids[a["name"]]: a for a in scan["video_review"]["items"]}
        require(all(v["visual_review"]["recommendation"] == "keep" for v in videos.values()),
                "quiet or brief take lost")
        clip = videos["a010"]["segments"]["highlight"]
        require(len(clip["phases"]) >= 3 and clip["at"] <= 4.2 and clip["end"] >= 6.2,
                "unverified or clipped greeting")
        return dict(mode="desktop replay", reviewed=len(reviewed), originals=14,
                    events=len(members), photoPicks=picked, videoCoverage=sorted(videos),
                    visualHighlightMs=[round(clip["at"] * 1000), round(clip["end"] * 1000)],
                    pending=0, transferBytes=0, tokens=0, usd=0,
                    elapsedMs=round(1000 * (time.monotonic() - started)))


if __name__ == "__main__":
    # Native media helpers can write directly to fd 1. Reserve it for JSON.
    with os.fdopen(os.dup(1), "w") as report:
        with open(os.devnull, "w") as sink:
            os.dup2(sink.fileno(), 1)
            os.dup2(sink.fileno(), 2)
            try:
                result = desktop()
            except Exception as exc:
                print(json.dumps({"failure": type(exc).__name__}), file=report)
                sys.exit(1)
            print(json.dumps(result, indent=2), file=report)
