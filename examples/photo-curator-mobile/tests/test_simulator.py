"""Synthetic diagnostics and the real Weekend admission/teardown path, no devices."""
import contextlib
from datetime import datetime, timezone
import hashlib
import json
import plistlib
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


class HostedShare(unittest.TestCase):
    original = b"\xff\xd8\xffgenerated-second-photo"
    item = {"file": "a002.jpeg", "sha256": hashlib.sha256(original).hexdigest()}

    def test_both_jpeg_suffixes_for_the_exact_corrected_original(self):
        for name in ("a002.jpg", "a002.jpeg"):
            verify.check_hosted_share([self.item | {"file": name}], self.original)

    def test_wrong_selection_extra_items_and_wrong_bytes_fail(self):
        wrong = hashlib.sha256(b"\xff\xd8\xffgenerated-first-photo").hexdigest()
        for shared in ([], [self.item, self.item], [self.item | {"file": "a001.jpeg"}],
                       [self.item | {"file": "a002.png"}], [self.item | {"sha256": wrong}],
                       [self.item | {"file": "a001.jpeg", "sha256": wrong}], [{}], None):
            with self.subTest(shared=shared), self.assertRaises(verify.GateError):
                verify.check_hosted_share(shared, self.original)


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
                patch.object(ios_boot.time, "monotonic", return_value=83), \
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

    def test_failed_boot_scans_until_deadline_without_launchd(self):
        for elapsed, arrival, owner, expected, waits in (
            (42, 0, FIRST, "crash", []),
            (42, 1, FIRST, "crash", [1]),
            (42.5, 2.5, FIRST, "crash", [1, 1, .5]),
            (42, 1, SECOND, "unavailable", [1, 1, 1]),
            (42, None, FIRST, "unavailable", [1, 1, 1]),
            (55, None, FIRST, "unavailable", []),
            (55, 0, FIRST, "crash", []),
        ):
            with self.subTest(elapsed=elapsed, arrival=arrival, owner=owner):
                clock, sleeps = 0, []
                def advance(seconds):
                    nonlocal clock
                    sleeps.append(seconds)
                    clock += seconds
                def reports(udid, since):
                    if arrival is not None and clock >= arrival and udid == owner:
                        return [dict(signal="SIGTRAP")]
                    return []
                with patch.object(ios_boot.time, "time", return_value=110), \
                        patch.object(ios_boot.time, "monotonic", side_effect=lambda: clock), \
                        patch.object(ios_boot.time, "sleep", side_effect=advance), \
                        patch.object(ios_boot.subprocess, "run") as spawn, \
                        patch.object(ios_boot, "crashes", side_effect=reports) as match:
                    result = ios_boot.check(FIRST, 100, reports_only=True, elapsed=elapsed)
                    self.assertEqual(result["status"], expected)
                    self.assertEqual(sleeps, waits)
                    self.assertEqual(match.call_count, len(waits) + 1)
                    spawn.assert_not_called()


class WeekendEntry(unittest.TestCase):
    """Run verify.main with fake simctl, Xcode and loopback fixtures."""
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.phones = []
        self.events = []
        self.suites = []
        self.selectors = []
        self.build_origins = []
        self.malformed_origin = False
        self.welcome_count = 1
        self.contract_details = None
        self.contract_aggregate = 12
        self.contract_queries = []
        self.states = {}
        self.fail_shutdown = self.stuck = self.fail_tests = self.fail_boot = False
        self.already_stopped = self.missing = False
        self.report = None
        self.health = {}
        (self.root / "build").mkdir()
        self.enterContext(patch.dict(verify.os.environ, {"BUILD_SCRATCH_ID": "job",
            "BUILD_SCRATCH_XCODE": str(self.root / "build/xcode"), "BUILD_SCRATCH_DIR": str(self.root / "build"),
            "PHOTO_CURATOR_HOSTED_ORIGIN": "https://unreviewed.invalid"}))
        self.enterContext(patch.object(verify.os, "umask"))
        self.enterContext(patch.object(verify.shutil, "disk_usage", return_value=Mock(free=80 * 1024**3)))
        self.enterContext(patch.object(verify, "run", self.run_command))
        self.enterContext(patch.object(verify, "service", self.service))
        self.enterContext(patch.object(verify, "screenshots"))
        self.hosted = self.enterContext(patch.object(verify, "hosted_journey", return_value=1))

    @contextlib.contextmanager
    def service(self, provided, directory, *, focus=False, controls=False):
        self.assertIn("HostedWelcome", self.suites, "fixture service before blank welcome test")
        qr = directory / "code.json"
        qr.write_text(json.dumps(dict(mode="live" if focus else "fixture", origin="https://127.0.0.1:4567")))
        qr.chmod(0o600)
        if controls:
            self.assertTrue(focus, "Only the private focused server provides scripted pairing controls")
            for name in ("hold.json", "legacy.json", "legacy-fresh.json", "interrupted.json"):
                path = directory / name
                path.write_bytes(qr.read_bytes())
                path.chmod(0o600)
        yield qr

    def run_command(self, *args, **kwargs):
        if args[:2] == ("git", "rev-parse"):
            return "a" * 40 + "\n" + "b" * 40
        if args[:2] == ("git", "status"):
            return ""
        if "fixtures.weekend" in args:
            args[3].mkdir()
            for name in ("IMG_0001.jpg", "IMG_0002.jpg"):
                (args[3] / name).write_bytes(b"generated")
            (args[3] / "receipt.json").write_text(json.dumps(dict(destination="127.0.0.1", originals=0,
                pinFailures=0, receivedBytes=1, postedBytes=1, reviewed=11, items=11, audioBytes=0)))
        elif args[:2] == ("xcrun", "xcresulttool"):
            suite_name = Path(args[-1]).stem
            if args[4] == "tests":
                self.assertEqual(suite_name, "WeekendTests")
                self.contract_queries.append(suite_name)
                names = (
                    "testHostedRedirectCannotForwardSecretOrMedia",
                    "testHostedProofAndServiceContract",
                    "testSyntheticHostedAccessStatusBudgetAndConsent",
                    "testHosted503RetainsReviewAndReconcilesBeforeRetry",
                    "testHosted503PreservesUnconfirmedEvidenceAndManualCancel",
                    "testHostedDisconnectedAfterEvidencePostRequiresReconciliationAndFreshConsent",
                )
                cases = [dict(nodeType="Test Case", nodeIdentifier=f"ContractTests/{name}()", result="Passed")
                         for name in names]
                if self.contract_details == "missing":
                    cases.pop()
                elif self.contract_details == "failed":
                    cases[-1]["result"] = "Failed"
                elif self.contract_details == "skipped":
                    cases[-1]["result"] = "Skipped"
                elif self.contract_details == "duplicate":
                    cases.append(dict(cases[-1]))
                elif self.contract_details == "wrongSuite":
                    cases[-1]["nodeIdentifier"] = cases[-1]["nodeIdentifier"].replace("ContractTests/", "OtherTests/")
                return json.dumps(dict(testNodes=[dict(nodeType="Test Plan", children=[
                    dict(nodeType="Test Suite", children=cases)])]))
            self.assertEqual(args[4], "summary")
            count = self.welcome_count if suite_name == "HostedWelcome" else (
                self.contract_aggregate if suite_name == "WeekendTests" else 1)
            return json.dumps(dict(passedTests=count, failedTests=0, skippedTests=0))
        elif args[0] == "xcodebuild":
            settings = [arg for arg in args if str(arg).startswith("PHOTO_CURATOR_HOSTED_ORIGIN=")]
            self.assertEqual(len(settings), 1, "ambient origin must not control the build")
            origin = settings[0].split("=", 1)[1]
            self.assertIn(origin, ("", verify.HOSTED_ORIGIN))
            if args[-1] == "test-without-building":
                self.events.append(("test", self.phones[-1]))
                self.suites.append(Path(args[args.index("-resultBundlePath") + 1]).stem)
                self.selectors.extend(arg for arg in args if str(arg).startswith("-only-testing:"))
                if self.suites[-1] == "HostedWelcome":
                    self.assertFalse((self.container_root / self.phones[-1] / "Documents/WeekendFixture").exists())
                    self.assertEqual(self.selectors[-1], "-only-testing:WeekendJourney/JourneyTests/" +
                        ("testHostedWelcomeConfigured" if origin else "testHostedWelcomeUnconfigured"))
                if self.fail_tests:
                    raise verify.GateError("XCTest failed")
            else:
                configuration = args[args.index("-configuration") + 1]
                self.build_origins.append((configuration, origin))
                dd = Path(args[args.index("-derivedDataPath") + 1])
                info = dd / "Build/Products" / (configuration + "-iphonesimulator/Weekend.app/Info.plist")
                info.parent.mkdir(parents=True, exist_ok=True)
                info.write_bytes(plistlib.dumps({"PhotoCuratorHostedOrigin": "https://unreviewed.invalid"
                                                 if self.malformed_origin else origin}))
        elif args[0] == verify.HELPER or args[2] == "create":
            self.assertLess(len(self.phones), 3, "unexpected fourth simulator")
            phone = [FIRST, SECOND, "CCCCCCCC-CCCC-4CCC-9CCC-CCCCCCCCCCCC"][len(self.phones)]
            self.phones.append(phone)
            self.events.append(("create", args[-2]))
            return phone
        elif args[2] == verify.BOOT_CHECK:
            self.assertEqual(args[5], "--elapsed")
            self.assertGreaterEqual(float(args[6]), 0)
            self.events.append(("reports" if "--reports-only" in args else "check", args[3]))
            if self.report and "--reports-only" in args:
                fixture = verify.BOOT_CHECK.parent / "recorder-gate/boot-report-fixture.py"
                return subprocess.check_output([sys.executable, "-IB", fixture, self.report, *args[2:]],
                                               text=True, timeout=5)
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
                if self.already_stopped:
                    self.states[udid] = "Shutdown"
                if self.missing:
                    del self.states[udid]
                raise verify.GateError("bootstatus failed (55)")
            if action == "get_app_container":
                return str(self.container_root / udid)
            if action == "shutdown":
                if self.fail_shutdown:
                    raise verify.GateError("xcrun failed (37)")
                if not self.stuck:
                    self.states[udid] = "Shutdown"

    def invoke(self, *args, root=None):
        root = root or self.root
        self.container_root = root
        with patch.object(sys, "argv", ["verify.py", "--evidence-dir", str(root / "proof"),
                                       "--private-results", str(root / "private"), *args]):
            verify.main()

    def test_one_healthy_boot_per_size(self):
        self.invoke()
        self.assertEqual(self.phones, [FIRST, SECOND])
        self.assertEqual([value for event, value in self.events if event == "create"],
                         ["test.iPhone-SE-3rd-generation", "test.iPhone-16-Pro-Max"])
        self.assertEqual([u for event, u in self.events if event == "test"], [FIRST]*9 + [SECOND]*9)
        self.assertEqual(self.suites, ["HostedWelcome", "WeekendTests", "RevocationTests", "Accessibility", "Consent",
                                       "Interrupted", "Recovery", "Pairing", "WeekendJourney"] * 2)
        self.assertEqual(self.states, {FIRST: "Shutdown", SECOND: "Shutdown"})
        self.assertFalse(any(event == "delete" for event, _ in self.events))


    def test_configured_both_uses_exact_origin_and_welcome_selector(self):
        self.invoke("--hosted-configured")
        self.assertEqual(self.build_origins, [("Release", verify.HOSTED_ORIGIN), ("Debug", verify.HOSTED_ORIGIN)])
        for size in ("compact", "large"):
            counts = json.loads((self.root / "proof" / size / "tests.json").read_text())
            self.assertIs(counts["hostedConfigured"], True)
            self.assertEqual(counts["welcomeTests"], 1)
            self.assertEqual(counts["journeyTests"], 5)
            self.assertEqual(counts["hostedJourneyTests"], 1)
            self.assertEqual(counts["hostedContractTests"], 6)
        self.assertEqual(self.contract_queries, ["WeekendTests", "WeekendTests"])
        self.assertEqual(self.selectors.count("-only-testing:WeekendJourney/JourneyTests/testHostedWelcomeConfigured"), 2)

    def test_unconfigured_welcome_only_never_starts_fixtures(self):
        self.invoke("--device", "compact", "--welcome-only")
        self.assertEqual(self.build_origins, [("Release", ""), ("Debug", "")])
        self.assertEqual(self.suites, ["HostedWelcome"])
        self.assertEqual(self.selectors, ["-only-testing:WeekendJourney/JourneyTests/testHostedWelcomeUnconfigured"])
        counts = json.loads((self.root / "proof/compact/tests.json").read_text())
        self.assertEqual(counts, {"unitTests": 0, "journeyTests": 0, "hostedConfigured": False, "welcomeTests": 1, "hostedContractTests": 0})
        self.assertFalse(self.contract_queries)
        self.assertFalse((self.root / "proof/compact/receipt.json").exists())

    def test_named_contract_inventory_fails_closed_despite_green_aggregate(self):
        for defect in ("missing", "failed", "skipped", "duplicate", "wrongSuite"):
            with self.subTest(defect=defect):
                self.contract_details = defect
                self.phones.clear()
                self.suites.clear()
                folder = self.root / defect
                folder.mkdir()
                with self.assertRaisesRegex(verify.GateError, "named hosted contract test"):
                    self.invoke("--device", "compact", "--hosted-configured", root=folder)
                self.assertFalse((folder / "proof/compact/tests.json").exists())
                self.assertEqual(self.suites, ["HostedWelcome", "WeekendTests"])

    def test_named_contract_inventory_rejects_inconsistent_aggregate(self):
        self.contract_aggregate = 5
        with self.assertRaisesRegex(verify.GateError, "Inconsistent hosted contract"):
            self.invoke("--device", "compact", "--hosted-configured")
        self.assertFalse((self.root / "proof/compact/tests.json").exists())

    def test_wrong_plist_origin_stops_before_simulator_creation(self):
        self.malformed_origin = True
        with self.assertRaisesRegex(verify.GateError, "built app hosted origin mismatch"):
            self.invoke("--hosted-configured")
        self.assertEqual(self.phones, [])

    def test_extra_welcome_result_rejected(self):
        self.welcome_count = 2
        with self.assertRaisesRegex(verify.GateError, "exactly one hosted welcome"):
            self.invoke("--device", "compact", "--welcome-only")
        self.assertEqual(self.suites, ["HostedWelcome"])
        self.assertFalse((self.root / "proof/compact/tests.json").exists())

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

    def test_already_shutdown_after_failed_boot_needs_no_second_shutdown(self):
        self.fail_boot = self.already_stopped = True
        self.report = "delayed"
        self.invoke("--device", "compact")
        self.assertEqual(self.phones, [FIRST, SECOND])
        self.assertNotIn(("shutdown", FIRST), self.events)
        self.assertIn(("shutdown", SECOND), self.events)

    def test_failed_boot_requires_current_matching_report_within_remaining_budget(self):
        self.fail_boot = True
        for mode in ("foreign", "missing", "expired", "stale"):
            with self.subTest(mode=mode):
                self.report = mode
                self.phones.clear()
                folder = self.root / mode
                folder.mkdir()
                with self.assertRaisesRegex(verify.GateError, "bootstatus failed"):
                    self.invoke("--device", "compact", root=folder)
                self.assertEqual(self.phones, [FIRST])
                self.assertNotIn(("install", FIRST), self.events)
                result = json.loads(next((folder / "private").glob("*/boot-1.json")).read_text())
                self.assertEqual(result["checks"][0]["status"], "unavailable")
                self.assertEqual(result["checks"][0]["elapsed"], 49 if mode == "expired" else 45)

    def test_missing_owned_device_blocks_replacement(self):
        self.fail_boot = self.missing = True
        self.health[FIRST] = iter(["crash"])
        with self.assertRaisesRegex(verify.GateError, "bootstatus failed.*state could not be verified"):
            self.invoke()
        self.assertEqual(self.phones, [FIRST])
        self.assertNotIn(("shutdown", FIRST), self.events)

    def test_repeat_failure_never_installs(self):
        self.health = {FIRST: iter(["crash"]), SECOND: iter(["crash"])}
        with self.assertRaisesRegex(verify.GateError, "PosterBoard.*attempt 2"):
            self.invoke()
        self.assertEqual(self.phones, [FIRST, SECOND])
        self.assertFalse(any(event == "install" for event, _ in self.events))

    def test_late_report_during_last_suite_fails_without_retry(self):
        self.health[FIRST] = iter(["ready"]*10 + ["crash"])
        with self.assertRaisesRegex(verify.GateError, "PosterBoard.*complete"):
            self.invoke()
        self.assertEqual(self.events.count(("test", FIRST)), 9)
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
