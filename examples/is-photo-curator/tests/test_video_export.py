"""Check picture and sound selection with disposable local recordings only."""
from array import array
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'skill' / 'is-photo-curator' / 'scripts'))
import preview_media
import video_export


def ffmpeg(*args):
    return subprocess.check_output(['ffmpeg', '-nostdin', '-v', 'error', *args], timeout=15)


def streams(path):
    result = subprocess.check_output(['ffprobe', '-v', 'error', '-show_streams',
                                      '-of', 'json', path], timeout=15)
    return json.loads(result)['streams']


def colors(path):
    raw = ffmpeg('-i', path, '-vf', 'scale=1:1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-')
    return list(zip(raw[::3], raw[1::3], raw[2::3]))


class VideoExportTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.source = Path(tmp.name).resolve() / 'private source 画面.mov'
        self.dest = self.source.with_name('copy.mp4')

    def generate(self, sound=True):
        scenes = [('red', .8), ('blue', .2), ('lime', 1), ('yellow', 1), ('magenta', 1)]
        video = ';'.join(f'color={c}:s=64x32:r=50:d={d}[v{i}]' for i, (c, d) in enumerate(scenes))
        video += ';[v0][v1][v2][v3][v4]concat=n=5:v=1:a=0'
        args = ['-f', 'lavfi', '-i', video, '-c:v', 'libx264', '-threads', '1']
        if sound:
            tones = ';'.join(f'sine=f={440*(i+1)}:r=48000:d=1[a{i}]' for i in range(4))
            tones += ';[a0][a1][a2][a3]concat=n=4:v=0:a=1'
            args = ['-f', 'lavfi', '-i', tones, *args, '-c:a', 'pcm_s16le']
        else:
            args += ['-vf', "select='gte(t,2)+not(mod(n,5))'", '-fps_mode', 'vfr',
                     '-output_ts_offset', '2.5']
        ffmpeg(*args, self.source)

    def test_gaps_freeze_last_frame_while_next_audio_plays(self):
        self.generate()
        original = self.source.read_bytes()
        video_export.render(self.source, self.dest, [(.2, 1), (2.1, 2.9), (3.1, 3.22)])
        self.assertEqual(self.source.read_bytes(), original)
        video, audio = streams(self.dest)
        self.assertEqual((video['codec_name'], audio['codec_name']), ('h264', 'aac'))
        for track in (video, audio):
            self.assertAlmostEqual(float(track['duration']), 1.72, delta=.02)
        data = self.dest.read_bytes()
        self.assertLess(data.index(b'moov'), data.index(b'mdat'))
        pixels = colors(self.dest)
        self.assertEqual(len(pixels), 86)
        self.assertGreater(pixels[0][0], 235)  # Red before the blue outgoing frame.
        self.assertGreater(pixels[40][2], 235)
        self.assertTrue(all(65 < channel < 190 for channel in pixels[45]))
        self.assertLess(pixels[51][2], 20)  # The selected yellow scene, no skipped green.
        self.assertGreater(pixels[51][1], 235)
        self.assertGreater(pixels[80][1], 235)
        self.assertGreater(pixels[-1][2], 235)  # A short pick still shows its own picture.
        samples = array('h', ffmpeg('-i', self.dest, '-vn', '-ac', '1', '-ar', '48000',
                                    '-f', 's16le', '-'))
        for at, hz in [(.1, 440), (.81, 1320), (1.61, 1760)]:
            window = samples[round(at*48000):round(at*48000) + 4800]
            cycles = sum(a <= 0 < b for a, b in zip(window, window[1:]))
            self.assertAlmostEqual(cycles * 10, hz, delta=20)

    def test_short_gap_cuts_without_dissolve_and_silent_vfr_stays_silent(self):
        self.generate(sound=False)
        video_export.render(self.source, self.dest, [(.2, .92), (1., 1.4)])
        video, = streams(self.dest)
        self.assertAlmostEqual(float(video['duration']), 1.12, delta=.02)
        pixels = colors(self.dest)
        cut = round(len(pixels) * .72 / 1.12)
        self.assertGreater(pixels[cut-1][2], 235)
        self.assertGreater(pixels[cut][1], 235)

    def test_single_pick_keeps_displayed_rotation_and_resolution(self):
        self.generate(sound=False)
        rotated = self.source.with_name('portrait.mov')
        if b'display_rotation' in ffmpeg('-h', 'full'):
            ffmpeg('-display_rotation:v:0', '90', '-i', self.source, '-c', 'copy', rotated)
        else:
            ffmpeg('-i', self.source, '-c', 'copy', '-metadata:s:v:0', 'rotate=90', rotated)
        video_export.render(rotated, self.dest, [(2.2, 2.7)])
        video, = streams(self.dest)
        self.assertEqual((video['width'], video['height']), (32, 64))
        self.assertFalse(any(info.get('rotation') for info in video.get('side_data_list', [])))

    def test_pick_after_short_audio_track_has_silence(self):
        ffmpeg('-f', 'lavfi', '-i', 'color=red:s=64x32:r=30:d=14',
               '-f', 'lavfi', '-i', 'sine=duration=8', '-c:v', 'libx264',
               '-c:a', 'aac', self.source)
        video_export.render(self.source, self.dest, [(1.6, 4.9), (9., 12.)])
        video, audio = streams(self.dest)
        for track in (video, audio):
            self.assertAlmostEqual(float(track['duration']), 6.3, delta=.02)
        samples = array('h', ffmpeg('-i', self.dest, '-vn', '-ar', '48000', '-ac', '1',
                                    '-f', 's16le', '-'))
        self.assertGreater(max(samples[:48000]), 1000)
        self.assertLess(max(map(abs, samples[4*48000:])), 10)

    def test_hlg_preview_and_excerpt_share_sdr_conversion(self):
        video_export.require_hdr_filters()
        self.source = self.source.with_suffix('.mkv')
        ffmpeg('-f', 'lavfi', '-i', 'color=orange:s=64x32:r=30:d=2',
               '-vf', 'format=yuv420p10le,setparams=range=limited:color_primaries=bt2020:'
               'color_trc=arib-std-b67:colorspace=bt2020nc', '-c:v', 'libx264',
               self.source)
        self.assertEqual(streams(self.source)[0]['color_transfer'], 'arib-std-b67')
        preview = self.source.with_name('preview.mp4')
        preview_media.encode(self.source, preview, width=64)
        video_export.render(self.source, self.dest, [(0, 1)])
        for output in (preview, self.dest):
            self.assertTrue(video_export.is_sdr(streams(output)[0]))
        for displayed, saved in zip(colors(preview)[0], colors(self.dest)[0]):
            self.assertAlmostEqual(displayed, saved, delta=3)

    def test_media_commands_restrict_every_path_to_files(self):
        self.generate(sound=False)
        with patch.object(video_export, '_run', wraps=video_export._run) as run:
            video_export.render(self.source, self.dest, [(0., .5), (1., 2.)])
        for call in run.call_args_list:
            cmd = call.args[0]
            protocols = [cmd[i+1] for i, flag in enumerate(cmd) if flag == '-protocol_whitelist']
            self.assertEqual(protocols, ['file'] * (cmd.count('-i') + 1))

    def test_failure_is_private_and_does_not_overwrite(self):
        self.source.write_bytes(b'broken')
        with self.assertRaises(RuntimeError) as error:
            video_export.render(self.source, self.dest, [(0, 1)])
        self.assertNotIn('private', str(error.exception))
        self.assertFalse(self.dest.exists())
        self.source.unlink()
        self.generate()
        self.dest.write_bytes(b'existing')
        with self.assertRaises(RuntimeError):
            video_export.render(self.source, self.dest, [(0, 1)])
        self.assertEqual(self.dest.read_bytes(), b'existing')
