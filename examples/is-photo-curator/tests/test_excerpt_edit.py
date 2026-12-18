"""Per-copy edits and non-destructive, user-triggered local exports."""
from copy import deepcopy
import os
from pathlib import Path
from urllib.error import HTTPError
import unittest

import test_feedback
import scan
from platform_io import EXCERPT_FOLDER


class ExcerptEditTest(unittest.TestCase):
    def setUp(self):
        desk = self.desk = test_feedback.FeedbackTest()
        self.addCleanup(desk.doCleanups)
        desk.setUp()
        desk.video()
        self.journal = test_feedback.journal
        data = self.journal.load(desk.state)
        view = data['video_review']
        view['reviewed'] = True
        for item in view['items']:
            item['discovery'] = dict(key=item['segment_plan']['key'], picks=[
                dict(id='D1', at=1, end=2, reason='Rolling', use='Opening', times=[1.5], kind='visual'),
                dict(id='D2', at=3, end=4, reason='Stopping', use='End', times=[3.5], kind='visual')])
        self.journal.save(desk.state, data)
        self.data = data
        source = view['items'][0]
        self.payload = dict(id=source['id'], key=source['segment_plan']['key'],
                            sha256=source['sha256'], revision=view['revision'])

    def reject(self, action, payload):
        with self.assertRaises(HTTPError) as error:
            self.desk.api('video/' + action, payload)
        self.assertEqual(error.exception.code, 409)

    def test_invalid_stale_and_overlapping_edits_are_rejected(self):
        edit = dict(self.payload, pick='D1', at=1, end=2.5)
        for change in (dict(end=3.01), dict(at=-1), dict(end=True), dict(at=2.49),
                       dict(at=float('nan')), dict(end=float('inf')), dict(end='2'),
                       dict(key='old'), dict(sha256='changed'), dict(pick='D9'), dict(revision=0)):
            with self.subTest(change=change):
                self.reject('trim', dict(edit, **change))
        self.assertEqual(self.journal.load(self.desk.state), self.data)
        data = deepcopy(self.data)
        data.update(status='adjusting', current_round='in progress')
        self.journal.save(self.desk.state, data)
        self.reject('trim', edit)
        self.reject('export', dict(self.payload, intervals=[[1, 2], [3, 4]]))
        self.assertEqual(self.journal.load(self.desk.state), data)

    def test_only_timings_on_one_copy_change_and_restore(self):
        edit = dict(self.payload, pick='D1', at=.4, end=2.8)
        response = self.desk.api('video/trim', edit)
        self.reject('trim', edit)
        self.reject('export', dict(self.payload, intervals=[[1, 2], [3, 4]]))
        expected = deepcopy(self.data)
        expected['video_review']['items'][0]['discovery']['trims'] = {'D1':dict(at=.4, end=2.8)}
        expected['video_review']['revision'] += 1
        self.assertEqual(self.journal.load(self.desk.state), expected)
        refreshed = self.desk.api('video-state')
        self.assertFalse(refreshed.pop('preparation')['active'])
        self.assertEqual(response, refreshed)
        self.desk.api('video/trim', dict(self.payload, revision=response['revision'], pick='D1', reset=True))
        self.data['video_review']['revision'] += 2
        self.assertEqual(self.journal.load(self.desk.state), self.data)

    def test_export_never_overwrites_or_alters_the_review(self):
        request = dict(self.payload, intervals=[[1, 2], [3, 4]])
        self.reject('export', dict(request, intervals=[[1, 2.2], [3, 4]]))
        existing = self.desk.root / '精选视频'
        existing.mkdir()
        original = existing / 'one_精选.mp4'
        original.write_bytes(b'already here')
        state = self.journal.digest(self.desk.state)
        first = self.desk.root / self.desk.api('video/export', request)['path']
        previous = self.journal.digest(first)
        second = self.desk.root / self.desk.api('video/export', request)['path']
        self.assertNotEqual(first, second)
        self.assertNotEqual(first.parent, existing)
        self.assertEqual(first.parent, second.parent)
        self.assertEqual(self.journal.digest(first), previous)
        self.assertEqual(original.read_bytes(), b'already here')
        self.assertEqual(self.journal.digest(self.desk.state), state)
        self.assertFalse(list(self.desk.runtime.glob('export-*.mp4')))
        for source in self.data['video_review']['items']:
            self.assertEqual(self.journal.digest(source['path']), source['sha256'])
        # Do not ingest exports as new originals on a later scan.
        inventory = scan.scan([self.desk.root], self.desk.runtime / 'sample.json', self.desk.runtime / 'test-previews')
        paths = {v['path'] for v in inventory['items']}
        self.assertIn(str(original), paths)
        self.assertNotIn(str(first), paths)
        self.assertNotIn(str(second), paths)

    def test_interrupted_encoder_never_publishes_partial_output(self):
        # Keep FFprobe and display helpers available while failing only the encoder.
        self.desk.server.terminate()
        self.desk.server.wait(timeout=10)
        with (self.desk.runtime / 'video_export.py').open('a', encoding='utf-8') as module:
            module.write(
                "\ndef render(source, output, intervals):\n"
                "    output.write_bytes(b'partial')\n"
                "    raise OSError('interrupted encoder')\n")
        self.desk.launch()
        self.reject('export', dict(self.payload, intervals=[[1, 2], [3, 4]]))
        self.assertFalse(list(self.desk.runtime.glob('export-*.mp4')))
        self.assertFalse((self.desk.root / EXCERPT_FOLDER).exists())
        self.assertEqual(self.journal.load(self.desk.state), self.data)
        for source in self.data['video_review']['items']:
            self.assertEqual(self.journal.digest(source['path']), source['sha256'])

    def test_symlink_or_changed_source_cannot_publish(self):
        request = dict(self.payload, intervals=[[1, 2], [3, 4]])
        folder = self.desk.root / EXCERPT_FOLDER
        if os.name != 'nt':
            folder.symlink_to(self.desk.runtime, target_is_directory=True)
            self.reject('export', request)
            folder.unlink()
        path = Path(self.data['video_review']['items'][0]['path'])
        before = path.stat()
        with path.open('r+b') as f:
            f.write(b'bad')
        os.utime(path, ns=(before.st_atime_ns, before.st_mtime_ns))
        self.reject('export', request)
        self.assertFalse(list(self.desk.runtime.glob('export-*.mp4')))
        self.assertFalse(folder.exists())
