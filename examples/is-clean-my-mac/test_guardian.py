import argparse
import contextlib
import hashlib
import io
import json
from pathlib import Path
import plistlib
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import build_scratch as scratch
import disk_watch as watch
import guardian as g


def sample(t, **kwargs):
    return dict(dict(at=t, boot=0, free=250, swap=0, swap_allocated=0, pressure="normal",
                     events=0.1, cpu=30, active=0, review=0, jobs=[], backup="observed",
                     backup_hours=12, flags={}, loss=0), **kwargs)


class Policy(unittest.TestCase):
    def setUp(self):
        self.limits = g.defaults(1000, 100)

    def test_scaled_profile_and_custom_limits(self):
        parser = argparse.ArgumentParser()
        g.add_commands(parser.add_subparsers(dest="command"))
        args = parser.parse_args("guardian enable --reserve-percent 20 --cpu 80 90".split())
        limits = g.profile(args, 250, 16)
        self.assertEqual(limits["free"], [50, 25])
        self.assertEqual(limits["cpu"], [80, 90])
        self.assertLess(limits["swap"][0], 4)
        args.loss = [2, 1]
        with self.assertRaises(ValueError):
            g.profile(args, 250, 16)

    def test_growth_and_reboot(self):
        rows = [sample(0), sample(900, free=201)]
        self.assertEqual(g.levels(rows, self.limits), ({"loss": 2}, 49))
        rows[-1]["boot"] = 300
        self.assertEqual(g.levels(rows, self.limits), ({}, 0))

    def test_stable_alerts(self):
        rows = [sample(t, cpu=98, events=4, swap=25) for t in (0, 900, 1800)]
        self.assertEqual(g.levels(rows[:-1], self.limits)[0], {})
        self.assertEqual(g.levels(rows, self.limits)[0], {"events": 1, "swap": 1, "cpu": 2})
        rows[-1]["at"] = 4000
        self.assertEqual(g.levels(rows, self.limits)[0], {})

    def test_unknown_and_immediate_pressure(self):
        row = sample(0, swap=None, cpu=None, events=None, backup="unknown", backup_hours=None,
                     free=60, pressure="critical")
        self.assertEqual(g.levels([row], self.limits)[0], {"free": 2, "pressure": 2})
        self.assertIn("unknown", g.summary([row], 1))
        self.assertIn("Defer", g.readiness(row))

    def test_suppression_escalation_and_repeat(self):
        sent = {"free": [1, 0]}
        self.assertFalse(g.due(sent, {"free": 1}, 3600))
        self.assertTrue(g.due(sent, {"free": 2}, 3600))
        self.assertTrue(g.due(sent, {"free": 1}, g.DAY))

    def test_process_privacy(self):
        raw = ["1 300 /private/example/xcodebuild\n2 500 /private/example/gitlab-runner",
               "2", "total = 1024M used = 512M", "10% idle", "No destinations configured", "", "16000000000"]
        with patch.object(g.health, "probe", side_effect=raw), patch.object(g, "leases", return_value=(1, 0)), \
                patch.object(watch, "startup_available", return_value=100):
            row = g.collect(watch, 1)
        self.assertEqual(row["jobs"], ["build", "CI"])
        self.assertNotIn("private", json.dumps(row))
        self.assertEqual(row["swap_allocated"], 1024**3/g.GB)
        self.assertIn("Defer", g.readiness(row))

    def test_unknown_process_inventory_blocks(self):
        with patch.object(g.health, "probe", return_value=""), patch.object(g, "leases", return_value=(0, 0)), \
                patch.object(watch, "startup_available", return_value=100):
            row = g.collect(watch, 1)
        self.assertIn("inventory unavailable", g.readiness(row))


class Lifecycle(unittest.TestCase):
    def setUp(self):
        stack = contextlib.ExitStack()
        self.addCleanup(stack.close)
        self.root = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        self.plist = self.root / "test.plist"
        for obj, attr, value in [(watch, "DATA_DIR", self.root), (watch, "__file__", str(self.root/"disk_watch.py")),
                                 (g, "PLIST", self.plist), (scratch, "ROOT", self.root / "scratch")]:
            stack.enter_context(patch.object(obj, attr, value))
        self.loaded = stack.enter_context(patch.object(g, "registered", return_value=False))
        self.notify = stack.enter_context(patch.object(g, "notify", return_value="requested"))
        stack.enter_context(contextlib.redirect_stdout(io.StringIO()))
        self.history = self.root / "guardian-history.json"

    def test_retention_and_daily(self):
        now = 40*g.DAY
        state = {"samples": [sample(1), sample(now-900, free=260)]}
        config = {"limits": g.defaults(1000, 100)}
        with patch.object(g, "collect", return_value=sample(now, free=100, swap_allocated=20)):
            g.record(watch, state, config, now)
        self.assertEqual(len(json.loads(self.history.read_bytes())["samples"]), 2)
        self.assertIn("20.0 GB", (self.root / "guardian-daily.md").read_text())
        self.assertEqual(self.history.stat().st_mode & 0o777, 0o600)
        self.notify.assert_called_once()

    def test_enable_expire_and_preserve_other_agent(self):
        other = self.root / "daily.plist"
        other.write_bytes(b"keep")
        parser = argparse.ArgumentParser()
        g.add_commands(parser.add_subparsers(dest="command"))
        args = parser.parse_args("guardian enable --trial-days 7".split())
        with patch.object(watch, "run"), patch.object(g.health, "probe", return_value=str(16*g.GB)), \
                patch.object(watch, "startup_volume", return_value=self.root):
            g.enable(watch, args, {}, 1)
        self.assertEqual(plistlib.loads(self.plist.read_bytes())["StartInterval"], 900)
        self.loaded.return_value = True
        with patch.object(g.time, "time", return_value=7*g.DAY+2), patch.object(subprocess, "run") as run:
            g.command(watch, parser.parse_args("guardian sample".split()))
            run.assert_called_once_with(["/bin/launchctl", "bootout", g.SERVICE], check=True, timeout=20)
        self.assertFalse(self.plist.exists())
        self.assertTrue((self.root/"guardian-trial.md").is_file())
        self.assertEqual(other.read_bytes(), b"keep")

    def test_unmanaged_agent_is_preserved(self):
        self.plist.write_bytes(b"not managed")
        with self.assertRaises(ValueError):
            g.disable({})
        self.assertTrue(self.plist.exists())

    def test_disable_only_owned_entry(self):
        self.plist.write_bytes(b"managed")
        g.disable({"digest": hashlib.sha256(b"managed").hexdigest()})
        self.assertFalse(self.plist.exists())

    def test_busy_avd_never_moved_or_deleted(self):
        with patch.object(subprocess, "run", return_value=subprocess.CompletedProcess([], 0, b"active", b"")), \
                contextlib.redirect_stderr(io.StringIO()), scratch.lease(scratch.ROOT) as (run, _):
            target = run/"data/avd/owned"
            target.touch()
        self.assertTrue(target.exists())
        self.assertTrue((run/"deferred").exists())
        self.assertFalse(scratch.release_history(scratch.ROOT, 0))

    def test_release_count_once(self):
        with patch.object(scratch, "allocation", return_value=1024):
            with scratch.lease(scratch.ROOT) as (run, _):
                with scratch.lease(scratch.ROOT, run.name):
                    pass
                self.assertFalse(scratch.release_history(scratch.ROOT, 0))
        self.assertEqual([n for _, n in scratch.release_history(scratch.ROOT, 0)], [1024])
