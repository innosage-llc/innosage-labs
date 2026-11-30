"""Synthetic regression tests. No system commands or live data are used."""

from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import disk_watch as watch


class DiskWatchTests(unittest.TestCase):
    def sample(self, at, free=80, simulator=40, status="complete", mole="Mole synthetic"):
        return {
            "at": at.isoformat(),
            "mole": mole,
            "free": free * watch.GB,
            "sizes": {
                "Simulator devices": {"bytes": simulator * watch.GB, "status": status},
                "Home Git database": {"bytes": 0, "status": "absent"},
            },
        }

    def test_capacity_thresholds(self):
        now = datetime(2030, 1, 8, tzinfo=timezone.utc)
        for free, expected in ((100, None), (99, "Warning"), (40, "Warning"), (39, "Urgent")):
            with self.subTest(free=free):
                self.assertEqual(watch.alert_for(self.sample(now, free), {}, [])[0], expected)

    def test_weekly_growth_requires_comparable_reading(self):
        now = datetime(2030, 1, 8, tzinfo=timezone.utc)
        current = self.sample(now, free=120, simulator=52)
        recent = self.sample(now - timedelta(days=2), simulator=10)
        partial = self.sample(now - timedelta(days=7), simulator=10, status="partial")
        old_mole = self.sample(now - timedelta(days=7), simulator=10, mole="Mole old")
        baseline = self.sample(now - timedelta(days=7))
        self.assertNotIn("Simulator devices", watch.growth_for(current, [recent, partial, old_mole]))
        growth = watch.growth_for(current, [recent, partial, old_mole, baseline])
        self.assertEqual(growth["Simulator devices"], 12 * watch.GB)
        self.assertEqual(watch.alert_for(current, growth, [])[0], "Warning")

    def test_review_matches_only_shut_down_devices(self):
        idle = "00000000-0000-4000-8000-000000000001"
        booted = "00000000-0000-4000-8000-000000000002"
        data = {
            "entries": [{"name": item, "is_dir": True, "size": watch.GB} for item in (idle, booted)]
        }
        devices = [
            {"name": "Example idle device", "runtime": "example.iOS", "state": "Shutdown", "udid": idle},
            {"name": "Example active device", "runtime": "example.iOS", "state": "Booted", "udid": booted},
        ]
        review = "\n".join(watch.simulator_review(data, devices))
        self.assertIn(idle, review)
        self.assertNotIn(booted, review)
        self.assertIn("1 booted", review)
        self.assertEqual(watch.simulator_review({}, []), ["Xcode lists zero simulator devices."])

    def test_git_accounting_is_scoped_and_handles_absence(self):
        with TemporaryDirectory() as directory:
            git_dir = Path(directory) / ".git"
            with patch.object(watch, "run") as run:
                self.assertIsNone(watch.git_objects(git_dir))
                run.assert_not_called()
                git_dir.mkdir()
                run.return_value = "size: 3\nsize-pack: 4\ngarbage: 2\nsize-garbage: 5\n"
                self.assertEqual(watch.git_objects(git_dir), {
                    "loose": 3072, "packed": 4096, "garbage": 5120, "garbage_files": 2,
                })
                self.assertEqual(run.call_args.args[0],
                                 ["/usr/bin/git", "--git-dir", str(git_dir), "count-objects", "-v"])


if __name__ == "__main__":
    unittest.main()
