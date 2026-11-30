#!/usr/bin/env python3
"""Collect local disk measurements and write a review for a macOS user."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import fcntl
from html import escape
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import signal
import stat
import subprocess
import sys
from tempfile import NamedTemporaryFile
from time import sleep
from uuid import UUID

LABEL = "co.innosage.labs.disk-watch"
GB = 10**9
HOME_DIR = Path.home()
DATA_DIR = HOME_DIR / "Library/Application Support/InnoSage Disk Watch"
SKILL_DIR = HOME_DIR / ".agents/skills/mole-disk-watch"
DOCKER_DATA = HOME_DIR / "Library/Containers/com.docker.docker/Data"
WATCHED = {
    "Simulator devices": HOME_DIR / "Library/Developer/CoreSimulator/Devices",
    "Home Git database": HOME_DIR / ".git",
}
NOTIFICATION_SCRIPT = """on run argv
    display notification (item 2 of argv) with title (item 1 of argv)
end run
"""
USER_MANUAL = """Start here
  usage [FOLDER]       What's taking up space? Rank folders largest first.
  review               What could I clean up? Preview cleanup candidates.
  check                Why did Disk Watch warn me? Refresh the alert check.
  measure              How much space did a cleanup free? Pair before and after.
  install              Set up the skill and the daily check on this Mac.

Example: usage ~/Library shows the largest folders inside your Library.
"""


def run(argv, timeout=20, env=None, input_text=None):
    result = subprocess.run(
        argv, check=True, text=True, encoding="utf-8", errors="replace",
        timeout=timeout, env=env, input=input_text, stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
    )
    return result.stdout


def read_json(argv, timeout=20):
    data = json.loads(run(argv, timeout=timeout))
    if not isinstance(data, dict):
        raise ValueError("Expected a JSON object")
    return data


def disk_free(mole):
    disk = next(
        (d for d in read_json([mole, "status", "--json"]).get("disks", [])
         if d.get("mount") == "/" and not d.get("external")),
        None,
    )
    if disk is None or not 0 <= disk["used"] <= disk["total"]:
        raise ValueError("Startup disk unavailable")
    return disk["total"] - disk["used"]


def scan(mole, path, timeout=240):
    try:
        mode = path.lstat().st_mode
    except FileNotFoundError:
        return {"bytes": 0, "status": "absent"}, {}
    if not stat.S_ISDIR(mode):
        raise ValueError("Expected a real directory")
    result = read_json([mole, "analyze", "--json", str(path)], timeout=timeout)
    status = result.get("scan_status") or "unmarked"
    if status == "unavailable":
        return {"bytes": None, "status": status}, {}
    size = result.get("total_size")
    if status not in {"complete", "partial", "unmarked"} or type(size) is not int or size < 0:
        raise ValueError("Mole returned an invalid measurement")
    return {"bytes": size, "status": status}, result


def inventory():
    rows = read_json(["/usr/bin/xcrun", "simctl", "list", "devices", "--json"])["devices"]
    return [dict(device, runtime=runtime) for runtime, devices in rows.items()
            for device in devices]


def git_objects(path):
    try:
        mode = path.lstat().st_mode
    except FileNotFoundError:
        return None
    if not stat.S_ISDIR(mode):
        raise ValueError("Expected a real Git directory")
    # Ignore repository-selection variables. Scope Git to this exact directory.
    env = {key: val for key, val in os.environ.items() if not key.startswith("GIT_")}
    env["GIT_OPTIONAL_LOCKS"] = "0"
    env["LC_ALL"] = "C"
    output = run(
        ["/usr/bin/git", "--git-dir", str(path), "count-objects", "-v"],
        timeout=60, env=env,
    )
    values = {}
    for line in output.splitlines():
        key, _, value = line.partition(": ")
        if key in {"size", "size-pack", "size-garbage", "garbage"}:
            values[key] = int(value)
    return {
        "loose": values["size"] * 1024,
        "packed": values["size-pack"] * 1024,
        "garbage": values["size-garbage"] * 1024,
        "garbage_files": values["garbage"],
    }


def collect(mole):
    simulator, git = WATCHED.values()
    with ThreadPoolExecutor(max_workers=5) as pool:
        jobs = {
            "free": pool.submit(disk_free, mole),
            "simulator_scan": pool.submit(scan, mole, simulator),
            "git_scan": pool.submit(scan, mole, git),
            "inventory": pool.submit(inventory),
            "git_objects": pool.submit(git_objects, git),
        }

        results, unavailable = {}, []
        for key, job in jobs.items():
            try:
                results[key] = job.result()
            except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError):
                unavailable.append(key)

    empty = ({"bytes": None, "status": "unavailable"}, {})
    simulator_size, simulator_details = results.get("simulator_scan", empty)
    git_size, _ = results.get("git_scan", empty)
    sample = {
        "free": results.get("free"),
        "sizes": dict(zip(WATCHED, (simulator_size, git_size))),
    }
    return sample, simulator_details, results.get("inventory"), results.get("git_objects"), unavailable


def growth_for(sample, history):
    now = datetime.fromisoformat(sample["at"])
    candidates = []
    for past in history:
        age = now - datetime.fromisoformat(past["at"])
        if timedelta(days=6) <= age <= timedelta(days=8) and past["mole"] == sample["mole"]:
            candidates.append((abs(age - timedelta(days=7)), past))
    changes = {}
    for name, size in sample["sizes"].items():
        if size["status"] not in {"complete", "unmarked", "absent"}:
            continue
        for _, past in sorted(candidates, key=lambda pair: pair[0]):
            previous = past["sizes"][name]
            if previous["status"] in {size["status"], "absent"}:
                changes[name] = size["bytes"] - previous["bytes"]
                break
    return changes


def gb(size):
    return f"{size / GB:.1f} GB"


def alert_for(sample, growth, unavailable):
    level, reasons = None, []
    free = sample["free"]
    if free is not None and free < 100 * GB:
        level = "Urgent" if free < 40 * GB else "Warning"
        reasons.append(f"{gb(free)} free")
    for name, increase in growth.items():
        if increase >= 10 * GB:
            level = level or "Warning"
            reasons.append(f"{name} grew {gb(increase)} in about a week")
    if unavailable or any(s["status"] in {"partial", "unavailable"} for s in sample["sizes"].values()):
        level = level or "Warning"
        reasons.append("Some measurements were incomplete")
    return level, reasons


def simulator_review(details, devices):
    if devices is None:
        return ["Simulator inventory was unavailable. Verify the Xcode developer directory and retry."]
    if not devices:
        return ["Xcode lists zero simulator devices."]
    booted = sum(device.get("state") == "Booted" for device in devices)
    unavailable = sum(device.get("isAvailable") is False for device in devices)
    sizes = {}
    for entry in details.get("entries", []):
        try:
            device_id = str(UUID(entry["name"])).upper()
            size = entry["size"]
        except (KeyError, ValueError, AttributeError):
            continue
        if entry.get("is_dir") and type(size) is int and entry.get("scan_status") != "unavailable":
            sizes[device_id] = (size, entry.get("scan_status") == "partial")

    candidates = []
    for device in devices:
        device_id = device.get("udid", "").upper()
        if device.get("state") == "Shutdown" and device_id in sizes:
            candidates.append((sizes[device_id][0], device_id, device))

    lines = [
        f"Xcode lists {len(devices)} devices, including {booted} booted and {unavailable} unavailable.",
        "If the owner confirms every device is disposable, consider a full device reset after "
        "active tests finish. This removes saved app and test state. For a mixed fleet, review "
        "specific shut-down devices with their owner.",
    ]
    if not candidates:
        return lines + ["Mole returned no sized matches for shut-down devices in this snapshot."]
    lines.extend(["", "Largest shut-down devices with sizes from Mole", ""])
    for size, device_id, device in sorted(candidates, key=lambda row: row[:2], reverse=True)[:10]:
        name = escape(" ".join(str(device.get("name", "Unknown device")).split()))
        runtime = device["runtime"].rsplit(".", 1)[-1]
        lower_bound = "at least " if sizes[device_id][1] else ""
        lines.append(f"- {lower_bound}{gb(size)} · {name} ({runtime}) · `{device_id}`")
    return lines


def report(sample, growth, details, devices, objects, unavailable):
    level = sample["alert"]
    local_time = datetime.fromisoformat(sample["at"]).astimezone()
    lines = [
        "# Disk Watch", "", local_time.strftime("%Y-%m-%d %H:%M %Z"), "",
        f"**{level if level else 'Within thresholds'}**",
    ]
    lines.extend(f"- {reason}" for reason in sample["reasons"])
    lines += ["", f"Startup disk free · {gb(sample['free']) if sample['free'] is not None else 'unavailable'}", ""]
    for name, measurement in sorted(
        sample["sizes"].items(), key=lambda item: item[1]["bytes"] or 0, reverse=True,
    ):
        size, status = measurement["bytes"], measurement["status"]
        shown = gb(size) if size is not None else "unavailable"
        if status == "partial":
            shown = f"at least {shown} (partial)"
        elif status == "absent":
            shown = "directory absent"
        elif status == "unmarked":
            shown += " (Mole did not report scan completeness)"
        change = f" · {growth[name] / GB:+.1f} GB in about a week" if name in growth else ""
        path = "~/" + str(WATCHED[name].relative_to(HOME_DIR))
        lines.append(f"- **{name}** · {shown}{change} · `{path}`")
    if not growth:
        lines += ["", "Weekly growth checks start once a comparable sample from about a week ago is available."]
    lines += ["", "Mole folder measurements can differ from physical space recovered.", "",
              "## Simulator review", ""]
    lines += simulator_review(details, devices)
    lines += ["", "## Home Git review", ""]
    if objects:
        lines += [
            f"Git reports {gb(objects['loose'])} loose, {gb(objects['packed'])} packed, and "
            f"{gb(objects['garbage'])} across {objects['garbage_files']} files it classifies as garbage.",
            "Verify the repository is rooted at home and check its refs, index, linked worktrees "
            "and active writes. Consider removing the whole home Git directory if the owner "
            "confirms the repository is abandoned and has resolved recovery needs. For an "
            "intentional repository, review the backup and object breakdown with its maintainer.",
        ]
    elif sample["sizes"]["Home Git database"]["status"] == "absent":
        lines.append("The home Git directory was absent.")
    else:
        lines.append("Git object accounting was unavailable. Check repository ownership and accessibility.")
    if unavailable:
        lines += ["", "Checks to retry · " + ", ".join(unavailable)]
    return "\n".join(lines) + "\n"


def atomic_write(path, content, mode=0o600):
    temporary = None
    try:
        with NamedTemporaryFile(dir=path.parent, delete=False) as handle:
            temporary = Path(handle.name)
            handle.write(content)
        temporary.chmod(mode)
        temporary.replace(path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def docker_cache():
    docker = shutil.which("docker")
    if not docker:
        raise ValueError("Docker CLI unavailable")
    env = {key: value for key, value in os.environ.items() if key not in {"DOCKER_HOST", "DOCKER_CONTEXT"}}
    endpoint = run([docker, "context", "inspect", "desktop-linux", "--format",
                    "{{.Endpoints.docker.Host}}"], env=env).strip()
    if not endpoint.startswith("unix:///"):
        raise ValueError("No local Docker Desktop socket")
    rows = run([docker, "--context", "desktop-linux", "system", "df", "--format", "json"], env=env)
    for line in rows.splitlines():
        row = json.loads(line)
        if row.get("Type") == "Build Cache":
            values = (row["Size"], row["Reclaimable"])
            if all(re.fullmatch(r"[0-9.]+\s*[KMGT]?B(?:\s*\([0-9.]+%\))?", value, re.I)
                   for value in values):
                return values
    raise ValueError("Docker build cache totals unavailable")


def mole_preview(mole, mode, timeout):
    # The child group can include helpers started by the Mole shell wrapper.
    with subprocess.Popen(
        [mole, mode, "--dry-run"], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT, env={**os.environ, "NO_COLOR": "1"},
        text=True, encoding="utf-8", errors="replace", start_new_session=True,
    ) as process:
        timed_out = False
        try:
            output, _ = process.communicate(timeout=timeout)
        except subprocess.TimeoutExpired:
            timed_out = True
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            try:
                output, _ = process.communicate(timeout=2)
            except subprocess.TimeoutExpired as error:
                # An escaped helper can keep the stream open after Mole exits.
                output = error.output or b""
                if isinstance(output, bytes):
                    output = output.decode("utf-8", errors="replace")
    output = re.sub(r"\x1b\[[0-?]*[ -/]*[@-~]", "", output)
    return output, preview_summary(mode, output, process.returncode, timed_out)


def preview_summary(mode, output, returncode, timed_out):
    if timed_out:
        return "Incomplete (timed out)", None
    if returncode or re.search(r"dry run incomplete|scan did not complete|skipped .*scan root", output, re.I):
        return "Incomplete (see local preview log)", None
    if not re.search(r"^\s*[^\w\n]*Dry run complete\b", output, re.M | re.I):
        return "Completion unavailable (see local preview log)", None
    label = {"clean": "Potential space", "purge": "Estimated space freed"}[mode]
    match = re.search(
        rf"^\s*[^\w\n]*{label}:\s*(?:(At least)\s+)?([0-9.]+\s*[KMGT]?i?B)\b",
        output, re.M | re.I,
    )
    if re.search(r"system caches need sudo|system caches require", output, re.I):
        status = "Complete for scanned scope (system caches omitted)"
    else:
        status = "Complete for scanned scope"
    if not match:
        return status, None
    return status, (f"at least {match[2]}" if match[1] else match[2])


def filesystem_space():
    volume = os.statvfs(HOME_DIR)
    return {
        "at": datetime.now(timezone.utc).isoformat(),
        "device": HOME_DIR.stat().st_dev,
        "available_bytes": volume.f_bavail * volume.f_frsize,
    }


def rank_folders(entries, measurements=None, source="Mole overview (may be cached)"):
    folders = {}
    for entry in entries:
        if entry.get("is_dir") is not True or not isinstance(entry.get("path"), str):
            continue
        path = Path(entry["path"])
        if not path.is_absolute() or path == Path("/") or ".." in path.parts:
            continue
        # Prefer a full folder row over an insight when the two share a path.
        if path in folders and (not folders[path]["insight"] or entry.get("insight")):
            continue
        status = entry.get("scan_status") or "unmarked"
        size = entry.get("size")
        if type(size) is not int or size < 0 or status == "unavailable":
            size, status = None, "unavailable"
        folders[path] = {
            "name": entry.get("name") or path.name, "bytes": size, "status": status,
            "insight": bool(entry.get("insight")), "source": source,
        }
    for path, reading in (measurements or {}).items():
        if path in folders:
            folders[path].update(reading)
            if reading["source"].startswith("Fresh focused scan") and folders[path]["name"].startswith("Old Downloads"):
                folders[path]["name"] = path.name
    ordered = sorted(folders, key=lambda path: (
        folders[path]["bytes"] is None, -(folders[path]["bytes"] or 0), str(path),
    ))
    roots, nested = [], []
    for path in ordered:
        parent = next((parent for parent in path.parents if parent in folders), None)
        row = (path, folders[path], parent)
        (roots if parent is None else nested).append(row)
    return roots, nested


def local_timestamp(at):
    return at.astimezone().strftime("%Y-%m-%d %H:%M:%S %Z")


def recent_folder_measurements():
    try:
        sample = json.loads((DATA_DIR / "history.json").read_text())[-1]
        at = datetime.fromisoformat(sample["at"])
        started = datetime.fromisoformat(sample.get("scan_started_at", sample["at"]))
        if not timedelta(0) <= datetime.now(timezone.utc) - at <= timedelta(days=1):
            return {}
        return {
            WATCHED[name]: {"bytes": number, "status": row["status"], "at": started,
                            "source": f"Scheduled reading from {local_timestamp(at)}"}
            for name, row in sample["sizes"].items()
            if name in WATCHED and row["status"] in {"complete", "partial", "unmarked", "absent"}
            and type(number := row["bytes"]) is int and number >= 0
        }
    except (OSError, IndexError, KeyError, TypeError, ValueError):
        return {}


def cleanup_times():
    try:
        completed = json.loads((DATA_DIR / "cleanup-batches.json").read_text())["completed"]
    except (OSError, KeyError, TypeError, ValueError):
        return {}
    if not isinstance(completed, list):
        return {}
    times = {}
    for batch in completed:
        try:
            at = datetime.fromisoformat(batch["after"]["at"])
            if at.tzinfo is None:
                continue
            for path in map(Path, batch.get("paths", [])):
                if path.is_absolute() and ".." not in path.parts and (path not in times or times[path] < at):
                    times[path] = at
        except (KeyError, TypeError, ValueError):
            continue
    return times


def overview_measurements(mole, entries):
    paths = {Path(row["path"]) for row in entries if row.get("is_dir") is True and isinstance(row.get("path"), str)}
    cleanups = cleanup_times()
    recent = recent_folder_measurements()
    measurements = {}
    for path in paths:
        affected = [at for cleaned, at in cleanups.items()
                    if path.is_relative_to(cleaned) or cleaned.is_relative_to(path)]
        reading = recent.get(path)
        if reading and (not affected or reading["at"] >= max(affected)):
            measurements[path] = reading
        elif affected:
            measurements[path] = {"bytes": None, "status": "stale",
                                  "source": "Overview reading invalidated by cleanup"}

    # Refresh named cleanup targets first, then the two common development hotspots.
    targets = dict.fromkeys([*sorted(cleanups, key=cleanups.get, reverse=True),
                            DOCKER_DATA, WATCHED["Simulator devices"]])
    selected = [path for path in targets if path in paths][:2]
    if selected:
        with ThreadPoolExecutor(max_workers=len(selected)) as pool:
            jobs = {path: pool.submit(scan, mole, path, timeout=5) for path in selected}
            for path, job in jobs.items():
                try:
                    reading, _ = job.result()
                except (OSError, ValueError, subprocess.SubprocessError):
                    continue
                if reading["status"] != "unavailable":
                    at = datetime.now(timezone.utc)
                    measurements[path] = {**reading, "source": f"Fresh focused scan at {local_timestamp(at)}"}
    return measurements


def label_path(path):
    if path == HOME_DIR:
        return "~"
    shown = f"~/{path.relative_to(HOME_DIR)}" if path.is_relative_to(HOME_DIR) else str(path)
    return escape(" ".join(shown.split())).replace("`", "&#96;")


def usage(mole, folder, limit):
    lines = [
        "# What's taking up space?", "",
        datetime.now().astimezone().strftime("%Y-%m-%d %H:%M %Z"),
        "",
    ]
    if folder is None:
        result = read_json([mole, "analyze", "--json"])
        measurements = overview_measurements(mole, result.get("entries", []))
        source = "Mole overview (may be cached)"
        lines.extend(["Mole's overview covers selected locations. Each row shows its measurement source.", ""])
        if result.get("scan_status") in {"partial", "unavailable"}:
            lines.extend([f"Overview scan · {result['scan_status']}.", ""])
    else:
        path = Path(folder).expanduser().absolute()
        measurement, result = scan(mole, path)
        measurements = {}
        source = f"Fresh focused scan at {local_timestamp(datetime.now(timezone.utc))}"
        status = measurement["status"]
        status = "scan completeness unreported" if status == "unmarked" else status
        lines.extend([f"Focused scan of `{label_path(path)}` · {status}.", ""])
    roots, nested = rank_folders(result.get("entries", []), measurements, source)
    for title, rows in (("Folders ranked by size", roots), ("Ranked subfolders included in parent sizes", nested)):
        if not rows:
            continue
        lines.extend([f"## {title}", ""])
        for index, (path, row, parent) in enumerate(rows[:limit], start=1):
            size = f"{row['bytes'] / GB:.2f} GB" if row["bytes"] is not None else "size unavailable"
            if row["status"] == "partial":
                size = f"at least {size} (partial scan)"
            elif row["status"] == "absent":
                size = "folder absent"
            elif row["status"] == "stale":
                size = "refresh required"
            name = escape(" ".join(str(row["name"]).split()))
            details = f" · within `{label_path(parent)}`" if parent else ""
            completeness = " · scan completeness unreported" if row["status"] == "unmarked" else ""
            lines.append(f"{index}. **{name}** · {size} · `{label_path(path)}`{details} · "
                         f"{row['source']}{completeness}")
        lines.append("")
    if not roots:
        lines.extend(["Mole returned no folders for this scan.", ""])
    lines.append("Folder sizes describe occupancy. A cleanup preview estimates reclaimable space.")
    text = "\n".join(lines) + "\n"
    DATA_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    atomic_write(DATA_DIR / "latest-usage.md", text.encode())
    print(text, end="")


def estimate_rank(estimate):
    if estimate is None:
        return 1
    digits = re.search(r"[0-9]+(?:\.[0-9]+)?", estimate)
    return 0 if digits and float(digits[0]) > 0 else 2


def cleanup_review(mole, timeout):
    DATA_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (DATA_DIR / "cleanup-review.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return write_cleanup_review(mole, timeout)


def write_cleanup_review(mole, timeout):
    today = datetime.now().astimezone().strftime("%Y-%m-%d %H:%M %Z")
    space = filesystem_space()
    lines = [
        "# Disk Watch cleanup review", "", today, "",
        f"Available filesystem space · {gb(space['available_bytes'])}", "",
        "## Review in this order", "",
    ]
    candidates = []
    with ThreadPoolExecutor(max_workers=3) as pool:
        docker = pool.submit(docker_cache)
        previews = {
            mode: pool.submit(mole_preview, mole, mode, timeout) for mode in ("purge", "clean")
        }
        try:
            used, reclaimable = docker.result()
            candidates.append((estimate_rank(reclaimable),
                               f"**Docker build cache** · {reclaimable} reported reclaimable out of {used} "
                               "inside Docker. Review older unused entries first. Warm builds may need to "
                               "rebuild or download layers. Keep volumes and active build cache out of this batch."))
        except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError):
            candidates.append((estimate_rank(None), "**Docker build cache** · estimate unavailable. "
                               "Review the local Docker Desktop inventory when the engine is running."))
        for mode, title, tradeoff in (
            ("purge", "Project artifacts",
             "Review completed CI outputs and unneeded build products first. Protect active "
             "worktrees and checks that rely on local dependencies. Review retained CI evidence separately."),
            ("clean", "Broad cache cleanup",
             "Review Trash and protect offline build caches such as npm, npx, Gradle and browser "
             "tooling. A broad cleanup can cause downloads and slower first runs."),
        ):
            try:
                output, (status, estimate) = previews[mode].result()
                log_name = f"cleanup-preview-{mode}.log"
                atomic_write(DATA_DIR / log_name, output.encode())
                source = f" [Local Mole preview]({log_name})"
            except OSError:
                status, estimate, source = "Preview unavailable", None, ""
            summary = estimate or "no verified total"
            candidates.append((estimate_rank(estimate), f"**{title}** · {summary} · {status}. {tradeoff}{source}"))

    # Stable sorting keeps rebuild cost in priority order among equally supported estimates.
    for rank, (_, candidate) in enumerate(sorted(candidates, key=lambda row: row[0]), start=1):
        lines.append(f"{rank}. {candidate}")
    try:
        samples = json.loads((DATA_DIR / "history.json").read_text())
        if samples:
            sample = samples[-1]
            folders = []
            for name in WATCHED:
                record = sample["sizes"][name]
                size, status = record["bytes"], record["status"]
                shown = gb(size) if size is not None else "unavailable"
                folders.append(f"- {name} · {shown} · {status}")
            lines += ["", f"## Folder measurements from {sample['at']}", "", *folders]
    except (OSError, ValueError, KeyError, TypeError):
        lines += ["", "Scheduled folder measurements are unavailable."]
    lines += [
        "", "## Verify a separately approved batch", "",
        "Use `measure before --batch NAME` immediately before the approved action and "
        "`measure after --batch NAME` immediately afterward. Add affected folders with "
        "`--path FOLDER` on the before command. Use `measure follow-up --batch NAME --wait 10` "
        "for a later reading in the same receipt. Folder measurements, estimates and observed "
        "filesystem changes are separate figures.",
    ]
    text = "\n".join(lines) + "\n"
    atomic_write(DATA_DIR / "cleanup-review.md", text.encode())
    print(text, end="")


def measurement_delta(before, after):
    if after["device"] != before["device"]:
        raise ValueError("The filesystem changed since the before measurement")
    return after["available_bytes"] - before["available_bytes"]


def measure(phase, batch, estimate=None, folder_size=None, paths=(), wait=0):
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9-]{0,63}", batch):
        raise ValueError("Batch name must be 1–64 letters, digits or hyphens")
    if any(value is not None and value < 0 for value in (estimate, folder_size)):
        raise ValueError("Byte counts must be nonnegative")
    if phase != "before" and (estimate is not None or folder_size is not None or paths):
        raise ValueError("Supply optional byte counts and paths with the before measurement")
    if not 0 <= wait <= 60 or (wait and phase != "follow-up"):
        raise ValueError("Use --wait 0–60 seconds with a follow-up measurement")
    DATA_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    filename = DATA_DIR / "cleanup-batches.json"
    with (DATA_DIR / "cleanup-measure.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        state = json.loads(filename.read_text()) if filename.exists() else {"pending": None, "completed": []}
        pending = state["pending"]
        if phase == "before":
            if pending:
                raise ValueError(f"Finish or cancel the pending batch {pending['batch']} first")
            before = filesystem_space()
            targets = list(dict.fromkeys(os.path.abspath(Path(path).expanduser()) for path in paths))
            state["pending"] = {"batch": batch, "before": before,
                                "estimated_reclaimable_bytes": estimate, "folder_bytes": folder_size,
                                "paths": targets}
            result = f"{batch} · before {gb(before['available_bytes'])}"
        elif phase == "follow-up":
            if pending or not state["completed"] or state["completed"][-1]["batch"] != batch:
                raise ValueError("Follow up on the latest completed batch before starting another batch")
            receipt = state["completed"][-1]
            readings = receipt.get("follow_ups", [])
            if len(readings) >= 8:
                raise ValueError("This batch already has eight follow-up readings")
            if wait:
                sleep(wait)
            later = filesystem_space()
            delta = measurement_delta(receipt["before"], later)
            receipt["follow_ups"] = [*readings, dict(later, observed_change_bytes=delta)]
            result = (f"{batch} · follow-up {gb(later['available_bytes'])} · "
                      f"observed change since baseline {delta:+,} bytes")
        else:
            if not pending or pending["batch"] != batch:
                raise ValueError("There is no pending measurement for this batch")
            if phase == "after":
                after = filesystem_space()
                before = pending["before"]
                delta = measurement_delta(before, after)
                state["completed"] = (state["completed"] + [
                    dict(pending, after=after, observed_change_bytes=delta)
                ])[-90:]
                result = (f"{batch} · before {gb(before['available_bytes'])} · "
                          f"after {gb(after['available_bytes'])} · observed change {delta:+,} bytes")
            else:
                result = f"{batch} · pending measurement cancelled"
            state["pending"] = None
        atomic_write(filename, json.dumps(state, indent=2).encode())
        print(result)


def check(mole, notifications):
    DATA_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (DATA_DIR / "check.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        version = run([mole, "--version"]).strip().splitlines()
        if len(version) < 2 or not version[1].startswith("macOS:"):
            raise ValueError("Disk Watch needs the macOS edition of Mole")
        history_path = DATA_DIR / "history.json"
        history = json.loads(history_path.read_text()) if history_path.exists() else []
        scan_started_at = datetime.now(timezone.utc)
        sample, details, devices, objects, unavailable = collect(mole)
        now = datetime.now(timezone.utc)
        sample.update(at=now.isoformat(), scan_started_at=scan_started_at.isoformat(), mole=version[0])
        growth = growth_for(sample, history)
        sample["alert"], sample["reasons"] = alert_for(sample, growth, unavailable)
        review = report(sample, growth, details, devices, objects, unavailable)
        atomic_write(DATA_DIR / "latest.md", review.encode())
        if sample["alert"]:
            atomic_write(DATA_DIR / "latest-alert.md", review.encode())
            today = now.astimezone().date()
            already_notified = any(
                old.get("notification") == "requested" and old["alert"] == sample["alert"]
                and datetime.fromisoformat(old["at"]).astimezone().date() == today
                for old in history
            )
            if notifications and not already_notified:
                try:
                    body = " · ".join(sample["reasons"]) + ". See Disk Watch's latest alert report."
                    run(
                        ["/usr/bin/osascript", "-", f"InnoSage Disk Watch · {sample['alert']}", body],
                        input_text=NOTIFICATION_SCRIPT,
                    )
                    sample["notification"] = "requested"
                except (OSError, subprocess.SubprocessError):
                    sample["notification"] = "failed"
        history.append(sample)
        recent = [old for old in history if now - datetime.fromisoformat(old["at"]) <= timedelta(days=45)]
        atomic_write(history_path, json.dumps(recent[-180:], indent=2).encode())
        print(review, end="")


def install(mole, hour):
    source = Path(__file__).resolve()
    skill = source.parent / "skill/mole-disk-watch/SKILL.md"
    version = run([mole, "--version"]).strip().splitlines()
    if len(version) < 2 or not version[1].startswith("macOS:"):
        raise ValueError("Disk Watch needs the macOS edition of Mole")
    for command in ("analyze", "status"):
        if "--json" not in run([mole, command, "--help"]):
            raise ValueError(f"Mole {command} needs JSON support")
    skill_content = skill.read_bytes()
    agents = HOME_DIR / "Library/LaunchAgents"
    plist = agents / f"{LABEL}.plist"
    domain = f"gui/{os.getuid()}"
    service = f"{domain}/{LABEL}"
    run(["/bin/launchctl", "print", domain])
    DATA_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    SKILL_DIR.mkdir(parents=True, exist_ok=True)
    agents.mkdir(parents=True, exist_ok=True)
    installed_script = DATA_DIR / source.name
    atomic_write(installed_script, source.read_bytes())
    atomic_write(SKILL_DIR / "SKILL.md", skill_content, mode=0o644)
    config = {
        "Label": LABEL,
        "ProgramArguments": [sys.executable, str(installed_script), "check", "--mole", mole, "--notify"],
        "StartCalendarInterval": {"Hour": hour, "Minute": 0},
        "RunAtLoad": True,
        "Umask": 0o077,
        "EnvironmentVariables": {
            "PATH": f"{Path(mole).parent}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
        },
    }
    atomic_write(plist, plistlib.dumps(config))
    run(["/usr/bin/plutil", "-lint", str(plist)])
    if subprocess.run(["/bin/launchctl", "print", service], stdout=subprocess.DEVNULL,
                      stderr=subprocess.DEVNULL).returncode == 0:
        subprocess.run(["/bin/launchctl", "bootout", service], check=True)
    subprocess.run(["/bin/launchctl", "bootstrap", domain, str(plist)], check=True)
    print(f"Installed daily at {hour:02d}:00 local time. Reports will appear in {DATA_DIR}.")


def main():
    parser = argparse.ArgumentParser(description=__doc__, epilog=USER_MANUAL,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("help", help="Show the user manual")
    ranker = commands.add_parser("usage", help="Rank disk folders by size")
    ranker.add_argument("folder", nargs="?", metavar="FOLDER", help="Focus on a specific folder")
    ranker.add_argument("--limit", type=int, default=10, choices=range(1, 31),
                        metavar="COUNT", help="Rows per section (default 10)")
    reviewer = commands.add_parser("review", help="Make an on-demand, read-only cleanup preview")
    reviewer.add_argument("--timeout", type=int, default=60, choices=range(1, 301),
                          metavar="SECONDS", help="Limit per Mole preview (default 60)")
    checker = commands.add_parser("check", help="Measure and write a local alert report")
    checker.add_argument("--notify", action="store_true")
    measurement = commands.add_parser("measure", help="Record one named batch's filesystem change")
    measurement.add_argument("phase", choices=("before", "after", "follow-up", "cancel"))
    measurement.add_argument("--batch", required=True)
    measurement.add_argument("--estimated-bytes", type=int)
    measurement.add_argument("--folder-bytes", type=int)
    measurement.add_argument("--path", action="append", default=[],
                             help="Folder affected by the batch (before only, repeatable)")
    measurement.add_argument("--wait", type=int, default=0,
                             help="Seconds to wait before a follow-up reading (0–60)")
    installer = commands.add_parser("install", help="Install the skill and a per-user LaunchAgent")
    installer.add_argument("--hour", type=int, choices=range(24), default=9)
    for command in (installer, checker, ranker, reviewer):
        command.add_argument("--mole", default="mo", help="Mole executable")

    args = parser.parse_args()
    if args.command == "help":
        print(USER_MANUAL, end="")
        return
    if sys.platform != "darwin":
        parser.error("This example runs on macOS")
    try:
        if args.command == "measure":
            measure(args.phase, args.batch, args.estimated_bytes, args.folder_bytes, args.path, args.wait)
        else:
            mole = shutil.which(args.mole)
            if not mole:
                parser.error("Mole executable not found")
            mole = os.path.abspath(mole)
            if args.command == "install":
                install(mole, args.hour)
            elif args.command == "review":
                cleanup_review(mole, args.timeout)
            elif args.command == "usage":
                usage(mole, args.folder, args.limit)
            else:
                check(mole, args.notify)
    except BlockingIOError:
        if args.command == "check":
            print("A Disk Watch check is already running.")
        else:
            parser.exit(1, "A Disk Watch operation is already running. Retry once it finishes.\n")
    except (OSError, subprocess.SubprocessError, ValueError) as error:
        parser.exit(1, f"Disk Watch failed: {error}\n")


if __name__ == "__main__":
    main()
