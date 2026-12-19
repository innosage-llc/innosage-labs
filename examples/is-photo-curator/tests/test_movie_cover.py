"""Opening posters must be real, visible frames of the downloadable movie."""
from array import array
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from urllib.request import urlopen

import test_feedback
import event_movie


def probe(movie):
    return json.loads(subprocess.check_output([
        'ffprobe', '-v', 'error', '-show_streams', '-of', 'json', str(movie)]))['streams']


def first_frame(movie):
    return subprocess.check_output([
        'ffmpeg', '-v', 'error', '-i', str(movie), '-frames:v', '1',
        '-vf', 'scale=160:90', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'])


class MovieCoverTest(unittest.TestCase):
    def test_download_starts_with_selected_photo(self):
        # Use the same render, readiness and MP4 download routes as the workbench.
        desk = test_feedback.FeedbackTest()
        self.addCleanup(desk.doCleanups)
        desk.setUp()
        tiles = [t for e in desk.api('highlights')['events'] for t in e['tiles']]
        key = next(t['pick_key'] for t in tiles if t['name'] == 'p0.jpg')
        for style in ('memory', 'reel'):
            with self.subTest(style=style):
                started = desk.api('event-movie', dict(tiles=[key], by_event=False, style=style))
                route = 'event-movie/' + started['job']
                try:
                    deadline = time.monotonic() + 150
                    while not (state := desk.api(route))['ready']:
                        self.assertFalse(state['error'], state['error'])
                        self.assertLess(time.monotonic(), deadline)
                        time.sleep(.1)
                    movie = desk.root / (style + '.mp4')
                    with urlopen(desk.url + route + '/preview.mp4') as response:
                        movie.write_bytes(response.read())
                    self.check_tracks(movie, state['details']['seconds'])
                    pixels = first_frame(movie)
                    red, green, blue = pixels[:3]  # corner of orange input, outside title
                    self.assertGreater(red, 200, (red, green, blue))
                    self.assertGreater(green, 80, (red, green, blue))
                    self.assertLess(blue, 45, (red, green, blue))
                finally:
                    desk.api('event-movie', {'close': started['job']})

    def check_tracks(self, movie, seconds):
        streams = probe(movie)
        self.assertEqual([s['codec_name'] for s in streams], ['h264', 'aac'])
        for s in streams:
            self.assertLessEqual(abs(float(s['duration']) - seconds), 1/30)
            self.assertEqual(float(s['start_time']), 0.)
        first = json.loads(subprocess.check_output([
            'ffprobe', '-v', 'error', '-read_intervals', '%+#1', '-select_streams', 'v:0',
            '-show_packets', '-show_entries', 'packet=pts_time,flags', '-of', 'json', str(movie)]))['packets'][0]
        self.assertEqual(float(first['pts_time']), 0.)
        self.assertIn('K', first['flags'])

    @unittest.skipUnless(sys.platform in ('darwin', 'win32'), 'local workbench requires macOS or Windows')
    def test_dark_original_opens_with_visible_title_without_trimming_original_audio(self):
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp).resolve()
            source = folder / 'source.mp4'
            subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'color=black:s=320x180:r=30',
                            '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000',
                            '-t', '1.5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
                            str(source)], check=True)
            tile = dict(_path=str(source), _hash=test_feedback.journal.digest(source),
                        video=True, at=0., end=1.5, whole=True)
            movie = event_movie._render([tile], folder, title='Night Walk', stamp='2026-01-01', style='diary')
            self.check_tracks(movie, 1.5)
            pixels = first_frame(movie)
            self.assertGreater(sum(v > 80 for v in pixels[::3]), 20)
            pcm = subprocess.check_output(['ffmpeg', '-v', 'error', '-i', str(movie), '-ss', '0.2',
                                           '-t', '0.2', '-f', 's16le', '-ac', '1', '-ar', '48000', '-'])
            samples = array('h', pcm)
            self.assertGreater(max(samples), 500)
            crossings = sum(a <= 0 < b for a, b in zip(samples, samples[1:]))
            self.assertAlmostEqual(crossings / .2, 880, delta=10)
