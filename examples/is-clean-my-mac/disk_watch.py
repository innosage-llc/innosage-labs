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
from tempfile import NamedTemporaryFile, TemporaryFile
from threading import Event
from time import monotonic, sleep
from typing import NamedTuple, Optional
from uuid import UUID

LABEL = "co.innosage.labs.disk-watch"
GB = 10**9
URGENT_FREE = 40 * GB
TRIAGE_SECONDS = 60
USAGE_SECONDS = 60
HOME_DIR = Path.home()
DATA_DIR = HOME_DIR / "Library/Application Support/InnoSage Disk Watch"
SKILL_DIR = HOME_DIR / ".agents/skills/is-clean-my-mac"
WATCHED = {
    "Simulator devices": HOME_DIR / "Library/Developer/CoreSimulator/Devices",
    "Home Git database": HOME_DIR / ".git",
}
NOTIFICATION_SCRIPT = """on run argv
    display notification (item 2 of argv) with title (item 1 of argv)
end run
"""


USER_MANUAL = """is-clean-my-mac user manual
  quick                Free space quickly. Preview low-impact options first (20 seconds by default).
  usage [FOLDER]       What's taking up space? Overview includes Trash and older iOS runtimes (60 seconds).
  candidates           Find old apps and installers. Oldest use first, or --ranked for three priorities.
  update               Update the installed skill from the Labs example.
  monitor              Optional 15-minute warnings. Try monitor status or monitor preview.
  health               Check machine health. Use --watch for foreground monitoring.
  recover              Recover machine health with a ranked, read-only plan.
  prevent              Prevent resource accumulation. Inspect scratch and monitoring.
  guardian             Enable Mac Health Guardian. Try guardian status.
  history              Show health history. Try history --days 7.
  maintenance          Prepare a maintenance window without stopping jobs.

For a fixed goal, try quick --target 50 or quick --more 10. Use --offline to keep downloads.
For a deeper scan, try usage --timeout 180 or usage ~/Library --timeout 180.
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


def scan(mole, path, timeout=240, reader=None):
    try:
        mode = path.lstat().st_mode
    except FileNotFoundError:
        return {"bytes": 0, "status": "absent"}, {}
    if not stat.S_ISDIR(mode):
        raise ValueError("Expected a real directory")
    result = (reader or read_json)([mole, "analyze", "--json", str(path)], timeout=timeout)
    status = result.get("scan_status") or "unmarked"
    if status == "unavailable":
        return {"bytes": None, "status": status}, {}
    size = result.get("total_size")
    if status not in {"complete", "partial", "unmarked"} or type(size) is not int or size < 0:
        raise ValueError("Mole returned an invalid measurement")
    return {"bytes": size, "status": status}, result


def inventory(reader=None):
    rows = (reader or read_json)(["/usr/bin/xcrun", "simctl", "list", "devices", "--json"])["devices"]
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
        level = "Urgent" if free < URGENT_FREE else "Warning"
        reasons.append(f"{gb(free)} free")
    for name, increase in growth.items():
        if increase >= 10 * GB:
            level = level or "Warning"
            reasons.append(f"{name} grew {gb(increase)} in about a week")
    if unavailable or any(s["status"] in {"partial", "unavailable"} for s in sample["sizes"].values()):
        level = level or "Warning"
        reasons.append("Some measurements were incomplete")
    return level, reasons


def simulator_review(details, devices, recommend_reset=True):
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

    lines = [f"Xcode lists {len(devices)} devices, including {booted} booted and {unavailable} unavailable."]
    if recommend_reset:
        lines.append("If the owner confirms every device is disposable, consider a full device reset after "
                     "active tests finish. This removes saved app and test state. For a mixed fleet, review "
                     "specific shut-down devices with their owner.")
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
        "# is-clean-my-mac", "", local_time.strftime("%Y-%m-%d %H:%M %Z"), "",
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


def docker_cache(runner=None):
    runner = runner or run
    docker = shutil.which("docker")
    if not docker:
        raise ValueError("Docker CLI unavailable")
    env = {key: value for key, value in os.environ.items() if key not in {"DOCKER_HOST", "DOCKER_CONTEXT"}}
    endpoint = runner([docker, "context", "inspect", "desktop-linux", "--format",
                       "{{.Endpoints.docker.Host}}"], env=env).strip()
    if not endpoint.startswith("unix:///"):
        raise ValueError("No local Docker Desktop socket")
    rows = runner([docker, "--context", "desktop-linux", "system", "df", "--format", "json"], env=env)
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
    return {
        "at": datetime.now(timezone.utc).isoformat(),
        "device": startup_volume().stat().st_dev,
        "available_bytes": startup_available(),
    }


def rank_folders(entries, source="Mole focused scan"):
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


def diskutil_plist(*args, timeout=4):
    data = subprocess.check_output(["/usr/sbin/diskutil", *args], stdin=subprocess.DEVNULL,
                                   stderr=subprocess.DEVNULL, timeout=timeout)
    return plistlib.loads(data)


def startup_storage(deadline=None):
    def diskutil(*args):
        if deadline is None:
            return diskutil_plist(*args)
        remaining = deadline - monotonic()
        if remaining <= 0:
            raise subprocess.TimeoutExpired("diskutil", 0)
        return diskutil_plist(*args, timeout=min(4, remaining))

    startup = Path("/")
    data_mount = Path("/System/Volumes/Data")
    volume = os.statvfs(startup)
    total = volume.f_blocks * volume.f_frsize
    available = volume.f_bavail * volume.f_frsize
    storage = {"root": startup, "scope": "startup filesystem", "total": total,
               "available": available, "volume_used": None}
    try:
        info = diskutil("info", "-plist", "/")
        reference = info.get("APFSContainerReference", "")
        if not re.fullmatch(r"disk[0-9]+", reference):
            return storage
        # Firmlinks can make stat() report the same device on both sides of this mount.
        mounted = info
        if data_mount.is_dir():
            data = diskutil("info", "-plist", str(data_mount))
            group = info.get("APFSVolumeGroupID")
            if (data.get("MountPoint") == str(data_mount) and data.get("APFSContainerReference") == reference
                    and (not group or data.get("APFSVolumeGroupID") == group)):
                storage["root"] = data_mount
                mounted = data
        containers = diskutil("apfs", "list", "-plist", reference)["Containers"]
        container = next(item for item in containers if item.get("ContainerReference") == reference)
        total, available = container["CapacityCeiling"], container["CapacityFree"]
        if any(type(size) is not int for size in (total, available)) or not 0 <= available <= total:
            return storage
        storage.update(scope="startup APFS container", total=total, available=available)
        device = mounted.get("DeviceIdentifier")
        if not isinstance(device, str):
            return storage
        item = next(item for item in container["Volumes"] if item.get("DeviceIdentifier") == device)
        allocation = item["CapacityInUse"]
        if type(allocation) is int and 0 <= allocation <= total - available:
            storage["volume_used"] = allocation
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError, AttributeError, StopIteration):
        pass
    return storage


def allocated_folder(path, device, deadline, per_folder=18):
    remaining = deadline - monotonic()
    if remaining <= 0:
        return None, "time limit"
    try:
        info = path.lstat()
        if not stat.S_ISDIR(info.st_mode) or info.st_dev != device:
            return None, "unavailable"
        result = subprocess.run(["/usr/bin/du", "-s", "-k", "-x", "-P", str(path)],
                                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, timeout=min(remaining, per_folder))
    except subprocess.TimeoutExpired:
        return None, "time limit"
    except OSError:
        return None, "unavailable"
    size, separator, measured = result.stdout.partition(b"\t")
    if separator and size.isdigit() and measured == os.fsencode(path) + b"\n":
        amount = int(size) * 1024
        if amount or result.returncode == 0:
            return amount, "partial" if result.returncode else "complete"
    return None, "unavailable"


def home_on_volume(root):
    return HOME_DIR if HOME_DIR.is_relative_to(root) else root.joinpath(*HOME_DIR.parts[1:])


def startup_folder_scan(root, timeout=35):
    deadline = monotonic() + timeout
    device = root.stat().st_dev
    home = home_on_volume(root)
    # Split large branches into disjoint subtrees so slow paths leave useful partial totals.
    split_paths = {home.parent, home, root / "private", root / "private/var"}
    groups, leaves, readings = {}, [], {}

    def partition(path):
        children, own, status = [], 0, "complete"
        try:
            with os.scandir(path) as entries:
                for entry in entries:
                    if monotonic() >= deadline:
                        status = "time limit"
                        break
                    child = Path(entry.path)
                    try:
                        info = entry.stat(follow_symlinks=False)
                    except OSError:
                        status = "partial"
                        continue
                    if info.st_dev != device:
                        continue
                    if stat.S_ISDIR(info.st_mode):
                        children.append(child)
                        if path == home or child in split_paths:
                            partition(child)
                        else:
                            leaves.append(child)
                    else:
                        own += info.st_blocks * 512
        except OSError:
            status = "unavailable"
        groups[path] = children, own, status

    partition(root)
    common = {".Trash", "Applications", "Library", "Documents", "Downloads", "Pictures", "Movies"}
    leaves.sort(key=lambda path: (not any(part in common for part in path.relative_to(root).parts),
                                  len(path.parts), str(path)))
    per_folder = 18 if timeout <= 35 else min(timeout, 90)
    with ThreadPoolExecutor(max_workers=4) as pool:
        readings.update(zip(leaves, pool.map(lambda path: allocated_folder(path, device, deadline, per_folder), leaves)))
    for path, (children, own, status) in groups.items():
        results = [readings[child] for child in children]
        values = [size for size, _ in results if size is not None]
        if status == "unavailable" and not (own or values):
            readings[path] = None, status
        elif status == "complete" and all(child_status == "complete" for _, child_status in results):
            readings[path] = own + sum(values), "complete"
        elif not (own or values) and (status == "time limit" or any(s == "time limit" for _, s in results)):
            readings[path] = None, "time limit"
        else:
            readings[path] = (own + sum(values) if own or values else None), "partial"
    visible = groups[root][0]
    if home in groups and groups[home][0]:
        # Use Home's children in the main table, leaving its parent out of the ranking.
        visible = [path for path in visible if not home.is_relative_to(path)] + groups[home][0]
        library = home / "Library"
        if library in visible and groups[library][0] and any(readings[path][0] for path in groups[library][0]):
            visible = [path for path in visible if path != library] + groups[library][0]
    return readings, visible


def label_path(path):
    if path == HOME_DIR:
        return "~"
    shown = f"~/{path.relative_to(HOME_DIR)}" if path.is_relative_to(HOME_DIR) else str(path)
    return escape(" ".join(shown.split())).replace("`", "&#96;")


USAGE_DETAILS = {
    "/Applications": "Installed applications",
    "/Library": "System-wide application support",
    "/System": "macOS system data on this volume",
    "/Users": "User folders",
    "/opt": "Installed tools and packages",
    "/private": "System logs, temporary files, and other system data",
    "~/Documents": "Documents",
    "~/Downloads": "Downloads",
    "~/Library": "App data and settings",
    "~/Library/Application Support": "App support files and local app data",
    "~/Library/Caches": "App caches",
    "~/Library/Containers": "Sandboxed app data",
    "~/Library/Developer": "Xcode and other developer data",
    "~/Movies": "Video files",
    "~/Projects": "Project files and working copies",
}


def usage_table(rows):
    return ["| Location | Size | Details |", "| --- | ---: | --- |",
            *(f"| {location} | {size} | {details} |" for location, size, details in rows)]


def table_path(path):
    return f"`{label_path(path).replace('|', '&#124;')}`"


def bounded_mole_scan(mole, path, deadline, timeout):
    def reader(argv, timeout):
        return json.loads(probe_command(argv, deadline, timeout))
    return scan(mole, path, timeout=timeout, reader=reader)


def buildup_detail(mole, path, label, deadline, timeout):
    try:
        size, _ = bounded_mole_scan(mole, path, deadline, timeout)
    except subprocess.TimeoutExpired:
        return f"{label} timed out"
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError, AttributeError):
        return f"{label} unavailable"
    if size["status"] == "absent":
        return f"{label} folder absent"
    if size["bytes"] is None:
        return f"{label} unavailable"
    qualifiers = {"partial": "at least ", "unmarked": "estimated "}
    return f"{label} {qualifiers.get(size['status'], '')}{gb(size['bytes'])}"


def usage_review(trash, runtimes):
    """Highlight items from the existing disk totals, independent of the folder limit."""
    amount, status = trash
    if status == "foreground only":
        summary = "Size unknown. Check in Finder during foreground review."
    elif amount is None or (amount == 0 and status != "complete"):
        reason = "timed out" if status == "time limit" else "unavailable"
        summary = f"Size unknown (folder scan {reason}). Verify with Get Info in Finder."
    elif amount == 0:
        summary = "Empty in this account's home folder."
    else:
        prefix = "" if status == "complete" else "At least "
        summary = f"{prefix}{quick_size(amount)} in this account's home folder. Review before emptying permanently."
    lines = ["**Review first** · These sizes are included in disk usage. Actual savings may differ.", "",
             f"- **Trash** · {summary}"]
    if runtimes is None:
        lines.append("- **Older iOS simulator runtimes** · Inventory unavailable.")
    elif not runtimes:
        lines.append("- **Older iOS simulator runtimes** · No qualifying images found.")
    else:
        for size, date, version, build, _ in runtimes:
            lines.append(f"- **iOS {version} simulator runtime** ({build}) · {quick_size(size)} image · "
                         f"last used {date} · no devices in this account · newer version ready.")
        lines.append("  Check other users and test targets before removal. Reinstallation may be unavailable.")
    return lines


def startup_usage(limit, timeout, mole=None):
    deadline = monotonic() + timeout - min(0.5, timeout / 10)
    storage = startup_storage(deadline)
    directory = storage["root"]
    total, available = storage["total"], storage["available"]
    used = total - available
    lines = [f"**Startup disk** · {gb(total)} total · {gb(used)} used · **{gb(available)} available**.", ""]
    allocation = storage["volume_used"]

    def runner(argv, seconds):
        return probe_command(argv, deadline, seconds)

    with ThreadPoolExecutor(max_workers=3) as pool:
        images = pool.submit(candidate_probe, quick_runtimes, runner, datetime.now(timezone.utc).timestamp())
        targets = (
            (WATCHED["Simulator devices"], "Xcode simulator devices"),
            (HOME_DIR / "Library/Containers/com.docker.docker", "Docker Desktop"),
        )
        probes = [pool.submit(buildup_detail, mole, path, label, deadline, timeout / 3)
                  for path, label in targets] if mole else []
        try:
            readings, paths = startup_folder_scan(directory, max(0, deadline - monotonic()))
        except OSError:
            readings, paths = {directory: (None, "unavailable")}, []
        buildup = [probe.result() for probe in probes]
        runtimes = images.result()

    trash = readings.get(home_on_volume(directory) / ".Trash", (None, "unavailable"))
    lines.extend(usage_review(trash, runtimes))
    lines.append("")
    measured = sorted((path for path in paths if (readings[path][0] or 0) >= GB / 20),
                      key=lambda path: (-readings[path][0], str(path)))
    rows, displayed = [], 0
    for path in measured[:limit]:
        size, status = readings[path]
        logical = Path("/") / path.relative_to(directory)
        description = USAGE_DETAILS.get(label_path(logical), "Folder scan")
        if status != "complete":
            description += " · partial"
        rows.append((table_path(logical), gb(size), description))
        displayed += size

    scanned, status = readings[directory]
    if scanned is not None and scanned - displayed >= GB / 20:
        rows.append(("Other scanned folders and files", gb(scanned - displayed),
                     "Smaller readings and files outside the displayed folders"))
    if allocation is not None:
        rows.append(("Other APFS storage", gb(used - allocation),
                     "Other volumes and container overhead"))
    unknown = sorted((path for path in paths if readings[path][0] is None),
                     key=lambda path: (readings[path][1] != "time limit", str(path)))
    missing = ", ".join(table_path(Path("/") / path.relative_to(directory)) for path in unknown[:2])
    remaining = f" and {len(unknown) - 2} more" if len(unknown) > 2 else ""
    if scanned is None:
        rows.append(("Folder scan", "—", "Folder readings unavailable"))
    elif allocation is not None and scanned != allocation:
        difference = allocation - scanned
        if difference > 0:
            coverage = f"{scanned / allocation:.0%} of volume allocation estimated by the folder scan"
            if unknown:
                coverage += f". Unavailable folders include {missing}{remaining}"
            rows.append(("**Unattributed volume space**", gb(difference), coverage))
        else:
            rows.append(("APFS comparison", gb(-difference), "Folder estimates exceed the volume allocation"))
    elif unknown:
        rows.append(("Unavailable folders", "—", missing + remaining))
    lines.extend(usage_table(rows))
    if buildup:
        lines += ["", "Mole buildup checks (supplemental measurements) · " + " · ".join(buildup) + "."]
    else:
        lines += ["", "Install Mole to include focused buildup checks in Usage."]
    if status != "complete" or allocation is None:
        lines.extend(["", "Folder estimates reflect the paths and times the scan could access."])
    return lines


def focused_usage(mole, folder, limit, timeout):
    path = Path(folder).expanduser().absolute()
    try:
        measurement, result = bounded_mole_scan(mole, path, monotonic() + timeout - min(0.5, timeout / 10), timeout)
    except subprocess.TimeoutExpired:
        return [f"Mole reached the {timeout}-second limit for {table_path(path)}.", "",
                *usage_table([(table_path(path), "—", "No completed reading")])]
    source = f"Mole focused scan at {local_timestamp(datetime.now(timezone.utc))}"
    status = measurement["status"]
    status = "scan completeness unreported" if status == "unmarked" else status
    total = f" · {gb(measurement['bytes'])} measured" if measurement.get("bytes") is not None else ""
    lines = [f"{source} · {table_path(path)} · {status}{total}.", ""]
    roots, nested = rank_folders(result.get("entries", []), source)
    rows = []
    for folder_path, row, parent in [*roots[:limit], *nested[:limit]]:
        size = f"{row['bytes'] / GB:.2f} GB" if row["bytes"] is not None else "—"
        name = escape(" ".join(str(row["name"]).split())).replace("|", "&#124;")
        details = [name]
        if parent:
            details.append(f"Included in {table_path(parent)}")
        condition = {"partial": "partial", "absent": "folder absent", "unavailable": "unavailable",
                     "unmarked": "scan completeness unreported"}.get(row["status"])
        if condition:
            details.append(condition)
        rows.append((table_path(folder_path), size, " · ".join(details)))
    lines.extend(usage_table(rows or [(table_path(path), "—", "Mole returned no child folder readings")]))
    return lines


def usage(mole, folder, limit, timeout=None):
    lines = ["# What's taking up space?", "", local_timestamp(datetime.now(timezone.utc)), ""]
    timeout = timeout or USAGE_SECONDS
    lines.extend(startup_usage(limit, timeout, mole) if folder is None
                 else focused_usage(mole, folder, limit, timeout))
    lines += ["", "Want to free up space? Ask ‘What can I clean up?’"]
    text = "\n".join(lines) + "\n"
    DATA_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    atomic_write(DATA_DIR / "latest-usage.md", text.encode())
    print(text, end="")


UV_CACHE_REVIEW = "Check active uv jobs and offline environments. Pruning may require downloads and rebuilds."
CANDIDATE_CACHES = (
    (".gradle/caches", "Check active builds and offline dependencies. Gradle may need to download them again."),
    (".npm/_cacache", "Check ongoing installs and offline package needs. npm may need to download packages again."),
    ("Library/Developer/Xcode/DerivedData", "Check which projects are idle. Xcode must rebuild removed output."),
    ("Library/Caches/uv", UV_CACHE_REVIEW),
    (".cache/uv", UV_CACHE_REVIEW),
)
CANDIDATE_TABLE = "| Last activity | Candidate | Size | Evidence | How to free it |"


class Candidate(NamedTuple):
    path: Path
    date: Optional[float]
    source: str
    shown: str
    evidence: str
    action: str
    allocated: int = 0
    status: str = "unknown"


def candidate_date(path, runner, written=None):
    output = candidate_probe(
        runner, ["/usr/bin/mdls", "-raw", "-name", "kMDItemLastUsedDate", str(path)], 1)
    if output:
        try:
            return datetime.strptime(output.strip(), "%Y-%m-%d %H:%M:%S %z").timestamp(), "Recorded use"
        except ValueError:
            pass
    return written, "File write" if written is not None else "Unknown"


def candidate_probe(operation, *args, **kwargs):
    try:
        return operation(*args, **kwargs)
    except (OSError, subprocess.SubprocessError, ValueError, TypeError, KeyError, AttributeError, RuntimeError):
        return None


def candidate_open_paths(runner):
    argv = ["/usr/sbin/lsof", "-nP", "-a", "-u", str(os.getuid()), "-F0n"]
    output = runner(argv, 5)
    paths = {Path("/" + field.removeprefix("n/System/Volumes/Data/")
                  if field.startswith("n/System/Volumes/Data/") else field[1:])
             for item in output.split("\0") if (field := item.lstrip("\n")).startswith("n/")}
    return paths or None


def candidate_cache(mole, path, deadline, action, now):
    try:
        info = path.lstat()
    except FileNotFoundError:
        return ()
    if not stat.S_ISDIR(info.st_mode) or path.resolve() != path or info.st_mtime > now - 30 * 86400:
        return ()
    size, _ = bounded_mole_scan(mole, path, deadline, 20)
    amount = size["bytes"] or 0
    if size["bytes"] is None:
        return None
    if amount < GB // 5:
        return ()
    status = {"complete": "Mole measured", "partial": "Mole partial reading",
              "unmarked": "Mole coverage unreported"}[size["status"]]
    shown = ("At least " if size["status"] == "partial" else "") + gb(amount)
    return Candidate(path, info.st_mtime, "Directory write", shown, status, action, amount, size["status"])


def candidate_installers(deadline, runner, now, ranked=False):
    directory = HOME_DIR / "Downloads"
    if directory.resolve() != directory:
        return []
    try:
        entries = os.scandir(directory)
    except FileNotFoundError:
        return []
    files = []
    with entries:
        for entry in entries:
            if monotonic() >= deadline:
                break
            path = Path(entry.path)
            if path.suffix.lower() not in {".dmg", ".pkg", ".xip"}:
                continue
            info = candidate_probe(entry.stat, follow_symlinks=False)
            if not info or not stat.S_ISREG(info.st_mode) or info.st_blocks * 512 < GB // 10:
                continue
            if ranked and info.st_mtime > now - 30 * 86400:
                continue
            files.append((path, info))
    selected = sorted(files, key=lambda item: (item[1].st_mtime, str(item[0])))[:12]
    if ranked:
        # Alternate the two shortlists so even a short deadline can reach large downloads.
        largest = sorted(files, key=lambda item: (-item[1].st_blocks, item[1].st_mtime, str(item[0])))[:12]
        mixed = {path: info for pair in zip(largest, selected) for path, info in pair}
        selected = list(mixed.items())[:12]
    rows = []
    for path, info in selected:
        if monotonic() >= deadline:
            break
        date, source = candidate_date(path, runner, info.st_mtime)
        if date is not None and date <= now - 30 * 86400:
            amount = info.st_blocks * 512
            rows.append(Candidate(path, date, source, gb(amount), "Installer file, allocated size",
                                  "Check re-download access and eject any mounted image before moving to Trash.",
                                  amount, "complete"))
    return rows


def candidate_apps(deadline, runner, now, directories, ranked=False, timed_out=None):
    dated = []
    metadata_deadline = min(deadline, monotonic() + 12)
    for directory in directories:
        if not directory.is_dir() or directory.resolve() != directory:
            continue
        with os.scandir(directory) as entries:
            for entry in entries:
                if monotonic() >= metadata_deadline:
                    if timed_out is not None:
                        timed_out.set()
                    break
                path = Path(entry.path)
                if path.suffix != ".app" or not entry.is_dir(follow_symlinks=False):
                    continue
                if ranked:
                    info = candidate_probe(entry.stat, follow_symlinks=False)
                    if not info or info.st_mtime > now - 90 * 86400:
                        continue
                date, _ = candidate_date(path, runner)
                if date is not None and date <= now - 90 * 86400:
                    dated.append((date, path))
    rows = []
    # A bundle directory's own block count cannot predict its contents. Measure
    # eligible bundles within the shared deadline before selecting the largest.
    for date, path in (dated if ranked else sorted(dated)[:8]):
        if monotonic() >= deadline:
            break
        size = candidate_probe(triage_folder, path, lambda argv: runner(argv, 3))
        if not size or (size["bytes"] or 0) < GB // 2:
            continue
        partial = size["status"] == "partial"
        shown = ("At least " if partial else "") + gb(size["bytes"])
        evidence = {"partial": "Partial bundle measurement", "complete": "Measured app bundle"}.get(
            size["status"], "Bundle coverage unreported")
        rows.append(Candidate(path, date, "Recorded use", shown, evidence,
                              "Preview uninstall and check data, license and reinstall access.",
                              size["bytes"], size["status"]))
    return rows


def quick_build_measure(path, cutoff, deadline):
    """Count allocated blocks and newest write in one pass. Writes cannot establish last read."""
    seen = set()
    device = HOME_DIR.stat().st_dev

    def visit(name, parent=None, depth=0):
        if monotonic() >= deadline or depth > 64:
            raise TimeoutError
        fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
        try:
            info = os.fstat(fd)
            if info.st_dev != device:
                raise OSError("Different volume")
            amount, newest = info.st_blocks * 512, info.st_mtime
            if newest > cutoff:
                return None
            with os.scandir(fd) as entries:
                for entry in entries:
                    if monotonic() >= deadline:
                        raise TimeoutError
                    child = entry.stat(follow_symlinks=False)
                    if child.st_mtime > cutoff:
                        return None
                    if stat.S_ISDIR(child.st_mode):
                        result = visit(entry.name, fd, depth + 1)
                        if result is None:
                            return None
                        size, written = result
                        amount += size
                        newest = max(newest, written)
                    else:
                        newest = max(newest, child.st_mtime)
                        if child.st_nlink == 1 or child.st_ino not in seen:
                            amount += child.st_blocks * 512
                            if child.st_nlink > 1:
                                seen.add(child.st_ino)
            return (amount, newest) if os.fstat(fd).st_mtime == info.st_mtime else None
        finally:
            os.close(fd)

    return visit(path)


def quick_build_outputs(deadline, now):
    """Only local build outputs qualify. Preserve downloaded packages and device state."""
    rows, incomplete = [], False
    targets = [("Gradle", HOME_DIR / ".gradle/caches/build-cache-1")]
    derived = HOME_DIR / "Library/Developer/Xcode/DerivedData"
    try:
        if derived.resolve(strict=True) == derived:
            with os.scandir(derived) as projects:
                for project in projects:
                    if monotonic() >= deadline or len(targets) > 24:
                        incomplete = True
                        break
                    if project.is_dir(follow_symlinks=False):
                        targets.append(("Xcode", Path(project.path) / "Build"))
    except FileNotFoundError:
        pass
    except (OSError, RuntimeError):
        incomplete = True
    for kind, path in targets:
        if monotonic() >= deadline:
            return rows, True
        try:
            if path.resolve(strict=True) != path or not stat.S_ISDIR(path.lstat().st_mode):
                continue
        except FileNotFoundError:
            continue
        except (OSError, RuntimeError):
            incomplete = True
            continue
        try:
            result = quick_build_measure(path, now - 14 * 86400, min(deadline, monotonic() + 2))
        except OSError:
            incomplete = True
            continue
        if result and result[0] > GB // 10:
            rows.append({"path": path, "bytes": result[0], "last_write": result[1],
                         "kind": kind, "status": "complete"})
    return rows, incomplete


def candidate_usage_context(now):
    path = DATA_DIR / "latest-usage.md"
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or not 0 <= now - info.st_mtime <= 15 * 60:
        return None
    with path.open() as report:
        summary = re.search(r"\*\*Startup disk\*\* · ([0-9.]+ [KMGT]?B) total",
                            report.read(1024))
    if summary:
        recorded = local_timestamp(datetime.fromtimestamp(info.st_mtime, timezone.utc))
        return f"Recent Usage recorded {summary[1]} total at {recorded}."
    return None


def candidate_table_path(path):
    shown = f"~/{path.relative_to(HOME_DIR)}" if path.is_relative_to(HOME_DIR) else str(path)
    shown = "".join(
        "\\\\" if char == "\\" else char.encode("unicode_escape").decode("ascii")
        if not char.isprintable() else char
        for char in shown
    ).replace("|", r"\x7c").replace("`", r"\x60")
    shown = re.sub(r" {2,}| $", lambda match: r"\x20" * len(match[0]), shown)
    return f"`{shown}`"


def candidate_activity(row):
    if row.date is None:
        return "Unknown"
    return f"{datetime.fromtimestamp(row.date).date()} · {row.source.lower()}"


def candidate_line(row):
    return (f"| {candidate_activity(row)} | {candidate_table_path(row.path)} | {row.shown} | "
            f"{row.evidence} | {row.action} |")


def ranked_candidate_lines(rows, docker, open_check):
    priority, verify = [], []
    for row in rows:
        if (open_check and row.source == "Recorded use" and row.date is not None
                and row.status == "complete" and row.allocated > 0):
            priority.append(row)
        else:
            verify.append(row)
    priority.sort(key=lambda row: (row.path.suffix == ".app", -row.allocated, row.date, str(row.path)))
    lines = ["", "## Priority review", "",
             "Installers first (30+ days), then apps (90+ days). Largest measured items first within each group.",
             "", CANDIDATE_TABLE, "| --- | --- | ---: | --- | --- |"]
    lines.extend(candidate_line(row) for row in priority[:3])
    if not priority:
        lines.append("| — | No reliable recommendation | — | Insufficient evidence | Check a specific folder. |")
    if verify or docker:
        lines += ["", "## Needs verification", ""]
        verify.sort(key=lambda row: (-row.allocated, str(row.path)))
        for row in verify[:2 if docker else 3]:
            if not open_check:
                reason = "Check whether it is in use. "
            elif row.status != "complete":
                reason = "Verify the full size. "
            elif row.source == "File write":
                reason = "Check recent use. "
            else:
                reason = ""
            lines.append(f"- {candidate_table_path(row.path)} · {row.shown} · {candidate_activity(row)} · "
                         f"{row.evidence}. {reason}{row.action}")
        if docker:
            lines.append(f"- Docker Desktop build cache · Docker estimates {docker[1]} reclaimable inside Docker. "
                         "Check individual layers for recent use and sharing. Future builds may need downloads.")
    lines += ["", "The scan samples up to 12 installers by size and age. Recorded use can be incomplete. "
              "Write dates alone do not establish use. Measured sizes are not guaranteed savings."]
    return lines


def quick_brew(runner):
    """Return only the Homebrew dry-run estimate and number of preview rows."""
    brew = shutil.which("brew")
    if not brew:
        return {"status": "unavailable", "bytes": None, "count": 0, "note": "Homebrew was not found."}
    env = dict(os.environ, HOMEBREW_NO_AUTO_UPDATE="1", HOMEBREW_NO_ANALYTICS="1", HOMEBREW_NO_COLOR="1")
    try:
        output = runner([brew, "cleanup", "--dry-run"], 15, env)
    except (OSError, subprocess.SubprocessError):
        return {"status": "unavailable", "bytes": None, "count": 0, "note": "Homebrew preview failed or timed out."}

    # Homebrew omits the total for an empty preview. Never add up the
    # individual rows, which can include file counts and overlapping paths.
    if not output.strip():
        return {"status": "complete", "bytes": 0, "count": 0, "note": "Homebrew listed no cleanup items."}
    lines = output.strip().splitlines()
    count = sum(line.startswith(("Would remove:", "Would remove (", "Would prune ")) for line in lines)
    summary = re.fullmatch(
        r"(?:==> )?This operation would free approximately ([0-9]{1,12}(?:\.[0-9]+)?) *([KMGT]?B) of disk space\.",
        lines[-1])
    if not summary or any("would free approximately" in line for line in lines[:-1]):
        return {"status": "partial", "bytes": None, "count": count, "note": "Verify the Homebrew dry-run total."}
    scale = {"B": 1, "KB": 1000, "MB": 10**6, "GB": GB, "TB": 10**12}
    return {"status": "complete", "bytes": round(float(summary[1]) * scale[summary[2]]), "count": count,
            "note": "Review outdated downloads and old versions. Keep anything needed for rollback or offline use."}


def quick_runtimes(runner, now, background=False):
    """Only flag a superseded iOS image with an explicit empty device inventory."""
    tool = ["/usr/bin/xcrun", "simctl"]
    output = None
    if not background:
        try:
            output = runner(tool + ["runtime", "list", "-j"], 5)
        except (OSError, subprocess.CalledProcessError):
            pass
    if output is None:
        # xcode-select can point to CommandLineTools even when Xcode is installed.
        fallback = "/Library/Developer/PrivateFrameworks/CoreSimulator.framework/Versions/A/Resources/bin/simctl"
        runner(["/usr/bin/codesign", "-v", "-R=anchor apple", fallback], 3)
        tool = [fallback]
        output = runner(tool + ["runtime", "list", "-j"], 5)
    images = json.loads(output)
    devices = json.loads(runner(tool + ["list", "devices", "-j"], 5))["devices"]
    if not isinstance(images, dict) or not isinstance(devices, dict):
        raise ValueError("Incomplete simulator inventory")
    ready = []
    for identifier, image in images.items():
        if image.get("platformIdentifier") != "com.apple.platform.iphonesimulator" or image.get("state") != "Ready":
            continue
        if (not re.fullmatch(r"[0-9]{1,3}(?:\.[0-9]{1,3}){1,2}", image["version"])
                or not re.fullmatch(r"[a-zA-Z0-9]+", image["build"])
                or not re.fullmatch(r"com\.apple\.CoreSimulator\.SimRuntime\.iOS-[0-9-]+", image["runtimeIdentifier"])
                or image["identifier"] != identifier or str(UUID(identifier)) != identifier.lower()):
            raise ValueError("Invalid runtime metadata")
        version = tuple(map(int, image["version"].split(".")))
        ready.append((version + (0,) * (3 - len(version)), image))
    rows = []
    for version, image in ready:
        key = image["runtimeIdentifier"]
        if (image.get("deletable") is not True or devices.get(key) != [] or not image.get("lastUsedAt")
                or not any(other > version and newer["runtimeIdentifier"] != key for other, newer in ready)):
            continue
        last = datetime.fromisoformat(image["lastUsedAt"].replace("Z", "+00:00"))
        size = image.get("sizeBytes")
        if (last.tzinfo is not None and last.timestamp() <= now - 90 * 86400
                and type(size) is int and size > 0):
            rows.append((size, last.date(), image["version"], image["build"], image["identifier"]))
    return sorted(rows, reverse=True)


def quick_size(amount):
    for unit, scale in (("GB", GB), ("MB", 10**6), ("KB", 1000)):
        if amount >= scale:
            return f"{amount / scale:.2f}".rstrip("0").rstrip(".") + " " + unit
    return f"{amount} B"


def goal_gb(text):
    """Use exact decimal GB. Reject negative, non-finite and ambiguous inputs."""
    if not re.fullmatch(r"[0-9]{1,7}(?:\.[0-9]{1,9})?", text):
        raise argparse.ArgumentTypeError("Use positive decimal GB, e.g. 10 or 0.5")
    whole, _, fraction = text.partition(".")
    amount = int(whole) * GB + int(fraction.ljust(9, "0"))
    if not amount:
        raise argparse.ArgumentTypeError("The space goal must be positive")
    return amount


def fixed_goal(reading, target=None, more=None, goal=None):
    """A read-only plan carries its own baseline, even across multiple actions."""
    if goal is None:
        if target is None and more is None:
            return None
        opened = reading["available_bytes"]
        end = target if target is not None else opened + more
        return f"{reading['device']}:{int(datetime.fromisoformat(reading['at']).timestamp())}:{opened}:{end}"
    if not re.fullmatch(r"\d{1,20}(?::\d{1,20}){3}", goal):
        raise ValueError("Use the fixed --goal value printed by quick")
    device, _, _, end = map(int, goal.split(":"))
    if device != reading["device"] or end <= 0:
        raise ValueError("Goal unavailable or startup volume changed. Start a fresh review.")
    return goal


def goal_gap(goal, reading):
    fixed_goal(reading, goal=goal)
    return max(0, int(goal.split(":")[-1]) - reading["available_bytes"])


def goal_summary(goal, reading):
    gap = goal_gap(goal, reading)
    target = int(goal.split(":")[-1])
    return (f"Target {quick_size(target)} · " +
            (f"{quick_size(gap)} still needed" if gap else "Goal reached. Stop here."))


def quick_trash(deadline):
    return allocated_folder(HOME_DIR / ".Trash", startup_volume().stat().st_dev, deadline, 4)


def quick_choices(results, gap=None, offline=False, protected=()):
    """Keep native estimates distinct from measured files and from irreversible decisions."""
    brew = results.get("Homebrew")
    builds, incomplete = results["Build outputs"] or ([], False)
    opened = results["Open files"]
    rows = []
    if opened:
        busy = set(opened)
        for path in opened:
            busy.update(path.parents)
        for item in builds:
            if item["path"] not in busy and item["status"] == "complete":
                rows.append(Candidate(item["path"], item["last_write"], "Newest write", quick_size(item["bytes"]),
                                      item["kind"] + " local output", "Verify the project is idle. Next build may be slower.",
                                      item["bytes"], "complete"))
        if not offline and not protected:
            rows.extend(row for row in results.get("Installers") or [] if row.path not in busy
                        and row.source == "Recorded use" and row.status == "complete" and row.date is not None)

    rows = [row for row in rows if not any(row.path.is_relative_to(path) or path.is_relative_to(row.path)
                                           for path in protected)]
    rows.sort(key=lambda item: (-item.allocated, item.date, str(item.path)))
    threshold = GB // 4
    substantial = [row for row in rows if row.allocated >= threshold]
    small = len(rows) - len(substantial)
    brew_size = brew.get("bytes") if brew and brew["status"] == "complete" else None
    useful_brew = bool(brew_size and not offline and not protected and
                       (brew_size >= threshold or gap is not None and brew_size >= gap))
    trash = results.get("Trash") or (None, "unavailable")
    runtimes = results.get("iOS runtimes")
    if substantial:
        best = substantial[0]
        category = "installer" if best.source == "Recorded use" else best.evidence
        next_step = f"Review {category} ({best.shown}). Verify ownership and activity first."
    elif useful_brew:
        next_step = f"Review Homebrew's {quick_size(brew_size)} estimate and rollback needs."
    elif trash[0] is not None and trash[0] >= threshold and trash[1] == "complete":
        next_step = "Review Trash in Finder. Emptying it is permanent."
    elif runtimes and not offline and not protected:
        next_step = f"Check tests and other users before considering the iOS {runtimes[0][2]} runtime."
    elif trash[1] != "complete":
        next_step = "Check the aggregate Trash size with Get Info in Finder."
    elif "Installers" in results and results["Installers"] is None and not offline:
        next_step = "Verify whether Downloads is accessible for an installer review."
    elif not opened:
        next_step = "Retry the open-file check before considering local build output."
    else:
        next_step = "Inspect one growing folder from recent Usage, if available. No further low-impact lead verified."

    lines = []
    if not substantial and not useful_brew:
        lines.append("No substantial low-impact option verified in this pass.")
    lines += [f"**Next review** · {next_step}", "", *usage_review(trash, runtimes)]
    if runtimes:
        lines.append("Reinstallation may require a download or be unavailable. Keep simulator devices intact.")
        lines.extend(f"- iOS {version} ({build}) · runtime ID {uid}" for _, _, version, build, uid in runtimes)
    if offline or protected:
        lines.append("Keep downloads, old versions and runtime images. Check all offline needs before rebuilding.")
    if substantial:
        lines += ["", "## Check first · measured sizes", "", CANDIDATE_TABLE, "| --- | --- | ---: | --- | --- |"]
        lines.extend(candidate_line(item) for item in substantial[:3])
    elif not opened:
        lines.append("Open-file checks unavailable. Withholding build and installer suggestions.")
    if brew:
        if brew["status"] == "complete":
            summary = (f"**Homebrew estimate · {quick_size(brew_size)}** · {brew['count']} preview rows. "
                       + brew["note"])
            lines += ["", summary if useful_brew else "Detail only · " + summary]
        else:
            lines += ["", "Homebrew estimate unknown. " + brew["note"]]
    if small:
        lines.append(f"Details · {small} smaller measured items below 250 MB.")
    missing = [key for key, value in results.items() if value is None]
    if missing:
        lines.append("Unavailable checks · " + ", ".join(missing) + ".")
    if "Installers" in missing:
        lines.append("Check access to Downloads. Other checks ran independently.")
    if incomplete:
        lines.append("Some build checks were incomplete.")
    lines += ["", "Sizes are not guaranteed savings. Verify exact targets and get approval before any removal."]
    return lines, next_step


def quick_probes(deadline, background=False):
    now = datetime.now(timezone.utc).timestamp()

    def runner(argv, limit, env=None):
        return probe_command(argv, deadline, limit, env)

    with ThreadPoolExecutor(max_workers=6) as pool:
        jobs = {
            "Build outputs": pool.submit(candidate_probe, quick_build_outputs, deadline, now),
            "Open files": pool.submit(candidate_probe, candidate_open_paths, runner),
        }
        if not background:
            jobs.update({
                "Homebrew": pool.submit(candidate_probe, quick_brew, runner),
                "Installers": pool.submit(candidate_probe, candidate_installers, deadline, runner, now, True),
                "Trash": pool.submit(candidate_probe, quick_trash, deadline),
            })
        # Avoid prompting for developer tools from a LaunchAgent.
        if not background or Path("/Library/Developer/PrivateFrameworks/CoreSimulator.framework").is_dir():
            jobs["iOS runtimes"] = pool.submit(candidate_probe, quick_runtimes, runner, now, background)
        results = {key: job.result() for key, job in jobs.items()}
    if background:
        results["Trash"] = (None, "foreground only")
        results.setdefault("iOS runtimes", None)
    return results


def quick_space(timeout, target=None, more=None, goal=None, offline=False, protected=()):
    deadline = monotonic() + timeout - min(0.5, timeout / 10)
    reading = candidate_probe(filesystem_space)
    if not reading and any(arg is not None for arg in (target, more, goal)):
        raise ValueError("Startup capacity unavailable. Cannot evaluate a goal.")
    goal = fixed_goal(reading, target, more, goal)
    lines = ["# Free space quickly", "",
             f"**{gb(reading['available_bytes'])} available** on the startup disk."
             if reading else "Startup disk free space is unavailable."]
    gap = None
    if goal:
        gap = goal_gap(goal, reading)
        lines.append(goal_summary(goal, reading))
        if not gap:
            print("\n".join(lines + ["No scan or cleanup needed."]))
            return
    lines += ["", "Read-only preview. No files were removed.", ""]
    excluded = tuple(Path(name).expanduser().resolve() for name in protected)
    results = quick_probes(deadline)
    choices, _ = quick_choices(results, gap, offline, excluded)
    lines.extend(choices)
    if monotonic() >= deadline:
        lines.append("Some checks were incomplete. Try a named target or a longer timeout.")
    if goal:
        lines.append(f"Keep this fixed goal for subsequent checks · --goal {goal}")
    print("\n".join(lines))


def cleanup_candidates(mole, timeout, ranked=False):
    now = datetime.now(timezone.utc).timestamp()
    deadline = monotonic() + timeout - min(0.5, timeout / 10)
    timed_out = Event()

    def runner(argv, limit):
        try:
            return probe_command(argv, deadline, limit)
        except subprocess.TimeoutExpired:
            timed_out.set()
            raise

    def docker_runner(argv, env):
        return probe_command(argv, deadline, 5, env)

    results = {}
    with ThreadPoolExecutor(max_workers=8) as pool:
        jobs = {
            "Open files": pool.submit(candidate_probe, candidate_open_paths, runner),
            "Installers": pool.submit(candidate_probe, candidate_installers, deadline, runner, now, ranked),
            "Docker": pool.submit(candidate_probe, docker_cache, docker_runner),
            "Apps": pool.submit(candidate_probe, candidate_apps, deadline, runner, now,
                                (Path("/Applications"), HOME_DIR / "Applications"), ranked, timed_out),
        }
        if mole:
            for location, action in CANDIDATE_CACHES:
                path = HOME_DIR / location
                jobs[location] = pool.submit(candidate_probe, candidate_cache, mole, path, deadline, action, now)
        for key, job in jobs.items():
            results[key] = job.result()

    free = candidate_probe(startup_available)
    lines = ["# What can I clean up?", "",
             f"**{gb(free)} available** on the startup disk." if free is not None
             else "Startup disk free space is unavailable."]
    context = candidate_probe(candidate_usage_context, now)
    if context:
        lines.append(context)
    open_paths = results["Open files"]
    rows = (results["Installers"] or []) + (results.get("Apps") or [])
    rows += [results[location] for location, _ in CANDIDATE_CACHES if results.get(location)]
    busy = set(open_paths or ())
    for item in open_paths or ():
        busy.update(item.parents)
    rows = [Candidate(*row) for row in rows if row[0] not in busy]
    docker = results["Docker"]
    if docker and estimate_rank(docker[1]) != 0:
        docker = None
    if ranked:
        lines += ranked_candidate_lines(rows, docker, open_paths is not None)
    else:
        lines += ["", CANDIDATE_TABLE, "| --- | --- | ---: | --- | --- |"]
        rows.sort(key=lambda row: (row.source != "Recorded use", row.date is None, row.date or 0, str(row.path)))
        lines.extend(candidate_line(row) for row in rows[:10])
        if docker:
            lines.append(f"| Unknown | Docker Desktop build cache | {docker[1]} | Docker estimates reclaimable · {docker[0]} total | "
                         "Review unused build cache in Docker after builds finish. |")
        if not rows and not docker:
            lines.append("| — | No candidates surfaced in this pass | — | Limited to supported checks | "
                         "Ask about a specific folder, app, or simulator. |")
        lines += ["", "Recorded use comes first, followed by filesystem writes and unknown dates. "
                  "A write date or missing date cannot establish last use.",
                  "Measured sizes and bundle estimates describe what is present. Reclaimable space is labeled separately."]
    if open_paths is None:
        lines.append("The open-file check was unavailable. Verify a target is idle before any cleanup.")
    incomplete = [key for key in jobs if key not in {"Open files", "Docker"} and results[key] is None]
    if incomplete:
        lines.append("Unavailable checks · " + ", ".join(incomplete) + ".")
    if not mole:
        lines.append("Mole was unavailable for cache scans.")
    if results["Docker"] is None and shutil.which("docker"):
        lines.append("Docker Desktop did not return a build-cache estimate.")
    if monotonic() >= deadline:
        lines.append("The shared scan budget was reached. Ask about a named target for more detail.")
    elif ranked and timed_out.is_set():
        lines.append("Some probes timed out. The shortlist may be incomplete.")
    print("\n".join(lines))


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
        "# is-clean-my-mac cleanup review", "", today, "",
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


def measure(phase, batch, estimate=None, folder_size=None, paths=(), wait=0, goal=None):
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9-]{0,63}", batch):
        raise ValueError("Batch name must be 1–64 letters, digits or hyphens")
    if any(value is not None and value < 0 for value in (estimate, folder_size)):
        raise ValueError("Byte counts must be nonnegative")
    if goal and phase != "before":
        raise ValueError("Pass the original --goal only to measure before")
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
            if goal is not None and not goal_gap(goal, before):
                raise ValueError("Goal reached. Stop here. No cleanup batch started.")
            targets = list(dict.fromkeys(os.path.abspath(Path(path).expanduser()) for path in paths))
            state["pending"] = {"batch": batch, "before": before,
                                "estimated_reclaimable_bytes": estimate, "folder_bytes": folder_size,
                                "paths": targets}
            result = f"{batch} · before {gb(before['available_bytes'])}"
            if goal:
                state["pending"]["goal"] = goal
                result += " · " + goal_summary(goal, before)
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
            if receipt.get("goal"):
                result += " · " + goal_summary(receipt["goal"], later)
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
                if pending.get("goal"):
                    result += " · " + goal_summary(pending["goal"], after)
            else:
                result = f"{batch} · pending measurement cancelled"
            state["pending"] = None
        atomic_write(filename, json.dumps(state, indent=2).encode())
        print(result)


def macos_mole_version(output):
    details = output.splitlines()
    version = next((line for line in details if line.startswith("Mole version ")), None)
    if version is None or not any(line.startswith("macOS:") for line in details):
        raise ValueError("is-clean-my-mac requires the macOS edition of Mole")
    return version


def startup_volume():
    data_volume = Path("/System/Volumes/Data")
    return data_volume if data_volume.is_mount() else Path("/")


def startup_available():
    volume = os.statvfs(startup_volume())
    return volume.f_bavail * volume.f_frsize


def probe_command(argv, deadline, timeout=TRIAGE_SECONDS, env=None):
    if deadline <= monotonic():
        raise subprocess.TimeoutExpired(argv, 0)
    # File capture avoids waiting for a descendant to close an inherited pipe.
    with TemporaryFile() as output:
        with subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=output,
                              stderr=subprocess.DEVNULL, env=env, start_new_session=True) as process:
            try:
                status = process.wait(timeout=max(0, min(timeout, deadline - monotonic())))
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                raise
        output.seek(0)
        text = output.read().decode("utf-8", errors="replace")
        if status:
            raise subprocess.CalledProcessError(status, argv, output=text)
        return text


def triage_folder(path, runner):
    try:
        info = path.lstat()
    except FileNotFoundError:
        return {"bytes": 0, "status": "absent"}
    if not stat.S_ISDIR(info.st_mode):
        raise ValueError("Expected a real directory")
    status = "complete"
    try:
        measurement = runner(["/usr/bin/du", "-skx", "-P", str(path)])
    except subprocess.CalledProcessError as error:
        measurement, status = error.output or "", "partial"
    size, tab, name = measurement.partition("\t")
    if tab and size.isdecimal() and name == str(path) + "\n":
        return {"bytes": int(size) * 1024, "status": status}
    raise ValueError("Unexpected folder measurement")


def urgent_report(mole, free, deadline, background=False):
    # Reserve time at the end for process cleanup, report formatting and notification.
    budget = max(0, deadline - monotonic())
    probe_deadline = deadline - min(2, budget / 5)

    def runner(argv, timeout=TRIAGE_SECONDS, env=None):
        return probe_command(argv, probe_deadline, timeout, env)

    def reader(argv, timeout=TRIAGE_SECONDS):
        return json.loads(runner(argv, timeout))

    def simulator():
        path = WATCHED["Simulator devices"]
        return scan(mole, path, reader=reader) if mole else (triage_folder(path, runner), {})

    def cache():
        used, reclaimable = docker_cache(runner)
        amount, unit = re.fullmatch(r"(\d+(?:\.\d+)?)\s*([KMGT]?B)(?:\s*\([0-9.]+%\))?",
                                    reclaimable, re.I).groups()
        size = int(float(amount) * 1000 ** ("B", "KB", "MB", "GB", "TB").index(unit.upper()))
        return {"bytes": size, "status": f"Reclaimable in Docker · {used} total build cache"}

    labels = ("Xcode simulator devices", "CI workspace", "Home Git directory", "Docker build cache")
    with ThreadPoolExecutor(max_workers=6) as pool:
        highlights = pool.submit(quick_probes, min(probe_deadline, monotonic() + 19), background)
        jobs = {
            "inventory": pool.submit(inventory, reader),
            labels[0]: pool.submit(simulator),
            labels[1]: pool.submit(triage_folder, HOME_DIR / "gitlab-ci-shared", runner),
            labels[2]: pool.submit(triage_folder, WATCHED["Home Git database"], runner),
            labels[3]: pool.submit(cache),
        }
        results = {}
        for name, job in jobs.items():
            try:
                results[name] = job.result()
            except subprocess.TimeoutExpired:
                results[name] = {"bytes": None, "status": "Timed out"}
            except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError, AttributeError):
                results[name] = {"bytes": None, "status": "Unavailable"}

    devices = results.pop("inventory")
    measured_simulator = results[labels[0]]
    details = {}
    if isinstance(measured_simulator, tuple):
        results[labels[0]], details = measured_simulator
    rows = []
    for label, measurement in sorted(results.items(), key=lambda item: -(item[1]["bytes"] or 0)):
        size = measurement["bytes"]
        status = {"complete": "Measured", "partial": "Partial lower bound",
                  "unmarked": "Mole scan completeness unreported",
                  "absent": "Folder absent", "unavailable": "Unavailable"}.get(
                      measurement["status"], measurement["status"])
        rows.append((label, gb(size) if size is not None else "—", status))
    choices, _ = quick_choices(highlights.result())
    heading = "Urgent" if free < URGENT_FREE else "Preview"
    lines = [f"# is-clean-my-mac · {heading} disk triage", "",
             local_timestamp(datetime.now(timezone.utc)), "",
             f"**{gb(free)} free** · urgent threshold below {gb(URGENT_FREE)}", "",
             *choices, "", *usage_table(rows), ""]
    if isinstance(devices, list):
        lines.extend(simulator_review(details, devices, recommend_reset=False))
    else:
        lines.append(f"Xcode simulator inventory · {devices['status'].lower()}.")
    lines += ["", "Folder sizes are measurements. Docker reports a reclaimable estimate.",
              "Review simulator UUIDs, completed CI outputs and Git ownership before approving exact removals."]
    watched = dict(zip(WATCHED, (results[labels[0]], results[labels[2]])))
    return "\n".join(lines) + "\n", watched


def publish_check(review, sample, history, history_path, notifications, deadline=None):
    now = datetime.fromisoformat(sample["at"])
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
            body = " · ".join(sample["reasons"]) + ". See the latest alert report."
            title = f"is-clean-my-mac · {sample['alert']}"
            try:
                if deadline is not None:
                    probe_command(["/usr/bin/osascript", "-e", NOTIFICATION_SCRIPT, title, body],
                                  deadline - 0.25)
                else:
                    run(["/usr/bin/osascript", "-", title, body], input_text=NOTIFICATION_SCRIPT)
                sample["notification"] = "requested"
            except (OSError, subprocess.SubprocessError):
                sample["notification"] = "failed"
    history.append(sample)
    recent = [old for old in history if now - datetime.fromisoformat(old["at"]) <= timedelta(days=45)]
    atomic_write(history_path, json.dumps(recent[-180:], indent=2).encode())
    print(review, end="")


def check(mole, notifications):
    deadline = monotonic() + TRIAGE_SECONDS
    DATA_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (DATA_DIR / "check.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        history_path = DATA_DIR / "history.json"
        history = json.loads(history_path.read_text()) if history_path.exists() else []
        scan_started_at = datetime.now(timezone.utc)
        free = startup_available()
        if free < URGENT_FREE:
            review, sizes = urgent_report(mole, free, deadline, background=notifications)
            sample = {"free": free, "sizes": sizes, "alert": "Urgent", "reasons": [f"{gb(free)} free"],
                      "at": datetime.now(timezone.utc).isoformat(),
                      "scan_started_at": scan_started_at.isoformat(), "mole": "urgent-triage"}
            publish_check(review, sample, history, history_path, notifications, deadline)
            return
        if not mole:
            raise ValueError("Mole executable not found")
        version = macos_mole_version(run([mole, "--version"]))
        sample, details, devices, objects, unavailable = collect(mole)
        now = datetime.now(timezone.utc)
        sample.update(at=now.isoformat(), scan_started_at=scan_started_at.isoformat(), mole=version)
        growth = growth_for(sample, history)
        sample["alert"], sample["reasons"] = alert_for(sample, growth, unavailable)
        review = report(sample, growth, details, devices, objects, unavailable)
        publish_check(review, sample, history, history_path, notifications)


# The opt-in monitor keeps short capacity samples separate from daily Mole history.
MONITOR_INTERVAL = 15 * 60
MONITOR_RESERVE = 50
MONITOR_URGENT = URGENT_FREE // GB


def validate_levels(reserve, urgent):
    if not 0 < urgent < reserve <= 10**6:
        raise ValueError("Choose whole GB with 0 < urgent < reserve <= 1000000")


def monitor_profile(config, runtime):
    """Recognize only this installer's interval job. Leave other agents untouched."""
    args = config.get("ProgramArguments")
    if (config.get("Label") != LABEL or config.get("StartInterval") != MONITOR_INTERVAL
            or "StartCalendarInterval" in config or not isinstance(args, list) or len(args) != 10
            or not all(isinstance(value, str) for value in args)
            or args[1:6] != ["-B", str(runtime), "monitor", "sample", "--reserve-gb"]
            or args[7] != "--urgent-gb" or args[9] != "--notify"):
        raise ValueError("Unrecognized monitor. Review the LaunchAgent before changing it.")
    levels = int(args[6]), int(args[8])
    validate_levels(*levels)
    return levels


def monitor_config():
    plist = HOME_DIR / "Library/LaunchAgents" / f"{LABEL}.plist"
    if not plist.exists():
        return None
    if plist.is_symlink() or not plist.is_file():
        raise ValueError("Review the LaunchAgent file")
    config = plistlib.loads(plist.read_bytes())
    if not isinstance(config, dict):
        raise ValueError("Invalid LaunchAgent configuration")
    if "StartInterval" in config:
        return monitor_profile(config, DATA_DIR / "disk_watch.py")
    return ()


def monitor_state():
    path = DATA_DIR / "monitor.json"
    return json.loads(path.read_text()) if path.exists() else {}


def monitor_status(verify=False):
    levels = monitor_config()
    if not levels:
        return "15-minute monitor off. " + ("Daily checks configured." if levels == () else "On demand.")
    reserve, urgent = levels
    state = monitor_state()
    mode = "configured"
    if verify:
        registered = candidate_probe(run, ["/bin/launchctl", "print", f"gui/{os.getuid()}/{LABEL}"], 3)
        mode = "loaded" if registered is not None else "configured, registration unverified"
    last = state.get("last")
    status = f"15-minute monitor {mode} · reserve {reserve} GB · urgent below {urgent} GB."
    if state.get("paused"):
        status += " Paused. Use monitor resume."
    else:
        status += " Use monitor pause to pause."
    if last:
        status += f"\nLast reading · {local_timestamp(datetime.fromtimestamp(last['at'], timezone.utc))} · {gb(last['free'])} free."
    else:
        status += "\nNo reading recorded yet."
    if state.get("failure"):
        status += " Latest reading unavailable."
    until = state.get("snooze", 0)
    if until > datetime.now(timezone.utc).timestamp():
        status += f" Ordinary warnings snoozed until {local_timestamp(datetime.fromtimestamp(until, timezone.utc))}."
    if state.get("active"):
        status += f"\nActive incident · {state['active']}. Notification {state.get('notification', 'unknown')}."
    return status


def monitor_event(state, reading, reserve, urgent):
    """Advance one incident with comparable samples only. Return a new event, if any."""
    validate_levels(reserve, urgent)
    free, now = reading["available_bytes"], int(datetime.fromisoformat(reading["at"]).timestamp())
    if type(free) is not int or free < 0:
        raise ValueError("Invalid available byte count")
    identity = [reading["device"], reserve, urgent, "startup-bavail-v1"]
    if state.get("identity") != identity:
        state.pop("active", None)
        state.update(identity=identity, samples=[], recovery=0)
    samples = state["samples"]
    # Missed checks, clock jumps and sleep must not imply a sustained decline.
    if samples and not 0 <= now - samples[-1]["at"] <= 25 * 60:
        samples = []
        state["recovery"] = 0
    samples = [s for s in samples if now - s["at"] <= 3600]
    distinct = not samples or now - samples[-1]["at"] >= 10 * 60
    low = bool(samples and distinct and free < reserve * GB and samples[-1]["free"] < reserve * GB)
    peak = max(samples, key=lambda s: s["free"], default=None)
    rapid = bool(peak and now > peak["at"] and peak["free"] - free >= 10 * GB and free < (reserve + 10) * GB)
    point = {"at": now, "free": free}
    if not distinct:
        samples.pop()
    state.update(last=point, samples=[*samples, point][-8:])
    state.pop("failure", None)
    if free >= (reserve + 5) * GB and not rapid:
        state["recovery"] = state.get("recovery", 0) + int(distinct)
    else:
        state["recovery"] = 0
    if state["recovery"] >= 2:
        state.pop("active", None)
        state.pop("notification", None)
    active = state.get("active")
    if free < urgent * GB:
        if active == "Urgent":
            return None
        level = "Urgent"
    elif (low or rapid) and not active and now >= state.get("snooze", 0):
        level = "Rapid drop" if rapid else "Low space"
    else:
        return None
    reason = f"{quick_size(free)} free"
    if free < reserve * GB:
        reason += f" · {quick_size(reserve * GB - free)} below your {reserve} GB reserve"
    if rapid:
        reason += f" · down {quick_size(peak['free'] - free)} in {(now - peak['at']) // 60} min"
    state["active"] = level
    state["reason"] = reason
    return level, reason


def monitor_notify(level, reason, tip):
    # Only fixed category text and numbers may appear on the lock screen.
    try:
        run(["/usr/bin/osascript", "-", f"is-clean-my-mac · {level}",
             f"{reason}. {tip} Ask “Review disk alert”."], timeout=4, input_text=NOTIFICATION_SCRIPT)
        return "requested"
    except (OSError, subprocess.SubprocessError):
        return "failed"


def monitor_sample(state, reserve, urgent):
    if state.get("paused"):
        return
    try:
        reading = filesystem_space()
        event = monitor_event(state, reading, reserve, urgent)
    except (OSError, ValueError):
        state.update(samples=[], recovery=0, failure=True)
        return
    if not event:
        return
    level, reason = event
    alert = DATA_DIR / "monitor-alert.md"
    header = (f"# Disk Watch · {level}\n\n{local_timestamp(datetime.fromisoformat(reading['at']))}\n\n"
              f"**{reason}**\n\n")
    atomic_write(alert, (header + "Review in progress. Check current free space first.\n").encode())
    if level == "Urgent":
        state["notification"] = monitor_notify(level, reason, "Review Trash and idle builds.")
    # No background Finder, Downloads, protected Trash reads, Homebrew, Docker or whole-disk scan.
    probes = quick_probes(monotonic() + 19, background=True)
    choices, tip = quick_choices(probes, max(0, reserve * GB - reading["available_bytes"]))
    if level != "Urgent":
        state["notification"] = monitor_notify(level, reason, tip)
    note = ("\n\nBackground review only. Trash and installers require a foreground check. "
            "Refresh before acting. No files were removed.\n")
    atomic_write(alert, (header + "\n".join(choices) + note).encode())


def monitor_preview(scenario, reserve, urgent):
    # Synthetic times and bytes. No file reads, writes or notifications.
    fixtures = {
        "rapid": [reserve + 15, reserve + 13, reserve + 10, reserve + 4],
        "low": [reserve + 1, reserve - 1, reserve - 1],
        "urgent": [reserve, urgent - 1],
        "repeat": [reserve - 1] * 3,
        "recovered": [reserve - 1, reserve - 1, reserve + 5, reserve + 6],
    }
    state = {}
    print("Synthetic monitor preview · no notifications or changes")
    for index, free in enumerate(fixtures[scenario]):
        at = datetime(2030, 1, 1, 9, tzinfo=timezone.utc) + timedelta(minutes=index * 15)
        reading = {"device": 1, "available_bytes": free * GB, "at": at.isoformat()}
        event = monitor_event(state, reading, reserve, urgent)
        print(f"{at:%H:%M} · {free} GB free · " + (" · ".join(event) if event else "quiet"))
        if event:
            print("Example review · 3.2 GB of local build output. Verify project activity. The next build may be slower.")
    print("Active incident · " + state.get("active", "none"))


def monitor_command(args):
    if args.action == "preview":
        monitor_preview(args.scenario, args.reserve_gb, args.urgent_gb)
        return
    if args.action == "status":
        print(monitor_status(verify=True))
        return
    levels = monitor_config()
    if not levels:
        raise ValueError("15-minute monitoring is off. Request setup with --monitor to turn it on.")
    if args.action == "review":
        print(monitor_status(verify=True))
        state = monitor_state()
        current = filesystem_space()
        print(f"Current free space · {quick_size(current['available_bytes'])}")
        if state.get("active") and state.get("reason"):
            print("Recorded alert · " + state["reason"])
        reserve = levels[0] * GB
        rapid = state.get("active") == "Rapid drop" and current["available_bytes"] < reserve + 5 * GB
        if current["available_bytes"] >= reserve and not rapid:
            print("Reserve covered. Skip stale proposals.")
            return
        quick_space(20, target=reserve if current["available_bytes"] < reserve else None)
        return
    DATA_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (DATA_DIR / "monitor.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        state = monitor_state()
        if args.action == "sample":
            if not args.notify or levels != (args.reserve_gb, args.urgent_gb):
                raise ValueError("Scheduled sample requires the installed profile and --notify")
            if state.get("paused"):
                return
            monitor_sample(state, *levels)
        elif args.action == "snooze":
            state["snooze"] = int(datetime.now(timezone.utc).timestamp()) + 86400
        elif args.action == "pause":
            state.update(paused=True, samples=[], recovery=0)
        elif args.action == "resume":
            state.update(paused=False, snooze=0)
        atomic_write(DATA_DIR / "monitor.json", json.dumps(state, indent=2).encode())
    if args.action != "sample":
        print(monitor_status(verify=True))


def main():
    parser = argparse.ArgumentParser(description=__doc__, epilog=USER_MANUAL,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True, metavar="COMMAND")
    commands.add_parser("help", help="Show the user manual")
    import guardian
    guardian.add_commands(commands)
    for name in ("health", "recover", "prevent"):
        cmd = commands.add_parser(name, help="Read-only Mac " + name + " review")
        cmd.add_argument("--reserve-gb", type=int, default=150)
        cmd.add_argument("--swap-gb", type=int, default=20)
        if name == "health":
            cmd.add_argument("--watch", action="store_true", help="Repeat until interrupted")
            cmd.add_argument("--interval", type=int, default=900, metavar="SECONDS")
    quick = commands.add_parser("quick", help="Preview quick ways to free space without removing files")
    quick.add_argument("--timeout", type=int, default=20, choices=range(1, 61), metavar="SECONDS",
                       help="Shared scan budget (default 20, maximum 60)")
    goals = quick.add_mutually_exclusive_group()
    goals.add_argument("--target-free-gb", "--target", type=goal_gb, metavar="GB", help="Leave this much free")
    goals.add_argument("--free-gb", "--more", type=goal_gb, metavar="GB", help="Free this much more")
    goals.add_argument("--goal", help="Reuse the original goal from a previous preview")
    quick.add_argument("--offline", action="store_true", help="Prioritize local builds only")
    quick.add_argument("--protect", action="append", default=[], metavar="PATH", help="Exclude overlapping outputs")
    ranker = commands.add_parser("usage", help="Show startup disk totals and rank folders by size")
    ranker.add_argument("folder", nargs="?", metavar="FOLDER", help="Focus on a specific folder")
    ranker.add_argument("--limit", type=int, default=10, choices=range(1, 31),
                        metavar="COUNT", help="Largest measured folders per section (default 10)")
    ranker.add_argument("--timeout", type=int, choices=range(1, 301), metavar="SECONDS",
                        help="Shared scan budget (default 60, maximum 300)")
    candidates = commands.add_parser("candidates", help="List cleanup candidates by recorded activity")
    candidates.add_argument("--ranked", action="store_true",
                            help="Prioritize up to three large, idle installers and apps for review")
    candidates.add_argument("--timeout", type=int, default=60, choices=range(1, 301),
                            metavar="SECONDS", help="Shared scan budget (default 60, maximum 300)")
    reviewer = commands.add_parser("review", description="Make an on-demand, read-only cleanup preview")
    reviewer.add_argument("--timeout", type=int, default=60, choices=range(1, 301),
                          metavar="SECONDS", help="Limit per Mole preview (default 60)")
    checker = commands.add_parser("check", description="Measure and write a local alert report")
    checker.add_argument("--notify", action="store_true")
    triage = commands.add_parser("triage", help="Preview historical disk buildup in at most one minute")
    triage.add_argument("--timeout", type=int, default=TRIAGE_SECONDS, choices=range(1, TRIAGE_SECONDS + 1),
                        metavar="SECONDS", help="Shared wall-clock budget (default 60)")
    measurement = commands.add_parser("measure", description="Record one named batch's filesystem change")
    measurement.add_argument("phase", choices=("before", "after", "follow-up", "cancel"))
    measurement.add_argument("--batch", required=True)
    measurement.add_argument("--goal", help="Before only. Stop if this Quick goal is already met")
    measurement.add_argument("--estimated-bytes", type=int)
    measurement.add_argument("--folder-bytes", type=int)
    measurement.add_argument("--path", action="append", default=[],
                             help="Folder affected by the batch (before only, repeatable)")
    measurement.add_argument("--wait", type=int, default=0,
                             help="Seconds to wait before a follow-up reading (0–60)")
    monitor = commands.add_parser("monitor", help="Status, demo or review of opt-in capacity warnings")
    monitor.add_argument("action", nargs="?", default="status",
                         choices=("status", "review", "pause", "resume", "snooze", "sample", "preview"))
    monitor.add_argument("--scenario", default="rapid", choices=("low", "rapid", "urgent", "repeat", "recovered"))
    monitor.add_argument("--notify", action="store_true", help=argparse.SUPPRESS)
    installer = commands.add_parser("update", aliases=["install"],
                                    help="Update is-clean-my-mac from the Labs example")
    mode = installer.add_mutually_exclusive_group()
    mode.add_argument("--schedule", action="store_true", help="Enable daily checks")
    mode.add_argument("--monitor", action="store_true", help="Enable 15-minute read-only checks")
    for cmd in (installer, monitor):
        cmd.add_argument("--reserve-gb", type=int, default=MONITOR_RESERVE if cmd is monitor else None)
        cmd.add_argument("--urgent-gb", type=int, default=MONITOR_URGENT if cmd is monitor else None)
    installer.add_argument("--hour", type=int, choices=range(24), help="Schedule at this local hour")
    installer.add_argument("--plan", action="store_true", help="Show the install or update plan")
    installer.add_argument("--revision", help="Full Git commit of the reviewed checkout")
    installer.add_argument("--expect-plan", help="Apply only this previously reviewed plan fingerprint")
    for command in (installer, checker, ranker, candidates, reviewer, triage):
        command.add_argument("--mole", default="mo", help="Mole executable")

    args = parser.parse_args()
    if args.command == "help":
        status = candidate_probe(monitor_status)
        print(USER_MANUAL + "\n" + (status or "Monitor status unavailable.") + "\n", end="")
        return
    if sys.platform != "darwin":
        parser.error("This example runs on macOS")
    try:
        if args.command in ("guardian", "history", "maintenance"):
            guardian.command(sys.modules[__name__], args)
        elif args.command in ("health", "recover", "prevent"):
            import mac_health
            mac_health.review(args, startup_available, monitor_status)
        elif args.command == "monitor":
            monitor_command(args)
        elif args.command == "measure":
            measure(args.phase, args.batch, args.estimated_bytes, args.folder_bytes, args.path, args.wait, args.goal)
        elif args.command == "usage" and args.folder is None:
            usage(shutil.which(args.mole), None, args.limit, args.timeout)
        elif args.command == "quick":
            quick_space(args.timeout, args.target_free_gb, args.free_gb, args.goal, args.offline, args.protect)
        elif args.command == "candidates":
            mole = shutil.which(args.mole)
            if args.ranked:
                cleanup_candidates(mole, args.timeout, ranked=True)
            else:
                cleanup_candidates(mole, args.timeout)
        elif args.command == "triage":
            deadline = monotonic() + args.timeout
            preview, _ = urgent_report(shutil.which(args.mole), startup_available(), deadline)
            print(preview, end="")
        elif args.command == "check":
            check(shutil.which(args.mole), args.notify)
        elif args.command in ("update", "install"):
            if not Path(__file__).with_name("disk_watch_install.py").is_file():
                parser.error(f"Run {args.command} from the reviewed InnoSage Labs example checkout")
            from disk_watch_install import install

            profile = None
            if args.monitor:
                if args.hour is not None:
                    parser.error("--hour is only for the daily schedule")
                profile = (args.reserve_gb if args.reserve_gb is not None else MONITOR_RESERVE,
                           args.urgent_gb if args.urgent_gb is not None else MONITOR_URGENT)
                validate_levels(*profile)
            elif args.reserve_gb is not None or args.urgent_gb is not None:
                parser.error("Use --monitor to configure thresholds")
            install(args.mole, args.hour, args.schedule, args.plan, args.revision, args.expect_plan, profile)
        else:
            mole = shutil.which(args.mole)
            if not mole:
                parser.error("Mole executable not found")
            mole = os.path.abspath(mole)
            if args.command == "review":
                cleanup_review(mole, args.timeout)
            elif args.command == "usage":
                usage(mole, args.folder, args.limit, args.timeout)
    except BlockingIOError:
        if args.command == "check":
            print("A Disk Watch check is already running.")
        else:
            parser.exit(1, "A Disk Watch operation is already running. Retry once it finishes.\n")
    except (OSError, subprocess.SubprocessError, ValueError) as error:
        parser.exit(1, f"Disk Watch failed: {error}\n")


if __name__ == "__main__":
    main()
