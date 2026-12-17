"""Bounded local probes. Discard arguments, paths and backup destinations."""
from datetime import datetime
import os
from pathlib import Path
import shlex
import re
import subprocess
from time import sleep

GB = 10**9


def probe(*argv):
    try:
        result = subprocess.run(argv, capture_output=True, text=True, errors="replace",
                                timeout=5, env={**os.environ, "LC_ALL": "C"})
    except (OSError, subprocess.SubprocessError):
        return ""
    if result.returncode:
        return ""
    return (result.stdout + result.stderr).strip()


def swap_bytes(text):
    match = re.search(r"\bused\s*=\s*(\d+(?:\.\d+)?)\s*([KMGT])(?:B)?\b", text)
    if match:
        return int(float(match[1]) * 1024 ** ("KMGT".index(match[2]) + 1))


def processes(text):
    rows = []
    for line in text.splitlines():
        fields = line.split(None, 2)
        if len(fields) == 3 and fields[0].isdigit() and fields[1].isdigit():
            name = re.sub(r"[^a-zA-Z0-9 ._-]", "?", Path(fields[2]).name)[:60]
            rows.append((int(fields[1]) * 1024, name, int(fields[0])))
    return sorted(rows, reverse=True)


def size(value):
    return "unknown" if value is None else f"{value / GB:.1f} GB"


def snapshot(available):
    free = available()
    ram = probe("/usr/sbin/sysctl", "-n", "hw.memsize")
    swap = swap_bytes(probe("/usr/sbin/sysctl", "-n", "vm.swapusage"))
    code = probe("/usr/sbin/sysctl", "-n", "kern.memorystatus_vm_pressure_level")
    pressure = {"1": "normal", "2": "warning", "4": "critical"}.get(code, "unknown")
    idle = re.search(r"([\d.]+)% idle", probe("/usr/bin/top", "-l", "1", "-n", "0"))
    backup = probe("/usr/bin/tmutil", "destinationinfo")
    configured = ("none configured" if "No destinations configured" in backup else
                  "configured (last success unverified)" if re.search(r"(?m)^Kind\s*:", backup)
                  else "unknown")
    rows = processes(probe("/bin/ps", "-axo", "pid=,rss=,comm="))
    active = sorted({name for _, name, _ in rows if name.startswith(
        ("qemu-system", "com.docker", "com.apple.Virtualization", "xcodebuild",
         "swift-frontend", "Simulator", "java", "emulator", "gitlab-runner"))})
    print(datetime.now().astimezone().isoformat(timespec="seconds"), "· Free", size(free))
    print("RAM", size(int(ram) if ram.isdigit() else None), "· Pressure", pressure,
          "· Swap used", size(swap), "· CPU idle", idle[1] + "%" if idle else "unknown")
    print("Time Machine destination ·", configured)
    print("Largest resident processes (RSS, system swap cannot be attributed from RSS)")
    for rss, name, pid in rows[:5]:
        print(f"  {name} ({pid}) · {size(rss)}")
    if not rows:
        print("  unknown")
    print("Possible jobs ·", ", ".join(active) or "none identified",
          "· partial list, verify ownership before any action")
    return free, swap, pressure, configured, rows


def advice(sample, reserve, swap_limit):
    free, swap, pressure, backup, rows = sample
    steps = []
    if pressure in ("warning", "critical"):
        steps.append("Defer new parallel builds until memory pressure settles. Preserve current jobs.")
    if free < reserve * GB:
        steps.append(f"Review {size(reserve * GB - free)} shortfall with quick --target {reserve}. "
                     "Confirm exact idle outputs before removal.")
    if any(name == "fseventsd" and rss >= 3 * GB for rss, name, _ in rows):
        steps.append("Recheck fseventsd after file activity settles. Inspect busy watchers without killing services.")
    if swap is not None and swap >= swap_limit * GB:
        steps.append("Repeat health after jobs finish. High swap alone does not establish current pressure. "
                     "Keep swap files intact.")
    if backup == "none configured":
        steps.append("Verify independent backups or review Time Machine setup before discarding data.")
    if swap is None or pressure == "unknown" or not rows or backup == "unknown":
        steps.append("Incomplete probes. Verify missing readings before drawing conclusions.")
    return steps


def recovery_checks(sample, reserve):
    """Give concrete follow-up checks without attempting remediation."""
    free, swap, pressure, _, rows = sample
    print("Before changing anything")
    if not rows:
        print("  Process inventory missing. Leave cleanup on hold until ownership is known.")
    if any(name.startswith(("com.docker", "com.apple.Virtualization")) for _, name, _ in rows):
        print("  Verify local VM owners and running containers. Protect volumes and published images.")
    if any(name.startswith(("qemu-system", "emulator", "Simulator", "xcodebuild", "java"))
           for _, name, _ in rows):
        print("  Match active builds and emulators to workspaces. Exclude these paths from Quick with --protect.")
    if free < reserve * GB:
        print("  Use Quick's fixed goal and measure before, after and follow-up for each approved batch.")
    if pressure != "normal" or swap is None:
        print("  Check Activity Monitor's Memory tab before starting additional workloads.")
    print("Verify job continuity after each step. Compare against", size(free),
          "free and", size(swap), "swap used. Stop space cleanup at the requested goal.")


def changes(before, after):
    result = [f"free {(after[0] - before[0]) / GB:+.2f} GB"]
    if before[1] is not None and after[1] is not None:
        result.append(f"swap used {(after[1] - before[1]) / GB:+.2f} GB")
    old = {(name, pid): rss for rss, name, pid in before[4]}
    for rss, name, pid in after[4][:5]:
        if (name, pid) in old:
            delta = rss - old[name, pid]
            if abs(delta) >= GB / 10:
                result.append(f"{name} ({pid}) RSS {delta / GB:+.2f} GB")
    return "Since previous sample · " + " · ".join(result)


def review(args, available, monitor_status):
    if min(args.reserve_gb, args.swap_gb) <= 0 or getattr(args, "interval", 900) < 15:
        raise ValueError("Use positive GB thresholds and an interval of at least 15 seconds")
    if args.command == "prevent":
        import build_scratch
        print(monitor_status())
        print("Foreground health review thresholds · free below", args.reserve_gb,
              "GB · swap at least", args.swap_gb, "GB")
        free = available()
        print("Free", size(free), "· Above reserve", size(max(0, free - args.reserve_gb * GB)))
        if free <= args.reserve_gb * GB:
            print("Defer optional builds while at or below the selected reserve.")
        print(f"Foreground only · health --watch --reserve-gb {args.reserve_gb} --swap-gb {args.swap_gb}")
        print("No schedule changed.")
        print("Opt-in scratch · python3", shlex.quote(str(Path(build_scratch.__file__).resolve())), "run -- COMMAND")
        runs = build_scratch.inventory()
        print("Managed scratch entries ·", len(runs))
        for name, state in runs:
            print(name, state)
        print("Verify owners and open files for retained jobs. Never auto-remove orphaned data.")
        return
    previous = None
    try:
        while True:
            sample = snapshot(available)
            if previous is not None:
                print(changes(previous, sample))
            previous = sample
            steps = advice(sample, args.reserve_gb, args.swap_gb)
            print("Read-only recovery priorities" if args.command == "recover" else "Health observations")
            for i, step in enumerate(steps or ["No configured warning triggered."], 1):
                print(f"{i}. {step}")
            if args.command == "recover":
                recovery_checks(sample, args.reserve_gb)
            if not getattr(args, "watch", False):
                break
            print("Waiting for next sample. Ctrl-C to stop.", flush=True)
            sleep(args.interval)
    except KeyboardInterrupt:
        print("Review stopped.")
