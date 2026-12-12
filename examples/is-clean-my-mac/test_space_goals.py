"""Synthetic P0 tests. All monitor events and cleanup receipts use temporary data."""

from contextlib import redirect_stdout
from datetime import datetime, timedelta, timezone
from io import StringIO
import json
from pathlib import Path
import plistlib
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import disk_watch as watch
import disk_watch_install as setup


def reading(free, minute=0, device=1):
    at = datetime(2030, 1, 1, tzinfo=timezone.utc) + timedelta(minutes=minute)
    return {"available_bytes": round(free * watch.GB), "device": device, "at": at.isoformat()}


def probes():
    return {"Build outputs": ([], False), "Open files": {Path("/example/open")},
            "Trash": (None, "unavailable"), "iOS runtimes": [], "Installers": []}


class Goals(unittest.TestCase):
    def test_absolute_goal_early_exit(self):
        with patch.object(watch, "filesystem_space", return_value=reading(51)), \
                patch.object(watch, "quick_probes") as scan, redirect_stdout(StringIO()) as out:
            watch.quick_space(20, target=50 * watch.GB)
            scan.assert_not_called()
            self.assertIn("Goal reached", out.getvalue())

    def test_additional_goal_carries_across_batches(self):
        goal = watch.fixed_goal(reading(46), more=10 * watch.GB)
        with TemporaryDirectory() as folder, patch.object(watch, "DATA_DIR", Path(folder)), \
                patch.object(watch, "filesystem_space", side_effect=[
                    reading(47), reading(51), reading(50), reading(56)]), redirect_stdout(StringIO()) as out:
            watch.measure("before", "preview", goal=goal)
            watch.measure("after", "preview")
            watch.measure("follow-up", "preview")
            self.assertIn("5 GB still needed", out.getvalue())
            self.assertIn("6 GB still needed", out.getvalue())
            with self.assertRaisesRegex(ValueError, "Goal reached"):
                watch.measure("before", "next", goal=goal)
            data = json.loads((Path(folder) / "cleanup-batches.json").read_text())
            self.assertIsNone(data["pending"])
            self.assertEqual(data["completed"][0]["goal"], goal)

    def test_goal_rechecks_device_and_requires_exact_decimal(self):
        self.assertEqual(watch.goal_gb("0.0501"), 50_100_000)
        goal = watch.fixed_goal(reading(12), target=13 * watch.GB)
        with self.assertRaisesRegex(ValueError, "volume changed"):
            watch.goal_gap(goal, reading(14, device=2))
        with self.assertRaisesRegex(ValueError, "fixed"):
            watch.goal_gap("bad", reading(12))

    def test_blocked_trash_and_tiny_estimate(self):
        findings = probes()
        findings["Homebrew"] = dict(status="complete", bytes=18_000_000, count=2, note="Preview")
        lines, tip = watch.quick_choices(findings, 8 * watch.GB)
        self.assertIn("Finder", tip)
        self.assertIn("Detail only", "\n".join(lines))
        self.assertIn("Size unknown", "\n".join(lines))
        self.assertIn("No qualifying images", "\n".join(lines))
        self.assertIn("Homebrew", watch.quick_choices(findings, 10_000_000)[1])

    def test_offline_and_protected_paths(self):
        findings = probes()
        findings["Installers"] = [watch.Candidate(Path("/example/old.pkg"), 0, "Recorded use", "8 GB",
                                                 "installer", "verify", 8 * watch.GB, "complete")]
        findings["Build outputs"] = ([dict(path=Path("/example/build"), status="complete",
                                           last_write=0, kind="Gradle", bytes=5 * watch.GB)], False)
        lines, tip = watch.quick_choices(findings, offline=True)
        self.assertIn("Gradle", tip)
        self.assertNotIn("old.pkg", "\n".join(lines))
        lines, tip = watch.quick_choices(findings, protected=(Path("/example"),))
        self.assertNotIn("/example", "\n".join(lines))

    def test_partial_trash_and_unavailable_runtime(self):
        result = probes()
        result.update({"Trash": (7 * watch.GB, "partial"), "iOS runtimes": None})
        lines, tip = watch.quick_choices(result)
        self.assertIn("At least 7 GB", "\n".join(lines))
        self.assertIn("Inventory unavailable", "\n".join(lines))
        self.assertIn("Finder", tip)


class Monitor(unittest.TestCase):
    def setUp(self):
        self.state = {}

    def event(self, free, minute=0, device=1):
        event = watch.monitor_event(self.state, reading(free, minute, device), 50, 40)
        return event and event[0]

    def test_one_warning_escalation_and_recovery(self):
        results = [self.event(free, index * 15)
                   for index, free in enumerate([50, 49, 49, 48, 39, 38, 55, 54, 55, 55, 49, 49])]
        self.assertEqual(results, [None, None, "Low space", None, "Urgent", None, None, None,
                                   None, None, None, "Low space"])

    def test_sharp_fall_and_no_false_cliff_after_sleep(self):
        self.assertIsNone(self.event(71))
        self.assertIsNone(self.event(60, 15))
        self.assertEqual(self.event(59, 30), "Rapid drop")
        self.state = {}
        self.event(80)
        self.assertIsNone(self.event(47, 45))
        self.assertIsNone(self.event(47, 60, device=3))
        self.assertEqual(self.event(39, 120, device=4), "Urgent")

    def test_snooze_suppresses_ordinary_warning_only(self):
        self.state["snooze"] = 10**10
        self.event(51)
        self.assertIsNone(self.event(41, 15))
        self.assertIsNone(self.event(41, 30))
        self.assertEqual(self.event(39, 45), "Urgent")

    def test_readings_stay_bounded_and_retries_do_not_trigger_low_alarm(self):
        for i in range(96):
            self.assertIsNone(self.event(55, i * 15))
        self.assertLessEqual(len(self.state["samples"]), 8)
        self.assertIsNone(self.event(49, 1440))
        self.assertIsNone(self.event(49, 1441))

    def test_paused_or_normal_skips_probes_and_notifications(self):
        with patch.object(watch, "filesystem_space", return_value=reading(56)) as space, \
                patch.object(watch, "quick_probes") as probes_mock, patch.object(watch, "run") as run:
            watch.monitor_sample({"paused": True}, 50, 40)
            space.assert_not_called()
            watch.monitor_sample(self.state, 50, 40)
            probes_mock.assert_not_called()
            run.assert_not_called()

    def test_unavailable_reading_resets_comparison(self):
        self.event(49)
        with patch.object(watch, "filesystem_space", side_effect=OSError):
            watch.monitor_sample(self.state, 50, 40)
        self.assertTrue(self.state["failure"])
        self.assertIsNone(self.event(49, 15))

    def test_urgent_notification_precedes_review_and_never_contains_paths(self):
        order = []
        def notify(level, reason, tip):
            order.append(level)
            self.assertNotIn("/", tip)
            return "requested"

        def inspect(deadline, background):
            self.assertTrue(background)
            order.append("scan")
            return probes()

        with TemporaryDirectory() as folder, patch.object(watch, "DATA_DIR", Path(folder)), \
                patch.object(watch, "monitor_notify", notify), patch.object(watch, "quick_probes", inspect), \
                patch.object(watch, "filesystem_space", side_effect=[reading(38), reading(37, 15)]):
            watch.monitor_sample(self.state, 50, 40)
            watch.monitor_sample(self.state, 50, 40)
            self.assertEqual(order, ["Urgent", "scan"])
            self.assertIn("No files were removed", (Path(folder) / "monitor-alert.md").read_text())

    def test_monitor_install_and_unrequested_update_preserve_profile(self):
        with TemporaryDirectory() as folder, patch.object(watch, "HOME_DIR", Path(folder)), \
                patch.object(watch, "run"), patch.object(setup.subprocess, "run",
                    return_value=subprocess.CompletedProcess([], 1, stdout="")):
            root = Path(folder)
            plist = root / "monitor.plist"
            runtime = root / "runtime.py"
            args = (False, None, plist, runtime)
            schedule, prior, _ = setup.schedule_plan(*args, profile=(50, 40))
            setup.apply_schedule(schedule, prior, plist, runtime, "mo")
            config = plistlib.loads(plist.read_bytes())
            self.assertEqual(config["StartInterval"], 900)
            self.assertTrue(config["RunAtLoad"])
            self.assertEqual(watch.monitor_profile(config, runtime), (50, 40))
            self.assertIsNone(setup.schedule_plan(*args)[0])
            with self.assertRaises(ValueError):
                setup.schedule_plan(*args, profile=(40, 50))
            config["ProgramArguments"][4] = "other"
            with self.assertRaises(ValueError):
                watch.monitor_profile(config, runtime)

    def test_background_checks_avoid_interactive_sources(self):
        with patch.object(watch, "quick_build_outputs", return_value=([], False)), \
                patch.object(watch, "quick_runtimes", return_value=[]), \
                patch.object(watch, "candidate_open_paths", return_value=None), \
                patch.object(watch, "quick_brew") as brew, patch.object(watch, "quick_trash") as trash, \
                patch.object(watch, "candidate_installers") as downloads:
            found = watch.quick_probes(0, background=True)
            self.assertEqual(found["Trash"], (None, "foreground only"))
            brew.assert_not_called()
            trash.assert_not_called()
            downloads.assert_not_called()
