"""Deterministic Tier 1 editorial slice tests (0 LLM tokens).

Verifies ported quiet_fixtures (neutral, smile, glance) and video_fixtures
(queue, still, pan, cut, subtle, portrait, vfr, competing) build valid media
with zero dependency on legacy examples/is-photo-curator/ and that v2.1's
video_segments.py extracts expected shot/motion/stability signals against expected.json.
"""
import json
import sys
import tempfile
import unittest
from pathlib import Path

EXAMPLE_DIR = Path(__file__).resolve().parent.parent
SLICES_DIR = EXAMPLE_DIR / 'tests' / 'fixtures' / 'slices'
SKILL_SCRIPTS = EXAMPLE_DIR / 'skill' / 'is-photo-curator' / 'scripts'

for p in (str(EXAMPLE_DIR / 'tests'), str(SKILL_SCRIPTS)):
    if p not in sys.path:
        sys.path.insert(0, p)

from fixtures.slices import quiet_fixtures, video_fixtures  # noqa: E402
import video_segments  # noqa: E402


def _overlaps(a_start, a_end, b_start, b_end):
    return a_start < b_end and a_end > b_start


class EditorialSlicesTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.expected = json.loads((SLICES_DIR / 'expected.json').read_text(encoding='utf-8'))

    def test_expected_json_covers_hero_quiet_and_video_slices_without_v1_imports(self):
        self.assertEqual(self.expected['schema_version'], 1)
        self.assertEqual(self.expected['product'], 'is-photo-curator-v2.1')
        self.assertEqual(self.expected['rubric'], video_segments.RUBRIC)
        self.assertEqual(set(self.expected['quiet_fixtures']), set(quiet_fixtures.CASES))
        self.assertEqual(set(self.expected['video_fixtures']), set(video_fixtures.CASES))
        # Confirm ported modules live strictly inside v2.1 (zero dependency on legacy v1)
        self.assertIn('is-photo-curator-v2.1', str(Path(quiet_fixtures.__file__).resolve()))
        self.assertIn('is-photo-curator-v2.1', str(Path(video_fixtures.__file__).resolve()))

    def test_quiet_fixtures_generate_valid_media_teaching_sheet_and_signals(self):
        with tempfile.TemporaryDirectory(prefix='pc-slices-quiet-') as td:
            tdir = Path(td)
            sheet = tdir / 'teaching-sheet.png'
            quiet_fixtures.teaching_sheet(sheet)
            png = sheet.read_bytes()
            self.assertTrue(png.startswith(b'\x89PNG\r\n\x1a\n'))
            self.assertGreater(len(png), 4096)

            for name, spec in self.expected['quiet_fixtures'].items():
                clip = tdir / f'{name}.mp4'
                quiet_fixtures.encode(name, clip)
                self.assertTrue(clip.is_file() and clip.stat().st_size > 1000, f'Bad clip {name}')
                reps, events, visible = video_segments.find(clip, spec['duration'])
                self.assertGreaterEqual(len(reps), spec['min_representatives'], name)
                self.assertTrue(visible, f'No visible frames extracted for {name}')
                if name == 'neutral':
                    motion_events = [e for e in events if e.get('cue') == 'motion']
                    self.assertEqual(len(motion_events), spec['expect_motion_events'])
                elif name == 'glance':
                    # Earlier rolling ball event must be detected cleanly AND later frames remain visible
                    self.assertTrue(any(t >= 10.0 for t in visible), 'Glance timeline truncated early')
                    self.assertTrue(
                        any(_overlaps(e['at'], e['end'], *spec['ball_window']) for e in events)
                        or any(_overlaps(e['at'], e['end'], *spec['glance_window']) for e in events),
                        f'Expected ball or glance event in {events}',
                    )

    def test_video_fixtures_signals_and_shot_boundaries_match_tolerances(self):
        with tempfile.TemporaryDirectory(prefix='pc-slices-video-') as td:
            tdir = Path(td)
            for name, spec in self.expected['video_fixtures'].items():
                clip = tdir / f'{name}.mp4'
                video_fixtures.encode(name, clip)
                self.assertTrue(clip.is_file() and clip.stat().st_size > 500, f'Bad clip {name}')

                frames, cuts = video_segments.samples(clip)
                shots = video_segments.describe(frames, cuts, spec['duration'])
                reps, events, visible = video_segments.find(clip, spec['duration'])
                self.assertGreaterEqual(len(reps), spec['min_representatives'], name)
                self.assertTrue(visible, name)

                if name in ('still', 'pan'):
                    motion_events = [e for e in events if e.get('cue') == 'motion']
                    self.assertEqual(
                        len(motion_events), spec['expect_motion_events'],
                        f'{name} should not emit false motion highlights: {events}',
                    )
                elif name == 'cut':
                    self.assertGreaterEqual(len(shots), spec['min_shots'], f'Expected >=2 shots in cut: {len(shots)}')
                    # Every representative window must stay inside non-black visible intervals
                    for rep in reps:
                        mid = (rep['at'] + rep['end']) / 2
                        for blk_a, blk_b in spec['avoid_black_intervals']:
                            self.assertFalse(blk_a <= mid <= blk_b, f'Rep midpoint {mid} landed inside black interval')
                elif name == 'portrait':
                    self.assertEqual(reps[0]['at'], 0.0)
                    self.assertAlmostEqual(reps[0]['end'], spec['duration'], places=2)
                elif spec.get('expect_event_overlap_action'):
                    a, b = spec['action_window']
                    self.assertTrue(
                        any(_overlaps(e['at'], e['end'], a, b) for e in events),
                        f'{name}: expected a candidate event overlapping action {spec["action_window"]}, got {events}',
                    )
                elif name == 'vfr':
                    # Elapsed timeline on VFR (+2.5s initial PTS) must keep visible frames cleanly within [0, duration)
                    self.assertTrue(all(0 <= t < spec['duration'] for t in visible), f'VFR out-of-range times: {visible}')


if __name__ == '__main__':
    unittest.main()
