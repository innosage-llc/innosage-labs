"""Read-only, device-scoped preflight shared by local iOS gates."""
import argparse
from datetime import datetime
import json
from pathlib import Path
import re
import subprocess
import time
from uuid import UUID

REPORTS = Path.home() / "Library/Logs/DiagnosticReports"
# Early first-boot failures have taken another ~17 seconds to reach disk.
SETTLE_SECONDS = 45


def crashes(udid, since, reports=REPORTS):
    coalition = f"com.apple.CoreSimulator.SimDevice.{udid}"
    for path in sorted(reports.glob("PosterBoard-*.ips")):
        try:
            if path.is_symlink() or path.stat().st_mtime < since:
                continue
            # Apple IPS has a metadata line followed by the crash body.
            with path.open() as stream:
                stream.readline()
                body = json.load(stream)
            if (body.get("coalitionName", "").upper() != coalition.upper()
                    or body.get("procName") != "PosterBoard"
                    or body["bundleInfo"]["CFBundleIdentifier"] != "com.apple.PosterBoard"):
                continue
            capture = datetime.strptime(body["captureTime"], "%Y-%m-%d %H:%M:%S.%f %z")
            signal = body["exception"]["signal"]
            if since <= capture.timestamp() <= time.time() and signal:
                # Keep the original report in place. Don't export host logs or identifiers.
                yield dict(report=path.name, captured=capture.isoformat(), signal=signal)
        except (FileNotFoundError, ValueError, KeyError, AttributeError, TypeError):
            # Rotation, partial writes and other report formats aren't proof of a crash.
            continue


def check(udid, since, *, settle=False, reports_only=False):
    udid = str(UUID(udid)).upper()
    if reports_only:
        # Even a crashed launchd cannot make an unsuccessful boot a pass.
        reports = list(crashes(udid, since))
        return dict(status="crash" if reports else "unavailable", reports=reports,
                    elapsed=round(time.time() - since, 2))
    if settle:
        # Count bootstatus time toward the window. Never wait again on reuse.
        time.sleep(max(0, min(SETTLE_SECONDS, SETTLE_SECONDS - (time.time() - since))))
    # A successful bootstatus alone does not establish that launchd answers.
    # PosterBoard is demand-launched. A missing or idle PID is normal.
    try:
        result = subprocess.run(["xcrun", "simctl", "spawn", udid, "launchctl", "list"],
                                text=True, capture_output=True, timeout=10)
        ready = result.returncode == 0 and re.search(r"^\s*\d+\s+\S+\s+\S", result.stdout, re.MULTILINE)
    except subprocess.TimeoutExpired:
        ready = False
    reports = list(crashes(udid, since))
    return dict(status="crash" if reports else "ready" if ready else "unavailable",
                reports=reports, elapsed=round(time.time() - since, 2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("udid", type=UUID)
    parser.add_argument("since", type=float)
    parser.add_argument("--settle", action="store_true")
    parser.add_argument("--reports-only", action="store_true")
    args = parser.parse_args()
    print(json.dumps(check(str(args.udid), args.since, settle=args.settle, reports_only=args.reports_only)))
