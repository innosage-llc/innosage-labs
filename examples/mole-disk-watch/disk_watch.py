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
import shutil
import stat
import subprocess
import sys
from tempfile import NamedTemporaryFile
from uuid import UUID

LABEL = "co.innosage.labs.disk-watch"
GB = 10**9
HOME_DIR = Path.home()
DATA_DIR = HOME_DIR / "Library/Application Support/InnoSage Disk Watch"
SKILL_DIR = HOME_DIR / ".agents/skills/mole-disk-watch"
WATCHED = {
    "Simulator devices": HOME_DIR / "Library/Developer/CoreSimulator/Devices",
    "Home Git database": HOME_DIR / ".git",
}
NOTIFICATION_SCRIPT = """on run argv
    display notification (item 2 of argv) with title (item 1 of argv)
end run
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


def scan(mole, path):
    try:
        mode = path.lstat().st_mode
    except FileNotFoundError:
        return {"bytes": 0, "status": "absent"}, {}
    if not stat.S_ISDIR(mode):
        raise ValueError("Expected a real directory")
    result = read_json([mole, "analyze", "--json", str(path)], timeout=240)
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


def check(mole, notifications):
    DATA_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (DATA_DIR / "check.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        version = run([mole, "--version"]).strip().splitlines()
        if len(version) < 2 or not version[1].startswith("macOS:"):
            raise ValueError("Disk Watch needs the macOS edition of Mole")
        history_path = DATA_DIR / "history.json"
        history = json.loads(history_path.read_text()) if history_path.exists() else []
        sample, details, devices, objects, unavailable = collect(mole)
        now = datetime.now(timezone.utc)
        sample.update(at=now.isoformat(), mole=version[0])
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
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    installer = commands.add_parser("install", help="Install the skill and a per-user LaunchAgent")
    installer.add_argument("--hour", type=int, choices=range(24), default=9)
    checker = commands.add_parser("check", help="Measure and write a local report")
    checker.add_argument("--notify", action="store_true")
    for command in (installer, checker):
        command.add_argument("--mole", default="mo", help="Mole executable")

    args = parser.parse_args()
    if sys.platform != "darwin":
        parser.error("This example runs on macOS")
    mole = shutil.which(args.mole)
    if not mole:
        parser.error("Mole executable not found")
    try:
        if args.command == "install":
            install(os.path.abspath(mole), args.hour)
        else:
            check(os.path.abspath(mole), args.notify)
    except BlockingIOError:
        print("A Disk Watch check is already running.")
    except (OSError, subprocess.SubprocessError, ValueError) as error:
        parser.exit(1, f"Disk Watch failed: {error}\n")


if __name__ == "__main__":
    main()
