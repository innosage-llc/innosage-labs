"""Synthetic, local evidence for comments outside the planner's candidate set."""
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'skill' / 'is-photo-curator' / 'scripts'))
import feedback_evidence as evidence
import journal
import quiet_fixtures
import video_fixtures
import video_grids
import video_segments


class FeedbackEvidenceTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        cls.root = Path(temp.name).resolve()
        cls.source = cls.root / 'local-source.mp4'
        quiet_fixtures.encode('glance', cls.source)

    def setUp(self):
        self.sheet = self.root / (self._testMethodName + '.jpg')

    def test_point_outside_plan_and_single_shot_validation(self):
        original = journal.digest(self.source)
        with patch.object(video_segments, 'prepare', side_effect=AssertionError('unexpected scan')), \
                patch.object(video_segments, 'samples', wraps=video_segments.samples) as sampler:
            result = evidence.build(self.source, 14, {'at': 10.5, 'x': .6, 'y': .4}, self.sheet)
        _, left, span = sampler.call_args.args
        self.assertGreater(left, 8)
        self.assertLess(span, 4)
        self.assertEqual(original, journal.digest(self.source))
        self.assertEqual(self.sheet.read_bytes()[:2], b'\xff\xd8')
        self.assertNotIn('local-source', str(result))
        self.assertEqual((result['columns'], result['rows']), (4, 2))
        self.assertEqual(len(result['frames']), 7)
        first, middle, last = (result['frames'][i] for i in (0, 3, 6))
        ids = [first['id'], middle['id'], last['id']]
        start, stop = first['at'], last['at'] + .05
        times = evidence.validate(result, start, stop, ids, highlight=True)
        self.assertTrue(times[0] < 10.2 <= times[1] < 10.8 <= times[2])
        self.assertEqual(evidence.validate(result, start, stop, ids[1:2], highlight=False), times[1:2])
        for a, b, refs in [(start, last['at'], ids), (start, stop, ids[::-1]),
                           (start, stop, ids[:2]), (start, stop, [ids[0], ids[0], ids[2]]),
                           (start, stop, [ids[0], 'unknown', ids[2]]), (0, stop, ids),
                           (start, float('inf'), ids), (start, stop, 'F12')]:
            with self.subTest(refs=refs), self.assertRaises(ValueError):
                evidence.validate(result, a, b, refs, highlight=True)
        with self.assertRaises(ValueError):
            evidence.validate(result, start, stop, ids, highlight=False)

    def test_cut_cannot_be_crossed_even_when_all_references_precede_cut(self):
        source = self.root / 'cut.mp4'
        video_fixtures.encode('cut', source)
        result = evidence.build(source, 13, {'at': 3, 'end': 8}, self.sheet)
        first, second = result['windows']
        self.assertLessEqual(first['end'], 5)
        self.assertGreaterEqual(second['at'], 6)
        for refs in (first['frames'][:3], first['frames'][:2] + second['frames'][:1]):
            with self.assertRaises(ValueError):
                evidence.validate(result, first['at'], second['end'], refs, highlight=True)
        with self.assertRaises(ValueError):
            evidence.validate(result, first['at'], second['end'], first['frames'][:1], highlight=False)

    def test_end_of_recording_and_final_frame(self):
        source = self.root / 'portrait.mp4'
        video_fixtures.encode('portrait', source)
        result = evidence.build(source, .8, {'at': .79}, self.sheet)
        window, = result['windows']
        frame = result['frames'][-1]
        self.assertEqual(window['end'], .8)
        self.assertEqual(evidence.validate(result, 0, .8, [frame['id']], highlight=False), [frame['at']])

    def test_range_vfr_player_clock_and_missing_tile(self):
        source = self.root / 'vfr.mp4'
        video_fixtures.encode('vfr', source)
        tile = video_grids.tile

        def missing(path, at, *args):
            return None if 4.95 < at <= 5 else tile(path, at, *args)

        with patch.object(video_grids, 'tile', side_effect=missing):
            result = evidence.build(source, 8, {'at': 4, 'end': 6}, self.sheet)
        times = [f['at'] for f in result['frames']]
        self.assertEqual(times, sorted(set(times)))
        self.assertIn(4, times)
        self.assertNotIn(5, times)
        self.assertLess(max(times), 7)
        self.assertEqual(result['windows'][0]['frames'], [f['id'] for f in result['frames']])
        with patch.object(video_grids, 'tile', return_value=None), self.assertRaises(ValueError):
            evidence.build(source, 8, {'at': 4}, self.root / 'missing.jpg')
        self.assertFalse((self.root / 'missing.jpg').exists())

    def test_invalid_times_and_gaps(self):
        for anchor in ({}, {'at': -1}, {'at': True}, {'at': 90}, {'at': float('nan')},
                       {'at': 3, 'end': 3}, {'at': 1, 'end': 91}, {'at': 1, 'end': 60}):
            with self.subTest(anchor=anchor), self.assertRaises(ValueError):
                evidence.build(self.source, 90, anchor, self.sheet)
        self.assertFalse(self.sheet.exists())
        visible = bytes([100]) * video_segments.PIXELS
        samples = [(0, visible), (.1, visible), (.2, visible), (1.3, visible), (1.4, visible)]
        with patch.object(video_segments, 'samples', return_value=(samples, [])):
            result = evidence.build(self.source, 14, {'at': 0, 'end': 1.4}, self.sheet)
        self.assertEqual(len(result['windows']), 2)
        black = [(1., bytes(video_segments.PIXELS))]
        with patch.object(video_segments, 'samples', return_value=(black, [])), self.assertRaises(ValueError):
            evidence.build(self.source, 14, {'at': 1}, self.root / 'black.jpg')


if __name__ == '__main__':
    unittest.main()
