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

    def test_dual_camera_audio_requires_camera_and_motion_guards(self):
        import json
        from types import SimpleNamespace
        tags = {'com.apple.quicktime.make':'Apple', 'com.apple.quicktime.model':'iPhone 16',
                'com.apple.quicktime.creationdate':'2026-10-05T10:20:00+0800',
                'com.apple.quicktime.full-frame-rate-playback-intent':'0'}
        streams = [dict(codec_type=k, codec_tag_string=v) for k,v in
                   [('audio','mp4a'),('audio','apac'),('video','hvc1'),('data','mebx')]]
        path = self.folder/'camera.mov'
        def probe(key):
            path.write_bytes((8+len(key)).to_bytes(4,'big') + b'moov' + key)
            result = dict(format=dict(duration='8.6', tags=tags), streams=streams)
            with patch.object(scan,'run_media_process', return_value=SimpleNamespace(stdout=json.dumps(result))):
                return scan.video_metadata(path)
        for c in self.clips:
            c['video_metadata'] = probe(b'camera')
        self.clips[1]['video_metadata'] = probe(b'com.apple.quicktime.still-image-time')
        self.clips[2]['video_metadata'] = probe(b'com.apple.quicktime.content.identifier')
        self.clips[3]['video_metadata']['duration'] = '3.0'
        self.clips[4]['video_metadata']['tags']['com.apple.quicktime.content.identifier']='pair'
        self.photo['asset_id']='pair'
        self.clips[5]['video_metadata']['tags']['com.apple.quicktime.make']='Unknown'
        self.clips[6]['video_metadata']['tags'].pop('com.apple.quicktime.creationdate')
        self.clips[7]['video_metadata']['dual_camera_audio']=False
        self.clips[8]['paired_id']='old'
        self.photo['path']=self.clips[9]['path'].replace('.MOV','.HEIC')
        scan.identify_videos(self.data['items'])
        self.assertEqual(self.clips[0]['kind'], 'video')
        self.assertEqual(self.clips[4]['kind'], 'live_attachment')
        self.assertEqual(self.photo['paired_id'], self.clips[4]['id'])
        for n in [1,2,3,5,6,7,8,9]:
            self.assertEqual(self.clips[n]['kind'], 'video_unverified')

    def test_clip_only_events_need_no_regular_media_and_cannot_cross_days(self):
        self.data['items'] = self.clips[:2]
        plan = dict(inventory=events.digest({}), events=[], clip_events=[
            dict(title='Pier', related=[self.decision(1),self.decision(0)])])
        events.save_plan(self.data, {}, plan)
        result = events.build(self.data, {})
        group, = result['events']
        self.assertTrue(group['clips_only'])
        self.assertEqual(group['cover'], self.clips[0]['id'])
        self.assertEqual(group['videos'],0)
        self.assertEqual(result['coverage'],dict(grouped=2,total=2,pending=0))
        self.assertFalse(result['media'])
        self.clips[1]['path']='20261006_103100.MOV'
        with self.assertRaises(ValueError):
            events.save_plan(self.data, {}, plan)

    def test_owner_assignment_preserves_progress_and_checks_token_source_and_lock(self):
        self.data['items']=self.data['items'][:4]
        self.plan['unmatched']=[dict(id=c['id'],sha=c['sha256'],reason='No matching view')
                                for c in self.clips[:3]]
        events.save_plan(self.data,self.media,self.plan)
        def view():
            return events.build(self.data,events.vr.mixed_view(self.data))
        before=view()
        group,=before['events']
        test_feedback.journal.save(events.PROGRESS, {group['key']:dict(status='done',revision=group['revision'])})
        body=dict(action='link',id=self.clips[0]['id'],event=group['key'],token=view()['token'])
        with patch.object(events.vr,'source_current',return_value=False), self.assertRaises(ValueError):
            events.assign_clip(self.data,body)
        with patch.object(events.vr,'source_current',return_value=True), \
                patch.object(events.journal,'digest',side_effect=lambda path: next(
                    c['sha256'] for c in self.clips if c['path']==str(path))):
            events.assign_clip(self.data,body)
            self.assertEqual(view()['events'][0]['status'],'done')
            with self.assertRaises(ValueError):
                events.assign_clip(self.data,dict(body,id=self.clips[1]['id']))
            events.assign_clip(self.data,dict(body,id=self.clips[1]['id'],token=view()['token'],action='keep'))
            self.assertEqual(view()['clip_holds'][self.clips[1]['id']],'已选择保持独立')
            self.data['status']='organized'
            with self.assertRaises(ValueError):
                events.assign_clip(self.data,dict(body,id=self.clips[2]['id'],token=view()['token']))
        self.assertEqual(before['coverage'],dict(grouped=0,total=3,pending=3))
        self.assertTrue(all(c['kind']=='video_unverified' for c in self.clips))

    def test_second_pass_preserves_links_and_requires_current_token(self):
        import curation_batch
        self.event['related']=[self.decision(0)]
        fields=dict(existing=[self.event], prior_groups=[], recheck='current',
                    candidates=[dict(id=c['id'],sha=c['sha256']) for c in self.clips[1:3]])
        body=dict(reuse_events=True,links=[dict(event=1,candidate=1,title='Boat',advice='Shared dock')],
                  clip_events=[dict(title='Park',related=[dict(candidate=2,title='Pond',advice='Trees')])])
        with self.assertRaises(ValueError):
            curation_batch.bind_clips(deepcopy(body),fields,[])
        body['recheck_token']='current'
        curation_batch.bind_clips(body,fields,[])
        self.assertEqual(len(body['events'][0]['related']),2)
        self.assertEqual(events.review_clips(body,events.candidates(dict(items=self.clips[:3])),self.media),{})

    def test_protected_files_have_reasons_and_cannot_be_assigned(self):
        clip=self.clips[0]
        clip['video_metadata']['tags']={'com.apple.quicktime.content.identifier':'unresolved'}
        clip['reason']='Missing still'
        self.data['items']=[self.photo,clip,dict(id='paired',kind='live_attachment')]
        events.save_plan(self.data,self.media,self.plan)
        result=events.build(self.data,{})
        self.assertEqual(result['coverage'],dict(grouped=0,total=1,pending=1))
        self.assertEqual(result['clip_reasons'],{clip['id']:'Missing still'})
        self.assertFalse(result['assignable'])
