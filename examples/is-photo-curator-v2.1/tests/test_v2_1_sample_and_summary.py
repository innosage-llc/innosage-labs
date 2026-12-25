"""Deterministic tests for workspace.py sample (preview|live), review_summary, and installed-skill smoke."""
import hashlib
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import unittest
import urllib.request
from pathlib import Path

EXAMPLE_DIR = Path(__file__).resolve().parent.parent
SKILL_DIR = EXAMPLE_DIR / 'skill' / 'is-photo-curator'
WORKSPACE_PY = SKILL_DIR / 'scripts' / 'workspace.py'

PRIVATE_LEAK_RE = re.compile(
    r'(/Users/|/home/|[A-Za-z]:\\Users\\|/private/tmp|/var/folders/|/tmp/|127\.0\.0\.1:\d+|"token":"[0-9a-f]{16}")',
    re.I,
)


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


class TestV21SampleAndSummary(unittest.TestCase):
    def test_sample_live_mode_creates_clean_raw_media_and_refuses_repo_dir(self):
        # Must refuse writing inside the repository / skill directory
        bad = subprocess.run(
            [sys.executable, '-B', str(WORKSPACE_PY), 'sample', '--mode', 'live',
             '--out', str(EXAMPLE_DIR / 'tmp-should-fail'), '--json'],
            capture_output=True, text=True, check=False,
        )
        self.assertNotEqual(bad.returncode, 0)
        self.assertFalse((EXAMPLE_DIR / 'tmp-should-fail').exists())

        with tempfile.TemporaryDirectory(prefix='pc-sample-live-') as td:
            target = Path(td) / 'hero-live'
            res = subprocess.run(
                [sys.executable, '-B', str(WORKSPACE_PY), 'sample', '--mode', 'live',
                 '--out', str(target), '--json'],
                capture_output=True, text=True, check=False,
            )
            self.assertEqual(res.returncode, 0, res.stderr)
            info = json.loads(res.stdout)
            self.assertEqual(info['mode'], 'live')
            self.assertEqual(info['files'], 14)
            self.assertFalse(info['runtime_created'])
            self.assertIn('$is-photo-curator 1', info['prompt'])
            self.assertIn(str(target.resolve()), info['prompt'])
            # Zero hidden runtime state in live mode
            self.assertFalse((target / '.photo-curator').exists())
            self.assertFalse((target / '.photo-curator-v2').exists())
            self.assertTrue((target / 'IMG_0001.jpg').is_file())
            self.assertTrue((target / 'VID_0010.mp4').is_file())
            self.assertTrue((target / 'IMG_0005.AAE').is_file())

    def test_sample_refuses_nonempty_dir_regular_file_and_symlink(self):
        with tempfile.TemporaryDirectory(prefix='pc-sample-guard-') as td:
            base = Path(td)
            non_empty = base / 'existing-photos'
            non_empty.mkdir()
            precious = non_empty / 'IMG_0001.jpg'
            sentinel = b'ORIGINAL-USER-PHOTO-DO-NOT-OVERWRITE'
            precious.write_bytes(sentinel)
            before_sha = _sha256(precious)

            regular_file = base / 'not-a-dir.txt'
            regular_file.write_text('hello', encoding='utf-8')

            empty_target = base / 'real-empty'
            empty_target.mkdir()
            link_path = base / 'link-to-empty'
            link_path.symlink_to(empty_target)

            for mode in ('live', 'preview'):
                extra = ['--no-open'] if mode == 'preview' else []
                # (a) Non-empty folder containing IMG_0001.jpg must fail and keep original intact
                res_dir = subprocess.run(
                    [sys.executable, '-B', str(WORKSPACE_PY), 'sample', '--mode', mode,
                     '--out', str(non_empty), *extra, '--json'],
                    capture_output=True, text=True, check=False,
                )
                self.assertNotEqual(res_dir.returncode, 0, f'{mode} unexpectedly overwrote non-empty dir')
                self.assertEqual(_sha256(precious), before_sha, f'{mode} modified existing IMG_0001.jpg!')
                self.assertEqual(precious.read_bytes(), sentinel)
                self.assertFalse((non_empty / '.photo-curator').exists())

                # (b) Existing regular file must fail
                res_file = subprocess.run(
                    [sys.executable, '-B', str(WORKSPACE_PY), 'sample', '--mode', mode,
                     '--out', str(regular_file), *extra, '--json'],
                    capture_output=True, text=True, check=False,
                )
                self.assertNotEqual(res_file.returncode, 0, f'{mode} unexpectedly accepted regular file')
                self.assertEqual(regular_file.read_text(encoding='utf-8'), 'hello')

                # (c) Symlink target must fail (even when pointing to an empty directory)
                res_link = subprocess.run(
                    [sys.executable, '-B', str(WORKSPACE_PY), 'sample', '--mode', mode,
                     '--out', str(link_path), *extra, '--json'],
                    capture_output=True, text=True, check=False,
                )
                self.assertNotEqual(res_link.returncode, 0, f'{mode} unexpectedly followed symlink target')
                self.assertEqual(list(empty_target.iterdir()), [])

    def test_review_summary_matches_between_workbench_and_help_before_events(self):
        with tempfile.TemporaryDirectory(prefix='pc-summary-parity-') as td:
            folder = Path(td) / 'unreviewed-folder'
            res_live = subprocess.run(
                [sys.executable, '-B', str(WORKSPACE_PY), 'sample', '--mode', 'live',
                 '--out', str(folder), '--json'],
                capture_output=True, text=True, check=False,
            )
            self.assertEqual(res_live.returncode, 0, res_live.stderr)

            # Deploy & scan without AI review (audio off by default, no event-map.json yet)
            scripts_dir = str(SKILL_DIR / 'scripts')
            if scripts_dir not in sys.path:
                sys.path.insert(0, scripts_dir)
            import workspace as ws_pkg
            import hero_sample
            runtime = ws_pkg.runtime_for(folder, create=True)
            ws_pkg.deploy(runtime)
            mods, restore = hero_sample.load_deployed_runtime(runtime)
            try:
                mods['workflow'].scan_workspace()
                import app_v2
                import review_help
                wb = app_v2.build_workbench_payload()
                rh = review_help.status()
                self.assertEqual(wb['review_summary'], rh['review_summary'])
                rs = wb['review_summary']
                self.assertEqual(rs['scope'], 'visual_only')
                self.assertFalse(rs['verification']['passed'])
                self.assertEqual(rs['verification']['status'], 'not_started')
                self.assertEqual(rs['photos']['reviewed'], 0)
                self.assertEqual(
                    rs['events'],
                    {'total_events': 0, 'daily_snapshots': 0, 'boundary_flags': 0, 'boundary_reviewed': 0},
                )

                # Partially reviewed folder (1 photo marked reviewed, still no event-map.json)
                journal = mods['journal']
                vr = mods['video_review']
                state = journal.load(vr.PHOTO_STATE)
                first_photo = next(i for i in state['items'] if i['kind'] == 'photo')
                first_photo['recommendation'] = True
                state['visually_reviewed'] = [first_photo['id']]
                journal.save(vr.PHOTO_STATE, state)

                wb_partial = app_v2.build_workbench_payload()
                rh_partial = review_help.status()
                self.assertEqual(wb_partial['review_summary'], rh_partial['review_summary'])
                rs_p = wb_partial['review_summary']
                self.assertEqual(rs_p['scope'], 'visual_only')
                self.assertFalse(rs_p['verification']['passed'])
                self.assertEqual(rs_p['verification']['status'], 'pending')
                self.assertEqual(rs_p['photos']['reviewed'], 1)
                self.assertEqual(
                    rs_p['events'],
                    {'total_events': 0, 'daily_snapshots': 0, 'boundary_flags': 0, 'boundary_reviewed': 0},
                )
            finally:
                restore()

    def test_sample_preview_and_readonly_review_summary_privacy(self):
        with tempfile.TemporaryDirectory(prefix='pc-sample-preview-') as td:
            target = Path(td) / 'hero-preview'
            pid = None
            try:
                res = subprocess.run(
                    [sys.executable, '-B', str(WORKSPACE_PY), 'sample', '--mode', 'preview',
                     '--out', str(target), '--no-open', '--json'],
                    capture_output=True, text=True, check=False,
                )
                self.assertEqual(res.returncode, 0, res.stderr)
                info = json.loads(res.stdout)
                self.assertEqual(info['mode'], 'preview')
                self.assertEqual(info['verification']['result'], 'passed')
                self.assertEqual(info['verification']['pending_count'], 0)
                self.assertTrue(info['url'].startswith('http://127.0.0.1:'))
                pid = info.get('pid')

                runtime = Path(info['runtime'])
                state_files = [
                    runtime / name for name in (
                        'scan-v5.json', 'event-map.json', 'curation-progress.json', 'storage.json',
                    ) if (runtime / name).is_file()
                ]
                before = {p.name: _sha256(p) for p in state_files}

                base_url = info['url'].split('?', 1)[0]
                with urllib.request.urlopen(base_url + 'workbench') as resp:
                    wb = json.loads(resp.read().decode('utf-8'))
                with urllib.request.urlopen(base_url + 'review-help') as resp:
                    rh = json.loads(resp.read().decode('utf-8'))

                # Pure read-only invariant: GET /workbench and /review-help never mutate disk state
                after = {p.name: _sha256(p) for p in state_files}
                self.assertEqual(before, after, 'GET /workbench or /review-help mutated runtime JSON on disk!')

                wb_rs = wb['review_summary']
                rh_rs = rh['review_summary']
                self.assertEqual(wb_rs, rh_rs, '/workbench and /review-help review_summary must match identically')
                self.assertEqual(wb_rs['storage_slot'], '.photo-curator/v2.1')
                self.assertEqual(wb_rs['scope'], 'visual_and_sound')
                self.assertEqual(wb_rs['verification'], {'status': 'passed', 'pending_count': 0, 'passed': True})
                self.assertEqual(wb_rs['photos']['total'], 8)
                self.assertEqual(wb_rs['photos']['reviewed'], 8)
                self.assertEqual(wb_rs['photos']['kept'], 6)
                self.assertEqual(wb_rs['photos']['discarded'], 2)
                self.assertEqual(wb_rs['photos']['quality_tagged'], 3)
                self.assertEqual(wb_rs['photos']['groups_checked'], 1)
                self.assertEqual(wb_rs['photos']['boundaries_checked'], 5)
                self.assertEqual(wb_rs['live_photos'], {'total': 1, 'best_moment_suggested': 1, 'sound_reviewed': 1})
                self.assertEqual(wb_rs['videos']['total'], 3)
                self.assertEqual(wb_rs['videos']['grounded'], 3)
                self.assertGreaterEqual(wb_rs['videos']['highlights'], 1)
                self.assertEqual(wb_rs['videos']['excerpts'], 1)
                self.assertEqual(wb_rs['videos']['silent_kept'], 1)
                self.assertEqual(wb_rs['events']['total_events'], 3)
                self.assertEqual(wb_rs['events']['daily_snapshots'], 1)

                # Strict privacy check: zero paths, tokens, or loopback URLs inside review_summary
                raw_rs = json.dumps(wb_rs, ensure_ascii=False)
                self.assertIsNone(PRIVATE_LEAK_RE.search(raw_rs), f'Privacy leak in review_summary: {raw_rs}')
            finally:
                if pid:
                    try:
                        os.kill(pid, signal.SIGTERM)
                    except OSError:
                        pass

    def test_installed_skill_copy_can_run_sample_outside_repo(self):
        with tempfile.TemporaryDirectory(prefix='pc-installed-sample-') as td:
            tdir = Path(td)
            installed_skill = tdir / 'skills' / 'is-photo-curator'
            shutil.copytree(SKILL_DIR, installed_skill, ignore=shutil.ignore_patterns('__pycache__', '*.pyc'))
            sample_out = tdir / 'trial-folder'

            res = subprocess.run(
                [sys.executable, '-B', str(installed_skill / 'scripts' / 'workspace.py'),
                 'sample', '--mode', 'live', '--out', str(sample_out), '--json'],
                cwd=str(tdir),
                capture_output=True, text=True, check=False,
            )
            self.assertEqual(res.returncode, 0, res.stderr)
            info = json.loads(res.stdout)
            self.assertEqual(info['mode'], 'live')
            self.assertEqual(info['files'], 14)
            self.assertFalse((sample_out / '.photo-curator').exists())


if __name__ == '__main__':
    unittest.main()
