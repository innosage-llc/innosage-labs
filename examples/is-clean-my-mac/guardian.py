"""Opt-in, per-user Mac health samples. No workload control or cleanup."""
from datetime import datetime
import fcntl
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import subprocess
import sys
import time

import build_scratch as scratch
import mac_health as health

GB = 10**9
DAY = 86400
LABEL = "co.innosage.labs.mac-guardian"
PLIST = Path.home() / "Library/LaunchAgents" / (LABEL + ".plist")
DOMAIN = f"gui/{os.getuid()}"
SERVICE = DOMAIN + "/" + LABEL
INTERVAL = 900
PROTECTED = {
    "build": ("xcodebuild", "swift-frontend", "gradle", "java", "clang", "ninja", "npm", "metro"),
    "device": ("Simulator", "qemu-system", "emulator", "launchd_sim", "xctest"),
    "CI": ("gitlab-runner", "Runner.Worker", "Runner.Listener", "buildkite-agent", "jenkins"),
    "deployment": ("terraform", "kubectl", "helm", "ansible", "fastlane", "rsync", "xcrun"),
    "service": ("com.docker", "com.apple.Virtualization", "postgres", "redis-server", "mysqld",
                "node", "ollama", "nginx", "httpd", "vpnkit"),
}


def defaults(capacity, ram):
    # Warning, critical. Scale absolute limits down for smaller machines.
    return {"free": [round(capacity * .15, 2), round(capacity * .075, 2)],
            "loss": [min(20, capacity * .02), min(40, capacity * .04)],
            "swap": [min(20, ram * .2), min(50, ram * .5)],
            "events": [min(3, ram * .03), min(10, ram * .1)],
            "cpu": [85, 95], "backup_hours": [48, 168]}


def profile(args, capacity, ram):
    limits = defaults(capacity, ram)
    if args.reserve_percent is not None:
        if not 0 < args.reserve_percent < 100:
            raise ValueError("Reserve percent must be between 0 and 100")
        reserve = capacity * args.reserve_percent / 100
        limits["free"] = [reserve, reserve / 2]
    for name in limits:
        pair = getattr(args, name)
        if pair is not None:
            limits[name] = pair
        low, high = sorted(limits[name])
        if not (0 < low < high < float("inf")) or ((limits[name][0] == high) != (name == "free")):
            raise ValueError(f"Check warning and critical order for {name}")
    if limits["cpu"][1] > 100 or limits["free"][0] >= capacity:
        raise ValueError("Check CPU or free-space limits")
    return limits


def backup(now):
    destination = health.probe("/usr/bin/tmutil", "destinationinfo")
    if "No destinations configured" in destination:
        return "unconfigured", None
    if not re.search(r"(?m)^Kind\s*:", destination):
        return "unknown", None
    # Never ask Time Machine to mount a destination.
    stamp = health.probe("/usr/bin/tmutil", "latestbackup", "-t")
    match = re.search(r"\d{4}-\d{2}-\d{2}-\d{6}", stamp)
    if match:
        try:
            age = now - datetime.strptime(match[0], "%Y-%m-%d-%H%M%S").timestamp()
            if age >= 0:
                return "observed", round(age / 3600, 2)
        except ValueError:
            pass
    return "unknown", None


def leases():
    states = []
    for root in [scratch.ROOT, scratch.ROOT.with_name("InnoSage Build Scratch")]:
        try:
            states.extend(state for _, state in scratch.inventory(root))
        except (OSError, ValueError):
            states.append("unknown")
    return states.count("in use"), len(states) - states.count("in use")


def collect(watch, now):
    rows = health.processes(health.probe("/bin/ps", "-axo", "pid=,rss=,comm="))
    jobs = [key for key, prefixes in PROTECTED.items()
            if any(name.startswith(prefixes) for _, name, _ in rows)]
    if not rows:
        jobs.append("inventory unavailable")
    rss = [size for size, name, _ in rows if name == "fseventsd"]
    pressure = health.probe("/usr/sbin/sysctl", "-n", "kern.memorystatus_vm_pressure_level")
    swap = health.probe("/usr/sbin/sysctl", "-n", "vm.swapusage")
    used = health.swap_bytes(swap)
    allocated = health.swap_bytes(swap.partition("used")[0].replace("total", "used"))
    idle = re.findall(r"(\d+(?:\.\d+)?)% idle", health.probe("/usr/bin/top", "-l", "2", "-s", "1", "-n", "0"))
    status, age = backup(now)
    active, review = leases()
    boot = re.search(r"sec = (\d+)", health.probe("/usr/sbin/sysctl", "-n", "kern.boottime"))
    ram = health.probe("/usr/sbin/sysctl", "-n", "hw.memsize")
    return dict(at=now, ram=int(ram)/GB if ram.isdigit() else None, swap_allocated=None if allocated is None else allocated/GB,
                free=watch.startup_available()/GB, swap=None if used is None else used/GB,
                events=sum(rss)/GB if rss else None, cpu=round(100-float(idle[-1]), 2) if idle else None,
                pressure={"1": "normal", "2": "warning", "4": "critical"}.get(pressure, "unknown"),
                backup=status, backup_hours=age, jobs=jobs, active=active, review=review,
                boot=int(boot[1]) if boot else None)


def levels(samples, limits):
    current = samples[-1]
    recent = [s for s in samples if 0 <= current["at"] - s["at"] <= 3900
              and s["boot"] == current["boot"]]
    loss = max(s["free"] for s in recent) - current["free"]
    flags = {}
    for key, (warn, critical) in limits.items():
        values = [loss if key == "loss" else current[key]]
        if key in ("cpu", "events", "swap"):
            # Require three distinct observations at roughly quarter-hour intervals.
            window = [current]
            for row in reversed(recent[:-1]):
                delta = window[-1]["at"] - row["at"]
                if delta > 1200:
                    break
                if delta >= 720:
                    window.append(row)
                if len(window) == 3:
                    break
            if len(window) < 3:
                continue
            values = [s[key] for s in window]
        if None in values:
            continue
        value = min(values)
        if key == "free":
            value, warn, critical = -value, -warn, -critical
        if value >= warn:
            flags[key] = 2 if value >= critical else 1
    if current["pressure"] in ("warning", "critical"):
        flags["pressure"] = 2 if current["pressure"] == "critical" else 1
    if current["backup"] == "unconfigured":
        flags["backup"] = 1
    if current["review"]:
        flags["scratch"] = 1
    return flags, loss


def due(sent, flags, now):
    return {key: severity for key, severity in flags.items()
            if key not in sent or severity > sent[key][0] or now - sent[key][1] >= DAY}


def format_value(value, unit=" GB"):
    return "unknown" if value is None else f"{value:.1f}{unit}"


def summary(samples, days, releases=()):
    if not samples:
        return "No samples in this period."
    first, last = samples[0], samples[-1]
    swaps = [s["swap"] for s in samples if s["swap"] is not None]
    gaps = sum(b["at"] - a["at"] > 2 * INTERVAL for a, b in zip(samples, samples[1:]))
    age = format_value(last["backup_hours"], " h") if last["backup"] == "observed" else last["backup"]
    size = sum(n for _, n in releases if n is not None)/GB
    unknown = sum(n is None for _, n in releases)
    largest = max(samples, key=lambda s: s["loss"])
    swap_growth = largest.get("swap_growth")
    lines = [f"# Mac Health Guardian · last {days} day(s)",
             f"{len(samples)} observations · {gaps} gaps over 30 min",
             "From " + datetime.fromtimestamp(first["at"]).isoformat() + " to " +
             datetime.fromtimestamp(last["at"]).isoformat(),
             f"Free {last['free']:.1f} GB · change {last['free']-first['free']:+.1f} GB · "
             f"low {min(s['free'] for s in samples):.1f} GB",
             f"Swap used {format_value(last['swap'])} · peak {format_value(max(swaps, default=None))}",
             f"RAM {format_value(last.get('ram'))} · pressure {last['pressure']} · CPU busy {format_value(last['cpu'], '%')} · "
             f"fseventsd RSS {format_value(last['events'])}",
             f"Time Machine · {age} · uptime " + (format_value((last['at']-last['boot'])/3600, ' h')
                                                   if last['boot'] else 'unknown'),
             f"Possible workloads · {', '.join(last['jobs']) or 'none identified'}",
             f"Scratch · {last['active']} active · {last['review']} for review · {len(releases)} released",
             f"Released folder allocation {size:.3f} GB ({unknown} unmeasured). Actual disk savings may differ.",
             f"Current warnings · {', '.join(last['flags']) or 'none detected'}",
             f"Peak observed loss within about an hour · {max(s['loss'] for s in samples):.1f} GB",
             f"Swap allocation change in that interval · {format_value(swap_growth)}",
             "Disk changes are system-wide. Swap usage and folder allocations cannot establish cause."]
    if "free" in last["flags"] or "loss" in last["flags"]:
        lines.append("Review recent writes with option 1. Protect active projects and preserve evidence.")
    if any(k in last["flags"] for k in ("pressure", "swap", "events", "cpu")):
        lines.append("Compare an idle sample after jobs finish. Review option 7 before changing workloads.")
    if last["backup"] != "observed" or "backup_hours" in last["flags"]:
        lines.append("Verify independent backup coverage before maintenance.")
    if last["review"]:
        lines.append("Use option 8 to inspect retained leases. Verify open files and ownership.")
    for day in sorted({datetime.fromtimestamp(s["at"]).date() for s in samples}):
        group = [s for s in samples if datetime.fromtimestamp(s["at"]).date() == day]
        flags = sorted(set().union(*(s["flags"] for s in group)))
        lines.append(f"- {day} · {len(group)} samples · low {min(s['free'] for s in group):.1f} GB free"
                     f" · {', '.join(flags) or 'no warnings observed'}")
    return "\n\n".join(lines)


def readiness(sample):
    blockers = list(sample["jobs"])
    if sample["active"] or sample["review"]:
        blockers.append("scratch owners need verification")
    if sample["backup"] != "observed" or sample["backup_hours"] >= 48:
        blockers.append("verify recent backup")
    return ("Defer maintenance · " + ", ".join(blockers) if blockers else
            "Possible maintenance window · process coverage is partial") + (
        "\nVerify CI queues, deployments, services, remote users, device owners and unsaved work."
        "\nA restart interrupts all sessions. Obtain separate approval. No action taken.")


def read(path, fallback):
    if path.is_symlink():
        raise ValueError("Refusing a linked Guardian file")
    return json.loads(path.read_bytes()) if path.exists() else fallback


def registered():
    result = subprocess.run(["/bin/launchctl", "print", SERVICE], capture_output=True, timeout=10)
    if result.returncode == 0:
        if str(PLIST).encode() not in result.stdout:
            raise ValueError("Unexpected Guardian service path")
        return True
    return False


def verify(config):
    if PLIST.is_symlink() or PLIST.parent.is_symlink():
        raise ValueError("Unexpected linked agent path")
    if PLIST.exists() and hashlib.sha256(PLIST.read_bytes()).hexdigest() != config.get("digest"):
        raise ValueError("Unmanaged or modified Guardian plist. Inspect it first.")


def enable(watch, args, config, now):
    runtime = watch.DATA_DIR / "disk_watch.py"
    if Path(watch.__file__).resolve() != runtime.resolve():
        raise ValueError("Enable Guardian from the installed Disk Watch runtime")
    verify(config)
    if PLIST.exists() or registered():
        raise ValueError("Already configured. Check status and disable before reconfiguring.")
    volume = os.statvfs(watch.startup_volume())
    ram = int(health.probe("/usr/sbin/sysctl", "-n", "hw.memsize"))
    limits = profile(args, volume.f_blocks * volume.f_frsize / GB, ram / GB)
    plist = plistlib.dumps(dict(Label=LABEL, StartInterval=INTERVAL, RunAtLoad=True,
        ProcessType="Background", Umask=0o077,
        ProgramArguments=[sys.executable, "-B", str(runtime), "guardian", "sample"]))
    settings = dict(limits=limits, start=now, end=now + args.trial_days * DAY if args.trial_days else None,
                    digest=hashlib.sha256(plist).hexdigest())
    PLIST.parent.mkdir(parents=True, exist_ok=True)
    watch.run(["/bin/launchctl", "print", DOMAIN])
    path = watch.DATA_DIR / "guardian-config.json"
    watch.atomic_write(path, json.dumps(settings).encode())
    created = False
    try:
        with PLIST.open("xb") as handle:
            created = True
            os.fchmod(handle.fileno(), 0o600)
            handle.write(plist)
        watch.run(["/bin/launchctl", "bootstrap", DOMAIN, str(PLIST)])
    except (OSError, subprocess.SubprocessError):
        if created and not PLIST.is_symlink() and PLIST.is_file() and PLIST.read_bytes() == plist:
            PLIST.unlink()
        watch.atomic_write(path, json.dumps(config).encode())
        raise
    print("Guardian enabled · 15 minutes ·", limits)
    if settings["end"]:
        print("Trial ends", datetime.fromtimestamp(settings["end"]).isoformat())


def disable(config):
    verify(config)
    loaded = registered()
    if loaded and not PLIST.exists():
        raise ValueError("Service ownership unclear. Inspect registration before disabling.")
    if loaded:
        subprocess.run(["/bin/launchctl", "bootout", SERVICE], check=True, timeout=20)
    PLIST.unlink(missing_ok=True)
    print("Guardian disabled. Local reports retained.")


def notify(watch, message):
    try:
        watch.run(["/usr/bin/osascript", "-", "Mac Health Guardian", message],
                  timeout=5, input_text=watch.NOTIFICATION_SCRIPT)
        return "requested"
    except (OSError, subprocess.SubprocessError):
        return "failed"


def history(watch, samples, days, now):
    start = now - days * DAY
    selected = [s for s in samples if start <= s["at"] <= now]
    releases = [(t, n) for t, n in scratch.release_history(scratch.ROOT, start) if t <= now]
    return summary(selected, days, releases)


def record(watch, state, config, now):
    sample = collect(watch, now)
    samples = [s for s in state.get("samples", []) if now - 30*DAY < s["at"] < now]
    samples = samples[-2999:] + [sample]
    flags, loss = levels(samples, config["limits"])
    window = [s for s in samples if now - s["at"] <= 3900 and s["boot"] == sample["boot"]]
    baseline = max(window, key=lambda s: s["free"])
    if sample.get("swap_allocated") is not None and baseline.get("swap_allocated") is not None:
        sample["swap_growth"] = sample["swap_allocated"] - baseline["swap_allocated"]
    sample.update(flags=flags, loss=loss)
    state["samples"] = samples
    sent = state.setdefault("sent", {})
    warnings = due(sent, flags, now)
    if warnings:
        label = "Critical" if max(warnings.values()) == 2 else "Warning"
        message = f"{label} · {sample['free']:.1f} GB free · " + ", ".join(warnings) + ". Review Guardian history."
        state["notification"] = notify(watch, message)
        if state["notification"] == "requested":
            sent.update({k: [v, now] for k, v in warnings.items()})
    watch.atomic_write(watch.DATA_DIR / "guardian-history.json", json.dumps(state).encode())
    daily = history(watch, samples, 1, now) + "\n\n" + readiness(sample)
    watch.atomic_write(watch.DATA_DIR / "guardian-daily.md", daily.encode())
    print(daily)


def command(watch, args):
    now = int(time.time())
    if args.command == "maintenance":
        sample = collect(watch, now)
        print(f"Free {sample['free']:.1f} GB · pressure {sample['pressure']} · Time Machine {sample['backup']}")
        print(readiness(sample))
        return
    data = watch.DATA_DIR
    path = data / "guardian-history.json"
    settings = data / "guardian-config.json"
    if args.command == "history":
        print(history(watch, read(path, {}).get("samples", []), args.days, now))
        return
    if args.action == "status":
        config = read(settings, {})
        verify(config)
        print("Guardian", "registered" if registered() else "off")
        if PLIST.exists():
            print("15-minute profile", config["limits"])
            if config.get("end"):
                print("Trial ends", datetime.fromtimestamp(config["end"]).isoformat())
        state = read(path, {})
        samples = state.get("samples", [])
        print("Last alert delivery", state.get("notification", "none"))
        print("Latest reading", datetime.fromtimestamp(samples[-1]["at"]).isoformat() if samples else "none")
        return
    data.mkdir(mode=0o700, parents=True, exist_ok=True)
    with os.fdopen(os.open(data / "guardian.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600), "r+") as lock:
        # RunAtLoad may arrive before enable returns from bootstrap.
        fcntl.flock(lock, fcntl.LOCK_EX if args.action == "sample" else fcntl.LOCK_EX | fcntl.LOCK_NB)
        config = read(settings, {})
        if args.action == "enable":
            enable(watch, args, config, now)
        elif args.action == "disable":
            disable(config)
        else:
            verify(config)
            if not PLIST.exists() or "limits" not in config:
                raise ValueError("Guardian disabled")
            state = read(path, {})
            if config["end"] and now >= config["end"]:
                report = history(watch, state.get("samples", []),
                                 (config["end"]-config["start"])//DAY, config["end"])
                watch.atomic_write(data / "guardian-trial.md", report.encode())
                notify(watch, "Trial complete. Review guardian-trial.md in Disk Watch.")
                # Remove the owned login entry before unloading our own service.
                loaded = registered()
                PLIST.unlink()
                if loaded:
                    subprocess.run(["/bin/launchctl", "bootout", SERVICE], check=True, timeout=20)
                return
            record(watch, state, config, now)


def add_commands(commands):
    actions = commands.add_parser("guardian", help="Manage Mac Health Guardian").add_subparsers(
        dest="action", required=True)
    for name in ("status", "disable", "sample"):
        actions.add_parser(name)
    start = actions.add_parser("enable")
    start.add_argument("--trial-days", type=int, choices=range(1, 31), metavar="DAYS")
    disk = start.add_mutually_exclusive_group()
    disk.add_argument("--reserve-percent", type=float)
    for name in defaults(100, 10):
        (disk if name == "free" else start).add_argument("--" + name.replace("_", "-"),
            nargs=2, type=float, metavar=("WARNING", "CRITICAL"))
    commands.add_parser("history").add_argument("--days", type=int, default=7, choices=range(1, 31))
    commands.add_parser("maintenance")
