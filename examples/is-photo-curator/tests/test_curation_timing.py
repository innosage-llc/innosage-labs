"""Elapsed intervals are local to one run and include reporting latency."""
from pathlib import Path
from contextlib import ExitStack, redirect_stdout
import io
import json
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'skill' / 'is-photo-curator' / 'scripts'))
import curation


class TimingTest(unittest.TestCase):
    def test_revisits_pause_and_final_snapshot(self):
        s = dict(scope='all', started=100, status='review', rows={})
        def action(task, now):
            s['clip'] = dict(stage='review', task=task, id='private')
            curation.record_timing(s, now)
        action('frames', 100)
        action('frames', 105)
        action('moments', 110)
        s['status'] = 'paused'
        curation.record_timing(s, 115)
        s['status'] = 'review'
        action('frames', 135)
        s['status'] = 'checking'
        curation.record_timing(s, 137)
        s['status'] = 'ready'
        curation.record_timing(s, 140)
        curation.record_timing(s, 900)
        self.assertEqual(s['timing'], dict(active='ready', since=140,
            recent=['checking','videos/frames','paused','videos/moments'], totals={
            'videos/frames':12, 'videos/moments':5, 'paused':20, 'checking':3}))

    def test_completed_legacy_run_has_no_invented_report(self):
        s = dict(scope='all', started=100, status='ready', rows={})
        curation.record_timing(s, 100000)
        self.assertNotIn('timing', s)

    def test_summary_uses_frozen_report_after_reopening(self):
        s = dict(scope='all', started=100, status='checking', rows={}, counts={})
        curation.record_timing(s, 100)
        s['status'] = 'ready'
        curation.record_timing(s, 109)
        curation.record_timing(s, 100000)
        with redirect_stdout(io.StringIO()) as out:
            curation.summary(s)
        self.assertEqual(json.loads(out.getvalue())['elapsed_seconds'], 9)

    def test_legacy_and_other_desks(self):
        s = dict(scope='all', desk='split', started=100, status='preparing',
                 rows={'preview':dict(status='running')}, clip=dict(stage='play'))
        curation.record_timing(s, 105)
        self.assertNotIn('timing', s)
        s['desk'] = 'events'
        curation.record_timing(s, 130)
        s['clip']['stage'] = 'verify'
        curation.record_timing(s, 140)
        self.assertEqual(s['timing']['totals'], {'unknown':30, 'preview/play':10})

    def test_three_videos_same_action_revisit_pause_and_resume(self):
        s = dict(scope='all', started=100, status='preparing', rows={'preview':dict(status='running')})
        def report(n, stage, now):
            s['clip'] = dict(number=n, stage=stage, id='private')
            curation.record_timing(s, now)
        report(1,'play',100)
        report(1,'play',101)
        report(2,'play',103)
        report(2,'verify',108)
        report(3,'play',108.5)
        t = s['timing']
        self.assertEqual((t['item'], t['since']), ('video:3',108.5))
        self.assertEqual(t['intervals'], [
            ['video:1','preview/play',3], ['video:2','preview/play',5],
            ['video:2','preview/verify',.5]])
        self.assertEqual(t['totals']['preview/play'],8)
        s['status']='paused'
        curation.record_timing(s,110)
        s=json.loads(json.dumps(s))
        s.update(status='preparing', rows={'sound':dict(status='running')})
        report(2,'context',130)
        s['status']='review'
        s['clip']=dict(stage='review', number=2, task='frames')
        curation.record_timing(s,133)
        s['clip']['example']=True
        curation.record_timing(s,135)
        s['status']='ready'
        curation.record_timing(s,137)
        curation.record_timing(s,900)
        t=s['timing']
        self.assertNotIn('private',json.dumps(t))
        self.assertNotIn('item',t)
        self.assertEqual(t['intervals'][-3:], [
            ['video:3','preview/play',1.5],['video:2','sound/context',3],
            ['video:2','videos/frames',2]])
        self.assertEqual(sum(t['totals'].values()),37)
        self.assertEqual(t['totals']['paused'],20)
        self.assertEqual(sum(row[2] for row in t['intervals']),15)

    def test_photos_use_sheet_not_task_counter_or_waiting_time(self):
        s = dict(scope='all', started=0, status='review', rows={'photos':dict(status='running')},
                 claim=dict(requirement='photos'),sheet=dict(page=1),claimed=9)
        curation.record_timing(s,0)
        s['photo']=dict(step='compare',focus=['private'])
        curation.record_timing(s,10)
        s.update(sheet=dict(page=2),claimed=10)
        curation.record_timing(s,13)
        s['photo']['step']='inspect'
        curation.record_timing(s,14)
        s.pop('photo')
        curation.record_timing(s,16)
        self.assertEqual(s['timing']['intervals'], [
            ['photos:1','photos/compare',3],['photos:2','photos/compare',1],
            ['photos:2','photos/inspect',2]])
        self.assertNotIn('item',s['timing'])
        self.assertEqual(s['timing']['totals']['photos/general'],10)

    def test_reprepare_separates_reused_ordinals_only_if_inventory_changes(self):
        s = dict(scope='all', started=0, status='preparing', rows={'preview':dict(status='running')},
                 clip=dict(stage='play', number=1))
        for n, token in enumerate(('private-a','private-a','private-b')):
            curation.timing_inventory(s, [], [dict(id=token)])
            curation.record_timing(s,n)
        self.assertEqual(s['timing']['intervals'],[['video:1','preview/play',2]])
        self.assertEqual(s['timing']['item'],'video:1:2')
        self.assertNotIn('private',json.dumps(s))

    def test_video_timing_key_uses_claim_requirement_when_task_absent(self):
        for req in ('video', 'visual', 'selection', 'overview'):
            s = dict(status='review', rows={}, clip=dict(stage='review'), claim=dict(requirement=req))
            self.assertEqual(curation.timing_key(s), 'videos/' + req)
        explicit = dict(status='review', rows={}, clip=dict(stage='review', task='frames'),
                        claim=dict(requirement='video'))
        self.assertEqual(curation.timing_key(explicit), 'videos/frames')
        fallback = dict(status='review', rows={}, clip=dict(stage='review'))
        self.assertEqual(curation.timing_key(fallback), 'videos/general')

    def test_live_photo_speech_does_not_extend_last_video(self):
        # Run the preparation loop with a cached preview and uncached audio.
        s = dict(scope='all', started=100, status='preparing', rows={}, audio=True, counts={'screen':0})
        clip = dict(id='v1', analysis={'duration':10})
        view = dict(items=[clip], status='review', revision=1)
        now = 100

        def publish(state, force=True):
            if force:
                curation.record_timing(state, now)

        def detail(sample):
            s.update(clip=sample, inspecting=sample['id'])
            publish(s)

        def video(*args, **kwargs):
            nonlocal now
            now += 2

        def live(progress):
            nonlocal now
            now += 3  # Before the first speech callback.
            curation.vp.step('speech', part=1, parts=1)
            now += 5
            progress(1)

        data = dict(status=next(iter(curation.vr.EDITABLE)), items=[])
        with ExitStack() as stack:
            stack.enter_context(patch.multiple(curation, publish=publish, checkpoint=lambda s: None,
                                inspect=lambda s: {}, plan=lambda *args: ([], [clip], {'v1'}, [1], {})))
            stack.enter_context(patch.multiple(curation.vr, guard_parent=lambda path: None,
                                mixed_view=lambda data: view, prepare_display=lambda *args, **kwargs: None))
            stack.enter_context(patch.object(curation.workflow, 'scan_workspace'))
            stack.enter_context(patch.object(curation.journal, 'load', return_value=data))
            stack.enter_context(patch.multiple(curation.context, _current=lambda item: None,
                                              prepare=video, live_audio=live))
            stack.enter_context(curation.vp.observe(detail))
            curation.prepare(s)
        self.assertNotIn('clip', s)
        self.assertNotIn('inspecting', s)
        self.assertEqual(s['rows']['sound']['done'], 2)
        self.assertEqual(s['timing']['intervals'], [['video:1','sound/context',2]])
        self.assertEqual(s['timing']['active'], 'sound/general')
        self.assertEqual(now - s['timing']['since'], 8)
