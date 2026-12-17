"""One journal and two explicit entry points. Use disposable media only."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import urlopen

import test_feedback
from test_feedback import STATE_FILENAME, journal, workspace


@unittest.skipUnless(sys.platform in ('darwin', 'win32'), 'local workbench requires macOS or Windows')
class WorkbenchTest(unittest.TestCase):
    def fresh(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        return workspace.runtime_for(Path(tmp.name))

    def test_existing_inventory_never_rescans_or_overrides_recovery(self):
        runtime = self.fresh()
        path = runtime / STATE_FILENAME
        ready = dict(status='adjusting', items=[dict(kind='video'), dict(kind='other')])
        cases = [
            (ready, True),
            (dict(ready, current_round='pending'), False),
            (dict(ready, status='organized'), False),
            (dict(ready, errors=['unreadable']), False),
            (dict(ready, items=[]), False),
            (dict(ready, items=[dict(kind='video', paired_id='photo')]), False),
        ]
        for kind in ('photo', 'screenshot', 'video_unverified', 'live_attachment'):
            cases.append((dict(ready, items=ready['items'] + [dict(kind=kind)]), False))
        with patch.object(workspace.subprocess, 'run', side_effect=AssertionError('rescanned')):
            for data, video in cases:
                with self.subTest(data=data):
                    journal.save(path, data)
                    before = path.read_bytes()
                    self.assertEqual(workspace.next_page(runtime), '?next=1' + ('&video=1' if video else ''))
                    self.assertEqual(path.read_bytes(), before)
            standalone = runtime / 'video-review.json'
            journal.save(standalone, dict(status='review'))
            with self.assertRaises(RuntimeError):
                workspace.next_page(runtime)
            path.unlink()
            self.assertEqual(workspace.next_page(runtime), '?next=1&video=1')
            self.assertFalse(path.exists())

    def test_managed_video_subfolder_cannot_become_a_second_writer(self):
        runtime = self.fresh()
        journal.save(runtime / STATE_FILENAME, dict(status='organized', items=[]))
        child = runtime.parent / '独立视频'
        child.mkdir()
        nested = workspace.runtime_for(child)
        with self.assertRaisesRegex(RuntimeError, '原工作区'):
            workspace.next_page(nested)
        self.assertFalse((nested / STATE_FILENAME).exists())
        self.assertFalse((nested / 'video-review.json').exists())

    def test_photo_only_with_unavailable_video_modules(self):
        desk = test_feedback.FeedbackTest()
        self.addCleanup(desk.doCleanups)
        desk.setUp()
        note = desk.create(0)
        desk.server.terminate()
        desk.server.wait(timeout=10)
        for name in ('video_export', 'video_review', 'video_segments', 'feedback_evidence'):
            (desk.runtime / (name + '.py')).write_text("raise ImportError('unavailable')\n")
        desk.launch()
        before = desk.state.read_bytes()
        for command, expected in (('start', ''), ('next', '?next=1'), ('start', '')):
            result = subprocess.run([sys.executable, '-B', workspace.__file__, '--root', str(desk.root),
                                     command, '--no-open'], check=True, capture_output=True, text=True, timeout=10)
            self.assertEqual(result.stdout.strip(), desk.url + expected)
            with urlopen(desk.url + expected, timeout=5) as response:
                page = response.read()
            self.assertNotIn(b'next-video.', page)
            self.assertNotIn(b'video-review.js', page)
            self.assertEqual(b'<html data-next' in page, command == 'next')
            self.assertEqual(desk.api()['items'][0]['id'], note['id'])
        with self.assertRaises(HTTPError) as error:
            desk.api('video-state')
        self.assertEqual(error.exception.code, 409)
        self.assertEqual(desk.state.read_bytes(), before)
        desk.api('selection', dict(id=desk.items[0]['id'], selection=False))
        self.assertFalse(desk.api('state')['items'][0]['selection'])

    @unittest.skipUnless(sys.platform == 'darwin', 'macOS tool path')
    def test_fresh_photo_without_ffmpeg_and_guard_before_mixed_rescan(self):
        runtime = self.fresh()
        workspace.deploy(runtime)
        subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=64x64',
                        '-frames:v', '1', str(runtime.parent / 'photo.jpg')], check=True)
        with patch.dict(os.environ, PATH='/usr/bin:/bin'):
            self.assertIsNone(workspace.shutil.which('ffmpeg'))
            self.assertEqual(workspace.next_page(runtime), '?next=1')
            state = runtime / STATE_FILENAME
            self.assertEqual(journal.load(state)['items'][0]['kind'], 'photo')
            before = state.read_bytes()
            (runtime.parent / 'photo.mov').write_bytes(b'unverified')
            result = subprocess.run([sys.executable, '-B', str(runtime / 'workflow.py'), 'scan'],
                                    cwd=runtime, capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('ffprobe', result.stdout + result.stderr)
            self.assertEqual(state.read_bytes(), before)

    def test_fresh_video_does_not_prepare_or_export(self):
        runtime = self.fresh()
        workspace.deploy(runtime)
        subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=64x64:r=2:d=16',
                        str(runtime.parent / 'video.mp4')], check=True)
        self.assertEqual(workspace.next_page(runtime), '?next=1&video=1')
        self.assertNotIn('video_review', journal.load(runtime / STATE_FILENAME))
        self.assertFalse((runtime / 'video-preview').exists())
        self.assertFalse((runtime.parent / '精选视频').exists())
