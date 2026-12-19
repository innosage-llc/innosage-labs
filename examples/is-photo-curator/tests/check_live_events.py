"""Optional browser regression. Only a disposable local workspace is used."""
import json
from pathlib import Path
import shutil
import subprocess
import sys
import time
from unittest.mock import patch

from test_feedback import FeedbackTest, journal, workspace


def check_first_open(engine):
    """Hold the launch callback until the browser sees the pre-inventory stage."""
    desk = FeedbackTest()
    try:
        desk.setUp()
        desk.state.unlink()
        for i in range(3):
            shutil.copy2(desk.root / f'p{i%2}.jpg', desk.root / f'2026121{i+1}_070000.jpg')
        for i in range(2):
            (desk.root / f'p{i}.jpg').unlink()
        subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=480x270:rate=15',
                        '-t', '20', '-c:v', 'libx264', '-preset', 'ultrafast',
                        str(desk.root / '20261211_072000.mp4')], check=True)
        marker = desk.runtime / 'browser-ready'
        with subprocess.Popen(['node', str(Path(__file__).with_name('check_first_open.cjs')), engine],
                              stdin=subprocess.PIPE, text=True) as browser:
            def opened(url):
                assert url == desk.url + '?next=1&events=1'
                browser.stdin.write(json.dumps(dict(url=url, marker=str(marker))))
                browser.stdin.close()
                deadline = time.monotonic() + 45
                while not marker.exists():
                    assert time.monotonic() < deadline and browser.poll() is None
                    time.sleep(.05)
                return True
            with patch.object(workspace.webbrowser, 'open', side_effect=opened) as reveal:
                workspace.start(desk.runtime, True, events=True, quiet=True)
                reveal.assert_called_once()
            assert browser.wait(timeout=90) == 0
        state = journal.load(desk.state)
        assert not state['analysis_complete'] and state['video_review']['items'][0].get('analysis')
        assert not (desk.runtime / 'curation-progress.json').exists()
        assert not (desk.runtime / 'event-progress.json').exists()
    finally:
        desk.doCleanups()


def check_photos(engine):
    desk = FeedbackTest()
    try:
        desk.setUp()
        desk.state.unlink()
        for i in range(2, 30):
            shutil.copy2(desk.root / f'p{i%2}.jpg', desk.root / f'p{i}.jpg')
        command = [sys.executable, '-B', workspace.__file__, '--root', str(desk.root)]
        subprocess.check_output([*command, 'curate', '--desk', 'events', '--visual-only', '--no-open'],
                                timeout=60)
        progress = journal.load(desk.runtime / 'curation-progress.json')
        index = journal.load(desk.runtime / 'grids' / 'index.json')
        url = desk.url + '?curating=' + progress['run']
        before = desk.state.read_bytes()
        subprocess.run(['node', str(Path(__file__).with_name('check_photo_focus.cjs')), engine],
                       input=json.dumps(dict(url=url, ids=[i['id'] for i in index], command=command)),
                       text=True, check=True, timeout=95)
        assert desk.state.read_bytes() == before
        assert not (desk.runtime / 'event-progress.json').exists()
    finally:
        desk.doCleanups()


def check_help(engine):
    desk = FeedbackTest()
    try:
        desk.setUp()
        journal.save(desk.runtime/'curation-progress.json',dict(run='help',scope='all',desk='events',
            status='review',counts=dict(photos=2,videos=0),rows={'photos':dict(status='running',done=0,total=2)},folder='Synthetic',audio=False,
            started=time.time(),updated=time.time()))
        subprocess.run(['node', str(Path(__file__).with_name('check_review_help.cjs')), engine],
                       input=json.dumps(dict(base=desk.url)), text=True, check=True, timeout=70)
    finally:
        desk.doCleanups()


def check(engine):
    if engine not in ('chrome', 'webkit'):
        raise SystemExit('Choose chrome or webkit')
    check_first_open(engine)
    check_photos(engine)
    desk = FeedbackTest()
    try:
        desk.setUp()
        # Start with a real calendar. The CLI publishes the inventory, review batches,
        # grouping and completion while this tab remains open.
        fresh = journal.load(desk.state)
        fresh['analysis_complete'] = False
        for photo in fresh['items']:
            photo.update(recommendation=None, reason='')
        journal.save(desk.state, fresh)
        command = [sys.executable, '-B', workspace.__file__, '--root', str(desk.root)]
        subprocess.run(['node', str(Path(__file__).with_name('check_event_run.cjs')), engine],
                       input=json.dumps(dict(base=desk.url, runtime=str(desk.runtime), command=command)),
                       text=True, check=True, timeout=100)
    finally:
        desk.doCleanups()
    check_video_handoff(engine)
    check_help(engine)


def check_video_handoff(engine):
    desk = FeedbackTest()
    try:
        desk.setUp()
        desk.video()
        state = journal.load(desk.state)
        state.update(errors=[], counts={'photo': 2, 'video': 2})
        for i, item in enumerate(state['items']):
            item['captured'] = f'2026-01-0{min(3, i+1)} 10:00:00'
        journal.save(desk.state, state)
        subprocess.run([sys.executable, '-B', 'video_previews.py'], cwd=desk.runtime, check=True)
        # Replay the early display slots beside the separately verified scene samples.
        cache = desk.runtime / 'video-preview' / state['items'][2]['sha256']
        shutil.copyfile(cache / '00.jpg', cache / '12.jpg')
        shutil.copyfile(cache / '01.jpg', cache / '13.jpg')
        progress = desk.runtime / 'curation-progress.json'
        journal.save(progress, dict(run='test', scope='all', desk='events', rows={
            'photos': dict(status='running', done=1, total=2)}, counts=dict(photos=2, videos=2),
            folder='Synthetic', status='review', updated=time.time(), started=time.time()))
        for phase in ('initial', 'display'):
            if phase == 'display':
                progress.unlink()
                state['video_review']['items'][1]['analysis']['display_version'] = 'sdr2'
                journal.save(desk.state, state)
                assert desk.api('events')['display_pending'] == 1
            before = desk.state.read_bytes()
            subprocess.run(['node', str(Path(__file__).with_suffix('.cjs')), engine, phase],
                           input=json.dumps(dict(base=desk.url, progress=str(progress))),
                           text=True, check=True, timeout=80)
            assert before == desk.state.read_bytes()
            assert not (desk.runtime / 'event-progress.json').exists()
    finally:
        desk.doCleanups()


if __name__ == '__main__':
    check(sys.argv[1])
