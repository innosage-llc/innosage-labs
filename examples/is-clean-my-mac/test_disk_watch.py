"""Synthetic regression tests. No system commands or live data are used."""

from contextlib import ExitStack, redirect_stdout
from datetime import datetime, timedelta, timezone
from io import StringIO
import json
import os
from pathlib import Path
import plistlib
import stat
import subprocess
import sys
from tempfile import TemporaryDirectory
from time import monotonic
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import disk_watch as watch
import disk_watch_install as setup


class QuickBuildTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        home = Path(temporary.name).resolve()
        self.gradle = home / ".gradle/caches/build-cache-1"
        self.project = home / "Library/Developer/Xcode/DerivedData/Example"
        self.build = self.project / "Build"
        for path in (self.gradle, self.gradle.parent / "modules-2", self.build,
                     self.project / "SourcePackages", self.project / "Index"):
            path.mkdir(parents=True)
            (path / "data").write_bytes(b"sample" * 2048)
        # Scale down the byte threshold to keep the test files small.
        config = patch.multiple(watch, HOME_DIR=home, GB=10000)
        config.start()
        self.addCleanup(config.stop)
        self.now = datetime.now(timezone.utc).timestamp() + 15 * 86400

    def scan(self):
        return watch.quick_build_outputs(monotonic() + 5, self.now)

    def test_only_local_output_folders_with_old_writes(self):
        rows, incomplete = self.scan()
        self.assertFalse(incomplete)
        self.assertEqual({row["kind"]: row["path"] for row in rows},
                         {"Xcode": self.build, "Gradle": self.gradle})
        self.assertTrue(all(row["status"] == "complete" for row in rows))
        with patch.object(watch, "GB", 10**9):
            self.assertEqual(self.scan(), ([], False))

    def test_new_descendant_write_disqualifies_old_folder(self):
        nested = self.build / "nested"
        nested.mkdir()
        file = nested / "data"
        file.touch()
        os.utime(file, (self.now, self.now))
        boundary = int(self.now - 14 * 86400)
        os.utime(self.gradle / "data", (boundary, boundary))
        rows, incomplete = self.scan()
        self.assertFalse(incomplete)
        self.assertEqual([row["path"] for row in rows], [self.gradle])
        self.assertAlmostEqual(rows[0]["last_write"], boundary, places=4)

    def test_no_link_traversal_or_partial_recommendations(self):
        self.build.rename(self.project / "Elsewhere")
        self.build.symlink_to(self.project / "Elsewhere")
        (self.gradle / "link").symlink_to(self.project)
        rows, incomplete = self.scan()
        self.assertFalse(incomplete)
        self.assertEqual([row["path"] for row in rows], [self.gradle])
        with patch.object(watch, "quick_build_measure", side_effect=PermissionError):
            self.assertEqual(self.scan(), ([], True))
        self.assertEqual(watch.quick_build_outputs(monotonic() - 1, self.now), ([], True))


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

    def test_urgent_triage_prioritizes_simulator_and_ranks_fresh_sizes(self):
        with TemporaryDirectory() as temporary:
            home = Path(temporary)
            devices = home / "Devices"
            workspace = home / "gitlab-ci-shared"
            git = home / ".git"
            for folder in (devices, workspace, git):
                folder.mkdir()
            command_deadlines = []
            uuid = "12345678-1234-5678-9234-123456789ABC"

            def probe(argv, deadline, timeout, env):
                command_deadlines.append(deadline)
                if argv[0] == "/usr/bin/xcrun":
                    self.assertEqual(argv[2:], ["list", "devices", "--json"])
                    return json.dumps({"devices": {"iOS": [{"udid": uuid, "name": "Test",
                                                            "state": "Shutdown"}]}})
                if argv[0] == "mo":
                    self.assertEqual(argv[1:], ["analyze", "--json", str(devices)])
                    return json.dumps({"total_size": 5 * watch.GB, "scan_status": "partial",
                                       "entries": [{"name": uuid, "is_dir": True,
                                                    "size": 4 * watch.GB}]})
                if argv[-1] == str(workspace):
                    raise subprocess.TimeoutExpired(argv, 5)
                if argv[-1] == str(git):
                    raise subprocess.CalledProcessError(1, argv, f"1000\t{git}\n")
                self.fail(f"Unexpected command: {argv}")

            deadline = monotonic() + 10
            with patch.multiple(watch, HOME_DIR=home, WATCHED={"Simulator devices": devices,
                                "Home Git database": git}), patch.object(watch, "probe_command", probe), \
                    patch.object(watch, "docker_cache", return_value=("20 GB", "12 GB (60%)")), \
                    patch.object(watch, "quick_probes", return_value={"Build outputs": ([], False),
                                 "Open files": None, "Trash": (0, "complete"), "iOS runtimes": []}):
                report, sizes = watch.urgent_report("mo", 30 * watch.GB, deadline)
            self.assertEqual(len(command_deadlines), 4)
            self.assertEqual(len(set(command_deadlines)), 1)
            self.assertLess(command_deadlines[0], deadline)
            self.assertIn("Urgent disk triage", report)
            self.assertIn("**Trash**", report)
            self.assertIn("No qualifying images", report)
            self.assertIn("CI workspace | — | Timed out", report)
            self.assertIn("Home Git directory | 0.0 GB | Partial lower bound", report)
            self.assertIn(uuid, report)
            self.assertEqual(sizes["Simulator devices"]["status"], "partial")
            self.assertNotIn("full device reset", report)
            self.assertLess(report.index("| Docker build cache"), report.index("| Xcode simulator"))

    def test_urgent_check_routes_at_threshold_without_using_regular_scan(self):
        with TemporaryDirectory() as temporary, patch.object(watch, "DATA_DIR", Path(temporary)), \
                patch.object(watch, "startup_available", return_value=40 * watch.GB - 1), \
                patch.object(watch, "urgent_report", return_value=("urgent report\n", {})) as triage, \
                patch.object(watch, "collect") as collect, redirect_stdout(StringIO()) as stdout:
            watch.check(None, False)
            self.assertEqual((Path(temporary) / "latest-alert.md").read_text(), "urgent report\n")
            self.assertEqual((Path(temporary) / "latest.md").read_text(), stdout.getvalue())
            triage.assert_called_once()
            collect.assert_not_called()
            with patch.object(watch, "startup_available", return_value=40 * watch.GB), \
                    self.assertRaisesRegex(ValueError, "Mole executable"):
                watch.check(None, False)

    def test_two_same_day_urgent_checks_record_samples_and_notify_once(self):
        with TemporaryDirectory() as temporary, patch.object(watch, "DATA_DIR", Path(temporary)), \
                patch.object(watch, "startup_available", return_value=39 * watch.GB), \
                patch.object(watch, "urgent_report", return_value=("urgent\n", {})), \
                patch.object(watch, "probe_command") as notify, redirect_stdout(StringIO()):
            watch.check(None, True)
            watch.check(None, True)
            notify.assert_called_once()
            samples = json.loads((Path(temporary) / "history.json").read_text())
            self.assertEqual([sample["alert"] for sample in samples], ["Urgent", "Urgent"])
            self.assertEqual([sample.get("notification") for sample in samples], ["requested", None])

    def test_probe_enforces_deadline_on_real_subprocess(self):
        started = monotonic()
        with self.assertRaises(subprocess.TimeoutExpired):
            watch.probe_command([sys.executable, "-c", "import time; time.sleep(30)"],
                                deadline=started + 0.25)
        self.assertLess(monotonic() - started, 2)

    def test_rank_folders_orders_roots_and_marks_nested_partial_rows(self):
        entries = [
            {"path": "/example/Home/Library", "name": "Mostly measured", "size": 3 * watch.GB,
             "is_dir": True, "scan_status": "partial"},
            {"path": "/example/Apps", "size": 4 * watch.GB, "is_dir": True},
            {"path": "/example/Home", "size": 8 * watch.GB, "is_dir": True},
            {"path": "/example/Home", "name": "Subset", "size": watch.GB, "is_dir": True, "insight": True},
            {"path": "/example/Offline", "size": 9 * watch.GB, "is_dir": True, "scan_status": "unavailable"},
            {"path": "/example/private.file", "size": 99 * watch.GB, "is_dir": False},
        ]
        roots, nested = watch.rank_folders(entries)
        self.assertEqual([path.name for path, _, _ in roots], ["Home", "Apps", "Offline"])
        self.assertEqual(roots[0][1]["bytes"], 8 * watch.GB)
        self.assertIsNone(roots[2][1]["bytes"])
        self.assertEqual(nested, [(Path("/example/Home/Library"), {
            "name": "Mostly measured", "bytes": 3 * watch.GB, "status": "partial",
            "insight": False, "source": "Mole focused scan",
        }, Path("/example/Home"))])

    def test_startup_storage_matches_data_volume_by_device_and_group(self):
        root = Path("/System/Volumes/Data")
        initial = {"APFSContainerReference": "disk3", "APFSVolumeGroupID": "Group"}
        data = dict(initial, MountPoint=str(root), DeviceIdentifier="disk3s5")
        containers = {"Containers": [{"ContainerReference": "disk7"}, {
            "ContainerReference": "disk3", "CapacityCeiling": 500 * watch.GB,
            "CapacityFree": 200 * watch.GB, "Volumes": [
                {"DeviceIdentifier": "disk3s2", "CapacityInUse": 20 * watch.GB},
                {"DeviceIdentifier": "disk3s5", "CapacityInUse": 270 * watch.GB},
            ],
        }]}
        stats = SimpleNamespace(f_blocks=400, f_bavail=150, f_frsize=watch.GB)
        with patch.object(Path, "is_dir", return_value=True), patch.object(watch.os, "statvfs", return_value=stats), patch.object(watch, "diskutil_plist") as diskutil:
            diskutil.side_effect = [initial, data, containers]
            storage = watch.startup_storage()
            self.assertEqual(storage, {"root": root, "scope": "startup APFS container", "total": 500 * watch.GB,
                                       "available": 200 * watch.GB, "volume_used": 270 * watch.GB})
            diskutil.side_effect = [initial, dict(data, APFSVolumeGroupID="Other group"), containers]
            self.assertEqual(watch.startup_storage()["root"], Path("/"))
            diskutil.side_effect = subprocess.TimeoutExpired("diskutil", 4)
            self.assertEqual(watch.startup_storage()["total"], 400 * watch.GB)

    def test_usage_leads_with_capacity_and_explains_partial_coverage(self):
        root = Path("/example/Data")
        users, apps, private = (root / name for name in ("Users", "Applications", "private"))
        documents, library = (users / "Example" / name for name in ("Documents", "Library"))
        storage = {"root": root, "scope": "startup APFS container", "total": 500 * watch.GB,
                   "available": 200 * watch.GB, "volume_used": 270 * watch.GB}
        scan = {root: (220 * watch.GB, "partial"), users: (170 * watch.GB, "partial"),
                apps: (50 * watch.GB, "complete"), private: (None, "time limit"),
                documents: (90 * watch.GB, "complete"), library: (80 * watch.GB, "partial")}
        with TemporaryDirectory() as directory, ExitStack() as stack:
            stack.enter_context(patch.object(watch, "DATA_DIR", Path(directory)))
            stack.enter_context(patch.object(watch, "startup_storage", return_value=storage))
            folder_scan = stack.enter_context(patch.object(
                watch, "startup_folder_scan", return_value=(scan, [apps, private, documents, library])))
            stack.enter_context(patch.object(watch, "quick_runtimes", return_value=[]))
            which = stack.enter_context(patch.object(watch.shutil, "which", return_value=None))
            stack.enter_context(patch.object(watch.sys, "argv", ["disk_watch.py", "usage", "--timeout", "180"]))
            stack.enter_context(redirect_stdout(StringIO()))
            watch.main()
            which.assert_called_once_with("mo")
            folder_scan.assert_called_once()
            self.assertEqual(folder_scan.call_args.args[0], root)
            self.assertGreater(folder_scan.call_args.args[1], 178)
            self.assertLess(folder_scan.call_args.args[1], 180)
            report = (Path(directory) / "latest-usage.md").read_text()
            self.assertIn("500.0 GB total · 300.0 GB used · **200.0 GB available**", report)
            self.assertEqual(report.count("| Location | Size | Details |"), 1)
            self.assertIn("| Other APFS storage | 30.0 GB |", report)
            self.assertLess(report.index("total"), report.index("/Users"))
            self.assertLess(report.index("/Users"), report.index("/Applications"))
            self.assertIn("80.0 GB | Folder scan · partial", report)
            self.assertIn("Unavailable folders include", report)
            self.assertIn("| **Unattributed volume space** | 50.0 GB | 81%", report)
            self.assertIn("Install Mole", report)
            self.assertTrue(report.rstrip().endswith("Want to free up space? Ask ‘What can I clean up?’"))

    def test_candidates_reports_dated_use_then_writes_and_protects_open_paths(self):
        home = Path("/example")
        launcher = home / "Downloads/Launcher | Update.pkg"
        app = Path("/Applications/Example.app")
        busy = home / ".gradle/caches"
        partial = home / ".npm/_cacache"
        with ExitStack() as stack:
            stack.enter_context(patch.object(watch, "HOME_DIR", home))
            stack.enter_context(patch.object(watch, "startup_available", return_value=31 * watch.GB))
            stack.enter_context(patch.object(watch, "candidate_usage_context", return_value="Recent Usage recorded 500 GB total."))
            stack.enter_context(patch.object(watch, "candidate_open_paths", return_value={busy / "lock"}))
            installers = stack.enter_context(patch.object(watch, "candidate_installers", return_value=[
                (launcher, 200000, "Recorded use", "2.0 GB", "Installer file", "Move to Trash")]))
            apps = stack.enter_context(patch.object(watch, "candidate_apps", return_value=[
                (app, 100000, "Recorded use", "3.0 GB", "Measured app bundle", "Preview uninstall")]))
            cache = stack.enter_context(patch.object(watch, "candidate_cache", side_effect=lambda _, path, *args: (
                (path, 90000, "Directory write", "At least 2.0 GB", "Mole partial reading", "Review cache")
                if path in {partial, busy} else ())))
            stack.enter_context(patch.object(watch, "docker_cache", return_value=("4GB", "3GB (75%)")))
            output = stack.enter_context(redirect_stdout(StringIO()))
            watch.cleanup_candidates("mo", 60)
        report = output.getvalue()
        self.assertIn("31.0 GB available", report)
        self.assertIn("Recent Usage recorded 500 GB", report)
        self.assertIn(watch.CANDIDATE_TABLE, report)
        self.assertLess(report.index("Example.app"), report.index(r"Launcher \x7c Update.pkg"))
        self.assertLess(report.index("Launcher"), report.index(".npm/_cacache"))
        self.assertNotIn(".gradle/caches", report)
        self.assertIn("At least 2.0 GB | Mole partial reading", report)
        self.assertIn("3GB (75%) | Docker estimates reclaimable", report)
        deadline = installers.call_args.args[0]
        self.assertEqual(apps.call_args.args[0], deadline)
        self.assertTrue(all(call.args[2] == deadline for call in cache.call_args_list))

    def test_candidate_metadata_distinguishes_spotlight_use_and_missing_dates(self):
        path = Path("/example")
        self.assertEqual(watch.candidate_date(path, lambda *_: "2020-01-01 00:00:00 +0000"),
                         (1577836800, "Recorded use"))
        self.assertEqual(watch.candidate_date(path, lambda *_: "(null)", 0), (0, "File write"))
        self.assertEqual(watch.candidate_date(path, lambda *_: "(null)"), (None, "Unknown"))
        files = watch.candidate_open_paths(lambda *_: "p1\0\nn/System/Volumes/Data/Users/Example/a\0\nn/tmp/b\0")
        self.assertEqual(files, {Path("/Users/Example/a"), Path("/tmp/b")})

    def test_candidate_apps_sizes_only_bundles_with_old_recorded_use(self):
        with TemporaryDirectory() as directory:
            apps = Path(directory).resolve() / "Applications"
            for name in ("Old.app", "Recent.app", "Unknown.app"):
                (apps / name).mkdir(parents=True)
            (apps / "Link.app").symlink_to(apps / "Old.app")
            now = 200 * 86400
            dates = {"Old.app": (0, "Recorded use"), "Recent.app": (now - 1, "Recorded use")}

            def stat_bundle(path, runner):
                self.assertEqual(path.name, "Old.app")
                return {"bytes": watch.GB, "status": "complete"}

            with patch.object(watch, "candidate_date", side_effect=lambda path, *_: dates.get(path.name, (None, "Unknown"))), \
                    patch.object(watch, "triage_folder", side_effect=stat_bundle):
                rows = watch.candidate_apps(monotonic() + 2, None, now, [apps])
            self.assertEqual(len(rows), 1)
            self.assertEqual(rows[0][:5], (apps / "Old.app", 0, "Recorded use", "1.0 GB", "Measured app bundle"))

    def test_candidate_cache_excludes_recent_and_linked_directories(self):
        with TemporaryDirectory() as directory:
            path = Path(directory).resolve() / "example-cache"
            path.mkdir()
            linked = path.parent / "linked"
            linked.symlink_to(path)
            now = path.stat().st_mtime
            with patch.object(watch, "bounded_mole_scan", return_value=(
                    {"bytes": watch.GB, "status": "complete"}, {})) as scan:
                self.assertEqual(watch.candidate_cache("mo", path, 100, "Review", now), ())
                self.assertEqual(watch.candidate_cache("mo", linked, 100, "Review", now + 31 * 86400), ())
                scan.assert_not_called()
                row = watch.candidate_cache("mo", path, 100, "Review", now + 31 * 86400)
                self.assertEqual(row[2:5], ("Directory write", "1.0 GB", "Mole measured"))
                scan.assert_called_once_with("mo", path, 100, 20)

    def test_candidate_paths_preserve_spaces_and_escape_exact_names(self):
        self.assertEqual(watch.candidate_table_path(Path("/example/Tool 2.dmg")), "`/example/Tool 2.dmg`")
        self.assertEqual(watch.candidate_table_path(Path("/example/Tool  2.dmg")), r"`/example/Tool\x20\x202.dmg`")
        self.assertEqual(watch.candidate_table_path(Path("/example/Tool\n2.dmg")), r"`/example/Tool\n2.dmg`")
        self.assertEqual(watch.candidate_table_path(Path(r"/example/Tool\n2.dmg")), r"`/example/Tool\\n2.dmg`")

    def test_candidate_context_reuses_only_recent_startup_usage(self):
        with TemporaryDirectory() as directory, patch.object(watch, "DATA_DIR", Path(directory)):
            report = Path(directory) / "latest-usage.md"
            report.write_text("**Startup disk** · 500.0 GB total · 100.0 GB used")
            timestamp = report.stat().st_mtime
            self.assertIn("500.0 GB total", watch.candidate_usage_context(timestamp + 60))
            self.assertIsNone(watch.candidate_usage_context(timestamp + 901))
            report.write_text("# What's taking up space?\n\nFocused folder")
            self.assertIsNone(watch.candidate_usage_context(report.stat().st_mtime))

    def test_candidates_entry_uses_one_minute_without_mole(self):
        with patch.object(watch.sys, "platform", "darwin"), \
             patch.object(watch.sys, "argv", ["disk_watch.py", "candidates"]), \
             patch.object(watch.shutil, "which", return_value=None), \
             patch.object(watch, "cleanup_candidates") as scan:
            watch.main()
            scan.assert_called_once_with(None, 60)

    def test_ranked_installers_find_large_download_and_veto_recent_write(self):
        now = datetime(2030, 1, 8, tzinfo=timezone.utc).timestamp()

        def entry(name, days, megabytes):
            info = SimpleNamespace(st_mode=stat.S_IFREG, st_mtime=now - days * 86400,
                                   st_blocks=megabytes * 10**6 // 512)
            return SimpleNamespace(path=f"/example/Downloads/{name}.dmg",
                                   stat=lambda *, follow_symlinks: info)

        entries = [entry(f"tiny-{i}", 300 + i, 110) for i in range(12)]
        entries.extend([entry("large", 120, 8000), entry("recent", 2, 9000)])

        def metadata(argv, timeout):
            self.assertEqual(argv[0], "/usr/bin/mdls")
            return "2028-01-01 00:00:00 +0000"

        with patch.object(watch, "HOME_DIR", Path("/example")), \
                patch.object(watch.os, "scandir") as scandir:
            scandir.return_value.__iter__.return_value = entries
            rows = watch.candidate_installers(monotonic() + 5, metadata, now, ranked=True)
        names = {row[0].name for row in rows}
        self.assertIn("large.dmg", names)
        self.assertNotIn("recent.dmg", names)

    def test_ranked_apps_require_old_use_and_bundle_write_and_measure_beyond_eight(self):
        with TemporaryDirectory() as directory:
            apps = Path(directory).resolve()
            now = datetime.now(timezone.utc).timestamp()
            old = now - 120 * 86400
            for name in [f"App{i}" for i in range(9)] + ["Updated", "Used", "Unknown"]:
                bundle = apps / f"{name}.app"
                bundle.mkdir()
                if name != "Updated":
                    os.utime(bundle, (old, old))

            def metadata(argv, timeout):
                name = Path(argv[-1]).stem
                if name == "Unknown":
                    return "(null)"
                value = now if name == "Used" else old
                return datetime.fromtimestamp(value, timezone.utc).strftime("%Y-%m-%d %H:%M:%S %z")

            size = {"bytes": watch.GB, "status": "complete"}
            with patch.object(watch, "triage_folder", return_value=size) as measure:
                rows = watch.candidate_apps(monotonic() + 5, metadata, now, [apps], ranked=True)
            self.assertEqual({row.path.stem for row in rows}, {f"App{i}" for i in range(9)})
            self.assertEqual(measure.call_count, 9)

    def test_ranked_cache_and_docker_estimates_stay_in_verification(self):
        row = watch.Candidate(Path("/example/.cache/uv"), 0, "Directory write", "8.0 GB",
                              "Mole measured", watch.UV_CACHE_REVIEW, 8 * watch.GB, "complete")
        report = "\n".join(watch.ranked_candidate_lines([row], ("5GB", "3GB"), True))
        priority, verification = report.split("## Needs verification")
        self.assertIn("No reliable recommendation", priority)
        self.assertIn(".cache/uv", verification)
        self.assertIn("downloads and rebuilds", verification)
        self.assertIn("3GB reclaimable inside Docker", verification)

    def ranked_report(self, installers, apps=(), open_paths=(), open_error=None):
        with ExitStack() as stack:
            stack.enter_context(patch.object(watch.sys, "platform", "darwin"))
            stack.enter_context(patch.object(watch.sys, "argv", ["disk_watch.py", "candidates", "--ranked"]))
            stack.enter_context(patch.object(watch.shutil, "which", return_value=None))
            stack.enter_context(patch.object(watch, "startup_available", return_value=35 * watch.GB))
            stack.enter_context(patch.object(watch, "candidate_usage_context", return_value=None))
            stack.enter_context(patch.object(watch, "candidate_open_paths",
                                             return_value=set(open_paths), side_effect=open_error))
            stack.enter_context(patch.object(watch, "candidate_installers", return_value=list(installers)))
            stack.enter_context(patch.object(watch, "candidate_apps", return_value=list(apps)))
            stack.enter_context(patch.object(watch, "docker_cache", return_value=None))
            output = stack.enter_context(redirect_stdout(StringIO()))
            watch.main()
        report = output.getvalue()
        self.assertIn("## Priority review", report)
        priority, _, verification = report.partition("## Needs verification")
        return priority, verification

    def test_ranked_review_limits_three_and_balances_size_against_age(self):
        now = datetime.now(timezone.utc).timestamp()
        rows = []
        for name, days, size in (("Oldest", 365, 0.11), ("Large", 120, 8), ("Medium", 120, 4),
                                 ("Small", 120, 2), ("Busy", 500, 20)):
            path = Path(f"/example/Downloads/{name}.dmg")
            rows.append((path, now - days * 86400, "Recorded use", f"{size:.1f} GB",
                         "Installer file, allocated size", "Review installer", int(size * watch.GB), "complete"))
        priority, _ = self.ranked_report(rows, open_paths=[rows[-1][0]])
        self.assertEqual(priority.count(".dmg"), 3)
        self.assertLess(priority.index("Large.dmg"), priority.index("Medium.dmg"))
        self.assertLess(priority.index("Medium.dmg"), priority.index("Small.dmg"))
        self.assertNotIn("Busy.dmg", priority)
        self.assertNotIn("Oldest.dmg", priority)

    def test_ranked_review_prioritizes_installers_and_breaks_size_ties_by_age(self):
        now = datetime.now(timezone.utc).timestamp()
        installers = [(Path(f"/example/Downloads/{name}.pkg"), now - days * 86400, "Recorded use",
                       "1.0 GB", "Installer file, allocated size", "Review installer", watch.GB, "complete")
                      for name, days in (("A", 120), ("Z", 240))]
        app = (Path("/Applications/Huge.app"), now - 365 * 86400, "Recorded use", "10.0 GB",
               "Measured app bundle", "Preview uninstall", 10 * watch.GB, "complete")
        priority, _ = self.ranked_report(installers, [app])
        self.assertLess(priority.index("Z.pkg"), priority.index("A.pkg"))
        self.assertLess(priority.index("A.pkg"), priority.index("Huge.app"))

    def test_ranked_review_withholds_partial_weak_and_open_candidates(self):
        date = datetime.now(timezone.utc).timestamp() - 180 * 86400
        partial = (Path("/Applications/Partial.app"), date, "Recorded use", "At least 9.0 GB",
                   "Partial bundle measurement", "Preview uninstall", 9 * watch.GB, "partial")
        busy = (Path("/Applications/Busy.app"), date, "Recorded use", "11.0 GB",
                "Measured app bundle", "Preview uninstall", 11 * watch.GB, "complete")
        weak = (Path("/example/Downloads/Weak.pkg"), date, "File write", "5.0 GB",
                "Installer file, allocated size", "Review installer", 5 * watch.GB, "complete")
        priority, verification = self.ranked_report([weak], [partial, busy], [busy[0] / "Contents/helper"])
        self.assertIn("No reliable recommendation", priority)
        for name in ("Partial.app", "Weak.pkg", "Busy.app"):
            self.assertNotIn(name, priority)
        self.assertIn("Partial.app", verification)
        self.assertIn("Weak.pkg", verification)
        self.assertNotIn("Busy.app", verification)

    def test_ranked_review_fails_closed_when_open_file_probe_fails(self):
        self.assertIsNone(watch.candidate_open_paths(lambda *_: ""))
        date = datetime.now(timezone.utc).timestamp() - 180 * 86400
        row = (Path("/example/Downloads/Installer.pkg"), date, "Recorded use", "8.0 GB",
               "Installer file, allocated size", "Review installer", 8 * watch.GB, "complete")
        priority, verification = self.ranked_report([row], open_error=PermissionError("lsof"))
        self.assertIn("No reliable recommendation", priority)
        self.assertNotIn("Installer.pkg", priority)
        self.assertIn("open-file check was unavailable", priority + verification)

    def test_default_usage_shares_deadline_with_selective_mole_checks(self):
        root = Path("/example")
        storage = {"root": root, "total": 100 * watch.GB,
                   "available": 50 * watch.GB, "volume_used": 40 * watch.GB}
        with TemporaryDirectory() as directory, patch.object(watch, "DATA_DIR", Path(directory)), \
                patch.object(watch, "startup_storage", return_value=storage), \
                patch.object(watch, "monotonic", return_value=10), \
                patch.object(watch, "probe_command", side_effect=subprocess.TimeoutExpired("simctl", 5)) as runtime, \
                patch.object(watch, "startup_folder_scan", return_value=({root: (20 * watch.GB, "partial")}, [])) as native, \
                patch.object(watch, "bounded_mole_scan", side_effect=[
                    ({"bytes": 3 * watch.GB, "status": "partial"}, {}),
                    subprocess.TimeoutExpired("mo", 20),
                ]) as mole, redirect_stdout(StringIO()):
            watch.usage("mo", None, 10)
            report = (Path(directory) / "latest-usage.md").read_text()
        native.assert_called_once_with(root, 59.5)
        runtime.assert_called_once_with(["/usr/bin/xcrun", "simctl", "runtime", "list", "-j"], 69.5, 5)
        self.assertIn("Inventory unavailable", report)
        self.assertEqual(mole.call_count, 2)
        self.assertTrue(all(call.args[2:] == (69.5, 20) for call in mole.call_args_list))
        self.assertIn("timed out", report)
        self.assertIn("at least 3.0 GB", report)
        self.assertIn("| **Unattributed volume space** | 20.0 GB | 50%", report)

    def test_plain_usage_highlights_trash_and_old_image_before_ranking_without_mole(self):
        root = Path("/System/Volumes/Data")
        trash = root / "Users/Example/.Trash"
        large = [root / f"Folder{i}" for i in range(10)]
        readings = {path: (10 * watch.GB, "complete") for path in large}
        readings.update({root: (103 * watch.GB, "complete"), trash: (3 * watch.GB, "complete")})
        storage = {"root": root, "total": 200 * watch.GB, "available": 67 * watch.GB, "volume_used": 103 * watch.GB}
        image = (7_250_000_000, datetime(2027, 2, 3).date(), "17.2", "A1", "example")
        with TemporaryDirectory() as directory, ExitStack() as stack:
            stack.enter_context(patch.multiple(watch, DATA_DIR=Path(directory), HOME_DIR=Path("/Users/Example")))
            stack.enter_context(patch.object(watch, "startup_storage", return_value=storage))
            stack.enter_context(patch.object(watch, "startup_folder_scan", return_value=(readings, large + [trash])))
            stack.enter_context(patch.object(watch, "quick_runtimes", return_value=[image]))
            stack.enter_context(patch.object(watch.shutil, "which", return_value=None))
            stack.enter_context(patch.object(watch.sys, "platform", "darwin"))
            stack.enter_context(patch.object(watch.sys, "argv", ["disk_watch.py", "usage"]))
            output = stack.enter_context(redirect_stdout(StringIO()))
            watch.main()
            report = (Path(directory) / "latest-usage.md").read_text()
            self.assertEqual(output.getvalue(), report)
        review, table = report.split("| Location | Size | Details |")
        self.assertLess(review.index("67.0 GB available"), review.index("**Trash** · 3 GB"))
        self.assertIn("iOS 17.2 simulator runtime", review)
        self.assertIn("7.25 GB image · last used 2027-02-03 · no devices in this account", review)
        self.assertIn("Other scanned folders and files | 3.0 GB", table)
        self.assertNotIn("7.25 GB", table)
        self.assertNotIn("Unattributed volume space", table)

    def test_trash_evidence_preserves_partial_empty_and_unknown(self):
        for measurement, expected in (((None, "unavailable"), "Size unknown"),
                                      ((None, "time limit"), "timed out"),
                                      ((0, "partial"), "Size unknown"),
                                      ((0, "complete"), "Empty in this account"),
                                      ((80_000_000, "partial"), "At least 80 MB")):
            with self.subTest(measurement=measurement):
                report = "\n".join(watch.usage_review(measurement, []))
                self.assertIn(expected, report)
                self.assertIn("No qualifying images", report)
                self.assertNotIn("Inventory unavailable", report)

    def test_usage_review_does_not_double_count_trash_in_ranking(self):
        root = Path("/")
        trash = Path("/Users/Example/.Trash")
        storage = {"root": root, "total": 50 * watch.GB, "available": 20 * watch.GB, "volume_used": 10 * watch.GB}
        readings = {root: (9 * watch.GB, "partial"), trash: (8 * watch.GB, "complete")}
        with patch.object(watch, "HOME_DIR", trash.parent), patch.object(watch, "startup_storage", return_value=storage), \
                patch.object(watch, "startup_folder_scan", return_value=(readings, [trash])), \
                patch.object(watch, "quick_runtimes", side_effect=PermissionError):
            report = "\n".join(watch.startup_usage(1, 60))
        self.assertIn("**Trash** · 8 GB", report)
        self.assertIn("Inventory unavailable", report)
        self.assertIn("Other scanned folders and files | 1.0 GB", report)
        self.assertIn("**Unattributed volume space** | 1.0 GB", report)

    def test_folder_scan_keeps_home_subfolders_out_of_the_root_sum(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            home = root / "Users/Example"
            apps, documents = root / "Applications", home / "Documents"
            cache, photos = home / "Library/Cache", home / "Pictures"
            for path in (apps, documents / "Project", cache, photos / "Albums"):
                path.mkdir(parents=True, exist_ok=True)
            (root / "linked-apps").symlink_to(apps)
            fixture = {apps: (40 * watch.GB, "complete"), documents / "Project": (90 * watch.GB, "complete"),
                       cache: (30 * watch.GB, "partial"), photos / "Albums": (None, "time limit")}
            with patch.object(watch, "HOME_DIR", home), patch.object(watch, "allocated_folder", side_effect=lambda path, *_: fixture[path]) as reader:
                readings, visible = watch.startup_folder_scan(root)
            self.assertEqual(set(visible), {apps, documents, cache, photos})
            self.assertEqual({call.args[0] for call in reader.call_args_list}, set(fixture))
            self.assertEqual(readings[home / "Library"], (30 * watch.GB, "partial"))
            # The filesystem may allocate a few bytes for the symlink at the root.
            self.assertEqual(readings[root][0] // watch.GB, 160)
            self.assertEqual(readings[root][1], "partial")

    def test_allocated_folder_preserves_partial_results_and_timeout(self):
        with TemporaryDirectory() as directory:
            path = Path(directory)
            device = path.stat().st_dev
            command = ["/usr/bin/du", "-s", "-k", "-x", "-P", str(path)]
            output = b"4096\t" + os.fsencode(path) + b"\n"
            with patch.object(watch, "monotonic", return_value=10), patch.object(watch.subprocess, "run") as run:
                run.return_value = subprocess.CompletedProcess(command, 1, output)
                self.assertEqual(watch.allocated_folder(path, device, 30), (4 * 1024**2, "partial"))
                self.assertEqual(run.call_args.args[0], command)
                self.assertEqual(run.call_args.kwargs["timeout"], 18)
                run.side_effect = subprocess.TimeoutExpired(command, 18)
                self.assertEqual(watch.allocated_folder(path, device, 30), (None, "time limit"))
                self.assertEqual(watch.allocated_folder(path, device, 9), (None, "time limit"))
                self.assertEqual(watch.allocated_folder(path, device + 1, 30), (None, "unavailable"))
                self.assertEqual(run.call_count, 2)

    def test_usage_focuses_a_folder_and_respects_limit(self):
        entries = [{"path": f"/example/{name}", "is_dir": True, "size": size * watch.GB}
                   for name, size in (("First", 6), ("Second", 5))]
        with TemporaryDirectory() as directory, patch.object(watch, "DATA_DIR", Path(directory)), \
             patch.object(watch, "scan", return_value=({"status": "unmarked", "bytes": 12 * watch.GB}, {"entries": entries})) as scan, \
             patch.object(watch, "quick_runtimes") as runtimes, patch("builtins.print"):
            watch.usage("mo", "/example", 1, 90)
            runtimes.assert_not_called()
            scan.assert_called_once()
            self.assertEqual(scan.call_args.args, ("mo", Path("/example")))
            self.assertEqual(scan.call_args.kwargs["timeout"], 90)
            report = (Path(directory) / "latest-usage.md").read_text()
            self.assertIn("Mole focused scan", report)
            self.assertEqual(report.count("| Location | Size | Details |"), 1)
            self.assertIn("scan completeness unreported", report)
            self.assertIn("12.0 GB measured", report)
            self.assertIn("First", report)
            self.assertNotIn("Second", report)

    def test_mole_focused_timeout_returns_an_explanation_in_the_table(self):
        with patch.object(watch, "scan", side_effect=subprocess.TimeoutExpired("mo", 60)):
            report = "\n".join(watch.focused_usage("mo", "/example", 10, 60))
        self.assertIn("Mole reached the 60-second limit", report)
        self.assertIn("| `/example` | — | No completed reading |", report)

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

    def test_mole_preview_totals_require_successful_completion(self):
        clean = "System caches need sudo\nDry run complete - no changes made\nPotential space: At least 12.5GB"
        self.assertEqual(watch.preview_summary("clean", clean, 0, False),
                         ("Complete for scanned scope (system caches omitted)", "at least 12.5GB"))
        purge = "Dry run complete - no changes made\nEstimated space freed: 600MB"
        self.assertEqual(watch.preview_summary("purge", purge, 0, False),
                         ("Complete for scanned scope", "600MB"))
        for text, code, timed_out in ((purge, 1, False), (purge, 0, True), ("600MB dry", 0, False),
                                      (purge + "\nSkipped 1 project scan root", 0, False)):
            with self.subTest(code=code, timed_out=timed_out, text=text):
                self.assertIsNone(watch.preview_summary("purge", text, code, timed_out)[1])

    def test_timeout_stops_mole_helpers_and_preserves_partial_log(self):
        with patch.object(watch.subprocess, "Popen") as popen, patch.object(watch.os, "killpg") as kill:
            process = popen.return_value.__enter__.return_value
            process.pid = 42001
            process.returncode = -9
            process.communicate.side_effect = [
                subprocess.TimeoutExpired("synthetic", 5), ("a partial line", None),
            ]
            self.assertEqual(watch.mole_preview("/example/mo", "clean", 5),
                             ("a partial line", ("Incomplete (timed out)", None)))
            self.assertEqual(popen.call_args.args[0], ["/example/mo", "clean", "--dry-run"])
            self.assertTrue(popen.call_args.kwargs["start_new_session"])
            kill.assert_called_once_with(42001, watch.signal.SIGKILL)

    def test_docker_uses_only_verified_local_context_and_build_cache(self):
        rows = '\n'.join([
            '{"Type":"Local Volumes","Size":"64GB","Reclaimable":"60GB"}',
            '{"Type":"Build Cache","Size":"15GB","Reclaimable":"7GB (47%)"}',
        ])
        with patch.object(watch.shutil, "which", return_value="/example/docker"), \
             patch.object(watch, "run", side_effect=["unix:///example/docker.sock\n", rows]) as run, \
             patch.dict(watch.os.environ, {"DOCKER_HOST": "ssh://example.invalid", "DOCKER_CONTEXT": "remote"}):
            self.assertEqual(watch.docker_cache(), ("15GB", "7GB (47%)"))
            for call in run.call_args_list:
                self.assertNotIn("DOCKER_HOST", call.kwargs["env"])
                self.assertNotIn("DOCKER_CONTEXT", call.kwargs["env"])
            self.assertEqual(run.call_args.args[0],
                             ["/example/docker", "--context", "desktop-linux", "system", "df", "--format", "json"])
        with patch.object(watch.shutil, "which", return_value="/example/docker"), \
             patch.object(watch, "run", return_value="tcp://example.invalid:2375") as run:
            with self.assertRaisesRegex(ValueError, "local Docker Desktop socket"):
                watch.docker_cache()
            self.assertEqual(run.call_count, 1)

    def test_cleanup_report_keeps_private_preview_details_in_logs(self):
        def preview(_mole, mode, _timeout):
            return f"/example/private/synthetic-{mode}", ("Incomplete (timed out)", None)

        with TemporaryDirectory() as directory, patch.object(watch, "DATA_DIR", Path(directory)), \
             patch.object(watch, "mole_preview", side_effect=preview), \
             patch.object(watch, "docker_cache", return_value=("15GB", "7GB")), \
             patch.object(watch, "filesystem_space", return_value={"available_bytes": 100 * watch.GB}), \
             patch("builtins.print"):
            watch.cleanup_review("mo", 60)
            path = Path(directory)
            report = (path / "cleanup-review.md").read_text()
            self.assertIn("7GB reported reclaimable", report)
            self.assertIn("no verified total", report)
            self.assertNotIn("/example/private", report)
            self.assertIn("/example/private/synthetic-clean",
                          (path / "cleanup-preview-clean.log").read_text())
            self.assertEqual([watch.estimate_rank(value) for value in ("at least 7GB", None, "0B (0%)")],
                             [0, 1, 2])

    def test_one_pending_batch_keeps_estimates_and_observed_delta_separate(self):
        sample = {"device": 42, "at": "2030-01-08T00:00:00+00:00", "available_bytes": 1000}
        with TemporaryDirectory() as directory, patch.object(watch, "DATA_DIR", Path(directory)), \
             patch.object(watch, "filesystem_space", side_effect=[
                 sample, dict(sample, device=99), dict(sample, available_bytes=1200), sample,
             ]), patch("builtins.print") as show:
            watch.measure("before", "synthetic", estimate=700, folder_size=1300)
            with self.assertRaisesRegex(ValueError, "pending batch"):
                watch.measure("before", "another")
            with self.assertRaisesRegex(ValueError, "no pending"):
                watch.measure("after", "another")
            with self.assertRaisesRegex(ValueError, "filesystem changed"):
                watch.measure("after", "synthetic")
            watch.measure("after", "synthetic")
            file = Path(directory) / "cleanup-batches.json"
            record = json.loads(file.read_text())["completed"][0]
            self.assertEqual(record["estimated_reclaimable_bytes"], 700)
            self.assertEqual(record["folder_bytes"], 1300)
            self.assertEqual(record["observed_change_bytes"], 200)
            self.assertIn("observed change +200 bytes", show.call_args.args[0])
            watch.measure("before", "abandoned")
            watch.measure("cancel", "abandoned")
            self.assertIsNone(json.loads(file.read_text())["pending"])

    def test_follow_up_keeps_immediate_reading_and_checks_batch_and_volume(self):
        sample = {"device": 42, "at": "2030-01-08T00:00:00+00:00", "available_bytes": 1000}
        with TemporaryDirectory() as directory, patch.object(watch, "DATA_DIR", Path(directory)), \
             patch.object(watch, "filesystem_space", side_effect=[
                 sample, dict(sample, available_bytes=1200), dict(sample, device=99),
                 dict(sample, available_bytes=1500), sample,
             ]), patch.object(watch, "sleep") as wait, patch("builtins.print") as show:
            watch.measure("before", "synthetic", paths=["/example/cache", "/example/cache/"])
            watch.measure("after", "synthetic")
            with self.assertRaisesRegex(ValueError, "latest completed"):
                watch.measure("follow-up", "another")
            with self.assertRaisesRegex(ValueError, "filesystem changed"):
                watch.measure("follow-up", "synthetic")
            watch.measure("follow-up", "synthetic", wait=10)
            wait.assert_called_once_with(10)
            self.assertIn("since baseline +500 bytes", show.call_args.args[0])
            record = json.loads((Path(directory) / "cleanup-batches.json").read_text())["completed"][0]
            self.assertEqual(record["paths"], ["/example/cache"])
            self.assertEqual(record["observed_change_bytes"], 200)
            self.assertEqual(record["follow_ups"][0]["observed_change_bytes"], 500)
            watch.measure("before", "new-batch")
            with self.assertRaisesRegex(ValueError, "latest completed"):
                watch.measure("follow-up", "synthetic")

    def test_help_shows_only_discovery_options_without_running_tools(self):
        with patch.object(watch.sys, "argv", ["disk_watch.py", "help"]), \
             patch.object(watch, "run") as run, patch.object(watch, "probe_command") as probe, \
             patch.object(watch, "monitor_config", return_value=None), patch("builtins.print") as show:
            watch.main()
            run.assert_not_called()
            probe.assert_not_called()
            manual = show.call_args.args[0]
            self.assertTrue(manual.startswith("is-clean-my-mac user manual"))
            items = [line.split()[0] for line in manual.splitlines() if line.startswith("  ")]
            self.assertEqual(items, ["quick", "usage", "candidates", "update", "monitor", "health", "recover", "prevent", "guardian", "history", "maintenance"])

    def test_update_and_install_use_the_same_verified_installer(self):
        for command in ("update", "install"):
            with self.subTest(command=command), patch.object(watch.sys, "platform", "darwin"), \
                 patch.object(watch.sys, "argv", ["disk_watch.py", command, "--plan"]), \
                 patch.object(setup, "install") as install:
                watch.main()
                install.assert_called_once_with("mo", None, False, True, None, None, None)


class DiskWatchInstallTests(unittest.TestCase):
    REVISION = "a" * 40

    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        self.home = Path(stack.enter_context(TemporaryDirectory()))
        self.data = self.home / "disk-watch-data"
        self.skill = self.home / ".agents/skills/is-clean-my-mac"
        self.mole = self.home / "bin/mo"
        self.plist = self.home / "Library/LaunchAgents" / f"{watch.LABEL}.plist"
        for name, value in (("HOME_DIR", self.home), ("DATA_DIR", self.data), ("SKILL_DIR", self.skill)):
            stack.enter_context(patch.object(watch, name, value))
        self.cli_present = True
        self.version_text = "Mole version synthetic\nmacOS: synthetic\n"
        self.brew = self.home / "bin/brew"
        stack.enter_context(patch.object(setup.shutil, "which", side_effect=self.which))
        self.run = stack.enter_context(patch.object(watch, "run", side_effect=self.run_command))
        self.system = stack.enter_context(patch.object(setup.subprocess, "run", side_effect=self.system_command))
        self.fetch = stack.enter_context(patch.object(setup, "fetch_mole_skill", return_value={
            "SKILL.md": b"---\nname: mole\n---\n# Synthetic Mole skill\n",
            "references/macos.md": b"Synthetic macOS reference\n",
            "references/windows.md": b"Synthetic Windows reference\n",
        }))

    def which(self, name):
        if name == "brew":
            return str(self.brew)
        if name == "mo" and self.cli_present:
            return str(self.mole)
        return None

    def run_command(self, args, *, env=None):
        if args[0] == str(self.mole):
            self.assertNotEqual(Path(env["HOME"]), self.home)
            self.assertTrue(Path(env["HOME"]).is_dir())
            if args[1:] == ["--version"]:
                return self.version_text
            if args[-1] == "--help":
                return "--json --dry-run"
        if args[-1] == "help" and args[-2] == str(self.data / "disk_watch.py"):
            return watch.USER_MANUAL
        if args[0] in ("/bin/launchctl", "/usr/bin/plutil"):
            return ""
        self.fail(f"Unexpected installation command {args}")

    def system_command(self, args, **options):
        if args == [str(self.brew), "install", "mole"]:
            self.assertEqual(options["env"]["HOMEBREW_NO_INSTALL_CLEANUP"], "1")
            self.assertEqual(options["env"]["HOMEBREW_NO_AUTO_UPDATE"], "1")
            self.cli_present = True
            return subprocess.CompletedProcess(args, 0)
        if args[:2] == ["/bin/launchctl", "print"]:
            return subprocess.CompletedProcess(args, 1, stdout="")
        self.fail(f"Unexpected installation subprocess {args}")

    def install(self, *, plan=False, expected=None, schedule=False, hour=None):
        output = StringIO()
        with redirect_stdout(output):
            setup.install("mo", hour, schedule, plan, self.REVISION, expected)
        return output.getvalue()

    def fingerprint(self, **options):
        output = self.install(plan=True, **options)
        return next(line.removeprefix("PLAN ") for line in output.splitlines() if line.startswith("PLAN "))

    def test_setup_installs_missing_components_on_demand_and_reuses_them(self):
        self.cli_present = False
        token = self.fingerprint()
        self.assertEqual(list(self.home.iterdir()), [])
        self.system.assert_not_called()
        self.fetch.assert_not_called()
        output = self.install(expected=token)
        self.assertIn("Verified Mole version synthetic", output)
        self.assertIn("$is-clean-my-mac", output)
        self.assertIn("What's taking up space?", output)
        self.assertIn("name: is-clean-my-mac\n", (self.skill / "SKILL.md").read_text())
        self.assertEqual({path.name for path in self.skill.parent.iterdir()}, {"is-clean-my-mac", "mole"})
        self.assertFalse(self.plist.exists())
        receipt = self.data / "install-receipt.json"
        state = json.loads(receipt.read_text())
        self.assertEqual(state["revision"], self.REVISION)
        for helper in ("mac_health.py", "build_scratch.py", "guardian.py"):
            self.assertEqual(setup.digest((self.data / helper).read_bytes()), state["files"][helper])
        self.assertFalse(state["daily"])
        saved_at = receipt.stat().st_mtime_ns
        self.install(expected=self.fingerprint())
        self.assertEqual(receipt.stat().st_mtime_ns, saved_at)
        self.system.assert_called_once()
        self.fetch.assert_called_once()

    def test_reuses_nightly_mole_with_extra_version_metadata(self):
        self.version_text = "Mole version synthetic\nChannel: Nightly\nmacOS: synthetic\n"
        output = self.install(plan=True)
        self.assertIn("Keep Mole version synthetic", output)
        self.system.assert_not_called()

    def test_managed_update_preserves_history_and_schedule(self):
        runtime = self.data / "disk_watch.py"
        runtime.parent.mkdir()
        old_runtime = b"Synthetic previously published runtime"
        runtime.write_bytes(old_runtime)
        history = self.data / "history.json"
        history.write_text('[{"example": true}]\n')
        old_skill = self.skill / "SKILL.md"
        old_skill.parent.mkdir(parents=True)
        old_skill.write_text("---\nname: is-clean-my-mac\n---\n# Earlier managed version\n")
        (self.data / "install-receipt.json").write_text(json.dumps({"files": {
            "runtime": setup.digest(old_runtime), "skill": setup.digest(old_skill.read_bytes()),
        }}))
        self.mole.parent.mkdir()
        self.mole.touch()
        self.plist.parent.mkdir(parents=True)
        old_plist = plistlib.dumps({"Label": watch.LABEL, "RunAtLoad": True,
                                    "ProgramArguments": [str(self.mole), str(runtime), "check", "--mole",
                                                         str(self.mole), "--notify"],
                                    "StartCalendarInterval": {"Hour": 7, "Minute": 30}})
        self.plist.write_bytes(old_plist)
        output = self.install(expected=self.fingerprint())
        self.assertIn("Keep the existing daily schedule at 07:30", output)
        self.assertEqual(self.plist.read_bytes(), old_plist)
        self.assertEqual(history.read_text(), '[{"example": true}]\n')
        self.assertIn("What's taking up space?", old_skill.read_text())
        self.assertIn("8. Prevent resource accumulation", old_skill.read_text())
        for name in ("mac_health.py", "build_scratch.py", "guardian.py"):
            self.assertTrue((self.data / name).is_file())
        self.assertNotEqual(runtime.read_bytes(), old_runtime)
        self.system.assert_not_called()
        self.assertFalse(any(call.args[0][0] == "/bin/launchctl" for call in self.run.call_args_list))

    def test_changed_plan_and_unmanaged_wrapper_stop_before_writes(self):
        token = self.fingerprint()
        self.cli_present = False
        with self.assertRaisesRegex(ValueError, "plan changed"):
            self.install(expected=token)
        self.assertEqual(list(self.home.iterdir()), [])
        self.skill.mkdir(parents=True)
        local = self.skill / "SKILL.md"
        local.write_text("Owner's custom skill")
        with self.assertRaisesRegex(ValueError, "Modified or unmanaged"):
            self.install()
        self.assertEqual(local.read_text(), "Owner's custom skill")
        self.fetch.assert_not_called()
        self.system.assert_not_called()

    def test_only_explicit_scheduling_registers_daily_checks_without_a_scan(self):
        token = self.fingerprint(schedule=True, hour=14)
        self.assertFalse(self.plist.exists())
        self.install(expected=token, schedule=True, hour=14)
        saved = plistlib.loads(self.plist.read_bytes())
        self.assertEqual(saved["StartCalendarInterval"], {"Hour": 14, "Minute": 0})
        self.assertFalse(saved["RunAtLoad"])
        self.assertTrue(any(call.args[0][:2] == ["/bin/launchctl", "bootstrap"]
                            for call in self.run.call_args_list))


class QuickSpaceTests(unittest.TestCase):
    def test_primary_command_is_quick_and_read_only(self):
        with patch.object(watch.sys, "platform", "darwin"), patch.object(watch, "quick_space") as preview:
            for args, timeout in (([], 20), (["--timeout", "40"], 40)):
                with patch.object(watch.sys, "argv", ["disk_watch.py", "quick"] + args):
                    watch.main()
                preview.assert_called_with(timeout, None, None, None, False, [])

    def test_runtime_needs_device_evidence_last_use_and_newer_ready_version(self):
        old = "00000000-0000-4000-8000-000000000001"
        new = "00000000-0000-4000-8000-000000000002"
        key = "com.apple.CoreSimulator.SimRuntime.iOS-17-0"
        earlier = dict(platformIdentifier="com.apple.platform.iphonesimulator", state="Ready",
                       version="17.0", build="A1", identifier=old, runtimeIdentifier=key, deletable=True,
                       lastUsedAt="2028-01-01T00:00:00Z", sizeBytes=8 * watch.GB)
        current = dict(earlier, version="18.0", identifier=new, build="B1",
                       runtimeIdentifier="com.apple.CoreSimulator.SimRuntime.iOS-18-0")
        now = datetime(2030, 1, 1, tzinfo=timezone.utc).timestamp()

        def collect(devices, first=earlier, second=current):
            def runner(argv, limit):
                self.assertIn("list", argv)
                if "devices" in argv:
                    return json.dumps({"devices": devices})
                return json.dumps({old: first, new: second})
            return watch.quick_runtimes(runner, now)

        self.assertEqual(collect({key: []})[0][-1], old)
        for devices in ({}, {key: None}, {key: [{"state": "Shutdown"}]}):
            self.assertEqual(collect(devices), [])
        for overrides in ({"lastUsedAt": None}, {"lastUsedAt": "2029-12-01T00:00:00Z"}, {"deletable": False}):
            self.assertEqual(collect({key: []}, dict(earlier, **overrides)), [])
        self.assertEqual(collect({key: []}, second=dict(current, state="Unavailable")), [])
        self.assertEqual(collect({key: []}, second=dict(current, version="17.0.0")), [])

    def test_runtime_fallback_requires_apple_signature_and_only_reads_inventory(self):
        def runner(argv, limit):
            if argv[0] == "/usr/bin/xcrun":
                raise subprocess.CalledProcessError(1, argv)
            if argv[0] == "/usr/bin/codesign":
                self.assertIn("-R=anchor apple", argv)
                return ""
            self.assertTrue(argv[0].startswith("/Library/Developer/PrivateFrameworks/"))
            self.assertIn("list", argv)
            return '{"devices":{}}' if "devices" in argv else '{}'

        self.assertEqual(watch.quick_runtimes(runner, 0), [])
        calls = []

        def rejected(argv, limit):
            calls.append(argv[0])
            raise subprocess.CalledProcessError(1, argv)

        with self.assertRaises(subprocess.CalledProcessError):
            watch.quick_runtimes(rejected, 0)
        self.assertEqual(calls, ["/usr/bin/xcrun", "/usr/bin/codesign"])

    def report(self, opened, downloads):
        rows = [dict(path=Path(f"/example/{name}"), bytes=size * watch.GB,
                     last_write=0, status="complete", kind="Gradle")
                for name, size in (("busy", 20), ("out", 4), ("more", 3), ("small", 1))]
        with ExitStack() as stack:
            mocks = dict(quick_trash=(None, "unavailable"), quick_brew={"status": "complete", "count": 2, "bytes": 12_300_000, "note": "Preview"},
                         quick_build_outputs=(rows, True), quick_runtimes=[], candidate_installers=downloads,
                         candidate_open_paths=opened, startup_available=30 * watch.GB)
            for key, value in mocks.items():
                stack.enter_context(patch.object(watch, key, return_value=value))
            report = stack.enter_context(redirect_stdout(StringIO()))
            watch.quick_space(20)
        return report.getvalue()

    def test_quick_separates_estimates_skips_busy_and_limits_measured_items(self):
        installer = watch.Candidate(Path("/example/old.pkg"), 0, "Recorded use", "6.0 GB",
                                    "Installer", "Review", 6 * watch.GB, "complete")
        out = self.report({Path("/example/busy/file")}, [installer])
        self.assertIn("Homebrew estimate · 12.3 MB", out)
        self.assertIn("30.0 GB available", out)
        self.assertLess(out.index("old.pkg"), out.index("/example/out"))
        self.assertIn("/example/more", out)
        self.assertNotIn("/example/busy", out)
        self.assertNotIn("/example/small", out)
        self.assertIn("incomplete", out)

    def test_quick_preserves_estimates_if_downloads_and_open_file_checks_fail(self):
        out = self.report(None, None)
        self.assertIn("12.3 MB", out)
        self.assertNotIn("/example/", out)
        self.assertIn("Withholding", out)
        self.assertIn("Unavailable checks · Open files, Installers", out)


class QuickBrewTests(unittest.TestCase):
    def preview(self, text):
        def runner(argv, timeout, env):
            self.assertEqual(argv, ["/example/brew", "cleanup", "--dry-run"])
            self.assertEqual(env["HOMEBREW_NO_AUTO_UPDATE"], "1")
            self.assertEqual(env["HOMEBREW_NO_ANALYTICS"], "1")
            self.assertGreater(timeout, 0)
            return text

        with patch.object(watch.shutil, "which", return_value="/example/brew"):
            return watch.quick_brew(runner)

    def test_uses_homebrew_summary_without_exposing_item_names(self):
        rows = "Would remove: /private/example (1GB)\nWould prune 3 files from: /example\n"
        for value, expected in (("12.3MB", 12_300_000), ("4 KB", 4000), ("1.2GB", 1_200_000_000), ("512B", 512)):
            with self.subTest(value=value):
                result = self.preview(rows + f"==> This operation would free approximately {value} of disk space.\n")
                self.assertEqual((result["status"], result["bytes"], result["count"]), ("complete", expected, 2))
                self.assertNotIn("/example", result["note"])

    def test_missing_totals_are_unknown_unless_preview_empty(self):
        self.assertEqual(self.preview("")["bytes"], 0)
        summary = "==> This operation would free approximately 2GB of disk space.\n"
        for text in ("Would remove: /example (2GB)", summary * 2, "Unrecognized format"):
            result = self.preview(text)
            self.assertEqual(result["status"], "partial")
            self.assertIsNone(result["bytes"])

    def test_missing_or_timed_out_homebrew_is_unavailable(self):
        with patch.object(watch.shutil, "which", return_value=None):
            self.assertEqual(watch.quick_brew(None)["status"], "unavailable")
        with patch.object(watch.shutil, "which", return_value="/example/brew"), \
                patch.object(watch, "probe_command", side_effect=subprocess.TimeoutExpired("brew", 15)):
            result = watch.quick_brew(watch.probe_command)
            self.assertEqual(result["status"], "unavailable")
            self.assertIsNone(result["bytes"])


if __name__ == "__main__":
    unittest.main()
