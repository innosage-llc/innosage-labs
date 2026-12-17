"""Standalone video recovery on disposable media with real journals and file moves."""
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'skill' / 'is-photo-curator' / 'scripts'))
import journal
import workspace
from platform_io import DISCARD_VIDEOS, STATE_FILENAME


@unittest.skipUnless(sys.platform in ('darwin', 'win32'), 'local workbench requires macOS or Windows')
class StandaloneRecoveryTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve() / '独立视频'
        self.root.mkdir()
        self.runtime = workspace.runtime_for(self.root)
        workspace.deploy(self.runtime)
        self.video = self.runtime / 'video-review.json'
        self.photo = self.runtime / STATE_FILENAME
        self.source = self.root / 'clip.mp4'
        self.source.write_bytes(b'original')
        self.destination = self.root / DISCARD_VIDEOS / self.source.name
        # Start at the reviewed decision so no codecs or personal media are needed.
        item = dict(path=str(self.source), sha256=journal.digest(self.source), id='a' * 20,
                    analysis={'duration': 1}, recommendation='keep', selection='discard')
        self.preview = self.runtime / 'video-preview' / item['sha256'] / 'play.mp4'
        self.preview.parent.mkdir(parents=True)
        self.preview.write_bytes(b'cached')
        self.preview.with_name('skim.mp4').write_bytes(b'cached skim')
        # Legacy displays bind the playback copy through the saved segment fingerprint.
        metadata = self.preview.stat()
        journal.save(self.preview.with_name('segments.json'),
                     {'fingerprint': [item['sha256'], 1, metadata.st_size, metadata.st_mtime_ns]})
        journal.save(self.video, dict(status='review', items=[item], revision=1))

    def test_missing_preview_blocks_standalone_discard(self):
        self.preview.unlink()
        self.command('-c', "import video_review as v; v.update('confirm', {'revision':1, 'discard_ids':['a'*20]})", error=True)
        self.assertTrue(self.source.exists())
        self.assertFalse(self.destination.exists())
        self.assertNotIn('round', journal.load(self.video))

    def test_standalone_restore_respects_holds_at_confirmation(self):
        state = journal.load(self.video)
        second = self.root / 'other.mp4'
        second.write_bytes(b'other')
        state['items'].append(dict(state['items'][0], id='b' * 20, path=str(second), sha256=journal.digest(second)))
        journal.save(self.video, state)
        self.archive()
        self.assertTrue(second.is_file())
        self.check_recovered()
        self.assertTrue(second.is_file())

    def command(self, *args, error=False):
        p = subprocess.run([sys.executable, '-B', *args], cwd=self.runtime, timeout=15,
                           text=True, encoding='utf-8', capture_output=True)
        self.assertEqual(p.returncode, int(error), p.stdout + p.stderr)
        return p.stdout + p.stderr

    def archive(self):
        self.command('-c', "import video_review as v; v.update('confirm', {'revision':1, 'discard_ids':['a'*20]})")
        self.assertFalse(self.source.exists())
        self.assertEqual(self.destination.read_bytes(), b'original')
        state = journal.load(self.video)
        self.assertEqual(state['status'], 'organized')
        return self.runtime / 'rounds' / (state['round'] + '.json')

    def check_recovered(self):
        self.command('recover.py')
        self.assertEqual(self.source.read_bytes(), b'original')
        self.assertFalse(self.destination.exists())
        state = journal.load(self.video)
        self.assertNotIn('round', state)
        self.assertEqual(state['status'], 'review')
        self.assertEqual(state['items'][0]['selection'], 'discard')
        self.assertGreater(state['revision'], 2)
        self.command('recover.py')
        self.assertEqual(state, journal.load(self.video))

    def test_scan_cannot_take_over_standalone_desk(self):
        for stage in ('review', 'organized'):
            if stage == 'organized':
                self.archive()
            before = self.video.read_bytes()
            self.assertIn('独立视频', self.command('workflow.py', 'scan', error=True))
            self.assertFalse(self.photo.exists())
            self.assertEqual(self.video.read_bytes(), before)
        self.check_recovered()

    def test_recover_interrupted_move_with_inactive_photo_scan(self):
        log = self.archive()
        records = journal.load(log)
        # Interruption after bytes moved, before the final journal write.
        records['operations'][0]['state'] = 'moving'
        journal.save(log, records)
        journal.save(self.video, dict(journal.load(self.video), status='moving'))
        journal.save(self.photo, dict(status='awaiting_visual_review', items=[]))
        before = self.photo.read_bytes()
        self.check_recovered()
        self.assertEqual(self.photo.read_bytes(), before)
        self.assertEqual(journal.load(log)['operations'][0]['state'], 'restored')

    def test_conflicts_preserve_originals_and_allow_recovery(self):
        self.archive()
        self.source.write_bytes(b'other file')
        self.command('recover.py', error=True)
        self.assertEqual(self.source.read_bytes(), b'other file')
        self.assertEqual(self.destination.read_bytes(), b'original')
        self.assertEqual(journal.load(self.video)['status'], 'operation_failed')
        self.source.unlink()
        self.check_recovered()

    def test_refuse_ambiguous_owner_or_unrelated_log(self):
        log = self.archive()
        journal.save(self.photo, dict(current_round=str(log)))
        self.command('recover.py', error=True)
        self.assertFalse(self.source.exists())
        self.photo.unlink()
        records = journal.load(log)
        journal.save(log, dict(records, operations=[]))
        self.command('recover.py', error=True)
        self.assertFalse(self.source.exists())
        self.assertEqual(self.destination.read_bytes(), b'original')
        journal.save(log, records)
        self.check_recovered()

    def test_photo_recovery_unchanged(self):
        self.video.unlink()
        log = self.runtime / 'rounds' / 'photo.json'
        log.parent.mkdir()
        journal.new_round(log, [self.root], [(str(self.source), '独立视频')])
        journal.apply(log)
        journal.save(self.photo, dict(current_round=str(log), status='organized'))
        self.command('recover.py')
        self.assertEqual(self.source.read_bytes(), b'original')
        self.assertNotIn('current_round', journal.load(self.photo))
        self.assertFalse(self.video.exists())
