"""End-to-end tests for Photo Curator v2 unified workbench, GPS signal, live library, and HTTP API."""
import http.server
import importlib
import json
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path

EXAMPLE_DIR = Path(__file__).resolve().parents[1]
SCRIPTS_DIR = EXAMPLE_DIR / 'skill' / 'is-photo-curator' / 'scripts'


def write_synthetic_jpeg(path, *, width=32, height=24, seed=1):
    """Create a tiny valid baseline JPEG via ffmpeg or minimal fallback so zero external Pillow dep is needed."""
    if shutil.which('ffmpeg'):
        color = ('red', 'blue', 'green', 'yellow', 'cyan', 'magenta')[seed % 6]
        subprocess.run(
            ['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', f'color=c={color}:s={width}x{height}:d=0.1',
             '-frames:v', '1', str(path)],
            check=True,
        )
        return
    raise RuntimeError('ffmpeg required for synthetic JPEG fixture')


def write_synthetic_mp4(path, *, duration=1.5, location=None, live_id=None):
    cmd = [
        'ffmpeg', '-v', 'error', '-y',
        '-f', 'lavfi', '-i', f'testsrc=duration={duration}:size=160x120:rate=15',
        '-f', 'lavfi', '-i', f'sine=frequency=440:duration={duration}',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
    ]
    if location or live_id:
        cmd.extend(['-movflags', 'use_metadata_tags'])
    if location:
        cmd.extend(['-metadata', f'location={location}'])
    if live_id:
        cmd.extend(['-metadata', f'com.apple.quicktime.content.identifier={live_id}'])
    cmd.append(str(path))
    subprocess.run(cmd, check=True)


def load_runtime_modules(runtime_dir):
    """Import deployed v2 modules bound to an isolated workspace runtime directory."""
    saved_path = list(sys.path)
    saved_mods = {}
    module_names = [
        'platform_io', 'journal', 'operations', 'portable_images', 'burst_gif',
        'scan', 'cleanup', 'highlights', 'event_desk', 'video_review',
        'audio_setup', 'qwen_local', 'video_speech', 'video_ambience', 'video_context', 'video_analysis', 'video_segments', 'video_screen',
        'video_jobs', 'video_progress', 'preview_media', 'live_preview',
        'live_covers', 'merge_review', 'workflow', 'feedback', 'review_help',
        'curation', 'curation_control', 'curation_batch', 'curation_diagnostics',
        'app_v2',
    ]
    for name in module_names:
        if name in sys.modules:
            saved_mods[name] = sys.modules.pop(name)
    sys.path.insert(0, str(runtime_dir))
    loaded = {}
    try:
        for name in ('platform_io', 'journal', 'scan', 'cleanup', 'highlights', 'event_desk', 'app_v2'):
            loaded[name] = importlib.import_module(name)
    except Exception:
        sys.path[:] = saved_path
        sys.modules.update(saved_mods)
        raise

    def restore():
        for name in module_names:
            sys.modules.pop(name, None)
        sys.modules.update(saved_mods)
        sys.path[:] = saved_path

    return loaded, restore


class TestReviewCoverage(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        runtime = self.root / '.photo-curator' / 'v2.1'
        shutil.copytree(SCRIPTS_DIR, runtime, ignore=shutil.ignore_patterns('__pycache__'))
        self.mods, restore = load_runtime_modules(runtime)
        self.addCleanup(restore)

    def test_help_and_workbench_ignore_stale_reviews_after_cleanup(self):
        import review_help
        vr = self.mods['event_desk'].vr
        videos = [dict(id=name, kind='video', path=str(self.root / name)) for name in ('a.mp4', 'b.mp4')]
        review = dict(items=[dict(v, recommendation='keep') for v in videos])
        data = dict(status='adjusting', items=videos, video_review=review)
        for cleared, total, grounded in ((False, 2, 2), (True, 1, 0)):
            videos[0]['cleared'] = cleared
            self.mods['journal'].save(vr.PHOTO_STATE, data)
            expected = review_help.build_review_summary(data, vr.mixed_view(data))
            self.assertEqual(expected['videos']['total'], total)
            self.assertEqual(expected['videos']['grounded'], grounded)
            self.assertEqual(review_help.status()['review_summary'], expected)

    def test_video_coverage_is_independent_of_the_user_choice(self):
        import review_help
        video = dict(kind='video', id='clip', path='clip.mp4')
        data = dict(status='adjusting', items=[video])
        row = dict(video, recommendation='review')
        view = dict(items=[row])
        self.assertEqual(review_help.build_review_summary(data, view)['videos']['grounded'], 0)
        row['visual_review'] = dict(recommendation='review', reason='Check the ending')
        for choice in ('review', 'keep', 'discard'):
            row['selection'] = choice
            self.assertEqual(review_help.build_review_summary(data, view)['videos']['grounded'], 1)

    def test_user_edited_video_is_separate_from_checks_and_gaps(self):
        import review_help
        video = dict(kind='video', id='clip', path='clip.mp4')
        data = dict(status='adjusting', items=[video])
        row = dict(video, recommendation='review', selection='keep', analysis=dict(duration=4),
                   discovery=dict(owner_edited=True, picks=[dict(at=1, end=3)]))
        def counts():
            result = review_help.build_review_summary(data, dict(items=[row]))['videos']
            return result['grounded'], result['protected']
        self.assertEqual(counts(), (0, 1))
        row['visual_review'] = dict(recommendation='keep')
        self.assertEqual(counts(), (1, 0))
        row['preview_unavailable'] = True
        self.assertEqual(counts(), (0, 0))

    def test_legacy_decisions_inform_usage_without_claiming_current_coverage(self):
        import review_help
        save = self.mods['journal'].save
        ed = self.mods['event_desk']
        video = dict(kind='video', id='a', path=str(self.root / 'a.mp4'), size=10, mtime_ns=100, sha256='a' * 64)
        saved = dict(video, recommendation='keep', reason='Visible landscape', analysis=dict(duration=3))
        data = dict(status='adjusting', items=[video], video_review=dict(items=[saved]))
        state = dict(status='ready', remaining={}, run='old', submitted=1, audio=False,
                     timing_inventory=ed.digest([['a', 10, 100]]),
                     verification=dict(run='old', pending_count=0, result='passed'))
        save(ed.vr.PHOTO_STATE, data)
        save(review_help.cur.STATE, state)
        prior = review_help.review_usage.summary(state, data, [saved])
        self.assertTrue(prior['estimate']['legacy'])
        desk = self.mods['app_v2'].build_workbench_payload()['review_summary']
        self.assertEqual(desk['usage'], prior)
        self.assertEqual(desk['videos']['grounded'], 0)
        self.assertEqual(review_help.status()['review_summary'], desk)
        # Even with a plan, a missing preview must not count as checked.
        saved['segment_plan'] = dict(key='old')
        save(ed.vr.PHOTO_STATE, data)
        view = ed.vr.mixed_view(data)
        self.assertTrue(view['items'][0]['preview_unavailable'])
        self.assertEqual(review_help.build_review_summary(data, view), desk)
        self.assertEqual(review_help.status()['review_summary'], desk)
        video['sha256'] = 'b' * 64
        save(ed.vr.PHOTO_STATE, data)
        self.assertEqual(review_help.status()['review_summary']['usage']['status'], 'unavailable')

    def test_summary_excludes_screen_recordings_and_respects_separate_clips(self):
        import review_help
        ed = self.mods['event_desk']
        journal = self.mods['journal']
        path = self.root / 'clip.mp4'
        path.write_bytes(b'synthetic clip')
        clip = dict(kind='video_unverified', id='clip', path=str(path), sha256=journal.digest(path),
                    video_metadata=dict(has_video_stream=True, duration=1))
        recordings = [dict(kind='video', id='name', path='Screen Recording.mov'),
                      dict(kind='video', id='tag', path='capture.mp4',
                           video_metadata=dict(tags=dict(encoder='ReplayKit')))]
        data = dict(status='awaiting_visual_review', items=[clip, *recordings])
        media, extras = ed.catalog(data)
        self.assertEqual(extras['screen'], ['name', 'tag'])
        # The preview row alone has no screen flag. The other capture has no preview.
        view = dict(items=[dict(id='name', recommendation='keep')])
        for desk in (None, dict(extras=extras)):
            result = review_help.build_review_summary(data, view, desk)
            self.assertEqual(result['videos']['total'], 0)
            self.assertEqual(result['videos']['grounded'], 0)

        photo = dict(kind='photo', id='photo', path='photo.jpg', sha256='a' * 64)
        data['items'].append(photo)
        media, _ = ed.catalog(data)
        plan = dict(inventory=ed.digest(media), events=ed.default_events(data, media),
                    unmatched=[dict(id='clip', sha=clip['sha256'], reason='与相邻活动不同')])
        ed.save_plan(data, media, plan, rechecked=False)
        before = ed.build(data, ed.vr.mixed_view(data))
        self.assertEqual(before['coverage']['awaiting_confirmation'], 1)
        ed.save_plan(data, media, plan, rechecked=True)
        reviewed = ed.build(data, ed.vr.mixed_view(data))
        self.assertEqual(reviewed['coverage']['pending'], 1)
        self.assertEqual(reviewed['coverage']['awaiting_confirmation'], 0)
        self.assertEqual(reviewed['clip_reasons']['clip'], '与相邻活动不同')
        ed.assign_clip(data, dict(id='clip', token=reviewed['token'], action='keep'))
        after = ed.build(data, ed.vr.mixed_view(data))
        self.assertEqual(after['coverage']['pending'], 1)
        self.assertEqual(after['coverage']['awaiting_confirmation'], 0)

        photo['cleared'] = True
        data['items'].append(dict(kind='video_unverified', id='broken', path='broken.mp4'))
        stale = ed.build(data, ed.vr.mixed_view(data))
        self.assertFalse(stale['can_assign'])
        self.assertEqual(stale['clip_reasons']['clip'], ed.KEPT_SEPARATE)
        self.assertEqual(stale['coverage']['playback_unknown'], 1)
        self.assertEqual(stale['coverage']['awaiting_confirmation'], 0)
        clip['sha256'] = 'b' * 64
        changed = ed.build(data, ed.vr.mixed_view(data))
        self.assertEqual(changed['coverage']['awaiting_confirmation'], 1)

    def test_summary_includes_saved_clip_only_events(self):
        import review_help
        ed = self.mods['event_desk']
        photo = dict(kind='photo', id='photo', path='photo.jpg', sha256='a' * 64)
        clip = dict(kind='video_unverified', id='clip', path='clip.mp4', sha256='b' * 64,
                    captured='2026:10:05 09:20:00', video_metadata=dict(has_video_stream=True, duration=2))
        data = dict(status='adjusting', items=[photo, clip])
        media, _ = ed.catalog(data)
        link = dict(id='clip', sha=clip['sha256'], title='Walk', advice='Full scene')
        ed.save_plan(data, media, dict(inventory=ed.digest(media), events=ed.default_events(data, media),
                                      clip_events=[dict(title='Park', related=[link])]))
        view = ed.vr.mixed_view(data)
        self.assertEqual(len(ed.build(data, view)['events']), 2)
        self.assertEqual(review_help.build_review_summary(data, view)['events']['total_events'], 2)

    def test_unconfirmed_playback_is_an_exception_even_with_a_video_track(self):
        ed = self.mods['event_desk']
        for duration in (None, 0, -1, 'invalid', 'nan', 'inf'):
            items = [dict(kind='video_unverified', id=name, path=name, sha256='a' * 64,
                          video_metadata=dict(has_video_stream=True, duration=duration))
                     for name in ('clip.mov', 'Screen Recording.mov')]
            self.mods['scan'].classify_unverified_videos(items)
            data = dict(status='adjusting', items=items)
            view = ed.build(data, ed.vr.mixed_view(data))
            self.assertEqual(view['coverage']['playback_unknown'], 2)
            self.assertEqual(view['coverage']['awaiting_confirmation'], 0)
            self.assertIn('未能确认可播放', view['clip_reasons']['clip.mov'])


class TestPhotoCuratorV2Workbench(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='pc-v2-wb-')
        self.root = (Path(self.tmp.name).resolve() / 'trip-folder')
        self.root.mkdir()
        # Deploy runtime via workspace.py
        sys.path.insert(0, str(SCRIPTS_DIR))
        try:
            import workspace
            self.runtime = workspace.runtime_for(self.root, create=True)
            workspace.deploy(self.runtime)
        finally:
            if str(SCRIPTS_DIR) in sys.path:
                sys.path.remove(str(SCRIPTS_DIR))
            for k in list(sys.modules):
                if k in ('workspace', 'platform_io', 'journal', 'curation_control', 'curation_diagnostics'):
                    sys.modules.pop(k, None)

        self.mods, self.restore = load_runtime_modules(self.runtime)

    def tearDown(self):
        self.restore()
        self.tmp.cleanup()

    def _make_photo(self, name, *, captured='2026:10:05 09:20:00', selection=True, gps=None,
                    size=None, reason='清晰人像', recommendation=True, user_hold=False, paired_id=None,
                    live_mode=None, similarity=None):
        p = self.root / name
        if not p.exists():
            write_synthetic_jpeg(p, seed=sum(ord(c) for c in name))
        st = p.stat()
        digest = self.mods['scan'].fingerprint(p)
        uid = self.mods['event_desk'].digest(str(p))[:20]
        preview = self.runtime / 'previews' / f'{uid}.jpg'
        shutil.copyfile(p, preview)
        item = {
            'id': uid, 'path': str(p), 'root': str(self.root),
            'size': size if size is not None else st.st_size,
            'mtime_ns': st.st_mtime_ns, 'sha256': digest,
            'kind': 'photo', 'captured': captured, 'display_time': captured,
            'time_source': '原始拍摄时间', 'preview': str(preview),
            'selection': selection, 'recommendation': recommendation,
            'reason': reason, 'similarity': similarity or [],
        }
        if gps:
            item['gps'] = gps
        if user_hold:
            item['user_hold'] = True
        if paired_id:
            item['paired_id'] = paired_id
        if live_mode:
            item['live_mode'] = live_mode
        return item

    def test_activity_boundaries_and_repair(self):
        import re
        ed = self.mods['event_desk']
        ids = [str(i) for i in range(1000)]
        media = {k: dict(day='2026-06-12', time='08:00:00', video=False, name=k) for k in ids}
        def event(keys, title='Walk'):
            return dict(title=title, summary='One activity', idea='Trail',
                        scenes=[dict(ids=keys, title='Path', advice='Look at the path')])
        self.assertEqual([g['daily'] for g in ed.default_events({}, media)],
                         [g['daily'] for g in ed.default_events(dict(groups=[ids]), media)])
        plan = dict(events=[event(ids)], inventory=ed.digest(media))
        with self.assertRaisesRegex(ValueError, '单个场景') as error:
            ed.check_boundaries(plan, media, [])
        token = re.search(r'"token":"(\w+)"', str(error.exception))[1]
        plan['boundary_review'] = dict(token=token, reason='Same continuous burst at the summit')
        ed.check_boundaries(plan, media, [])
        plan['events'] = [event([key], key) for key in ids]
        with self.assertRaisesRegex(ValueError, '每项独立成事件'):
            ed.check_boundaries(plan, media, [])
        plan['events'] = [dict(event(ids), scenes=[dict(ids=ids[i:i+20], title=f'Section {i}',
                                               advice='Inspect trail') for i in range(0,1000,20)])]
        ed.check_boundaries(plan, media, [])
        single = {ids[0]:media[ids[0]]}
        ed.check_boundaries(dict(events=[event(ids[:1])]), single, [])
        media['1']['day'] = ed.UNKNOWN
        with self.assertRaisesRegex(ValueError, '同一天'):
            ed.check_boundaries(plan, media, [])
        media['1']['day'] = '2026-06-12'
        plan['events'] = [dict(event(ids[:2]), daily=True), dict(event(ids[2:]), daily=True)]
        with self.assertRaisesRegex(ValueError, '每天'):
            ed.check_boundaries(plan, media, [])
        plan['events'] = [event(ids[:-1]), event(ids[-1:], 'Lake')]
        self.assertIn('同日相似组被拆分', ed.boundary_flags(plan['events'], media, [ids[-2:]]))

    def test_event_edits_routes_and_undo(self):
        ed = self.mods['event_desk']
        photos = [self._make_photo(f'row{i}.jpg', captured=f'2026:06:{12 + int(i==4)} 11:12:0{i}',
                                   selection=i!=1, user_hold=i==2) for i in range(5)]
        data = dict(status='awaiting_visual_review', items=photos, groups=[], roots=[str(self.root)])
        before = json.dumps(data)
        media, _ = ed.catalog(data)
        keys = list(media)
        def group(ids, name):
            return dict(title=name, summary=name, idea=name, cover=ids[0],
                        scenes=[dict(ids=ids, title='Scene', advice='Compare')])
        groups = [group(keys[:3], 'Pool'), group(keys[3:4], 'Spa'), group(keys[4:], 'Pool')]
        plan = dict(inventory=ed.digest(media), events=groups)
        ed.save_plan(data, media, plan)
        def view():
            return ed.build(data, ed.vr.mixed_view(data))
        def change(action, **params):
            return ed.edit_events(data, dict(action=action, token=view()['token'], **params))
        old = view()
        pool, spa, tomorrow = old['events']
        self.assertEqual(pool['from_daily'], keys[:3])
        self.assertFalse(any(e['daily'] for e in old['events']))
        for bad in (dict(target=tomorrow['key'], ids=keys[:1]), dict(target=spa['key'], ids=keys[3:])):
            with self.assertRaises(ValueError):
                change('move', source=pool['key'], **bad)
        change('move', source=pool['key'], target=spa['key'], ids=keys[:1])
        self.assertEqual(ed.local(ed.PLAN)['corrections'], {'move':1})
        self.assertNotIn('cover', ed.local(ed.PLAN)['events'][0])
        with self.assertRaises(ValueError):
            ed.edit_events(data, dict(token=old['token'], action='undo'))
        change('undo')
        self.assertEqual(ed.local(ed.PLAN)['events'], groups)
        self.assertNotEqual(old['token'], view()['token'])
        change('split', source=pool['key'], title='Dive', ids=keys[1:2])
        self.assertEqual(len(view()['events']), 4)
        dive = next(e for e in view()['events'] if e['title']=='Dive')
        change('merge', source=dive['key'], target=spa['key'])
        self.assertEqual(len(view()['events']), 3)
        target = next(e for e in view()['events'] if e['title']=='Spa')
        change('daily', source=target['key'], ids=keys[1:2])
        daily = next(e for e in view()['events'] if e['daily'])
        self.assertEqual(daily['title'], '6 月 12 日随拍')
        self.assertEqual(ed.members(daily), keys[1:2])
        change('split', source=daily['key'], ids=keys[1:2], title='Jump')
        self.assertFalse(any(e['daily'] for e in view()['events']))
        for _ in range(4):
            change('undo')
        self.assertEqual(ed.local(ed.PLAN)['events'], groups)
        self.assertEqual(view()['grouping']['corrections'], {})
        self.assertEqual(json.dumps(data), before)
        data['items'][0]['sha256'] = 'f'*64
        self.assertFalse(view()['grouping']['editable'])

    def test_event_evidence_respects_run_and_folder_audio(self):
        from unittest.mock import patch
        import curation_batch as batch
        cues = [dict(kind='speech', text='Start', at=0), dict(kind='ambient', text='Clap', score=.9, at=1)]
        data = dict(items=[], status='adjusting')
        with patch.object(batch.context, '_pairs', return_value=[({'id':'still'}, {})]), \
             patch.object(batch.context, '_cached_live', return_value=dict(cues=cues)) as read, \
             patch.object(batch.vr, 'mixed_view', return_value=dict(items=[dict(id='movie')])), \
             patch.object(batch.context, '_current', return_value=dict(cues=cues)) as current, \
             patch.object(batch.control, 'audio_enabled', return_value=False) as enabled:
            for allowed in (False, True):
                self.assertEqual(batch.event_hints(data, ['still','movie'], allowed), {})
            enabled.return_value = True
            self.assertEqual(batch.event_hints(data, ['still','movie'], False), {})
            read.assert_not_called()
            current.assert_not_called()
            hints = batch.event_hints(data, ['still','movie'], True)
            self.assertEqual(hints['still']['speech']['text'], 'Start')
            self.assertEqual(hints['movie']['ambient']['text'], 'Clap')

    def test_gps_iso6709_parsing_and_event_splitting(self):
        scan = self.mods['scan']
        ed = self.mods['event_desk']

        # ISO 6709 positive / negative / altitude parsing
        self.assertEqual(scan.parse_iso6709('+24.7821+110.4962+150.000/'), {'lat': 24.7821, 'lon': 110.4962})
        self.assertEqual(scan.parse_iso6709('-33.8688+151.2093/'), {'lat': -33.8688, 'lon': 151.2093})
        self.assertIsNone(scan.parse_iso6709('+0.0+0.0/'))
        self.assertIsNone(scan.parse_iso6709('not-a-location'))

        # Video metadata GPS extraction via real ffprobe if available
        if shutil.which('ffmpeg') and shutil.which('ffprobe'):
            vid = self.root / 'gps_clip.mp4'
            write_synthetic_mp4(vid, duration=1.0, location='+24.7821+110.4962/')
            meta = scan.video_metadata(vid)
            self.assertEqual(scan.video_gps(meta), {'lat': 24.7821, 'lon': 110.4962})

        # Two pairs of photos taken ONLY 2 minutes apart on the same day,
        # but 5.5 km apart -> local GPS signal splits them into 2 separate events!
        p1 = self._make_photo('locA_1.jpg', captured='2026:10:05 10:00:00', gps={'lat': 24.7821, 'lon': 110.4962})
        p2 = self._make_photo('locA_2.jpg', captured='2026:10:05 10:00:30', gps={'lat': 24.7825, 'lon': 110.4965})
        p3 = self._make_photo('locB_1.jpg', captured='2026:10:05 10:02:00', gps={'lat': 24.8321, 'lon': 110.4962})
        p4 = self._make_photo('locB_2.jpg', captured='2026:10:05 10:02:30', gps={'lat': 24.8324, 'lon': 110.4966})

        state = {
            'version': 2, 'roots': [str(self.root)], 'status': 'awaiting_visual_review',
            'items': [p1, p2, p3, p4], 'groups': [], 'errors': [], 'analysis_complete': True,
        }
        media, _ = ed.catalog(state)
        events = ed.default_events(state, media)
        self.assertEqual(len(events), 2)
        self.assertEqual(sum(len(s['ids']) for s in events[0]['scenes']), 2)
        self.assertEqual(sum(len(s['ids']) for s in events[1]['scenes']), 2)

        clusters = ed.gps_clusters(media)
        self.assertEqual(clusters['tagged_count'], 4)
        self.assertEqual(clusters['cluster_count'], 2)

    def test_unified_workbench_http_api_live_library_and_guards(self):
        journal = self.mods['journal']
        app = self.mods['app_v2']

        # Build rich synthetic workspace: 2 GPS-separated events, 1 duplicate group, 1 screenshot, 1 unverified clip
        p1 = self._make_photo('img_01.jpg', captured='2026:10:05 09:20:00', selection=True,
                              gps={'lat': 24.7821, 'lon': 110.4962}, similarity=['near'])
        p2 = self._make_photo('img_02.jpg', captured='2026:10:05 09:20:01', selection=False,
                              reason='轻微模糊，已保留清晰主图', recommendation=False,
                              gps={'lat': 24.7821, 'lon': 110.4962}, similarity=['near'])
        p3 = self._make_photo('img_03.jpg', captured='2026:10:05 18:10:00', selection=True,
                              gps={'lat': 24.8321, 'lon': 110.4962})
        p4 = self._make_photo('img_04.jpg', captured='2026:10:05 18:11:00', selection=True,
                              gps={'lat': 24.8322, 'lon': 110.4963}, user_hold=True)

        # Screenshot
        ss_path = self.root / 'Screenshot_20261005.jpg'
        write_synthetic_jpeg(ss_path, seed=9)
        ss_id = self.mods['event_desk'].digest(str(ss_path))[:20]
        ss_prev = self.runtime / 'previews' / f'{ss_id}.jpg'
        shutil.copyfile(ss_path, ss_prev)
        ss_item = {
            'id': ss_id, 'path': str(ss_path), 'root': str(self.root),
            'size': ss_path.stat().st_size, 'mtime_ns': ss_path.stat().st_mtime_ns,
            'sha256': self.mods['scan'].fingerprint(ss_path), 'kind': 'screenshot',
            'display_time': '2026:10:05 12:00:00', 'preview': str(ss_prev),
            'selection': True, 'reason': '按文件名中的截图标记识别',
        }

        # Short unverified video clip (inline promotion test)
        clip_path = self.root / 'clip_short.mp4'
        write_synthetic_mp4(clip_path, duration=1.2)
        clip_id = self.mods['event_desk'].digest(str(clip_path))[:20]
        clip_item = {
            'id': clip_id, 'path': str(clip_path), 'root': str(self.root),
            'size': clip_path.stat().st_size, 'mtime_ns': clip_path.stat().st_mtime_ns,
            'sha256': self.mods['scan'].fingerprint(clip_path), 'kind': 'video_unverified',
            'display_time': '2026:10:05 11:00:00',
            'video_metadata': {'duration': '1.2', 'has_video_stream': True, 'tags': {}},
            'selection': True, 'reason': '未识别出录像来源，请复核后标记',
        }

        state = {
            'version': 2, 'roots': [str(self.root)], 'status': 'awaiting_visual_review',
            'items': [p1, p2, p3, p4, ss_item, clip_item],
            'groups': [[p1['id'], p2['id']]], 'candidate_groups': [[p1['id'], p2['id']]],
            'errors': [], 'analysis_complete': True, 'review_strength': 'smart', 'desired_strength': 'smart',
        }
        journal.save(self.runtime / self.mods['platform_io'].STATE_FILENAME, state)

        server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), app.Handler)
        port = server.server_address[1]
        base_url = f'http://127.0.0.1:{port}/{app.TOKEN}/'
        origin = f'http://127.0.0.1:{port}'
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            def get_json(sub):
                with urllib.request.urlopen(base_url + sub, timeout=5) as r:
                    return r.status, json.loads(r.read().decode('utf-8'))

            def post_json(sub, body, *, with_origin=True):
                req = urllib.request.Request(
                    base_url + sub,
                    data=json.dumps(body).encode('utf-8'),
                    method='POST',
                    headers={'Content-Type': 'application/json', **({'Origin': origin} if with_origin else {})},
                )
                try:
                    with urllib.request.urlopen(req, timeout=5) as r:
                        return r.status, json.loads(r.read().decode('utf-8'))
                except urllib.error.HTTPError as e:
                    raw = e.read().decode('utf-8', errors='replace')
                    code = e.code
                    e.close()
                    return code, (json.loads(raw) if raw.startswith('{') else {'raw': raw})

            # 1. Single HTML shell served at root (no legacy video-review.js) + host contract
            with urllib.request.urlopen(base_url + '?tab=curate', timeout=5) as r:
                html = r.read().decode('utf-8')
            self.assertIn('workbench.js', html)
            self.assertIn('sound-panel.js', html)
            with urllib.request.urlopen(base_url + 'sound-example.wav', timeout=5) as r:
                self.assertEqual(r.headers.get_content_type(), 'audio/wav')
                self.assertEqual(r.read(4), b'RIFF')
            self.assertIn('精选素材库', html)
            self.assertIn('innosage-mark.png', html)
            self.assertIn('window.closeDeskMenus', html)
            self.assertIn("tip.id = 'pc-help'", html)
            self.assertNotIn('video-review.js', html)

            # 1b. Brand mark PNG and scoped CSS host contracts
            with urllib.request.urlopen(base_url + 'innosage-mark.png', timeout=5) as r:
                self.assertEqual(r.status, 200)
                self.assertEqual(r.headers.get_content_type(), 'image/png')
                self.assertTrue(r.read().startswith(b'\x89PNG'))
            with urllib.request.urlopen(base_url + 'next-video.css', timeout=5) as r:
                nv_css = r.read().decode('utf-8')
            self.assertIn('.video-dialog header { position:static; display:flex; align-items:center;', nv_css)
            with urllib.request.urlopen(base_url + 'highlights.css', timeout=5) as r:
                hl_css = r.read().decode('utf-8')
            self.assertNotIn('#app {', hl_css)
            self.assertNotIn('#app{', hl_css)
            self.assertNotIn('#app h1', hl_css)

            # 2. Unified /workbench payload
            code, wb = get_json('workbench')
            self.assertEqual(code, 200)
            self.assertEqual(wb['folder'], 'trip-folder')
            self.assertEqual(len(wb['events']), 2)
            self.assertEqual(wb['duplicates']['total_groups'], 1)
            self.assertEqual(wb['duplicates']['grouped_photo_count'], 2)
            self.assertEqual(wb['duplicates']['unique_photo_count'], 2)
            self.assertEqual(wb['counts']['photos'], 4)
            self.assertEqual(wb['counts']['other'], 2)
            self.assertEqual(wb['counts']['keep'], 2)     # p1 + p3 (p4 is held)
            self.assertEqual(wb['counts']['discard'], 1)  # p2
            self.assertEqual(wb['counts']['hold'], 1)     # p4

            # 3. Always-live Curated Library (/highlights) WITHOUT marking any event seen/done!
            code, lib = get_json('highlights')
            self.assertEqual(code, 200)
            self.assertEqual(lib['total_tiles'], 2)  # p1 and p3 immediately live
            tile_ids = {t['id'] for e in lib['events'] for t in e['tiles']}
            self.assertEqual(tile_ids, {p1['id'], p3['id']})

            # 4. Soft event pacing toggle (POST /event-seen)
            ev0_key = wb['events'][0]['key']
            code, seen_res = post_json('event-seen', {'key': ev0_key, 'seen': True})
            self.assertEqual(code, 200)
            self.assertTrue(seen_res['seen'])
            _, wb2 = get_json('workbench')
            self.assertTrue(wb2['events'][0]['seen'])
            self.assertEqual(wb2['counts']['unviewed_events'], 1)

            # 5. Inline unverified clip promotion (标为独立视频)
            code, vk = post_json('video_kind', {'id': clip_id, 'independent': True})
            self.assertEqual(code, 200)
            self.assertTrue(vk['saved'])
            _, wb3 = get_json('workbench')
            self.assertEqual(wb3['counts']['other'], 1)  # only screenshot remains in other
            self.assertEqual(wb3['counts']['videos'], 1)

            # 6. CSRF Origin check rejects missing/mismatched Origin
            code, _ = post_json('selection', {'id': p2['id'], 'selection': True}, with_origin=False)
            self.assertEqual(code, 403)

            # 6b. Cleanup requires valid token (both with and without tidy)
            self.assertTrue(wb3['cleanup']['token'])
            self.assertTrue(wb3['cleanup']['token_with_tidy'])
            code, err = post_json('cleanup', {'mode': 'folder', 'include_tidy': True})
            self.assertEqual(code, 409)
            self.assertIn('令牌', err['error'])

            # 7. Active legacy v1 .photo-curator round guard blocks cleanup cleanly
            v1_dir = self.root / '.photo-curator'
            v1_dir.mkdir(exist_ok=True)
            (v1_dir / 'scan-v4.json').write_text(json.dumps({
                'status': 'organized', 'current_round': str(v1_dir / 'rounds' / 'abc.json'),
            }), encoding='utf-8')
            _, wb_guard = get_json('workbench')
            self.assertTrue(wb_guard['v1_guard'])
            code, err = post_json('cleanup', {
                'mode': 'folder', 'include_tidy': False, 'token': wb_guard['cleanup']['token'],
            })
            self.assertEqual(code, 409)
            self.assertIn('旧版', err['error'])
        finally:
            server.shutdown()
            server.server_close()

    def test_live_audio_batch_is_scoped_without_disclosing_text(self):
        from unittest.mock import patch
        import curation_batch as batch
        import curation_control as control
        import video_context as vc
        ids = ['a'*20, 'b'*20]
        pending = {'live_review': ids}
        state = dict(run='test', status='review', claimed=1, remaining=dict(live_review=2),
                     claim=control.batch_identity('live_review', ids, pending))
        pairs = [(dict(id=key), {}) for key in ids]
        entries = [dict(key=i, cues=[dict(text='private-cue')]) for i in ids]
        with patch.object(batch.journal, 'load', return_value={}), patch.object(vc, '_pairs', return_value=pairs), \
                patch.object(vc, '_cached_live', side_effect=entries):
            task, mapping, _, _ = batch.resolve(state, 1, lambda _: pending, describe=True)
        self.assertNotIn('private-cue', json.dumps(task))
        for entry in task['items']:
            self.assertEqual(entry['context'], ['video-context', 'live', '--item', mapping[entry['number']], '--show'])
        clip = batch.video_task('selection', dict(id='x', analysis=dict(duration=4)),
                                dict(audio=True, cues=[dict(kind='speech', text='private-cue')]), False)
        self.assertFalse(clip['video']['has_cues'])
        self.assertNotIn('context', clip['video'])

    def test_folder_audio_is_optional_and_independent_of_device(self):
        import curation_control as control
        import video_context as vc
        import video_jobs
        import qwen_local
        from unittest.mock import patch
        self.assertFalse(control.audio_enabled(self.runtime))
        with self.assertRaises(ValueError):
            control.set_audio(self.runtime, 'on')
        with self.assertRaises(ValueError):
            video_jobs.begin_audio()
        with self.assertRaises(ValueError):
            vc.live_audio(show=True)
        with self.assertRaises(ValueError):
            vc.prepare({'audio': True})
        with patch.object(qwen_local, 'install', side_effect=AssertionError('implicit download')):
            control.set_audio(self.runtime, True)
            self.assertTrue(control.audio_enabled(self.runtime))
            self.assertFalse(control.audio_enabled(self.root))
            control.set_audio(self.runtime, False)
        self.assertFalse(control.audio_enabled(self.runtime))
        words = [dict(text=t, start=s, end=s+.2) for s,t in
                 [(0,'Happy'), (.3,'birthday'), (2,'生'), (2.3,'日')]]
        self.assertEqual([line[2] for line in qwen_local.phrases(words)], ['Happy birthday','生日'])

    def test_mov_apac_tag_without_decoder_preserves_regular_tracks(self):
        from unittest.mock import patch
        import video_speech as vs
        for spatial in ({'codec_tag_string':'apac'}, {'codec_name':'none','codec_tag_string':'APAC'},
                        {'codec_name':'apple_apac'}):
            with patch.object(vs, 'run_media_process') as probe:
                probe.return_value.stdout = json.dumps({'streams':[{'codec_name':'aac'}, spatial]})
                indices, args, total = vs._audio_args('input.mov')
                self.assertIn('stream=index,codec_name,codec_tag_string', probe.call_args.args[0])
                self.assertEqual((indices, total), ([0], 2))
                self.assertIn('0:a:0', args)
        indices, args, total = vs._track_args(['apac','aac','pcm_s16le'])
        self.assertEqual(indices, [1,2])
        self.assertIn('amix=inputs=2', args[1])

    def test_live_sound_supplement_preserves_completed_channels_and_choices(self):
        import curation_control as control
        import video_context as vc
        import video_jobs
        from unittest.mock import patch
        control.set_audio(self.runtime, True)
        p = self.root / 'motion.mp4'
        write_synthetic_mp4(p)
        photo = self._make_photo('cover.jpg', selection=False, paired_id='b'*20, live_mode='static')
        motion = dict(id='b'*20, kind='live_attachment', paired_id=photo['id'], path=str(p),
                      sha256=self.mods['scan'].fingerprint(p), size=p.stat().st_size, mtime_ns=p.stat().st_mtime_ns)
        path = self.mods['app_v2'].STATE
        self.mods['journal'].save(path, dict(status='adjusting', items=[photo, motion], groups=[]))
        before = path.read_bytes()

        def fill():
            import time
            video_jobs.begin_audio()
            deadline = time.monotonic() + 15
            while video_jobs.local_active() and time.monotonic() < deadline:
                time.sleep(.05)
            job = video_jobs.status()
            self.assertFalse(job['active'])
            self.assertFalse(job.get('error'))
            self.assertEqual(job['failed'], 0)

        caps = dict(speech_ready=True, ambient_ready=False, media_ready=True)
        with patch.object(vc, 'capabilities', return_value=caps), patch('video_speech.analyze') as speech, patch('video_ambience.analyze') as ambient:
            speech.return_value = dict(status='ready', segments=[dict(at=0, end=1, text='生日快乐')])
            ambient.return_value = dict(status='unavailable')
            fill()
            caps['ambient_ready'] = True
            ambient.return_value = dict(status='ready', events=[dict(at=0, end=1, label='笑声')])
            fill()
            fill()
            speech.assert_called_once()
            self.assertEqual(ambient.call_count, 2)
            self.assertEqual([c['text'] for c in vc._cached_live((photo, motion))['cues']], ['生日快乐','笑声'])
        wb = self.mods['app_v2'].build_workbench_payload()
        self.assertNotIn('生日快乐', json.dumps(wb, ensure_ascii=False))
        self.assertEqual(wb['audio']['live']['assets'], 1)
        self.assertEqual(wb['audio']['live']['cues'], 2)
        self.assertEqual(wb['audio']['live']['awaiting'], 1)
        self.assertEqual(vc.live_lines(photo['id'])['cues'][0]['text'], '生日快乐')
        task = vc.sound_next()
        self.assertEqual(task['kind'], 'live')
        row = dict(id=photo['id'], key=task['items'][0]['key'], cue='L1',
                   reason='保留完整的祝福声', verdict='complete')
        control.set_audio(self.runtime, False)
        with self.assertRaises(ValueError):
            vc.sound_next()
        with self.assertRaises(ValueError):
            vc.sound_submit({'items':[row]})
        control.set_audio(self.runtime, True)
        vc.sound_submit({'items':[row]})
        self.assertEqual(vc.sound_next()['kind'], 'done')
        self.assertEqual(self.mods['app_v2'].build_workbench_payload()['audio']['live']['cited'], 1)
        self.assertEqual(path.read_bytes(), before)
        with self.assertRaises(ValueError):
            vc.sound_submit({'items':[row]})

    def test_sound_setup_distinguishes_progress_from_failure(self):
        import audio_setup
        import qwen_local
        import video_context as vc
        import video_speech
        import video_ambience
        from unittest.mock import patch
        home = self.root / 'device'
        with patch.object(video_speech, '_home', return_value=home), patch.object(video_speech, '_cli', return_value=None), \
                patch.object(vc, '_speech_ready', return_value=False), patch.object(video_ambience, '_WEIGHTS', home / 'ambient.onnx'):
            self.assertEqual(vc.capabilities()['speech_status'], 'unavailable')
            self.assertFalse(home.exists())
            qwen_local.location(home).mkdir(parents=True)
            self.assertEqual(vc.capabilities()['speech_status'], 'unverified')
            with self.assertRaisesRegex(RuntimeError, 'model check'):
                with audio_setup.track(home, 'speech') as verify:
                    self.assertEqual(vc.capabilities()['speech_status'], 'installing')
                    with self.assertRaises(BlockingIOError):
                        with audio_setup.track(home, 'speech'):
                            self.fail('concurrent installation')
                    verify()
                    self.assertEqual(vc.capabilities()['speech_status'], 'verifying')
                    raise RuntimeError('model check')
            self.assertEqual(vc.capabilities()['speech_status'], 'failed')
            with audio_setup.track(home, 'speech') as verify:
                self.assertEqual(vc.capabilities()['speech_status'], 'installing')
                verify()
            self.assertIsNone(audio_setup.phase(home, 'speech'))
            with self.assertRaises(KeyboardInterrupt):
                with audio_setup.track(home, 'ambient'):
                    self.assertEqual(vc.capabilities()['ambient_status'], 'installing')
                    raise KeyboardInterrupt
            self.assertEqual(vc.capabilities()['ambient_status'], 'unverified')

    def test_audio_capability_matrix_and_partial_coverage(self):
        from unittest.mock import patch
        import video_context as vc
        import video_ambience as ambient
        model = self.root / 'fake.onnx'
        with patch.object(ambient, '_WEIGHTS', model), patch.object(ambient, '_session') as load, \
                patch.object(vc, '_speech_ready') as speech, patch.object(vc.shutil, 'which', return_value='ok'):
            for speech_ready in (False, True):
                speech.return_value = speech_ready
                for ambient_ready in (True, False):
                    if ambient_ready:
                        model.touch()
                    else:
                        model.unlink()
                    info = vc.capabilities()
                    self.assertEqual(info['ready'], speech_ready and ambient_ready)
                    self.assertEqual(info['ambient_ready'], ambient_ready)
                    self.assertEqual(info['speech_ready'], speech_ready)
            model.touch()
            load.side_effect = RuntimeError()
            self.assertEqual(vc.capabilities()['ambient_status'], 'failed')
        stats = vc.coverage([{}, {'analysis': {'has_audio': False}},
                             {'context': {'speech': {'status': 'ready', 'engine': 'VTT'}}},
                             {'context': {'speech': {'status': 'no_speech'}, 'ambient': {'status': 'failed'}}}])
        self.assertEqual(stats['speech'], dict(not_run=1, no_audio=1, imported=1, no_speech=1))
        self.assertEqual(stats['ambient']['failed'], 1)
        with patch.object(vc, '_cached_live', side_effect=[None, dict(
                speech=dict(status='silent'), ambient=dict(status='ready'), cues=[{'kind':'ambient'}])]):
            live = vc.coverage([1,2], live=True)
        self.assertEqual(live['speech'], dict(silent=1, not_run=1))
        self.assertEqual(live['cues'], 1)

    def test_audio_backfill_subtitles_and_safe_diagnostics(self):
        import io
        import time
        import zipfile
        import video_context as vc
        import video_jobs
        import video_review
        import curation_diagnostics as diagnostics
        from unittest.mock import patch
        p = self.root / '合影 summer 01.mp4'
        write_synthetic_mp4(p, duration=3.5)
        original = self.mods['scan'].fingerprint(p)
        item = dict(id='a'*20, path=str(p), root=str(self.root), size=p.stat().st_size,
                    mtime_ns=p.stat().st_mtime_ns, sha256=original, kind='video',
                    display_time='2026:10:05 11:00:00', selection=True)
        self.mods['journal'].save(self.mods['app_v2'].STATE, dict(
            version=2, roots=[str(self.root)], status='awaiting_visual_review', items=[item],
            groups=[], candidate_groups=[], errors=[]))
        view = video_review.read()
        with self.assertRaises(ValueError):
            video_jobs.begin({})
        self.assertTrue(video_jobs.begin(dict(revision=view['revision']+1, audio=True))['changed'])
        video_jobs.begin(dict(revision=view['revision'], audio=False))
        deadline = time.monotonic() + 90
        while video_jobs.local_active() and time.monotonic() < deadline:
            time.sleep(.1)
        self.assertFalse(video_jobs.local_active())
        view = video_review.read()
        self.assertEqual(view['status'], 'review')
        self.assertIsNone(vc._current(view['items'][0]))
        import curation_control
        curation_control.set_audio(self.runtime, True)
        text = 'private-cue-生日快乐'
        with patch('video_ambience.analyze', return_value=dict(status='unavailable', events=[])):
            data = vc.import_subtitles(dict(id=item['id'], revision=view['revision'], sha256=original,
                previous=None, engine='SRT', content='1\n00:00:01,000 --> 00:00:02,500\n'+text+'\n'))
            self.assertEqual(data['cues'][0]['text'], text)
            self.assertEqual(data['cues'][0]['at'], 1)
            with patch('video_speech.analyze', side_effect=AssertionError('overwrote subtitles')):
                again = vc.prepare(dict(id=item['id'], revision=view['revision']))
            self.assertEqual(again['speech']['engine'], 'SRT')
        self.assertEqual(original, self.mods['scan'].fingerprint(p))
        saved = self.mods['app_v2'].STATE.read_bytes()
        task = vc.sound_next()
        self.assertEqual(task['kind'], 'video')
        row = dict(id=item['id'], context_key=task['items'][0]['context_key'],
                   moments=[dict(cue='S1',reason='保留祝福的完整句子')])
        with self.assertRaises(ValueError):
            vc.sound_submit(dict(speech_reviews=[dict(row, context_key='stale')]))
        vc.sound_submit(dict(speech_reviews=[row]))
        self.assertEqual(vc.sound_next()['kind'], 'done')
        self.assertEqual(self.mods['app_v2'].STATE.read_bytes(), saved)
        report = self.mods['app_v2'].build_workbench_payload()['audio']['videos']
        self.assertEqual((report['assets'],report['reviewed'],report['cited']), (1,1,1))
        counts = self.runtime / 'audio-counts.json'
        raw = json.loads(counts.read_text())
        raw['video']['unexpected'] = text
        counts.write_text(json.dumps(raw))
        with zipfile.ZipFile(io.BytesIO(diagnostics.bundle(self.runtime))) as archive:
            report = json.loads(archive.read('audio-report.json'))
            self.assertEqual(report['workspace_attempts']['video']['speech_imported'], 2)
            for name in archive.namelist():
                self.assertNotIn(b'private-cue', archive.read(name))
                self.assertNotIn(b'summer 01', archive.read(name))

    def test_live_analysis_animation_run_detection_and_batch_telemetry(self):
        journal = self.mods['journal']
        app = self.mods['app_v2']
        import curation
        import curation_batch

        p1 = self._make_photo('live_01.jpg', captured='2026:10:05 09:20:00', selection=True)
        p2 = self._make_photo('live_02.jpg', captured='2026:10:05 09:20:02', selection=True)
        state = {
            'version': 2, 'roots': [str(self.root)], 'status': 'awaiting_visual_review',
            'items': [p1, p2], 'groups': [[p1['id'], p2['id']]], 'candidate_groups': [[p1['id'], p2['id']]],
            'errors': [], 'analysis_complete': False,
        }
        journal.save(self.runtime / self.mods['platform_io'].STATE_FILENAME, state)

        # Both smart and legacy photo scopes with desk='unified' expose active live runs
        for scope in ('all', 'photos'):
            run_id = 'run' + scope + '1234'
            progress = {
                'run': run_id, 'desk': 'unified', 'scope': scope, 'audio': True,
                'status': 'review', 'started': 1000.0, 'updated': 1005.0,
                'folder': 'trip-folder', 'counts': {'photos': 2, 'videos': 0},
                'rows': {'scan': {'status': 'ready', 'done': 2, 'total': 2, 'label': '检查素材'},
                         'photos': {'status': 'running', 'done': 0, 'total': 2, 'label': 'AI 选照片'}},
            }
            journal.save(self.runtime / 'curation-progress.json', progress)
            self.assertEqual(journal.event_run(self.runtime), run_id)
            self.assertTrue(curation.live_progress(progress))

        # Verify curation_batch.begin populates live photo compare telemetry for desk='unified'
        grid_file = self.runtime / 'grids' / 'page-1.jpg'
        grid_file.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(self.root / 'live_01.jpg', grid_file)
        run_state = journal.load(self.runtime / 'curation-progress.json')
        run_state['desk'] = 'unified'
        run_state['scope'] = 'all'
        run_state['run'] = 'runlive9999'
        run_state['claim'] = {'number': 1, 'requirement': 'photos', 'batch': 1, 'ids': [p1['id'], p2['id']]}
        journal.save(self.runtime / 'curation-progress.json', run_state)

        fake_task = {
            'requirement': 'photos', 'batch': 1, 'total_batches': 1, 'ids': [p1['id'], p2['id']],
            'numbers': [1, 2], 'artifact': str(grid_file), 'instruction': 'inspect',
        }
        orig_resolve = curation_batch.resolve
        try:
            curation_batch.resolve = lambda st, num, insp, describe=False: (
                dict(fake_task), {1: p1['id'], 2: p2['id']}, {}, 'stamp1234567890abcdef'
            )
            curation_batch.begin(
                run_state, 1, lambda *a, **k: {}, curation.review_report,
                step='compare', focus=[1, 2], criterion='sharpness',
            )
        finally:
            curation_batch.resolve = orig_resolve
        self.assertEqual(run_state.get('working'), [p1['id'], p2['id']])
        self.assertEqual(run_state.get('photo', {}).get('step'), 'compare')
        self.assertEqual(run_state.get('photo', {}).get('focus'), [p1['id'], p2['id']])
        journal.save(self.runtime / 'curation-progress.json', run_state)

        # Verify HTTP routing: GET / redirects to ?curating=<run>, GET /?tab=library stays live,
        # GET /?curating=<run> renders data-curating + eventActivity, and /event-run + /event-activity work.
        server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), app.Handler)
        port = server.server_address[1]
        base_url = f'http://127.0.0.1:{port}/{app.TOKEN}/'
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            class NoRedirect(urllib.request.HTTPRedirectHandler):
                def redirect_request(self, req, fp, code, msg, headers, newurl):
                    return None

            opener = urllib.request.build_opener(NoRedirect)
            try:
                opener.open(base_url, timeout=5)
                self.fail('Expected 302 redirect to ?curating=runlive9999')
            except urllib.error.HTTPError as e:
                self.assertEqual(e.code, 302)
                self.assertTrue(e.headers.get('Location', '').endswith('?curating=runlive9999'))
                e.close()

            with urllib.request.urlopen(base_url + '?curating=runlive9999', timeout=5) as r:
                cur_html = r.read().decode('utf-8')
            self.assertIn('data-curating', cur_html)
            self.assertIn('window.eventActivity', cur_html)
            self.assertIn("s.desk==='unified'", cur_html)

            with urllib.request.urlopen(base_url + '?tab=library', timeout=5) as r:
                lib_html = r.read().decode('utf-8')
            self.assertIn('workbench.js', lib_html)
            self.assertNotIn('data-curating', lib_html)

            with urllib.request.urlopen(base_url + 'event-run', timeout=5) as r:
                er = json.loads(r.read().decode('utf-8'))
            self.assertEqual(er['run'], 'runlive9999')

            with urllib.request.urlopen(base_url + 'event-activity?run=runlive9999', timeout=5) as r:
                ea = json.loads(r.read().decode('utf-8'))
            self.assertIn('groups', ea)
            self.assertGreaterEqual(len(ea['groups']), 1)
        finally:
            server.shutdown()
            server.server_close()

    def test_smart_live_pairing_and_standalone_live_tagged_mp4_promotion(self):
        scan = self.mods['scan']
        ed = self.mods['event_desk']
        journal = self.mods['journal']

        # Case 1: 9 standalone 2-second MP4 clips with Apple Live content.identifier & NO matching photos
        # (Exact user scenario from is-photo-curator-test!)
        standalone_items = []
        for idx in range(9):
            p = self.root / f'IMG_{9375 + idx}.MP4'
            p.write_bytes(b'fake-mp4')
            iid = ed.digest(str(p))[:20]
            standalone_items.append({
                'id': iid, 'path': str(p), 'root': str(self.root),
                'size': 8, 'mtime_ns': p.stat().st_mtime_ns, 'sha256': f'{idx:064x}',
                'kind': 'video_unverified',
                'display_time': f'2026:10:05 15:10:{10 + idx * 3:02d}',
                'recorded_at': f'2026-10-05 15:10:{10 + idx * 3:02d}',
                'video_metadata': {
                    'duration': '2.05', 'has_video_stream': True, 'has_audio_stream': True,
                    'tags': {'com.apple.quicktime.content.identifier': f'UUID-ORPHAN-{idx}'},
                },
            })

        # Case 2: Duplicate stills with same asset_id -> tie-break by same dir & stem
        dup_a = self._make_photo('IMG_5000.JPG', captured='2026:10:05 16:00:00')
        dup_a['asset_id'] = 'UUID-DUP-5000'
        dup_b = self._make_photo('IMG_5000 (1).JPG', captured='2026:10:05 16:00:00')
        dup_b['asset_id'] = 'UUID-DUP-5000'
        dup_mov_p = self.root / 'IMG_5000.MOV'
        dup_mov_p.write_bytes(b'mov')
        dup_mov = {
            'id': ed.digest(str(dup_mov_p))[:20], 'path': str(dup_mov_p), 'root': str(self.root),
            'size': 3, 'mtime_ns': dup_mov_p.stat().st_mtime_ns, 'sha256': 'a' * 64,
            'kind': 'video_unverified',
            'video_metadata': {
                'duration': '2.4', 'has_video_stream': True,
                'tags': {'com.apple.quicktime.content.identifier': 'UUID-DUP-5000'},
            },
        }

        # Case 3: Stripped-MakerNote JPEG (no asset_id) + same-dir/same-stem 2.2s Live-tagged MP4
        stripped_jpg = self._make_photo('IMG_6000.JPG', captured='2026:10:05 16:05:00')
        stripped_jpg.pop('asset_id', None)
        stripped_mp4_p = self.root / 'IMG_6000.MP4'
        stripped_mp4_p.write_bytes(b'mp4')
        stripped_mp4 = {
            'id': ed.digest(str(stripped_mp4_p))[:20], 'path': str(stripped_mp4_p), 'root': str(self.root),
            'size': 3, 'mtime_ns': stripped_mp4_p.stat().st_mtime_ns, 'sha256': 'b' * 64,
            'kind': 'video_unverified',
            'video_metadata': {
                'duration': '2.2', 'has_video_stream': True,
                'tags': {'com.apple.quicktime.content.identifier': 'UUID-STRIPPED-6000'},
            },
        }

        # Case 4: Short 3s non-Apple clip (WeChat/DJI/GoPro) -> auto first-class video
        short_p = self.root / 'wechat_short.mp4'
        short_p.write_bytes(b'mp4')
        short_clip = {
            'id': ed.digest(str(short_p))[:20], 'path': str(short_p), 'root': str(self.root),
            'size': 3, 'mtime_ns': short_p.stat().st_mtime_ns, 'sha256': 'c' * 64,
            'kind': 'video_unverified', 'display_time': '2026:10:05 16:10:00',
            'video_metadata': {'duration': '3.1', 'has_video_stream': True, 'tags': {}},
        }

        # Case 5: Broken/unreadable file (no video stream) -> stays quarantined in video_unverified
        broken_p = self.root / 'broken.mp4'
        broken_p.write_bytes(b'bad')
        broken_clip = {
            'id': ed.digest(str(broken_p))[:20], 'path': str(broken_p), 'root': str(self.root),
            'size': 3, 'mtime_ns': broken_p.stat().st_mtime_ns, 'sha256': 'd' * 64,
            'kind': 'video_unverified',
            'video_metadata': {'duration': '0', 'has_video_stream': False, 'tags': {}},
        }

        all_items = [*standalone_items, dup_a, dup_b, dup_mov, stripped_jpg, stripped_mp4, short_clip, broken_clip]
        changed = scan.refresh_unverified_videos(all_items)
        self.assertTrue(changed)

        # All 9 orphan Live-tagged MP4s promoted to first-class video (zero left in video_unverified)
        for s_item in standalone_items:
            self.assertEqual(s_item['kind'], 'video', f"{s_item['path']} should be promoted to video")
            self.assertNotIn('paired_id', s_item)

        # Duplicate-still Live Photo paired with same-stem IMG_5000.JPG
        self.assertEqual(dup_mov['kind'], 'live_attachment')
        self.assertEqual(dup_mov['paired_id'], dup_a['id'])
        self.assertEqual(dup_a['paired_id'], dup_mov['id'])
        self.assertNotIn('paired_id', dup_b)

        # Stripped-MakerNote JPEG paired with same-stem IMG_6000.MP4
        self.assertEqual(stripped_mp4['kind'], 'live_attachment')
        self.assertEqual(stripped_mp4['paired_id'], stripped_jpg['id'])
        self.assertEqual(stripped_jpg['paired_id'], stripped_mp4['id'])

        # Short non-Apple clip promoted to first-class video
        self.assertEqual(short_clip['kind'], 'video')

        # Broken unreadable file remains safely in video_unverified
        self.assertEqual(broken_clip['kind'], 'video_unverified')

        # Verify all 9 standalone clips automatically enter event grouping (按事件) & leave only broken in 其他
        state = {
            'version': 2, 'roots': [str(self.root)], 'status': 'awaiting_visual_review',
            'items': all_items, 'groups': [], 'errors': [], 'analysis_complete': True,
        }
        media, extras = ed.catalog(state)
        self.assertEqual(extras['video_unverified'], [broken_clip['id']])
        for s_item in standalone_items:
            self.assertIn(s_item['id'], media)
        events = ed.default_events(state, media)
        ev_ids = {i for ev in events for sc in ev['scenes'] for i in sc['ids']}
        for s_item in standalone_items:
            self.assertIn(s_item['id'], ev_ids)

        # Real 1.8s synthetic MP4 with ACTUAL container-level com.apple.quicktime.content.identifier tag
        # passes ffprobe (live_id=True) + video_analysis.analyze() + video_review.prepare() cleanly!
        if shutil.which('ffmpeg') and shutil.which('ffprobe'):
            real_mp4 = self.root / 'IMG_9399.MP4'
            write_synthetic_mp4(real_mp4, duration=1.8, live_id='UUID-REAL-CONTAINER-LIVE')
            real_id = ed.digest(str(real_mp4))[:20]
            real_meta = scan.video_metadata(real_mp4)
            self.assertEqual(
                real_meta.get('tags', {}).get('com.apple.quicktime.content.identifier'),
                'UUID-REAL-CONTAINER-LIVE',
            )
            real_item = {
                'id': real_id, 'path': str(real_mp4), 'root': str(self.root),
                'size': real_mp4.stat().st_size, 'mtime_ns': real_mp4.stat().st_mtime_ns,
                'sha256': scan.fingerprint(real_mp4), 'kind': 'video_unverified',
                'display_time': '2026:10:05 15:11:00', 'recorded_at': '2026-10-05 15:11:00',
                'video_metadata': real_meta,
            }
            scan.identify_videos([real_item])
            self.assertEqual(real_item['kind'], 'video')
            journal.save(self.runtime / self.mods['platform_io'].STATE_FILENAME, {
                'version': 2, 'roots': [str(self.root)], 'status': 'awaiting_visual_review',
                'items': [real_item], 'groups': [], 'errors': [], 'analysis_complete': True,
            })
            import video_analysis
            import video_review
            self.assertTrue(video_analysis.probe(real_mp4)['live_id'])
            view = video_review.prepare()
            self.assertEqual(view['status'], 'review')
            self.assertEqual(len(view['items']), 1)
            self.assertFalse(view['items'][0].get('preview_unavailable'))
            self.assertIsNone(view['items'][0].get('error'))
            self.assertGreaterEqual(len(view['items'][0]['analysis']['frames']), 1)

    def test_apple_live_photo_contract_hardening_edited_pairs_stream_tags_pass3_and_library(self):
        from unittest import mock

        scan = self.mods['scan']
        ed = self.mods['event_desk']
        hl = self.mods['highlights']
        journal = self.mods['journal']

        # 1. Stream-level QuickTime metadata fallback in video_metadata()
        fake_ffprobe_out = json.dumps({
            'format': {'duration': '2.4', 'tags': {}},
            'streams': [
                {'codec_type': 'video', 'codec_tag_string': 'avc1', 'disposition': {'attached_pic': 0},
                 'tags': {'com.apple.quicktime.content.identifier': 'UUID-STREAM-TAG'}},
                {'codec_type': 'audio', 'codec_tag_string': 'mp4a', 'disposition': {'attached_pic': 0}, 'tags': {}},
            ],
        })
        with mock.patch.object(scan, 'run_media_process') as m_run:
            m_run.return_value = mock.Mock(stdout=fake_ffprobe_out)
            meta = scan.video_metadata(self.root / 'remuxed.mp4')
        self.assertEqual(meta['tags']['com.apple.quicktime.content.identifier'], 'UUID-STREAM-TAG')
        self.assertTrue(meta['has_video_stream'])
        self.assertTrue(meta['has_audio_stream'])

        # 2. Edited iPhone Live Photo pair sharing ONE ContentIdentifier UUID + .AAE sidecar
        orig_jpg = self._make_photo('IMG_1234.JPG', captured='2026:10:05 12:00:00', selection=True)
        orig_jpg['asset_id'] = 'UUID-EDITED-SHARED'
        orig_jpg['live_cover_version'] = 1
        orig_jpg['live_cover_source'] = 'photo'
        edit_jpg = self._make_photo('IMG_E1234.JPG', captured='2026:10:05 12:00:00', selection=True)
        edit_jpg['asset_id'] = 'UUID-EDITED-SHARED'

        def mk_vid(name, duration, tags, has_audio=True):
            vp = self.root / name
            vp.write_bytes(b'vid-' + name.encode())
            return {
                'id': ed.digest(str(vp))[:20], 'path': str(vp), 'root': str(self.root),
                'size': vp.stat().st_size, 'mtime_ns': vp.stat().st_mtime_ns,
                'sha256': scan.fingerprint(vp), 'kind': 'video_unverified',
                'video_metadata': {
                    'duration': str(duration), 'has_video_stream': True,
                    'has_audio_stream': has_audio, 'has_timed_metadata': True, 'tags': tags,
                },
            }

        orig_mov = mk_vid('IMG_1234.MOV', 2.4, {'com.apple.quicktime.content.identifier': 'UUID-EDITED-SHARED'})
        edit_mov = mk_vid('IMG_E1234.MOV', 2.4, {'com.apple.quicktime.content.identifier': 'UUID-EDITED-SHARED'})
        aae_p = self.root / 'IMG_1234.AAE'
        aae_p.write_text('<?xml version="1.0"?><plist/>', encoding='utf-8')
        orig_aae = {
            'id': ed.digest(str(aae_p))[:20], 'path': str(aae_p), 'root': str(self.root),
            'size': aae_p.stat().st_size, 'mtime_ns': aae_p.stat().st_mtime_ns,
            'sha256': scan.fingerprint(aae_p), 'kind': 'sidecar',
            'reason': 'iOS 照片编辑附属文件（.AAE）',
        }

        # 3. Conflicting non-empty UUIDs MUST NEVER pair even with same stem & short duration
        conflict_jpg = self._make_photo('IMG_7777.JPG', captured='2026:10:05 13:00:00', selection=True)
        conflict_jpg['asset_id'] = 'UUID-ALPHA'
        conflict_mov = mk_vid('IMG_7777.MOV', 2.0, {'com.apple.quicktime.content.identifier': 'UUID-BETA'})

        # 4. Pass 3: Double-stripped JPG + MP4 (Google Photos / WeChat) positive & negative cases
        p3_ok_jpg = self._make_photo('IMG_8000.JPG', captured='2026:10:05 14:20:00', selection=True)
        p3_ok_mp4 = mk_vid('IMG_8000.MP4', 2.1, {'com.apple.quicktime.creationdate': '2026-10-05T14:20:01+08:00'})

        p3_far_jpg = self._make_photo('IMG_8001.JPG', captured='2026:10:05 14:20:00', selection=True)
        p3_far_mp4 = mk_vid('IMG_8001.MP4', 2.1, {'com.apple.quicktime.creationdate': '2026-10-05T14:25:00+08:00'})

        p3_mtime_jpg = self._make_photo('IMG_8002.JPG', captured='', selection=True)
        p3_mtime_jpg['time_source'] = '文件修改时间（备用，可能不是拍摄时间）'
        p3_mtime_mp4 = mk_vid('IMG_8002.MP4', 2.1, {})

        p3_long_jpg = self._make_photo('IMG_8003.JPG', captured='2026:10:05 14:20:00', selection=True)
        p3_long_mp4 = mk_vid('IMG_8003.MP4', 6.0, {'com.apple.quicktime.creationdate': '2026-10-05T14:20:00+08:00'})

        items = [
            orig_jpg, orig_mov, orig_aae, edit_jpg, edit_mov,
            conflict_jpg, conflict_mov,
            p3_ok_jpg, p3_ok_mp4,
            p3_far_jpg, p3_far_mp4,
            p3_mtime_jpg, p3_mtime_mp4,
            p3_long_jpg, p3_long_mp4,
        ]
        scan.identify_videos(items)

        # Edited shared-UUID pairs both match their exact (parent, stem) partner!
        self.assertEqual(orig_mov['kind'], 'live_attachment')
        self.assertEqual(orig_mov['paired_id'], orig_jpg['id'])
        self.assertEqual(orig_jpg['paired_id'], orig_mov['id'])
        self.assertEqual(edit_mov['kind'], 'live_attachment')
        self.assertEqual(edit_mov['paired_id'], edit_jpg['id'])
        self.assertEqual(edit_jpg['paired_id'], edit_mov['id'])

        # .AAE sidecar bound invisibly to IMG_1234.JPG
        self.assertEqual(orig_aae['sidecar_for'], orig_jpg['id'])
        self.assertEqual(orig_jpg['sidecar_ids'], [orig_aae['id']])

        # Conflicting UUIDs stayed unpaired (conflict_mov promoted to standalone video)
        self.assertEqual(conflict_mov['kind'], 'video')
        self.assertNotIn('paired_id', conflict_jpg)

        # Pass 3 positive paired; all 3 negative cases stayed unpaired standalone videos
        self.assertEqual(p3_ok_mp4['kind'], 'live_attachment')
        self.assertEqual(p3_ok_mp4['paired_id'], p3_ok_jpg['id'])
        self.assertEqual(p3_ok_jpg['paired_id'], p3_ok_mp4['id'])
        self.assertEqual(p3_far_mp4['kind'], 'video')
        self.assertNotIn('paired_id', p3_far_jpg)
        self.assertEqual(p3_mtime_mp4['kind'], 'video')
        self.assertNotIn('paired_id', p3_mtime_jpg)
        self.assertEqual(p3_long_mp4['kind'], 'video')
        self.assertNotIn('paired_id', p3_long_jpg)

        # Verify .AAE never leaks into catalog/extras AND Curated Library reflects Live metadata + cover version
        state = {
            'version': 2, 'roots': [str(self.root)], 'status': 'awaiting_visual_review',
            'items': items, 'groups': [], 'errors': [], 'analysis_complete': True,
        }
        media, extras = ed.catalog(state)
        self.assertNotIn(orig_aae['id'], media)
        for bucket in extras.values():
            self.assertNotIn(orig_aae['id'], bucket)

        journal.save(self.runtime / self.mods['platform_io'].STATE_FILENAME, state)
        lib = hl.index(by_event=True)
        tiles_by_id = {t['id']: t for e in lib['events'] for t in e['tiles']}
        self.assertTrue(tiles_by_id[orig_jpg['id']].get('live'))
        self.assertIn('?cover=1', tiles_by_id[orig_jpg['id']]['thumb'])
        self.assertTrue(tiles_by_id[p3_ok_jpg['id']].get('live'))
        self.assertFalse(tiles_by_id[conflict_jpg['id']].get('live', False))

    def test_curation_submit_stdin_and_claim_2turn_contract(self):
        import io
        from unittest import mock

        journal = self.mods['journal']
        import curation_batch
        import curation_control

        p1 = self._make_photo('stdin_01.jpg', captured='2026:10:05 09:20:00', selection=True)
        p1['recommendation'] = None
        state = {
            'version': 2, 'roots': [str(self.root)], 'status': 'awaiting_visual_review',
            'items': [p1], 'groups': [], 'candidate_groups': [],
            'errors': [], 'analysis_complete': False,
        }
        journal.save(self.runtime / self.mods['platform_io'].STATE_FILENAME, state)
        grid_dir = self.runtime / 'grids'
        grid_dir.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(self.root / 'stdin_01.jpg', grid_dir / 'grid-01.jpg')
        (grid_dir / 'index.json').write_text(
            json.dumps([{'number': 1, 'id': p1['id'], 'path': p1['path']}]),
            encoding='utf-8',
        )

        # 1. curation_control.claim() advertises 2-turn stdin submit_command (- --begin-next)
        run_state = {
            'run': 'runstdin01', 'desk': 'unified', 'scope': 'photos', 'status': 'review',
            'remaining': {'photos': 1},
            'rows': {'photos': {'status': 'running', 'done': 0, 'total': 1}},
        }
        claimed = curation_control.claim(self.runtime, run_state, {'photos': [p1['id']]})
        self.assertIn(' - --begin-next', claimed['task']['submit_command'])
        self.assertTrue(claimed['task']['accepts_stdin'])

        finish_state = {
            'run': 'runstdin01', 'desk': 'unified', 'scope': 'photos', 'status': 'review',
            'remaining': {'finish': 1},
        }
        claimed_finish = curation_control.claim(self.runtime, finish_state, {'finish': True})
        self.assertFalse(claimed_finish['task']['accepts_stdin'])
        self.assertNotIn(' - ', claimed_finish['task']['submit_command'])

        # 2. curation_batch.submit() accepts '-' reading JSON directly from stdin
        run_state['begun'] = 'stamp_stdin_test_0001'
        fake_task = {
            'requirement': 'photos', 'batch': 1, 'total_batches': 1,
            'ids': [p1['id']], 'numbers': [1], 'artifact': str(grid_dir / 'grid-01.jpg'),
        }
        submitted = {}
        payload_text = json.dumps({
            'decisions': [{'numbers': [1], 'keep': True, 'reason': '主体清晰自然'}],
        }, ensure_ascii=False)
        with mock.patch.object(curation_batch, 'resolve',
                               return_value=(dict(fake_task), {1: p1['id']}, {}, 'stamp_stdin_test_0001')), \
             mock.patch.object(curation_batch.merge_review, 'merge',
                               side_effect=lambda payload, guard=None: (guard(), submitted.update(payload))), \
             mock.patch.object(sys, 'stdin', io.StringIO(payload_text)):
            curation_batch.submit(run_state, 1, '-', lambda *a, **k: {})
        self.assertEqual(submitted['decisions'][0]['numbers'], [1])
        self.assertTrue(submitted['decisions'][0]['keep'])

        # 3. workspace.py CLI rejects mutually conflicting file path + --stdin
        res = subprocess.run(
            [sys.executable, '-B', str(SCRIPTS_DIR / 'workspace.py'), '--root', str(self.root),
             'curation-submit', '--run', 'runstdin01', '--batch', '1', '--stdin', 'extra.json'],
            capture_output=True, text=True, timeout=15,
        )
        self.assertNotEqual(res.returncode, 0)
        self.assertIn('--stdin', res.stderr)


if __name__ == '__main__':
    unittest.main()
