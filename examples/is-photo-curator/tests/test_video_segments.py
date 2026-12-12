"""No user files, network, vision provider or package install needed."""
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'skill' / 'is-photo-curator' / 'scripts'))
import journal
import video_analysis
import video_fixtures
import video_review
import video_segments


class SegmentsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        cls.root = Path(tmp.name).resolve()
        cls.plans = {}
        for name, (duration, _, _) in video_fixtures.CASES.items():
            path = cls.root / (name + '.mp4')
            video_fixtures.encode(name, path)
            cls.plans[name] = video_segments.make_plan(path, duration, name)

    def test_waiting_pan_and_late_action(self):
        for name in ('queue', 'competing', 'subtle', 'vfr'):
            plan = self.plans[name]
            events = video_fixtures.CASES[name][1]
            start, end = events.get('action') or events['small_change']
            with self.subTest(name=name):
                rep = plan['representatives'][0]
                self.assertLess(rep['at'], end)
                self.assertGreater(rep['end'], start)
                self.assertAlmostEqual(rep['end'] - rep['at'], 3.5)
                a, b, c = [frame['at'] for frame in plan['evidence'][:3]]
                self.assertTrue(a < start <= b < end <= c)
                self.assertTrue(plan['events'][0]['at'] <= a < c < plan['events'][0]['end'])
                self.assertIsNone(video_segments.local_segments(plan)['highlight'])

    def test_cuts_black_static_pan_short_and_fallback(self):
        for name in ('cut', 'pan', 'still', 'portrait'):
            plan = self.plans[name]
            self.assertFalse(plan['events'])
            self.assertEqual(plan['representatives'][0]['source'], 'local')
        for r in self.plans['cut']['representatives']:
            self.assertTrue(1 <= r['at'] < r['end'] <= 5 or 6 <= r['at'] < r['end'] <= 12)
        self.assertEqual(self.plans['portrait']['representatives'][0]['end'], .8)
        for black in (True, False):
            with patch.object(video_segments, 'samples', return_value=(
                    [(0, bytes([0 if black else 140]) * video_segments.PIXELS)], [])):
                plan = video_segments.make_plan(None, 2.293958, 'test')
                rep = plan['representatives'][0]
                self.assertEqual(rep['end'], 2.293958)
                self.assertEqual(rep['source'], 'fallback' if black else 'local')
        with patch.object(video_segments, 'samples', side_effect=OSError):
            plan = video_segments.make_plan(None, 24, 'bad')
            self.assertEqual(plan['representatives'][0]['source'], 'fallback')
            self.assertFalse(plan['events'])

    def test_offset_variable_frame_rate_on_player_clock(self):
        path = self.root / 'vfr.mp4'
        self.assertEqual(video_analysis.probe(path)['duration'], 8)
        player = self.root / 'player.mp4'
        video_analysis.encode(path, player)
        self.assertAlmostEqual(video_analysis.probe(player)['duration'], 8, delta=.05)
        plan = video_segments.make_plan(player, 8, 'vfr')
        self.assertTrue(plan['events'][0]['at'] < 4 < 6 < plan['events'][0]['end'])

    def test_reject_unproven_ranges(self):
        plan = self.plans['queue']
        action = {'id': 'H1', 'frames': list('ABC'), 'phases': ['waiting', 'moving', 'arrival']}
        answer = {'key': plan['key'], 'representative': 'R1', 'reason': 'walk', 'highlight': action}
        def resolve(fields, visible='ABC'):
            return video_segments.reviewed_segments(plan, {**answer, **fields}, 28, set(visible))
        valid = resolve({})
        self.assertTrue(valid['highlight']['end'] > 24)
        self.assertEqual(valid['representative']['source'], 'visual')
        self.assertIsNone(resolve({'highlight': None})['highlight'])
        with self.assertRaises(ValueError):
            resolve({}, 'AB')
        with self.assertRaises(ValueError):
            resolve({'key': self.plans['vfr']['key']})
        with self.assertRaises(ValueError):
            resolve({'representative': 'R2'})
        for bad in (dict(action, phases='abc'), dict(action, phases=['', 'b', 'c']),
                    dict(action, frames=list('ACB')), dict(action, frames=list('AAC')),
                    dict(action, id='H2'), 'H1'):
            with self.assertRaises(ValueError):
                resolve({'highlight': bad})

    def test_review_cache_failure_and_duplicate_choices(self):
        root = self.root / '独立视频'
        root.mkdir()
        runtime = root / '.photo-curator'
        runtime.mkdir()
        paths = [root / 'a.mp4', root / 'b.mp4']
        for path in paths:
            shutil.copy(self.root / 'queue.mp4', path)
        with patch.multiple(video_review, HERE=runtime, CACHE=runtime / 'video-preview',
                            STATE=runtime / 'video-review.json', PHOTO_STATE=runtime / 'scan-v4.json'):
            state = video_review.prepare()
            a, b = state['items']
            self.assertEqual(video_review.effective(b), 'discard')
            video_review.update('choose', dict(id=b['id'], selection='keep', revision=state['revision']))
            video_review.grids([])
            folder = runtime / 'video-grids'
            sheet, = journal.load(folder / 'index.json')['sheets']
            row, = sheet['rows']
            self.assertNotIn('a.mp4', str(sheet))
            self.assertIsNotNone(video_review.asset(a['id'], a['segments']['representative']['poster']))
            with patch('video_grids.tile', side_effect=AssertionError('repeated extraction')):
                video_review.grids([])
            entry = dict(id=a['id'], sha256=a['sha256'], key=row['key'], recommendation='keep',
                         reason='arrival', representative='R1', highlight=dict(
                             id='H1', frames=list('ABC'), phases=['before', 'walk', 'after']))
            batch = {'decisions': [entry]}
            image = folder / sheet['file']
            pixels = image.read_bytes()
            image.write_bytes(b'corrupt')
            with self.assertRaises(ValueError):
                video_review.apply_visual_review(batch)
            image.write_bytes(pixels)
            video_review.apply_visual_review(batch)
            with patch.object(video_segments, 'samples', side_effect=AssertionError('unexpected decode')):
                again = video_review.prepare()
            self.assertEqual(again['items'][0]['segments'], again['items'][1]['segments'])
            self.assertTrue(again['items'][1]['segments']['highlight'])
            video_review.grids([])
            self.assertFalse(journal.load(folder / 'index.json')['sheets'])
            with patch.object(video_analysis, 'probe', side_effect=OSError):
                held = video_review.prepare()
            self.assertEqual(video_review.effective(held['items'][1]), 'review')
            recovered = video_review.prepare()
            self.assertEqual(recovered['items'][1]['selection'], 'keep')
            self.assertTrue(recovered['items'][1]['segments']['highlight'])
            shutil.copy(self.root / 'portrait.mp4', paths[1])
            replaced = video_review.prepare()
            self.assertNotIn('selection', replaced['items'][1])
            self.assertIsNone(replaced['items'][1]['segments']['highlight'])
            self.assertEqual(replaced['items'][0]['segments'], recovered['items'][0]['segments'])
