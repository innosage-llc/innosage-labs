"""Mixed-folder review through the installed workbench routes, on disposable sources."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen


sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'skill' / 'is-photo-curator' / 'scripts'))
import journal
import workspace
from platform_io import STATE_FILENAME


@unittest.skipUnless(sys.platform in ('darwin', 'win32'), 'local workbench requires macOS or Windows')
class MixedVideoTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix='mixed-curator-')
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.runtime = workspace.runtime_for(self.root)
        workspace.deploy(self.runtime)
        sample = self.root / 'keep.mp4'
        subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=64x48:d=1',
                        '-c:v', 'mpeg4', str(sample)], check=True, capture_output=True, timeout=20)
        # Use three identical clips to check that cached previews don't share human choices.
        specs = [
            ('keep.jpg', 'photo', {'user_modified': True, 'recommendation': False}),
            ('reject.jpg', 'photo', {'selection': False, 'recommendation': False}),
            ('live.jpg', 'photo', {'paired_id': f'{3:020x}'}),
            ('motion.mov', 'live_attachment', {'paired_id': f'{2:020x}'}),
            ('uncertain.mp4', 'video_unverified', {'video_metadata': {'has_video_stream': True}}),
            ('keep.mp4', 'video', {}),
            ('take/drop.mp4', 'video', {}),
            ('hold.mp4', 'video', {}),
            ('broken.mp4', 'video', {}),
        ]
        self.items = {}
        manifest = ['# Diffusion Studio asset library.', 'version: 1', 'assets:']
        for n, (name, kind, fields) in enumerate(specs):
            path = self.root / name
            path.parent.mkdir(exist_ok=True)
            if path != sample:
                path.write_bytes(sample.read_bytes() if name.endswith('.mp4') and name != 'broken.mp4'
                                 else name.encode())
            self.items[name] = {'id': f'{n:020x}', 'kind': kind, 'selection': True, 'path': str(path),
                                'size': path.stat().st_size, 'sha256': journal.digest(path), **fields}
            manifest.extend([f'  - id: {n}', f'    path: {name}', f'    source: {path}'])
        self.manifest = self.root / 'assets.yml'
        self.original = ('\n'.join(manifest) + '\n').encode()
        self.manifest.write_bytes(self.original)
        self.groups = [[self.items[name]['id'] for name in ('keep.jpg', 'reject.jpg')]]
        journal.save(self.runtime / STATE_FILENAME, {
            'status': 'awaiting_visual_review', 'roots': [str(self.root)], 'analysis_complete': True,
            'items': list(self.items.values()), 'groups': self.groups, 'errors': [],
        })
        server = subprocess.Popen([sys.executable, '-B', str(self.runtime / 'app_v2.py'), '--no-open'],
                                  cwd=self.runtime, stdout=subprocess.DEVNULL)
        self.addCleanup(server.wait, 10)
        self.addCleanup(server.terminate)
        address = self.runtime / 'service.url'
        deadline = time.monotonic() + 10
        while not (address.is_file() and address.stat().st_size):
            self.assertIsNone(server.poll())
            self.assertLess(time.monotonic(), deadline)
            time.sleep(.05)
        self.url = address.read_text().strip()

    def api(self, route='state', **payload):
        request = Request(self.url + route)
        if route not in ('state', 'video-state'):
            request.add_header('Origin', self.url.rstrip('/').rsplit('/', 1)[0])
            request.add_header('Content-Type', 'application/json')
            request.data = json.dumps(payload).encode()
        with urlopen(request, timeout=30) as response:
            return json.load(response)

    def conflict(self, route, **payload):
        with self.assertRaises(HTTPError) as error:
            self.api(route, **payload)
        with error.exception as response:
            self.assertEqual(response.code, 409)

    def wait_for(self, status):
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            state = self.api()
            if state['status'] == status:
                return state
            self.assertNotEqual(state['status'], 'operation_failed', state.get('last_error'))
            time.sleep(.05)
        self.fail(f'Expected {status}')

    def check_originals(self):
        self.assertEqual(self.manifest.read_bytes(), self.original)
        for name, item in self.items.items():
            self.assertEqual(journal.digest(self.root / name), item['sha256'], name)
        state = self.api()
        self.assertEqual(state['groups'], self.groups)
        self.assertEqual([i for i in state['items'] if i['kind'] == 'photo'],
                         [i for i in self.items.values() if i['kind'] == 'photo'])

    def test_photos_without_video_preparation_then_explicit_archive(self):
        batch = self.api()['mixed_video']
        self.assertTrue(batch['can_archive'])
        self.conflict('confirm', scope='photos', mixed_token='stale')
        self.conflict('confirm', scope='reviewed', mixed_token=batch['token'])
        self.conflict('confirm', scope='other', mixed_token=batch['token'])
        self.api('confirm', scope='photos', mixed_token=batch['token'])
        result = self.wait_for('organized')['last_result']
        self.assertEqual((result['videos'], result['videos_discarded'], result['videos_held']), (0, 0, 4))
        self.assertTrue((self.root / '待删除照片/reject.jpg').is_file())
        self.assertFalse((self.runtime / 'video-preview').exists())
        self.assertTrue((self.root / 'take/drop.mp4').is_file())
        self.api('restore')
        batch = self.wait_for('awaiting_visual_review')['mixed_video']
        self.check_originals()
        self.api('confirm', scope='archive', mixed_token=batch['token'])
        result = self.wait_for('organized')['last_result']
        self.assertEqual((result['videos'], result['videos_discarded']), (4, 0))
        self.assertTrue((self.root / 'take/独立视频/drop.mp4').is_file())
        self.assertTrue((self.root / 'uncertain.mp4').is_file())
        self.assertFalse((self.runtime / 'video-preview').exists())
        self.api('restore')
        self.wait_for('awaiting_visual_review')
        self.check_originals()

    def test_photos_do_not_consume_reviewed_video_choices(self):
        view = self.api('video/prepare')
        clip = self.items['take/drop.mp4']['id']
        view = self.api('video/choose', id=clip, selection='discard', revision=view['revision'])
        self.api('video/done', revision=view['revision'])
        batch = self.api()['mixed_video']
        self.assertFalse(batch['can_archive'])
        self.conflict('confirm', mixed_token=batch['token'])
        self.conflict('confirm', scope='archive', mixed_token=batch['token'])
        self.api('confirm', scope='photos', mixed_token=batch['token'])
        self.assertEqual(self.wait_for('organized')['last_result']['videos_held'], 4)
        self.assertTrue((self.root / 'take/drop.mp4').is_file())
        self.api('restore')
        self.wait_for('awaiting_visual_review')
        self.check_originals()
        video = next(item for item in self.api('video-state')['items'] if item['id'] == clip)
        self.assertEqual(video['selection'], 'discard')

    def test_missing_or_replaced_playback_invalidates_confirmation_and_holds_clips(self):
        view = self.api('video/prepare')
        self.api('video/done', revision=view['revision'])
        batch = self.api()['mixed_video']
        self.assertEqual(batch['discard'], 2)
        preview = self.runtime / 'video-preview' / self.items['keep.mp4']['sha256'] / 'play.mp4'
        preview.write_bytes(b'replaced')
        self.conflict('confirm', scope='reviewed', mixed_token=batch['token'])
        preview.unlink()
        view = self.api('video-state')
        self.assertEqual(sum(bool(i.get('preview_unavailable')) for i in view['items']), 3)
        self.conflict('video/choose', id=self.items['keep.mp4']['id'], selection='discard', revision=view['revision'])
        self.conflict('confirm', scope='reviewed', mixed_token=batch['token'])
        latest = self.api()['mixed_video']
        self.assertEqual((latest['keep'], latest['discard'], latest['review']), (0, 0, 4))
        self.api('confirm', scope='reviewed', mixed_token=latest['token'])
        self.assertEqual(self.wait_for('organized')['last_result']['videos_held'], 4)
        self.api('restore')
        self.wait_for('awaiting_visual_review')
        self.check_originals()

    def test_combined_confirmation_and_restore(self):
        self.assertEqual(self.api('video-state')['status'], 'unprepared')
        self.conflict('confirm')
        view = self.api('video/prepare')
        self.assertTrue(view['mixed'])
        self.assertEqual({i['id'] for i in view['items']},
                         {i['id'] for i in self.items.values() if i['kind'] == 'video'})
        initial = view['revision']
        for name in ('motion.mov', 'uncertain.mp4', 'broken.mp4'):
            self.conflict('video/choose', id=self.items[name]['id'], selection='discard', revision=initial)
        for name, choice in [('keep.mp4', 'keep'), ('take/drop.mp4', 'discard'), ('hold.mp4', 'review')]:
            view = self.api('video/choose', id=self.items[name]['id'], selection=choice, revision=view['revision'])
        self.conflict('video/done', revision=initial)
        self.conflict('confirm', scope='reviewed', mixed_token=self.api()['mixed_video']['token'])
        view = self.api('video/done', revision=view['revision'])
        self.conflict('video/confirm', revision=view['revision'])
        summary = self.api()['mixed_video']
        self.assertTrue(summary['ready'])
        self.assertEqual((summary['keep'], summary['discard'], summary['review']), (1, 1, 2))
        self.check_originals()
        self.assertFalse((self.runtime / 'video-review.json').exists())
        self.assertFalse(list((self.runtime / 'rounds').glob('*.json')))

        # A change in either pane must invalidate the already-open confirmation.
        self.api('hold', id=self.items['keep.jpg']['id'], hold=True)
        self.conflict('confirm', scope='reviewed', mixed_token=summary['token'])
        self.api('hold', id=self.items['keep.jpg']['id'], hold=False)
        self.api('confirm', scope='reviewed', mixed_token=self.api()['mixed_video']['token'])
        result = self.wait_for('organized')['last_result']
        self.assertEqual((result['videos'], result['videos_discarded'], result['videos_held'],
                          result['videos_pending']), (1, 1, 2, 0))
        self.assertEqual(result['pending_bytes'], self.items['take/drop.mp4']['size'] + len('reject.jpg'))
        self.assertEqual(len(list((self.runtime / 'rounds').glob('*.json'))), 1)
        moved = {'keep.mp4': '独立视频/keep.mp4', 'take/drop.mp4': 'take/待删除视频/drop.mp4',
                 'reject.jpg': '待删除照片/reject.jpg'}
        for name, item in self.items.items():
            location = moved.get(name, name)
            self.assertEqual(journal.digest(self.root / location), item['sha256'])
            self.assertIn(f'    path: {location}\n    source: {self.root / location}\n', self.manifest.read_text())
            if name in moved:
                self.assertFalse((self.root / name).exists())
        self.conflict('video/restore', revision=view['revision'])
        self.api('restore')
        self.wait_for('awaiting_visual_review')
        self.check_originals()

    def test_manual_classification_invalidates_scope_and_preserves_other_choices(self):
        view = self.api('video/prepare')
        held = self.items['hold.mp4']['id']
        view = self.api('video/choose', id=held, selection='review', revision=view['revision'])
        self.api('video/done', revision=view['revision'])
        token = self.api()['mixed_video']['token']
        ambiguous = self.items['uncertain.mp4']['id']
        self.api('video_kind', id=ambiguous, independent=True)
        self.conflict('confirm', scope='reviewed', mixed_token=token)
        self.assertEqual(self.api('video-state')['status'], 'unprepared')
        view = self.api('video/prepare')
        items = {item['id']: item for item in view['items']}
        self.assertIn(ambiguous, items)
        self.assertEqual(items[held]['selection'], 'review')
        self.api('video_kind', id=ambiguous, independent=False)
        view = self.api('video/prepare')
        self.assertNotIn(ambiguous, {item['id'] for item in view['items']})
        self.check_originals()
