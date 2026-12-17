import argparse
import contextlib
import io
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from uuid import uuid4

import build_scratch as scratch
import mac_health as health


class HealthTests(unittest.TestCase):
    def test_swap_units_and_missing(self):
        self.assertEqual(health.swap_bytes("total = 4096M used = 1.50G free = 0M"), 1536 * 1024**2)
        self.assertEqual(health.swap_bytes("used = 512.00M"), 512 * 1024**2)
        self.assertIsNone(health.swap_bytes("unavailable"))

    def test_redaction_and_priority(self):
        data = ["17179869184", "used = 30G", "2", "CPU usage: 94.0% idle",
                "Name : secret\nKind : Local", "2 4000000 /secret/fseventsd\n1 40 /secret/java"]
        with patch.object(health, "probe", side_effect=data), contextlib.redirect_stdout(io.StringIO()) as out:
            sample = health.snapshot(lambda: 80 * health.GB)
        self.assertNotIn("secret", out.getvalue())
        self.assertIn("java", out.getvalue())
        self.assertIn("last success unverified", out.getvalue())
        steps = health.advice(sample, 100, 20)
        self.assertIn("pressure", steps[0])
        self.assertIn("20.0 GB", steps[1])
        self.assertIn("fseventsd", steps[2])
        self.assertIn("swap", steps[3])

    def test_unavailable_probes_do_not_claim_health(self):
        with patch.object(subprocess, "run", side_effect=OSError), patch("builtins.print"):
            sample = health.snapshot(lambda: 500 * health.GB)
        self.assertIn("Incomplete", health.advice(sample, 150, 20)[0])

    def test_change_ignores_unknown_swap_and_replaced_process(self):
        before = (100 * health.GB, None, "normal", "unknown", [(health.GB, "java", 1)])
        after = (99 * health.GB, 0, "normal", "unknown", [(2 * health.GB, "java", 2)])
        self.assertEqual(health.changes(before, after), "Since previous sample · free -1.00 GB")
        after = (99 * health.GB, health.GB, "normal", "unknown", [(2 * health.GB, "java", 1)])
        self.assertIn("RSS +1.00 GB", health.changes(before, after))

    def test_recovery_protects_workloads(self):
        sample = (10 * health.GB, None, "unknown", "unknown",
                  [(1, "com.docker.backend", 1), (1, "xcodebuild", 2)])
        with contextlib.redirect_stdout(io.StringIO()) as out:
            health.recovery_checks(sample, 50)
        for text in ["volumes", "--protect", "fixed goal", "Activity Monitor"]:
            self.assertIn(text, out.getvalue())

    def test_prevention_warns_below_reserve_without_starting_watch(self):
        args = argparse.Namespace(command="prevent", reserve_gb=100, swap_gb=10)
        with patch.object(scratch, "inventory", return_value=[]), patch.object(health, "probe") as probe, \
                contextlib.redirect_stdout(io.StringIO()) as out:
            health.review(args, lambda: 50 * health.GB, lambda: "on demand")
        self.assertIn("Defer optional builds", out.getvalue())
        probe.assert_not_called()

    def test_watch_interrupt_and_bound(self):
        args = argparse.Namespace(command="health", reserve_gb=150, swap_gb=20, interval=15, watch=True)
        with patch.object(health, "snapshot", return_value=(0, None, "unknown", "unknown", [])), \
                patch.object(health, "sleep", side_effect=KeyboardInterrupt) as wait, patch("builtins.print"):
            health.review(args, None, None)
            wait.assert_called_once_with(15)
            args.interval = 0
            with self.assertRaises(ValueError):
                health.review(args, None, None)


class ScratchTests(unittest.TestCase):
    def setUp(self):
        home = tempfile.TemporaryDirectory()
        self.addCleanup(home.cleanup)
        self.root = Path(home.name) / "jobs"

    def test_inventory_no_side_effects(self):
        self.assertEqual(scratch.inventory(self.root), [])
        self.assertFalse(self.root.exists())

    def test_last_lease_after_first_owner_exits(self):
        with contextlib.ExitStack() as owner:
            run, _ = owner.enter_context(scratch.lease(self.root))
            with scratch.lease(self.root, run.name):
                owner.close()
                self.assertEqual(scratch.inventory(self.root), [(run.name, "in use")])
                self.assertTrue(run.exists())
        self.assertFalse(run.exists())

    def test_failure_releases_only_owned_output(self):
        keep = self.root.parent / "evidence"
        keep.write_text("keep")
        with scratch.lease(self.root) as (run, fd):
            (run / "data" / "alias").symlink_to(keep)
            rc = scratch.execute(run, fd, [sys.executable, "-c",
                "import os,sys; assert os.path.isdir(os.environ['BUILD_SCRATCH_AVD_HOME']); sys.exit(7)"])
            self.assertEqual(rc, 7)
        self.assertFalse(run.exists())
        self.assertEqual(keep.read_text(), "keep")

    def test_refuse_orphan_and_traversal(self):
        with scratch.registry(self.root):
            orphan = self.root / uuid4().hex
            orphan.mkdir(mode=0o700)
            (orphan / "lease").touch(mode=0o600)
        for name in (orphan.name, "../other"):
            with self.assertRaises(ValueError), scratch.lease(self.root, name):
                self.fail()
        self.assertEqual(scratch.inventory(self.root), [(orphan.name, "review")])

    def test_deferred_is_retained(self):
        with scratch.lease(self.root) as (run, _):
            (run / "deferred").touch()
        self.assertTrue(run.exists())

    def test_refuse_swapped_device_name(self):
        with patch.object(scratch, "simctl") as command, patch("sys.stderr", io.StringIO()):
            with scratch.lease(self.root) as (run, _):
                uid = str(uuid4())
                (run / ("simulator-" + uid)).touch()
                command.return_value = '{"devices":{"ios":[{"udid":"' + uid + '","name":"personal"}]}}'
            command.assert_called_once_with("list", "devices", "--json")
            self.assertTrue((self.root / ("finished-" + run.name)).exists())

    def test_only_new_simulator_is_removed(self):
        uid = str(uuid4())
        with patch.object(scratch, "simctl", return_value=uid) as command, \
                patch.object(scratch, "simulator_inventory") as inventory, patch("builtins.print"):
            with scratch.lease(self.root) as (run, _):
                scratch.create_ios(run, "test", "type", "runtime")
                device = {"name": scratch.simulator_name_prefix(run) + "test", "state": "Shutdown"}
                inventory.side_effect = [{uid: device}, {}]
            command.assert_any_call("delete", uid.upper())
            self.assertFalse(run.exists())
