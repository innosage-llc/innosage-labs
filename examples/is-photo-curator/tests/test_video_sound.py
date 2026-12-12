"""Synthetic audio cues on disposable local playback copies only."""
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'skill' / 'is-photo-curator' / 'scripts'))
import video_sound


class SoundTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.preview = Path(tmp.name).resolve() / 'play.mp4'

    def generate(self, volume=None):
        args = ['ffmpeg', '-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=s=16x16:d=12:r=2']
        if volume:
            args += ['-f', 'lavfi', '-i', 'sine=d=12:r=16000',
                     '-af', f"volume='{volume}':eval=frame", '-c:a', 'aac']
        subprocess.run([*args, '-c:v', 'libx264', '-threads', '1', '-y', str(self.preview)],
                       check=True, timeout=15)

    def test_abstain_without_sustained_change(self):
        for volume in (None, '0', '1', '0.01*between(t,4,9)', 'between(t,4,4.12)'):
            with self.subTest(volume=volume):
                self.generate(volume)
                self.assertIsNone(video_sound.suggest(self.preview, 12))

    def test_rise_and_preview_bounds(self):
        self.generate('between(t,5,7)')
        cue = video_sound.suggest(self.preview, 12)
        self.assertEqual(set(cue), {'at', 'end'})
        self.assertTrue(2.5 <= cue['at'] <= 3.5)
        self.assertAlmostEqual(cue['end'] - cue['at'], 6)
        self.assertEqual(video_sound.suggest(self.preview, 6.2)['end'], 6.2)
        self.assertEqual(list(self.preview.parent.iterdir()), [self.preview])

    def test_long_file_bounded_and_failure_quiet(self):
        self.preview.touch()
        with patch.object(video_sound, '_levels', return_value=[]) as levels:
            self.assertIsNone(video_sound.suggest(self.preview, 3600))
            self.assertEqual([call.args[1:] for call in levels.call_args_list],
                             [(0, 60), (1770, 60), (3540, 60)])
        with patch.object(video_sound, '_levels', side_effect=subprocess.TimeoutExpired('ffmpeg', 12)):
            self.assertIsNone(video_sound.suggest(self.preview, 5))
        self.assertIsNone(video_sound.suggest(self.preview, 12))
        self.assertIsNone(video_sound.suggest(self.preview, .5))
