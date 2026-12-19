"""Verify timestamps against local FFmpeg, with no models or network access."""
import io
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'skill' / 'is-photo-curator' / 'scripts'))
import video_analysis
import video_review
import video_progress as vp


class VideoProgressTest(unittest.TestCase):
    def test_early_slots_require_atomic_completion_and_do_not_replace_scene_frames(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            folder = root / 'pending'
            folder.mkdir()
            strip = vp.Filmstrip(folder, 40)
            (root / '00.jpg').write_bytes(b'final')
            (root / '12.jpg').write_bytes(b'old')
            (folder / '12.jpg.tmp').write_bytes(b'pending')
            self.assertEqual(strip.collect(), {})
            (folder / '12.jpg.tmp').rename(folder / '12.jpg')
            first = strip.collect()
            self.assertEqual(first['frames'], [12] + [None]*9)
            self.assertEqual((root / '12.jpg').read_bytes(), b'pending')
            (folder / '13.jpg').write_bytes(b'next')
            second = strip.collect()
            self.assertIsNone(first['frames'][1])
            self.assertEqual(second['frames'][:2], [12,13])
            self.assertEqual(second['times'][1], 4)
            self.assertEqual((root / '00.jpg').read_bytes(), b'final')

    def test_optional_strip_failure_retries_without_changing_the_input(self):
        with tempfile.TemporaryDirectory() as tmp, vp.observe(lambda sample: None):
            vp.begin('one',1)
            source, target = Path(tmp)/'camera.mp4', Path(tmp)/'play.mp4'
            def write(path, dest, width, *, strip=None):
                self.assertEqual(path, source)
                if strip:
                    dest.write_bytes(b'partial')
                    raise subprocess.CalledProcessError(1, 'ffmpeg')
                self.assertFalse(dest.exists())
                dest.write_bytes(b'complete')
            with patch.object(video_analysis.preview_media, 'encode', side_effect=write) as encoder, \
                 patch.object(video_analysis, 'verify_player') as verify:
                video_analysis.encode(source, target, original={'duration':10})
                self.assertEqual(encoder.call_count,2)
                verify.assert_called_once()
            self.assertEqual(target.read_bytes(),b'complete')

    def test_stall_and_regression_do_not_advance_the_clock(self):
        samples = []
        reporter = vp.Reporter(samples.append)
        reporter.read_clock(io.BytesIO(b'out_time_us=N/A\nout_time_us=-1\nout_time_us=2100000\n'
                                       b'out_time_us=2100000\nout_time_us=2000000\nprogress=end\n'))
        self.assertEqual([s['position'] for s in samples], [2.1])
        self.assertNotIn('stage', samples[0])

    def test_stage_reset_and_private_frame_slots(self):
        samples = []
        with vp.observe(samples.append):
            vp.begin('first', 1, {'duration':40, 'frames':[{'file':'01.jpg','at':2},
                                                          {'file':'../private.jpg','at':3}]})
            vp.step('speech', part=1, parts=2)
            vp.step('speech', part=1, parts=2)
            vp.begin('second', 2)
        vp.step('ignored')
        self.assertEqual(len(samples), 3)
        self.assertEqual(samples[1]['frames'], [1,None])
        self.assertNotIn('private', str(samples))
        self.assertNotIn('part', samples[-1])
        self.assertEqual(samples[-1]['frames'], [])

    def test_failed_pass_keeps_prior_choice_pending_without_stderr(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            path = root / 'test.mp4'
            path.write_bytes(b'fixture')
            source = dict(id='video', path=str(path))
            prior = dict(source, sha256=video_review.journal.digest(path), selection='keep')
            for failure in (subprocess.CalledProcessError(1, ['ffmpeg', str(path)]),
                            subprocess.TimeoutExpired(['ffmpeg', str(path)], 3)):
                samples = []
                with patch.object(video_review, 'HERE', root / 'work'), \
                     patch.object(video_review, 'CACHE', root / 'cache'), \
                     patch.object(video_analysis, 'analyze', side_effect=failure), vp.observe(samples.append):
                    state = video_review.analyze_sources([source], dict(revision=1, items=[prior]))
                item = state['items'][0]
                self.assertEqual(samples[-1]['stage'], 'failed')
                self.assertNotIn('selection', item)
                self.assertEqual(item['pending_review']['selection'], 'keep')
                self.assertNotIn(str(path), item['reason'])
                self.assertEqual(path.read_bytes(), b'fixture')

    @unittest.skipUnless(shutil.which('ffmpeg'), 'needs FFmpeg')
    def test_real_pass_reports_intermediate_clock_and_retains_timeout(self):
        args = ['ffmpeg','-v','error','-re','-f','lavfi','-i',
                'testsrc2=size=96x64:duration=3:rate=12','-f','null','-']
        samples = []
        with vp.observe(samples.append):
            vp.begin('one',1,{'duration':3})
            vp.run_pass(args,'play',timeout=12)
            with self.assertRaises(subprocess.TimeoutExpired):
                vp.run_pass(args,'skim',timeout=.1,span=1,offset=2)
        # Each FFmpeg process has its own clock. Some versions report a
        # first skim frame before the short timeout expires.
        positions = [s['position'] for s in samples
                     if s['stage'] == 'play' and s.get('position') is not None]
        self.assertGreaterEqual(len(set(positions)), 2)
        self.assertLess(positions[0], 3)
        self.assertEqual(positions,sorted(positions))
        self.assertEqual(samples[-1]['length'],1)
        self.assertEqual(samples[-1]['offset'],2)

    @unittest.skipUnless(shutil.which('ffmpeg') and shutil.which('ffprobe'), 'needs FFmpeg')
    def test_container_audio_tail_is_not_the_video_clock(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            source, cache = root/'tail.mkv', root/'cache'
            subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i',
                            'testsrc2=s=320x180:duration=2:rate=24','-f','lavfi','-i',
                            'sine=duration=5','-c:v','libx264','-c:a','pcm_s16le',str(source)],check=True)
            self.assertAlmostEqual(video_analysis.probe(source)['duration'],5,delta=.1)
            reports = []
            with vp.observe(reports.append):
                vp.begin('one',1)
                result = video_analysis.analyze(source,cache)
                self.assertAlmostEqual(result['duration'],2,delta=.1)
                self.assertTrue(all(f['at']<2 for f in result['frames']))
                self.assertAlmostEqual(reports[-1]['duration'],2,delta=.1)
                vp.begin('one',1)
                cached = video_analysis.analyze(source,cache)
                self.assertEqual(reports[-1]['stage'],'reuse')
                self.assertEqual(cached['duration'],result['duration'])
                self.assertEqual(reports[-1]['duration'],result['duration'])

    @unittest.skipUnless(shutil.which('ffmpeg') and shutil.which('ffprobe'), 'needs FFmpeg')
    def test_proxy_gates_scene_frames_and_skim(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            source, cache = root/'camera.mp4', root/'cache'
            subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i',
                            'testsrc2=s=320x180:duration=2:rate=24','-f','lavfi','-i',
                            'sine=duration=2','-c:a','aac',str(source)],check=True)
            digest = video_review.journal.digest(source)
            player = cache/'play.mp4'
            cache.mkdir()
            player.write_bytes(b'previous')
            with patch.object(video_analysis,'verify_player',side_effect=ValueError('invalid')), \
                 patch.object(video_analysis,'inspect_scene') as scene:
                with self.assertRaisesRegex(ValueError,'invalid'):
                    video_analysis.analyze(source,cache)
                scene.assert_not_called()
                self.assertEqual(player.read_bytes(),b'previous')
                self.assertFalse(list(cache.glob('*.partial.mp4')))
                self.assertFalse((cache/'analysis.json').exists())
            with patch.object(video_analysis,'inspect_scene',wraps=video_analysis.inspect_scene) as scene, \
                 patch.object(video_analysis,'extract_frame',wraps=video_analysis.extract_frame) as frames, \
                 patch.object(video_analysis,'encode',wraps=video_analysis.encode) as encode:
                result = video_analysis.analyze(source,cache)
                scene.assert_called_once_with(player)
                self.assertEqual([c.args[:2] for c in encode.call_args_list],
                                 [(source,player),(player,cache/'skim.mp4')])
                self.assertEqual({c.args[0] for c in frames.call_args_list},{player})
                self.assertEqual(result['width'],320)
                self.assertTrue(video_analysis.probe(player)['has_audio'])
                self.assertFalse(video_analysis.probe(cache/'skim.mp4')['has_audio'])
                self.assertEqual(video_review.journal.digest(source),digest)
                with self.assertRaises(ValueError):
                    video_analysis.verify_player(player,dict(result,duration=10))

    @unittest.skipUnless(shutil.which('ffmpeg') and shutil.which('ffprobe'), 'needs FFmpeg')
    def test_silent_clip_and_cache_reuse(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)/'private.mp4'
            cache = Path(tmp)/'cache'
            subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i',
                            'testsrc2=size=160x90:duration=2:rate=12',str(path)],check=True)
            samples = []
            with vp.observe(samples.append):
                vp.begin('test',1)
                media = video_analysis.preview_media.media
                with patch.object(media, '_tracks', wraps=media._tracks) as tracks:
                    result = video_analysis.analyze(path,cache)
                    self.assertEqual(sum(c.args[0] == path for c in tracks.call_args_list), 1)
                    self.assertEqual([f['file'] for f in result['frames']], ['00.jpg','01.jpg','02.jpg'])
                    # Changing the source invalidates only that source's metadata.
                    stamp = path.stat().st_mtime_ns + 2_000_000_000
                    os.utime(path, ns=(stamp, stamp))
                    video_analysis.preview_media.conversion(path)
                    self.assertEqual(sum(c.args[0] == path for c in tracks.call_args_list), 2)
                stages = [s['stage'] for s in samples]
                self.assertLess(stages.index('scene'), stages.index('frames'))
                self.assertLess(stages.index('play'), stages.index('verify'))
                self.assertLess(stages.index('verify'), stages.index('scene'))
                self.assertLess(stages.index('frames'), stages.index('skim'))
                self.assertTrue(any(s['stage']=='play' and 12 in s['frames'] for s in samples))
                self.assertNotIn('speech', stages)
                self.assertNotIn('ambient', stages)
                self.assertNotIn(str(path), str(samples))
                self.assertTrue(all(v is not None for v in samples[-1]['frames']))
                samples.clear()
                with patch.object(video_analysis, 'encode',side_effect=AssertionError):
                    video_analysis.analyze(path,cache)
                self.assertEqual(samples[-1]['stage'],'reuse')
                self.assertNotIn('scene',[s['stage'] for s in samples])
