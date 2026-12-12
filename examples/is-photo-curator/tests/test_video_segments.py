"""No user files, network, vision provider or package install needed."""
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'skill' / 'is-photo-curator' / 'scripts'))
import journal
import quiet_fixtures
import video_analysis
import video_fixtures
import video_grids
import video_review
import video_segments


class SegmentsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        cls.root = Path(tmp.name).resolve()
        cls.plans = {}
        for fixtures in (video_fixtures, quiet_fixtures):
            for name, (duration, _, _) in fixtures.CASES.items():
                path = cls.root / (name + '.mp4')
                fixtures.encode(name, path)
                cls.plans[name] = video_segments.make_plan(path, duration, name, cues=None)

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

    def test_quiet_transitions_without_people_detector(self):
        for name, identifier, kind, phases in (
            ('smile', 'H1', 'expression', ['neutral', 'mouth curves', 'smiling']),
            ('glance', 'H2', 'interaction', ['looking ahead', 'eyes shift', 'looking at each other']),
        ):
            with self.subTest(name=name):
                duration, events, _ = quiet_fixtures.CASES[name]
                start, end = events[name]
                plan = self.plans[name]
                self.assertEqual(plan['people_scan'], 'unavailable')
                self.assertIsNone(video_segments.local_segments(plan)['highlight'])
                event = next(e for e in plan['events'] if e['id'] == identifier)
                self.assertEqual(event['cue'], 'local_change')
                times = {f['id']: f['at'] for f in plan['evidence']}
                a, b, c = (times[k] for k in event['frames'])
                # Allow half a coarse sample either side of the transition.
                self.assertTrue(event['at'] <= a < start <= end <= c < event['end'])
                self.assertTrue(start - .18 <= b <= end + .18)
                if name == 'glance':
                    ball = plan['events'][0]
                    self.assertEqual(ball['id'], 'H1')
                    self.assertTrue(ball['at'] <= events['action'][0] < events['action'][1]
                                    <= ball['end'] <= event['at'])
                highlight = dict(id=identifier, frames=event['frames'], phases=phases,
                                 kind=kind, reason=phases[-1])
                answer = dict(key=plan['key'], highlight=highlight)
                result = video_segments.reviewed_segments(plan, answer, duration, set(event['frames']))
                verified = result['highlight']
                self.assertEqual((verified['kind'], verified['reason']), (kind, phases[-1]))
                self.assertEqual([p['at'] for p in verified['phases']], [a, b, c])
                self.assertEqual(result['assessment']['outcome'], 'confirmed')
                self.assertEqual(result['assessment']['complete'], [identifier])

    def test_local_people_cue_and_stale_cached_evidence(self):
        directory = self.root / 'cache'
        directory.mkdir()
        player = directory / 'play.mp4'
        shutil.copy(self.root / 'smile.mp4', player)
        digest = journal.digest(player)
        with patch.object(video_segments, 'people_cues', return_value=[(8.5, 1, .1)]) as detector:
            plan = video_segments.prepare(directory, 12, digest)
            self.assertEqual(plan['events'][0]['cue'], 'people')
            self.assertIsNone(video_segments.local_segments(plan)['highlight'])
            self.assertEqual(video_segments.prepare(directory, 12, digest), plan)
            detector.assert_called_once_with(player)
            cache = directory / 'segments.json'
            stale = journal.load(cache)
            stale['plan']['evidence'][0]['at'] = 0
            journal.save(cache, stale)
            self.assertEqual(video_segments.prepare(directory, 12, digest), plan)
            self.assertEqual(detector.call_count, 2)

    def test_cuts_black_static_pan_short_and_fallback(self):
        for name in ('cut', 'pan', 'still', 'portrait', 'neutral'):
            plan = self.plans[name]
            self.assertFalse(plan['events'])
            self.assertIsNone(video_segments.local_segments(plan)['highlight'])
            self.assertEqual(plan['representatives'][0]['source'], 'local')
        neutral = self.plans['neutral']
        result = video_segments.reviewed_segments(neutral, dict(key=neutral['key']), 12, {'A', 'B'})
        self.assertEqual(result['assessment']['outcome'], 'no_candidate')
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
        action = dict(id='H1', frames=['A-', 'A', 'A+'], phases=['waiting', 'moving', 'arrival'],
                      kind='action', reason='The walker reaches the flag.')
        answer = {'key': plan['key'], 'representative': 'R1', 'reason': 'walk', 'highlight': action}
        def resolve(fields, visible=action['frames']):
            return video_segments.reviewed_segments(plan, {**answer, **fields}, 28, set(visible))
        valid = resolve({})
        self.assertTrue(valid['highlight']['end'] > 24)
        self.assertEqual(valid['representative']['source'], 'visual')
        abstain = {'highlight': None, 'highlight_note': 'No clear change observed.'}
        self.assertEqual(resolve(abstain)['assessment']['outcome'], 'not_selected')
        first_pass = resolve(abstain, ['A'])
        self.assertIsNone(first_pass['highlight'])
        self.assertEqual(first_pass['assessment']['outcome'], 'insufficient_context')
        self.assertEqual(first_pass['assessment']['note'], abstain['highlight_note'])
        for missing in action['frames']:
            with self.subTest(missing=missing), self.assertRaises(ValueError):
                resolve({}, set(action['frames']) - {missing})
        with self.assertRaises(ValueError):
            resolve({'key': self.plans['vfr']['key']})
        with self.assertRaises(ValueError):
            resolve({'representative': 'R2'})
        for bad in (dict(action, phases='abc'), dict(action, phases=['', 'b', 'c']),
                    dict(action, frames=['A+', 'A', 'A-']), dict(action, frames=['A-', 'A', 'A']),
                    dict(action, kind='emotion'), dict(action, kind=None),
                    dict(action, reason='  '), dict(action, reason=None),
                    dict(action, id='H2'), 'H1'):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                resolve({'highlight': bad})

    @patch.object(video_segments, 'people_cues', return_value=None)
    def test_review_cache_failure_and_duplicate_choices(self, detector):
        root = self.root / '独立视频'
        root.mkdir()
        runtime = root / '.photo-curator'
        runtime.mkdir()
        paths = [root / 'a.mp4', root / 'b.mp4']
        for path in paths:
            shutil.copy(self.root / 'glance.mp4', path)
        with patch.multiple(video_review, HERE=runtime, CACHE=runtime / 'video-preview',
                            STATE=runtime / 'video-review.json', PHOTO_STATE=runtime / 'scan-v4.json'):
            state = video_review.prepare()
            a, b = state['items']
            detector.assert_called_once()
            self.assertEqual(video_review.effective(b), 'discard')
            video_review.update('choose', dict(id=b['id'], selection='keep', revision=state['revision']))
            video_review.grids([])
            folder = runtime / 'video-grids'
            sheet, = journal.load(folder / 'index.json')['sheets']
            row, = sheet['rows']
            self.assertEqual([f['id'] for f in row['evidence']], ['A', 'B'])
            self.assertNotIn('a.mp4', str(sheet))
            self.assertIsNotNone(video_review.asset(a['id'], a['segments']['representative']['poster']))
            entry = dict(id=a['id'], sha256=a['sha256'], key=row['key'], recommendation='keep',
                         reason='mutual glance', representative='R2', highlight=dict(
                             id='H2', frames=['B-', 'B', 'B+'], phases=['ahead', 'turn', 'mutual glance'],
                             kind='interaction', reason='Both look toward each other.'))
            batch = {'decisions': [entry]}
            with self.assertRaises(ValueError):
                video_review.apply_visual_review(batch)
            self.assertIsNone(video_review.read()['items'][0]['segments']['highlight'])

            extra = [a['id'] + ':H2']
            index = runtime / 'video-extra' / 'index.json'
            tile = video_grids.tile
            after = next(f['at'] for f in a['segment_plan']['evidence'] if f['id'] == 'B+')
            with patch.object(video_grids, 'tile', side_effect=lambda source, at, w, h:
                              None if at == after else tile(source, at, w, h)):
                video_review.grids(extra)
            self.assertEqual(journal.load(index)['failed'], [{'id': a['id'], 'frames': ['B+']}])
            with self.assertRaises(ValueError):
                video_review.apply_visual_review(batch)
            video_review.grids(extra)
            supplement, = journal.load(index)['sheets']
            self.assertEqual([f['id'] for f in supplement['rows'][0]['evidence']], ['B-', 'B+'])
            with patch.object(video_grids, 'tile', side_effect=AssertionError('repeated extraction')):
                video_review.grids([])
                video_review.grids(extra)
            image = folder / sheet['file']
            pixels = image.read_bytes()
            image.write_bytes(b'corrupt')
            with self.assertRaises(ValueError):
                video_review.apply_visual_review(batch)
            image.write_bytes(pixels)
            video_review.apply_visual_review(batch)
            with patch.object(video_segments, 'samples', side_effect=AssertionError('unexpected decode')):
                again = video_review.prepare()
            detector.assert_called_once()
            self.assertEqual(again['items'][0]['segments'], again['items'][1]['segments'])
            verified = again['items'][1]['segments']['highlight']
            self.assertEqual((verified['id'], verified['kind']), ('H2', 'interaction'))
            self.assertEqual(verified['reason'], entry['highlight']['reason'])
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
