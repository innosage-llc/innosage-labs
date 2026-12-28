"""Synthetic diagnostics and the real Weekend admission/teardown path, no devices."""
from datetime import datetime, timezone
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from ios import verify

sys.path.insert(0, str(verify.BOOT_CHECK.parent))
import ios_boot
sys.path.pop(0)

FIRST = "AAAAAAAA-AAAA-4AAA-9AAA-AAAAAAAAAAAA"
SECOND = "BBBBBBBB-BBBB-4BBB-9BBB-BBBBBBBBBBBB"


class BootHealth(unittest.TestCase):
    def setUp(self):
        self.folder = self.enterContext(tempfile.TemporaryDirectory())
        self.results = Path(self.folder)

    def test_only_this_boot_and_coalition(self):
        def report(name, udid, seconds, bundle="com.apple.PosterBoard"):
            capture = datetime.fromtimestamp(seconds, timezone.utc).strftime("%Y-%m-%d %H:%M:%S.%f %z")
            body = dict(procName="PosterBoard", bundleInfo=dict(CFBundleIdentifier=bundle),
                        coalitionName="com.apple.CoreSimulator.SimDevice." + udid,
                        captureTime=capture, exception=dict(signal="SIGTRAP"))
            (self.results / f"PosterBoard-{name}.ips").write_text("{}\n" + json.dumps(body))

        report("other", SECOND, 102)
        report("stale", FIRST, 99)
        report("future", FIRST, 200)
        report("app", FIRST, 102, verify.BUNDLE)
        (self.results / "PosterBoard-partial.ips").write_text('{}\n{"proc')
        with patch.object(ios_boot.time, "time", return_value=145):
            self.assertFalse(list(ios_boot.crashes(FIRST, 100, self.results)))
            report("match", FIRST, 120)
            self.assertEqual([r["report"] for r in ios_boot.crashes(FIRST, 100, self.results)],
                             ["PosterBoard-match.ips"])

    def test_idle_is_healthy_wait_is_bounded_and_reuse_is_immediate(self):
        listing = "PID\tStatus\tLabel\n123\t0\tcom.apple.SpringBoard\n-\t0\tcom.apple.PosterBoard"
        with patch.object(ios_boot.time, "time", return_value=110), patch.object(ios_boot.time, "sleep") as wait, \
                patch.object(ios_boot, "crashes", return_value=[]), \
                patch.object(ios_boot.subprocess, "run") as spawn:
            spawn.return_value = subprocess.CompletedProcess([], 0, listing)
            self.assertEqual(ios_boot.check(FIRST, 100, settle=True)["status"], "ready")
            spawn.return_value = subprocess.CompletedProcess([], 0, listing.splitlines()[1])
            self.assertEqual(ios_boot.check(FIRST, 100)["status"], "ready")
            wait.assert_called_once_with(35)
            self.assertEqual(spawn.call_args.args[0][3], FIRST)
            self.assertEqual(spawn.call_args.kwargs["timeout"], 10)
            spawn.return_value = subprocess.CompletedProcess([], 1, "")
            self.assertEqual(ios_boot.check(FIRST, 100)["status"], "unavailable")

    def gate(self, statuses, *, managed=True):
        self.create = self.enterContext(patch.object(verify, "provision", side_effect=[FIRST, SECOND]))
        self.shutdown = self.enterContext(patch.object(verify.subprocess, "run"))
        self.enterContext(patch.dict(verify.os.environ, {"BUILD_SCRATCH_ID": "job" if managed else ""}))
        replies = iter(statuses)

        def run(*args, timeout):
            if args[0] == sys.executable:
                return json.dumps(dict(status=next(replies)))
            self.assertIn(args[2], ("boot", "bootstatus", "delete"))
            self.assertIn(args[3], (FIRST, SECOND))
            self.assertLessEqual(timeout, 180)

        self.command = self.enterContext(patch.object(verify, "run", side_effect=run))
        return verify.simulator("compact", self.results, self.results)

    def test_one_replacement_shared_across_suites_and_scratch_cleanup(self):
        with self.gate(["crash", "ready", "ready", "ready"]) as (udid, check):
            self.assertEqual(udid, SECOND)
            check("WeekendTests")
            check("RevocationTests")
        self.assertEqual(self.create.call_count, 2)
        self.assertEqual([c.args[0][-1] for c in self.shutdown.call_args_list], [FIRST, SECOND])
        self.assertFalse(any("delete" in c.args for c in self.command.call_args_list))
        self.assertEqual(json.loads((self.results / "boot-1.json").read_text())["checks"][0]["status"], "crash")

    def test_repeat_failure_never_installs(self):
        with self.assertRaisesRegex(verify.GateError, "PosterBoard.*attempt 2"), self.gate(["crash", "crash"]):
            self.fail("admitted unhealthy device")
        self.assertEqual(self.shutdown.call_count, 2)

    def test_unconfirmed_or_late_failure_does_not_replace(self):
        for statuses in (["unavailable"], ["ready", "crash"]):
            with self.assertRaises(verify.GateError), self.gate(statuses) as (_, check):
                check("WeekendJourney")
            self.assertEqual(self.create.call_count, 1)
            self.assertEqual(self.shutdown.call_count, 1)

    def test_suite_failure_propagates_and_only_the_unmanaged_device_is_deleted(self):
        with self.assertRaisesRegex(verify.GateError, "XCTest failed"), self.gate(["ready"], managed=False):
            raise verify.GateError("XCTest failed")
        self.assertEqual(self.create.call_count, 1)
        self.command.assert_called_with(*verify.SIM, "delete", FIRST, timeout=30)
