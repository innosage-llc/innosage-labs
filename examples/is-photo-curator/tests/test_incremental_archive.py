"""Exercise the local workbench using synthetic files and an existing round."""
import json
import os
from pathlib import Path
import shlex
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen


SCRIPTS = Path(__file__).resolve().parents[1] / 'skill' / 'is-photo-curator' / 'scripts'
sys.path.insert(0, str(SCRIPTS))

import asset_manifest
import journal
import operations
import reconcile
import scan
import workspace
from platform_io import STATE_FILENAME


@unittest.skipUnless(sys.platform in ('darwin', 'win32'), 'local workbench requires macOS or Windows')
class IncrementalArchiveTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix='curator-regression-')
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.runtime = workspace.runtime_for(self.root)
        self.log = self.runtime / 'rounds' / 'original.json'
        self.log.parent.mkdir()
        self.manifest = self.root / 'assets.yml'

    def write_manifest(self, names):
        entries = ''.join(
            f'  - id: {n}\n    path: {name}\n    source: {self.root / name}\n'
            for n, name in enumerate(names)
        )
        original = ('# Diffusion Studio asset library.\nversion: 1\nassets:\n' + entries).encode()
        self.manifest.write_bytes(original)
        return original

    def write_clip(self, name, tags):
        args = ['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'color=s=32x32:d=0.3', '-c:v', 'mpeg4']
        for key, value in tags.items():
            args.extend(('-metadata', f'{key}={value}'))
        subprocess.run([*args, str(self.root / name)], check=True, timeout=20, capture_output=True)

    def state(self, operation=None, **payload):
        if operation:
            request = Request(self.url + operation, data=json.dumps(payload).encode(),
                              headers={'Origin': self.url.rstrip('/').rsplit('/', 1)[0],
                                       'Content-Type': 'application/json'})
        else:
            request = self.url + 'state'
        with urlopen(request, timeout=5) as response:
            return json.load(response)

    def wait_state(self, status):
        deadline = time.monotonic() + 12
        while time.monotonic() < deadline:
            state = self.state()
            if state['status'] == status:
                return state
            self.assertNotEqual(state['status'], 'operation_failed', state.get('last_error'))
            time.sleep(.05)
        self.fail(f'Workbench did not reach {status}')

    def start_workbench(self):
        workspace.migrate_state(self.runtime)
        workspace.deploy(self.runtime)
        server = subprocess.Popen([sys.executable, '-B', str(self.runtime / 'app_v2.py'), '--no-open'],
                                  cwd=self.runtime, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.addCleanup(server.wait, 10)
        self.addCleanup(server.terminate)
        address = self.runtime / 'service.url'
        deadline = time.monotonic() + 12
        while time.monotonic() < deadline:
            self.assertIsNone(server.poll(), 'Workbench exited before serving')
            if address.is_file() and address.stat().st_size:
                self.url = address.read_text().strip()
                return
            time.sleep(.05)
        self.fail('Workbench did not publish its local address')

    def test_confirm_short_videos_and_kept_photos_then_restore(self):
        clips = ('previous.mp4', 'short.mp4', 'ambiguous.mp4')
        for name in clips:
            tags = {'composer': 'Meta AI', 'copyright': 'Meta AI', 'comment': 'app=Meta AI'} if name == 'short.mp4' else {}
            self.write_clip(name, tags)
        specs = [
            ('previous.mp4', {'kind': 'video'}),
            ('short.mp4', {'kind': 'video_unverified'}),
            ('ambiguous.mp4', {'kind': 'video_unverified'}),
            ('keep.jpg', {}),
            ('held.jpg', {'user_hold': True}),
            ('unavailable.webp', {'analysis_unavailable': True}),
            ('reject.jpg', {'selection': False}),
            ('live.jpg', {'paired_id': '00000000000000000008'}),
            ('motion.mov', {'kind': 'live_attachment', 'paired_id': '00000000000000000007'}),
        ]
        items = []
        for n, (name, fields) in enumerate(specs):
            path = self.root / name
            if name not in clips:
                path.write_bytes(name.encode())
            item = {'id': f'{n:020x}', 'kind': 'photo', 'selection': True,
                    'path': str(path), 'size': path.stat().st_size, 'sha256': journal.digest(path), **fields}
            if name in clips:
                item['video_metadata'] = scan.video_metadata(path)
                item['video_metadata'].pop('has_video_stream')
            items.append(item)
        original = self.write_manifest(name for name, _ in specs)
        journal.new_round(self.log, [self.root], [
            (str(self.root / 'previous.mp4'), '独立视频'), (str(self.root / 'reject.jpg'), '待删除照片')
        ])
        journal.apply(self.log)
        old_state = self.runtime / 'scan-v3.json'
        journal.save(old_state, {'status': 'organized', 'current_round': str(self.log),
                     'analysis_complete': True, 'review_strength': 'smart', 'desired_strength': 'smart',
                     'roots': [str(self.root)], 'items': items, 'groups': []})
        self.start_workbench()
        self.assertEqual(journal.load(old_state)['status'], 'upgraded')
        initial = self.wait_state('organized')
        self.assertEqual(initial['current_summary']['kept_photos_pending'], 0)
        self.assertEqual(initial['current_summary']['videos_pending'], 1)

        self.state('continue')
        self.state('kept_archive', enabled=True)
        self.state('video_kind', id=items[2]['id'], independent=True)
        staged = self.state()['current_summary']
        self.assertEqual((staged['kept_photos_pending'], staged['videos_pending']), (2, 2))
        for name in ('keep.jpg', 'live.jpg', 'motion.mov', 'short.mp4', 'ambiguous.mp4'):
            self.assertTrue((self.root / name).is_file(), name)
        self.assertEqual(self.manifest.read_bytes(), original)

        self.state('confirm')
        result = self.wait_state('organized')['last_result']
        self.assertEqual((result['changed_files'], result['kept_archived_photos'], result['videos']), (5, 2, 3))
        self.assertEqual((result['live_complete'], result['live_pending']), (1, 0))
        self.assertEqual(result['pending_bytes'], len('reject.jpg'))
        for name in ('保留照片/keep.jpg', '保留照片/live.jpg', '保留照片/live.mov',
                     '独立视频/short.mp4', '独立视频/ambiguous.mp4', 'held.jpg', 'unavailable.webp'):
            self.assertTrue((self.root / name).is_file(), name)
            self.assertIn(f'    path: {name}\n    source: {self.root / name}\n', self.manifest.read_text())

        self.state('restore')
        self.wait_state('awaiting_visual_review')
        self.assertEqual(self.manifest.read_bytes(), original)
        for name, _ in specs:
            self.assertTrue((self.root / name).is_file(), name)

    def test_interrupted_manifest_write_can_be_retried(self):
        photo = self.root / 'a.jpg'
        photo.write_bytes(b'synthetic')
        original = self.write_manifest(['a.jpg'])
        journal.new_round(self.log, [self.root], [(str(photo), '保留照片')])
        journal.apply(self.log)
        with patch.object(asset_manifest, 'replace', side_effect=OSError('simulated interruption')):
            with self.assertRaisesRegex(OSError, 'simulated interruption'):
                journal.sync_asset_manifest(self.log)
        self.assertEqual(self.manifest.read_bytes(), original)
        reconcile.verify(self.log)
        self.assertTrue(journal.sync_asset_manifest(self.log))
        self.assertFalse(journal.sync_asset_manifest(self.log))
        self.assertEqual(operations.restore_and_verify(self.log), [])
        self.assertEqual(self.manifest.read_bytes(), original)

    def test_launcher_publishes_address_while_legacy_probe_is_blocked(self):
        self.write_clip('legacy.mp4', {'composer': 'Meta AI', 'copyright': 'Meta AI', 'comment': 'app=Meta AI'})
        clip = self.root / 'legacy.mp4'
        metadata = scan.video_metadata(clip)
        metadata.pop('has_video_stream')
        journal.save(self.runtime / 'scan-v3.json', {
            'status': 'awaiting_visual_review', 'roots': [str(self.root)], 'groups': [],
            'items': [{'id': '00000000000000000001', 'kind': 'video_unverified', 'path': str(clip),
                       'size': clip.stat().st_size, 'sha256': journal.digest(clip), 'video_metadata': metadata}],
        })
        tools_dir = self.runtime / 'test-bin'
        tools_dir.mkdir()
        unblock = tools_dir / 'unblock'
        wrapper = tools_dir / 'ffprobe'
        wrapper.write_text(
            '#!/bin/sh\n'
            f'until [ -f {shlex.quote(str(unblock))} ]; do sleep 0.05; done\n'
            f'exec {shlex.quote(shutil.which("ffprobe"))} "$@"\n'
        )
        wrapper.chmod(0o755)
        env = dict(os.environ, PATH=str(tools_dir) + os.pathsep + os.environ['PATH'])
        # Preserve the production launcher and its startup timeout; inject only the probe's latency.
        launcher = [
            sys.executable, '-B', '-c',
            'import sys; sys.path.insert(0, sys.argv[1]); import workspace; '
            'workspace.start(workspace.runtime_for(workspace.Path(sys.argv[2])), False)',
            str(SCRIPTS), str(self.root),
        ]
        address = self.runtime / 'service.url'
        try:
            launched = subprocess.run(launcher, env=env, capture_output=True, text=True, timeout=12)
            self.assertEqual(launched.returncode, 0, launched.stderr)
            self.url = launched.stdout.strip()
            self.assertEqual(self.url, address.read_text().strip())
            self.assertEqual(self.state()['status'], 'auditing')
            unblock.touch()
            completed = self.wait_state('awaiting_visual_review')
            self.assertEqual(completed['items'][0]['kind'], 'video')
        finally:
            unblock.touch()
            if address.is_file():
                port = urlsplit(address.read_text().strip()).port
                listeners = subprocess.run(['lsof', '-nP', '-ti', f'TCP:{port}', '-sTCP:LISTEN'],
                                           capture_output=True, text=True, timeout=5)
                for pid in listeners.stdout.splitlines():
                    os.kill(int(pid), signal.SIGTERM)

    def test_changed_file_cannot_create_or_resume_an_archive(self):
        photo = self.root / 'selected.jpg'
        photo.write_bytes(b'assessed original')
        state = {
            'status': 'awaiting_visual_review', 'analysis_complete': True,
            'archive_kept_photos': True, 'roots': [str(self.root)], 'groups': [],
            'items': [{'id': '00000000000000000001', 'kind': 'photo', 'path': str(photo),
                       'size': photo.stat().st_size, 'selection': True, 'sha256': journal.digest(photo)}],
        }
        photo.write_bytes(b'unassessed replacement')
        journal.save(self.runtime / STATE_FILENAME, state)
        self.start_workbench()
        self.state('confirm')
        failed = self.wait_state('operation_failed')
        self.assertIn('扫描后文件已改变', failed['last_error'])
        self.assertNotIn('current_round', failed)
        self.assertEqual(list(self.log.parent.glob('*.json')), [])
        with self.assertRaises(HTTPError) as raised:
            self.state('resume')
        self.assertEqual(raised.exception.code, 409)

        # Older versions could already have recorded the unassessed replacement.
        journal.new_round(self.log, [self.root], [])
        journal.save(self.runtime / STATE_FILENAME, dict(failed, current_round=str(self.log)))
        self.state('resume')
        failed = self.wait_state('operation_failed')
        self.assertIn('扫描后文件已改变', failed['last_error'])
        self.assertEqual(photo.read_bytes(), b'unassessed replacement')
        self.assertFalse((self.root / '保留照片').exists())
