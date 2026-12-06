"""Exercise the local workbench using synthetic files and an existing round."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch
from urllib.request import Request, urlopen


SCRIPTS = Path(__file__).resolve().parents[1] / 'skill' / 'is-photo-curator' / 'scripts'
sys.path.insert(0, str(SCRIPTS))

import asset_manifest
import journal
import operations
import reconcile
import scan
import workspace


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
            self.assertNotEqual(state['status'], 'operation_failed', state.get('last_error'))
            if state['status'] == status:
                return state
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
