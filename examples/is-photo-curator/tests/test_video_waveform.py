"""Synthetic audio envelope checks without models, transcripts or personal media."""
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'skill' / 'is-photo-curator' / 'scripts'))
import video_waveform


class WaveformTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.preview = Path(tmp.name).resolve() / 'play.mp4'

    def generate(self, audio_filter, audio_duration=4):
        subprocess.run([
            'ffmpeg', '-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=s=32x32:d=4:r=2',
            '-f', 'lavfi', '-i', f'sine=d={audio_duration}:r=16000', '-af', audio_filter,
            '-c:v', 'libx264', '-c:a', 'aac', '-threads', '1', str(self.preview),
        ], check=True, timeout=15)

    def test_rise_and_short_audio_tail(self):
        self.generate("volume='between(t,1,2)':eval=frame", audio_duration=3)
        peaks = video_waveform._decode(self.preview, 4)
        self.assertLessEqual(len(peaks), video_waveform._BINS)
        quarter = len(peaks) // 4
        self.assertFalse(any(peaks[:quarter // 2]))
        self.assertGreater(max(peaks[quarter:2 * quarter]), .5)
        self.assertFalse(any(peaks[-quarter // 2:]))
        self.assertTrue(all(0 <= value <= 1 for value in peaks))

    def test_silent_track_has_no_peaks(self):
        self.generate('volume=0')
        self.assertFalse(any(video_waveform._decode(self.preview, 4)))

    def test_unbounded_frame_is_rejected_before_decode(self):
        with self.assertRaises(ValueError):
            video_waveform._decode(self.preview, 10**9)
