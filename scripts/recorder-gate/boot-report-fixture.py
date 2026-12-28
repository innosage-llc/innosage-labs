"""Exercise the real reports-only CLI from both gate tests with a fake clock."""
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import runpy
import sys
from tempfile import TemporaryDirectory
from unittest.mock import patch


def main():
    mode, probe, udid, start, *flags = sys.argv[1:]
    assert "--reports-only" in flags and "--elapsed" in flags
    since = float(start)
    age = 49 if mode == "expired" else 42.5
    elapsed = 0
    with TemporaryDirectory() as folder:
        root = Path(folder)
        reports = root / "Library/Logs/DiagnosticReports"
        reports.mkdir(parents=True)

        def advance(seconds):
            nonlocal elapsed
            elapsed += seconds
            assert 0 < seconds <= 1 and elapsed <= max(0, 45 - age)
            if elapsed == 2.5 and mode != "missing":
                owner = "FFFFFFFF-FFFF-4FFF-9FFF-FFFFFFFFFFFF" if mode == "foreign" else udid
                stamp = datetime.fromtimestamp(since + (-1 if mode == "stale" else 23), timezone.utc)
                data = dict(procName="PosterBoard", bundleInfo=dict(CFBundleIdentifier="com.apple.PosterBoard"),
                            coalitionName="com.apple.CoreSimulator.SimDevice." + owner,
                            captureTime=stamp.strftime("%Y-%m-%d %H:%M:%S.%f %z"), exception=dict(signal="SIGTRAP"))
                path = reports / "PosterBoard-test.ips"
                path.write_text("{}\n" + json.dumps(data))
                os.utime(path, (since + 45, since + 45))

        with patch.object(Path, "home", return_value=root), patch.object(sys, "argv", [probe, udid, start, *flags]), \
                patch("time.time", side_effect=lambda: since + age + elapsed), \
                patch("time.monotonic", side_effect=lambda: elapsed), patch("time.sleep", side_effect=advance), \
                patch("subprocess.run", side_effect=AssertionError("unexpected launchd probe")):
            runpy.run_path(probe, run_name="__main__")
        assert elapsed == max(0, 45 - age)


if __name__ == "__main__":
    main()
