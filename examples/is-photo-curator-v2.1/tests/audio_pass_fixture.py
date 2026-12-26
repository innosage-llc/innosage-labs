"""A real, disposable folder and HTTP worker. Only the optional local models are stand-ins."""
import contextlib
import http.server
import io
import json
import sys
import threading
import time
from pathlib import Path

from test_v2_workbench import TestPhotoCuratorV2Workbench, write_synthetic_mp4


def serve(test, scenario):
    import app_v2 as app
    import curation
    import journal
    import video_ambience
    import video_context as context
    import video_jobs
    import video_progress
    import video_review
    import video_speech

    photos = [test._make_photo('park.jpg', captured='2026:10:04 08:00:02'),
              test._make_photo('walk.jpg', captured='2026:10:04 08:00:04', selection=False)]
    items = photos.copy()
    for i in range(2):
        path = test.root / f'clip{i}.mp4'
        write_synthetic_mp4(path, duration=3.6 + i * .4)
        items.append(dict(id='ab'[i]*20, path=str(path), root=str(test.root),
                          size=path.stat().st_size, mtime_ns=path.stat().st_mtime_ns,
                          sha256=test.mods['scan'].fingerprint(path), kind='video',
                          display_time=f'2026:10:05 11:00:0{i}', selection=True))
    journal.save(app.STATE, dict(version=2, roots=[str(test.root)], status='awaiting_visual_review',
                                 items=items, groups=[], candidate_groups=[], errors=[]))
    journal.save(curation.STATE, dict(scope='all', status='ready', audio=False, rows={},
                                      verification=dict(result='passed', pending_count=0)))
    gates = {name: threading.Event() for name in ('preview', '0', '1', '2', '3')}
    calls = []
    if scenario == 'preview':
        prepare = video_review.prepare_mixed

        def pause_preview(progress):
            def report(*args, **kwargs):
                progress(*args, **kwargs)
                assert gates['preview'].wait(90)
            with contextlib.redirect_stdout(io.StringIO()):
                return prepare(progress=report)

        video_review.prepare_mixed = pause_preview
    else:
        with contextlib.redirect_stdout(io.StringIO()):
            video_review.prepare_mixed(progress=lambda *args: None)

    def recognize(path, *args, **kwargs):
        index = len(calls)
        calls.append(Path(path).name)
        video_progress.step('speech', part=1, parts=1)
        if not gates[str(index)].wait(90):
            raise AssertionError('Audio model fixture timed out')
        if scenario == 'failure' and index == 0:
            raise Exception('Test fatal failure')
        if scenario == 'partial' and index == 1:
            return dict(engine='test', status='failed', segments=[])
        if scenario == 'silent':
            return dict(engine='test', status='no_speech', segments=[])
        return dict(engine='test', status='ready', segments=[dict(at=.1, end=1, text='听见公园')])

    context.capabilities = lambda: dict(engine='test', preferred='Whisper', device='本机',
        speech_status='ready', speech_ready=True, ambient_ready=True, ambient_status='ready',
        missing_media='', media_ready=True, ready=True)
    video_speech.analyze = recognize
    video_ambience.analyze = lambda *args: dict(engine='test', status='ready', events=[])
    with http.server.ThreadingHTTPServer(('127.0.0.1', 0), app.Handler) as server:
        thread = threading.Thread(target=server.serve_forever)
        thread.start()
        try:
            print(json.dumps(dict(url=f'http://127.0.0.1:{server.server_port}/{app.TOKEN}/',
                                  photo=photos[0]['id'])), flush=True)
            for line in sys.stdin:
                command = line.strip()
                if command == 'stop':
                    break
                if command == 'review':
                    for operation in (context.sound_next, lambda: context.sound_submit({'items': []})):
                        try:
                            operation()
                        except BlockingIOError:
                            continue
                        raise AssertionError('Conflicting sound review admitted')
                    print('blocked', flush=True)
                else:
                    gates[command].set()
        finally:
            for gate in gates.values():
                gate.set()
            server.shutdown()
            thread.join()
            deadline = time.monotonic() + 10
            while video_jobs.local_active() and time.monotonic() < deadline:
                time.sleep(.05)
            assert not video_jobs.local_active()
            for item in items:
                assert test.mods['scan'].fingerprint(Path(item['path'])) == item['sha256']
            print(json.dumps(calls), flush=True)


if __name__ == '__main__':
    fixture = TestPhotoCuratorV2Workbench()
    fixture.setUp()
    try:
        serve(fixture, sys.argv[1])
    finally:
        fixture.tearDown()
