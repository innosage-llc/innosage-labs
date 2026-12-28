"""Synthetic diagnostics and the real Weekend admission/teardown path, no devices."""
import contextlib
from datetime import datetime, timezone
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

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

    def test_failed_boot_uses_only_existing_reports_even_without_launchd(self):
        with patch.object(ios_boot.subprocess, "run") as spawn, patch.object(ios_boot, "crashes") as matches:
            for reports, expected in (([], "unavailable"), ([dict(signal="SIGTRAP")], "crash")):
                matches.return_value = reports
                self.assertEqual(ios_boot.check(FIRST, 100, reports_only=True)["status"], expected)
            spawn.assert_not_called()


class WeekendEntry(unittest.TestCase):
    """Run verify.main with fake simctl, Xcode and loopback fixtures."""
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.phones = []
        self.events = []
        self.states = {}
        self.fail_shutdown = self.stuck = self.fail_tests = self.fail_boot = False
        self.health = {}
        (self.root / "build").mkdir()
        self.enterContext(patch.dict(verify.os.environ, {"BUILD_SCRATCH_ID": "job",
            "BUILD_SCRATCH_XCODE": str(self.root / "build/xcode"), "BUILD_SCRATCH_DIR": str(self.root / "build")}))
        self.enterContext(patch.object(verify.os, "umask"))
        self.enterContext(patch.object(verify.shutil, "disk_usage", return_value=Mock(free=80 * 1024**3)))
        self.enterContext(patch.object(verify, "run", self.run_command))
        self.enterContext(patch.object(verify, "service", self.service))
        self.enterContext(patch.object(verify, "screenshots"))

    @contextlib.contextmanager
    def service(self, provided, directory, *, focus=False):
        qr = directory / "code.json"
        qr.write_text(json.dumps(dict(mode="live" if focus else "fixture", origin="https://127.0.0.1:4567")))
        qr.chmod(0o600)
        yield qr

    def run_command(self, *args, **kwargs):
        if "fixtures.weekend" in args:
            args[3].mkdir()
            (args[3] / "receipt.json").write_text(json.dumps(dict(destination="127.0.0.1", originals=0,
                pinFailures=0, receivedBytes=1, postedBytes=1, reviewed=11, items=11, audioBytes=0)))
        elif args[:2] == ("xcrun", "xcresulttool"):
            return json.dumps(dict(passedTests=1, failedTests=0, skippedTests=0))
        elif args[0] == "xcodebuild":
            if args[-1] == "test-without-building":
                self.events.append(("test", self.phones[-1]))
                if self.fail_tests:
                    raise verify.GateError("XCTest failed")
        elif args[0] == verify.HELPER or args[2] == "create":
            self.assertLess(len(self.phones), 3, "unexpected fourth simulator")
            phone = [FIRST, SECOND, "CCCCCCCC-CCCC-4CCC-9CCC-CCCCCCCCCCCC"][len(self.phones)]
            self.phones.append(phone)
            self.events.append(("create", args[-2]))
            return phone
        elif args[2] == verify.BOOT_CHECK:
            self.events.append(("reports" if "--reports-only" in args else "check", args[3]))
            return json.dumps(dict(status=next(self.health.get(args[3], iter(())), "ready")))
        elif args[2:4] == ("list", "runtimes"):
            return json.dumps(dict(runtimes=[dict(identifier="test.iOS-27-2", version="27.2",
                isAvailable=True, supportedDeviceTypes=[dict(identifier="test.iPhone-SE-3rd-generation"),
                                                       dict(identifier="test.iPhone-16-Pro-Max")])]))
        elif args[2:4] == ("list", "devices"):
            return json.dumps(dict(devices={"test": [dict(udid=k, state=v) for k, v in self.states.items()]}))
        else:
            action, udid = args[2:4]
            self.assertIn(udid, self.phones)
            self.events.append((action, udid))
            if action == "boot":
                self.states[udid] = "Booted"
            if action == "bootstatus" and udid == FIRST and self.fail_boot:
                raise verify.GateError("bootstatus failed (55)")
            if action == "get_app_container":
                return str(self.root / udid)
            if action == "shutdown":
                if self.fail_shutdown:
                    raise verify.GateError("xcrun failed (37)")
                if not self.stuck:
                    self.states[udid] = "Shutdown"

    def invoke(self, *args):
        with patch.object(sys, "argv", ["verify.py", "--evidence-dir", str(self.root / "proof"),
                                       "--private-results", str(self.root / "private"), *args]):
            verify.main()

    def test_one_healthy_boot_per_size(self):
        self.invoke()
        self.assertEqual(self.phones, [FIRST, SECOND])
        self.assertEqual([value for event, value in self.events if event == "create"],
                         ["test.iPhone-SE-3rd-generation", "test.iPhone-16-Pro-Max"])
        self.assertEqual([u for event, u in self.events if event == "test"], [FIRST]*3 + [SECOND]*3)
        self.assertEqual(self.states, {FIRST: "Shutdown", SECOND: "Shutdown"})
        self.assertFalse(any(event == "delete" for event, _ in self.events))

    def test_one_total_recovery_even_for_both_sizes(self):
        self.health = {FIRST: iter(["crash"]), "CCCCCCCC-CCCC-4CCC-9CCC-CCCCCCCCCCCC": iter(["crash"])}
        with self.assertRaisesRegex(verify.GateError, "PosterBoard.*already used"):
            self.invoke()
        self.assertEqual(len(self.phones), 3)
        self.assertEqual([u for event, u in self.events if event == "install"], [SECOND])
        self.assertTrue(all(state == "Shutdown" for state in self.states.values()))

    def test_matching_report_after_failed_bootstatus(self):
        self.fail_boot = True
        self.health[FIRST] = iter(["crash"])
        self.invoke("--device", "compact")
        self.assertIn(("reports", FIRST), self.events)
        self.assertNotIn(("install", FIRST), self.events)
        self.assertIn(("install", SECOND), self.events)
        record = json.loads(next((self.root / "private").glob("*/boot-1.json")).read_text())
        self.assertIn("bootstatus failed", record["bootError"])

    def test_failed_bootstatus_without_confirmation_never_installs(self):
        self.fail_boot = True
        self.health[FIRST] = iter(["unavailable"])
        with self.assertRaisesRegex(verify.GateError, "bootstatus failed"):
            self.invoke()
        self.assertEqual(self.phones, [FIRST])
        self.assertNotIn(("install", FIRST), self.events)

    def test_repeat_failure_never_installs(self):
        self.health = {FIRST: iter(["crash"]), SECOND: iter(["crash"])}
        with self.assertRaisesRegex(verify.GateError, "PosterBoard.*attempt 2"):
            self.invoke()
        self.assertEqual(self.phones, [FIRST, SECOND])
        self.assertFalse(any(event == "install" for event, _ in self.events))

    def test_late_report_during_last_suite_fails_without_retry(self):
        self.health[FIRST] = iter(["ready"]*4 + ["crash"])
        with self.assertRaisesRegex(verify.GateError, "PosterBoard.*complete"):
            self.invoke()
        self.assertEqual(self.events.count(("test", FIRST)), 3)
        self.assertEqual(self.phones, [FIRST])

    def test_shutdown_failure_prevents_replacement(self):
        self.fail_shutdown = True
        self.health[FIRST] = iter(["crash"])
        with self.assertRaisesRegex(verify.GateError, "PosterBoard.*shutdown.*37"):
            self.invoke()
        self.assertEqual(self.phones, [FIRST])

    def test_shutdown_failure_after_success_prevents_next_size(self):
        self.fail_shutdown = True
        with self.assertRaisesRegex(verify.GateError, "shutdown.*37"):
            self.invoke()
        self.assertEqual(self.phones, [FIRST])

    def test_unverified_shutdown_blocks_progress(self):
        self.stuck = True
        with self.assertRaisesRegex(verify.GateError, "shutdown could not be verified"):
            self.invoke()
        self.assertEqual(self.phones, [FIRST])

    def test_xctest_failure_primary_even_when_teardown_fails(self):
        self.fail_tests = self.fail_shutdown = True
        with self.assertRaisesRegex(verify.GateError, "XCTest failed.*shutdown.*37"):
            self.invoke()
        self.assertEqual(self.events.count(("test", FIRST)), 1)
        self.assertEqual(self.phones, [FIRST])

    def test_local_teardown_deletes_only_the_owned_device(self):
        with patch.dict(verify.os.environ, {"BUILD_SCRATCH_ID": ""}), patch.object(verify, "HELPER", self.root / "absent"):
            self.invoke("--device", "compact")
        self.assertEqual([u for event, u in self.events if event == "delete"], [FIRST])
