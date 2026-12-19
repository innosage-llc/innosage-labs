"""Local synthetic short recordings. No camera files or model service needed."""
from copy import deepcopy
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import test_feedback
import event_desk as events
import scan


class ShortClipTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        for name in ('PLAN', 'PROGRESS'):
            temp = patch.object(events, name, self.folder / name)
            temp.start()
            self.addCleanup(temp.stop)
        self.photo = dict(kind='photo', id='p', path='20261005_103000.jpg', sha256='photo')
        self.clips = [dict(kind='video_unverified', id=f'{n:020x}', sha256=f'{n:064x}',
                           path=f'20261005_1031{n:02d}.' + ('MOV' if n < 11 else 'mp4'),
                           video_metadata=dict(has_video_stream=True, duration='4.5'))
                      for n in range(14)]
        self.data = dict(items=[self.photo, *self.clips], status='awaiting_visual_review')
        self.media = events.catalog(self.data)[0]
        self.event = dict(title='Walk', summary='Waterfront', idea='Lake', scenes=[dict(ids=['p'], advice='View')])
        self.plan = dict(inventory=events.digest(self.media), events=[self.event])

    def test_fourteen_omissions_cannot_pass(self):
        self.assertEqual(len(events.candidates(self.data)), 14)
        with self.assertRaises(ValueError):
            events.save_plan(self.data, self.media, self.plan)
        self.assertFalse(events.PLAN.exists())

    def decision(self, n):
        item = self.clips[n]
        return dict(id=item['id'], sha=item['sha256'], title='Boat', advice='A boat passes the pier')

    def test_full_coverage_keeps_originals_out_of_filing(self):
        self.event['related'] = [self.decision(i) for i in range(13)]
        hold = dict(id=self.clips[-1]['id'], sha=self.clips[-1]['sha256'], reason='No shared scene')
        self.plan['unmatched'] = [hold]
        events.save_plan(self.data, self.media, self.plan)
        result = events.build(self.data, {})
        group, = result['events']
        self.assertEqual(group['related_count'], 13)
        self.assertEqual(result['clip_holds'], {hold['id']: hold['reason']})
        self.assertEqual(set(result['media']), {'p'})
        self.assertEqual(len(result['extras']['video_unverified']), 14)
        test_feedback.journal.save(events.PROGRESS, {group['key']:dict(status='done', revision=group['revision'])})
        token = events.build(self.data, events.vr.mixed_view(self.data))['token']
        before = deepcopy(self.clips)
        events.confirm(self.data, dict(event_token=token))
        self.assertEqual(before, self.clips)
        self.clips[-1]['sha256'] = 'replaced'
        self.assertIsNone(events.verified_holds(self.plan, events.candidates(self.data), self.media))

    def test_duplicate_cross_day_and_stale_judgments_are_rejected(self):
        self.event['related'] = [self.decision(i) for i in range(14)]
        for bad in (dict(sha='stale'), dict(advice='  '), dict(pick=dict(at=0, end=5)),
                    dict(id=self.clips[1]['id'],sha=self.clips[1]['sha256'])):
            plan = deepcopy(self.plan)
            plan['events'][0]['related'][0].update(bad)
            with self.assertRaises(ValueError):
                events.save_plan(self.data, self.media, plan)
        self.clips[0]['path'] = '20261006_103100.mov'
        self.assertIsNone(events.verified_holds(self.plan, events.candidates(self.data), self.media))
        self.clips[0]['path'] = 'unknown.mov'
        self.assertIsNone(events.verified_holds(self.plan, events.candidates(self.data), self.media))
        self.assertFalse(events.PLAN.exists())

    def test_camera_evidence_and_live_exclusions(self):
        apple = {'com.apple.quicktime.make':'Apple','com.apple.quicktime.model':'iPhone 16',
                 'com.apple.quicktime.creationdate':'2026-10-05T10:20:00+0800',
                 'com.apple.quicktime.full-frame-rate-playback-intent':'1'}
        android = {'com.android.version':'15','com.android.capture.fps':'30',
                   'creation_time':'2026-10-05T10:20:00Z'}
        for i,clip in enumerate(self.clips[:7]):
            clip['video_metadata'].update(has_timed_metadata=False,has_audio_stream=True,
                                          tags=dict(android if i==1 else apple))
        self.clips[2]['video_metadata']['tags']['com.apple.quicktime.content.identifier']='live'
        self.clips[3]['video_metadata']['has_timed_metadata']=True
        self.clips[4]['video_metadata']['has_audio_stream']=False
        self.clips[5]['paired_id']='paired'
        self.photo['path']=self.clips[6]['path'].replace('.MOV','.HEIC')
        self.clips[7]['path']='Screen Recording 2026-10-05.mov'
        scan.classify_unverified_videos(self.data['items'])
        self.assertEqual([i['kind'] for i in self.clips[:7]], ['video']*2 + ['video_unverified']*5)
        for i in (0,1,2,5,7):
            self.assertNotIn(self.clips[i]['id'],events.candidates(self.data))
