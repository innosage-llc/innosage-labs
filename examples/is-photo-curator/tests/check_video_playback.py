"""Optional real browser check, using a temporary local workbench and generated clips."""
import json
from pathlib import Path
import subprocess
import sys
from unittest.mock import patch

from test_feedback import FeedbackTest, journal, quiet_fixtures
from platform_io import EXCERPT_FOLDER


def add_discovery(desk):
    # The normal glance fixture is silent. Mux a quiet 2-second tone into the
    # generated source before copying it, so both playback paths have audio.
    encode = quiet_fixtures.encode

    def with_audio(name, path):
        silent = path.with_name('silent.mp4')
        encode(name, silent)
        subprocess.run([
            'ffmpeg', '-nostdin', '-v', 'error', '-n', '-i', str(silent),
            '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
            '-af', 'volume=0.1,adelay=6000', '-c:v', 'copy', '-c:a', 'aac', str(path)
        ], check=True, timeout=15)
        silent.unlink()

    with patch.object(quiet_fixtures, 'encode', with_audio):
        desk.test_video_missed_event_copy_isolation_and_reopen()
    # Exercise the UI using a saved decision independent of the other copy's highlight.
    state = journal.load(desk.state)
    first, other = state['video_review']['items']
    desk.assertTrue(first['analysis']['has_audio'])
    desk.assertIsNone(first['segments']['highlight'])
    desk.assertTrue(other['segments']['highlight'])
    first['discovery'] = dict(key=first['segment_plan']['key'],
        retention=dict(mode='excerpts', reason='只回看滚动和对视，跳过中间的等待。'), picks=[
        dict(id='D1', kind='visual', at=1.5, end=3.5, reason='小球滚过桌面', use='动作衔接'),
        dict(id='D2', kind='narrative', at=9, end=12, reason='两个人转头对视', use='故事结尾'),
    ], sound=dict(at=5, end=9))
    journal.save(desk.state, state)


def check(engine, smart_only=False):
    if engine not in ('chrome', 'webkit'):
        raise SystemExit('Choose chrome or webkit')
    desk = FeedbackTest()
    try:
        desk.setUp()
        add_discovery(desk)
        originals = {p: journal.digest(p) for p in desk.root.glob('*.mp4')}
        desk.assertEqual(len(originals), 2)
        recommended = desk.api('video-state')['items'][0]['discovery']
        before = journal.load(desk.state)
        script = Path(__file__).with_suffix('.cjs')
        args = ['node', str(script), engine]
        if smart_only:
            args.append('--smart')
        result = subprocess.run(args, input=desk.url, text=True,
                                stdout=subprocess.PIPE, check=True, timeout=150)
        for path, digest in originals.items():
            desk.assertEqual(journal.digest(path), digest)
        desk.assertEqual(desk.api('video-state')['items'][0]['discovery'], recommended)
        after = journal.load(desk.state)
        for key in ('items', 'feedback_threads'):
            desk.assertEqual(after[key], before[key])
        old, new = before['video_review']['items'], after['video_review']['items']
        desk.assertEqual(new[1], old[1])
        for key in ('selection', 'save_excerpts'):
            desk.assertEqual(new[0].get(key), old[0].get(key))
        desk.assertEqual(list((desk.root / EXCERPT_FOLDER).glob('*.mp4')), [])
        outputs = list((desk.root / '精选集').rglob('*.mp4'))
        if smart_only:
            desk.assertEqual(outputs, [])
            print(engine, 'PASS Classic and Event Review routing, 8×/1× playback, sound and source integrity')
            return
        desk.assertEqual(len(outputs), 2)
        durations = []
        for path in outputs:
            probe = subprocess.run([
                'ffprobe', '-v', 'error', '-show_entries', 'format=duration:stream=codec_type',
                '-of', 'json', str(path)
            ], stdout=subprocess.PIPE, text=True, check=True, timeout=10)
            media = json.loads(probe.stdout)
            desk.assertCountEqual(['video', 'audio'], [s['codec_type'] for s in media['streams']])
            durations.append(float(media['format']['duration']))
        expected = json.loads(result.stdout)['exportSeconds']
        desk.assertEqual(len(expected), len(durations))
        for actual, seconds in zip(sorted(durations), sorted(expected)):
            desk.assertAlmostEqual(actual, seconds, delta=.2)
        print(engine, 'PASS smart playback, sound, gap transitions, reduced motion, annotations, '
                      'trimming, reload, collection export and source integrity')
    finally:
        desk.doCleanups()


if __name__ == '__main__':
    check(sys.argv[1] if len(sys.argv) > 1 else 'chrome', smart_only='--smart' in sys.argv[2:])
