"""Synthetic regression tests. No system commands or live data are used."""

from contextlib import ExitStack, redirect_stdout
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
            "insight": False, "source": "Mole overview (may be cached)",
        }, Path("/example/Home"))])

    def test_usage_reuses_recent_reading_and_keeps_occupancy_distinct(self):
        device_path = str(watch.WATCHED["Simulator devices"])
        snapshot = {"entries": [
            {"path": str(watch.HOME_DIR), "name": "Home", "size": 12 * watch.GB, "is_dir": True},
            {"path": device_path, "name": "Simulators", "size": 7 * watch.GB, "is_dir": True},
            {"path": "/example/private.file", "name": "private.file", "size": 20 * watch.GB, "is_dir": False},
        ]}
        with TemporaryDirectory() as directory, patch.object(watch, "DATA_DIR", Path(directory)), \
             patch.object(watch, "read_json", return_value=snapshot) as read, \
             patch.object(watch, "scan", side_effect=subprocess.TimeoutExpired("synthetic", 5)), \
             patch("builtins.print"):
            history = Path(directory) / "history.json"
            at = datetime.now(timezone.utc)
            sample = self.sample(at, simulator=2, status="partial")
            history.write_text(json.dumps([sample]))
            watch.usage("mo", None, 10)
            report = (Path(directory) / "latest-usage.md").read_text()
            read.assert_called_once_with(["mo", "analyze", "--json"])
            self.assertIn("at least 2.00 GB (partial scan)", report)
            self.assertIn("Scheduled reading from", report)
            self.assertIn("Folder sizes describe occupancy", report)
            self.assertNotIn("private.file", report)
            sample["at"] = (at - timedelta(days=2)).isoformat()
            history.write_text(json.dumps([sample]))
            self.assertEqual(watch.recent_folder_measurements(), {})

    def test_overview_refreshes_cleanup_target_and_withholds_stale_parent(self):
        root = watch.HOME_DIR
        device = watch.WATCHED["Simulator devices"]
        entries = [{"path": str(path), "size": 20 * watch.GB, "is_dir": True}
                   for path in (root, device, watch.DOCKER_DATA)]
        now = datetime.now(timezone.utc)
        with TemporaryDirectory() as directory, patch.object(watch, "DATA_DIR", Path(directory)), \
             patch.object(watch, "scan", return_value=({"bytes": 0, "status": "complete"}, {})) as scan:
            store = Path(directory)
            (store / "history.json").write_text(json.dumps([self.sample(now - timedelta(hours=1))]))
            (store / "cleanup-batches.json").write_text(json.dumps({"completed": [
                {"after": {"at": now.isoformat()}},  # Legacy receipt without paths.
                {"after": {"at": now.isoformat()}, "paths": [str(device)]},
            ]}))
            measured = watch.overview_measurements("mo", entries)
            self.assertEqual(scan.call_count, 2)
            self.assertEqual(scan.call_args_list[0].args, ("mo", device))
            self.assertEqual(scan.call_args_list[0].kwargs, {"timeout": 5})
            self.assertEqual(measured[root]["status"], "stale")
            self.assertIsNone(measured[root]["bytes"])
            self.assertEqual(measured[device]["bytes"], 0)
            self.assertIn("Fresh focused scan", measured[device]["source"])
            scan.side_effect = subprocess.TimeoutExpired("synthetic", 5)
            measured = watch.overview_measurements("mo", entries)
            self.assertIsNone(measured[device]["bytes"])
            self.assertEqual(measured[device]["status"], "stale")

    def test_usage_focuses_a_folder_and_respects_limit(self):
        entries = [{"path": f"/example/{name}", "is_dir": True, "size": size * watch.GB}
                   for name, size in (("First", 6), ("Second", 5))]
        with TemporaryDirectory() as directory, patch.object(watch, "DATA_DIR", Path(directory)), \
             patch.object(watch, "scan", return_value=({"status": "unmarked"}, {"entries": entries})) as scan, \
             patch("builtins.print"):
            watch.usage("mo", "/example", 1)
            scan.assert_called_once_with("mo", Path("/example"))
            report = (Path(directory) / "latest-usage.md").read_text()
            self.assertIn("Focused scan of `/example`", report)
            self.assertIn("scan completeness unreported", report)
            self.assertIn("First", report)
            self.assertNotIn("Second", report)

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

    def test_help_shows_installation_as_a_choice_without_running_tools(self):
        with patch.object(watch.sys, "argv", ["disk_watch.py", "help"]), \
             patch.object(watch, "run") as run, patch("builtins.print") as show:
            watch.main()
            run.assert_not_called()
            manual = show.call_args.args[0]
            self.assertTrue(manual.startswith("is-clean-my-mac user manual"))
            self.assertIn("install", manual)
            self.assertLess(manual.index("usage"), manual.index("install"))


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


if __name__ == "__main__":
    unittest.main()
