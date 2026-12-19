"""Synthetic execution, interruption, privacy and export checks."""
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen
import zipfile

import test_feedback
from test_feedback import journal, workspace
import curation_batch
import curation_control as control
import curation_diagnostics as diagnostics


class ControlTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.path = self.root/'curation-progress.json'
        self.s = dict(run='test', desk='events', scope='all', rows={}, status='preparing',
                      started=time.time()-500, updated=time.time()-400, counts={'photos':4})

    def save(self):
        journal.save(self.path,self.s)

    def test_clip_guidance_respects_audio_scope_and_manual_ranges(self):
        item = dict(id='0'*20, path='private-path', analysis=dict(duration=12), discovery=dict(
            key='first', context_key='context', retention=dict(reason='private-note'),
            picks=[dict(id='D1', at=2, end=9, reason='private-note')],
            trims=dict(D1=dict(at=4, end=6))))
        entry = dict(key='context', plan='first', audio=True, cues=['private-transcript'])
        selection = curation_batch.video_task('selection',item,entry,False)
        self.assertNotIn('context',selection['video'])
        self.assertFalse(selection['video']['audio_enabled'])
        self.assertNotIn('private-',str(selection))
        entry['audio'] = False
        self.assertNotIn('context',curation_batch.video_task('selection',item,entry,True)['video'])
        overview = curation_batch.video_task('overview',item,entry,True)
        self.assertNotIn('private-',str(overview))
        self.assertTrue(overview['video']['protected'])
        self.assertTrue(overview['video']['selection_saved'])
        self.assertEqual(overview['video']['picks'],[dict(id='D1',at=4,end=6)])
        entry['key'] = 'new'
        self.assertEqual(curation_batch.selection_status(item,entry),(False,True))

    def test_visual_only_screen_recording_exposes_context_without_audio_leak(self):
        item = dict(id='1'*20, path='private-path', analysis=dict(duration=10))
        entry = dict(
            key='ctx', plan='first', audio=True, mode='screen',
            cues=[
                dict(id='U1', kind='screen', at=1.0, end=3.0, center=2.0, text='export'),
                dict(id='S1', kind='speech', at=2.0, end=4.0, text='private-speech'),
            ],
        )
        visual_only = curation_batch.video_task('video', item, entry, False)
        self.assertEqual(visual_only['video']['context'], ['video-context', 'show', item['id'], '--visual-only'])
        self.assertEqual(visual_only['video']['cue_count'], 1)
        self.assertNotIn('private-', str(visual_only))
        with_audio = curation_batch.video_task('video', item, entry, True)
        self.assertEqual(with_audio['video']['context'], ['video-context', 'show', item['id']])
        self.assertEqual(with_audio['video']['cue_count'], 2)
        speech_only = dict(entry, mode='life', cues=[dict(id='S1', kind='speech', at=2.0, end=4.0, text='private-speech')])
        self.assertNotIn('context', curation_batch.video_task('video', item, speech_only, False)['video'])
        # Verify CLI video-context show --visual-only strips speech/ambient cues and voice_review.
        d = test_feedback.FeedbackTest()
        self.addCleanup(d.doCleanups)
        d.setUp()
        d.video()
        state = journal.load(d.state)
        vid = state['video_review']['items'][0]
        cli = [sys.executable, '-B', workspace.__file__, '--root', str(d.root)]
        subprocess.check_output([*cli, 'video-context', 'analyze', '--item', vid['id'], '--no-audio'],
                                text=True, timeout=60)
        sys.path.insert(0, str(d.runtime))
        import video_context as vc
        try:
            ctx_path = d.runtime / 'video-context' / (vid['id'] + '.json')
            ctx = journal.load(ctx_path)
            ctx.pop('key', None)
            ctx['cues'] = [
                dict(id='S1', at=0.5, end=2.0, kind='speech', text='private-speech', tags=['speech']),
                dict(id='A1', at=2.5, end=4.0, kind='ambient', text='private-ambient', tags=['ambient']),
                dict(id='U1', at=4.5, end=6.5, kind='screen', center=5.5, text='button', tags=['ui']),
            ]
            ctx['key'] = vc._hash(ctx)
            journal.save(ctx_path, ctx)
            journal.save(d.runtime / 'video-context' / (vid['id'] + '.speech.json'),
                         dict(context_key=ctx['key'], moments=[dict(cue='S1', reason='private-voice')]))
            raw = subprocess.check_output([*cli, 'video-context', 'show', vid['id'], '--visual-only'],
                                          text=True, timeout=30)
            shown = json.loads(raw.splitlines()[-1])
        finally:
            if str(d.runtime) in sys.path:
                sys.path.remove(str(d.runtime))
        self.assertFalse(shown['audio'])
        self.assertIsNone(shown['voice_review'])
        self.assertEqual([c['id'] for c in shown['cues']], ['U1'])
        self.assertNotIn('private-', json.dumps(shown))

    def test_every_pending_stage_prevents_completion(self):
        s = self.s
        s['status'] = 'review'
        pending = dict.fromkeys(control.ACTIONS,True)
        for name, action in control.ACTIONS.items():
            control.record_requirements(s,pending,False)
            result = control.instruction(s)
            self.assertFalse(result['may_finish'])
            self.assertEqual(result['next_action']['type'],action)
            pending.pop(name)
        for status in ('paused','blocked','checking','ready'):
            s['status'] = status
            control.record_requirements(s,{},False)
            self.assertFalse(control.instruction(s)['completed'])
        control.record_requirements(s,{},True)
        self.assertTrue(control.verified(s))
        self.assertFalse(control.instruction(s,True)['may_finish'])
        s['run']='other'
        self.assertFalse(control.verified(s))

    def test_worker_timeout_then_interruption(self):
        self.s.update(audio=False, rows={'preview': dict(done=2,total=25,status='running')})
        self.save()
        before = self.path.read_bytes()
        with workspace.file_lock(self.root/'curation.lock'):
            report = control.follow(self.root,.05,'test')
            self.assertTrue(report['timed_out'])
            self.assertEqual(report['progress']['preview'],{'done':2,'total':25})
            self.assertIs(report['audio'], False)
            self.assertFalse(report['may_finish'])
            self.assertEqual(report['next_action']['type'],'wait_for_progress')
        self.assertEqual(control.follow(self.root)['next_action']['type'],'resume_interrupted_preparation')
        self.assertEqual(control.follow(self.root,1,'other')['status'],'changed')
        self.assertEqual(self.path.read_bytes(),before)

    def test_wait_releases_to_agent_work(self):
        started = threading.Event()
        def worker():
            with workspace.file_lock(self.root/'curation.lock'):
                self.save()
                started.set()
                time.sleep(.12)
                self.s.update(status='review',remaining={'photos':4})
                self.save()
        thread = threading.Thread(target=worker)
        thread.start()
        self.assertTrue(started.wait(2))
        report = control.follow(self.root,3)
        thread.join()
        self.assertFalse(report['may_finish'])
        self.assertEqual(report['next_action']['remaining'],4)

    def test_export_revalidates_untrusted_input(self):
        secret = 'PRIVATE_NAME.jpg'
        self.s.update(folder=secret,status='review',rows={'photos':{'note':secret}},
                      remaining={'photos':4,secret:7},timing={'totals':{'preview/play':9,secret:1}},
                      clip={'id':secret,'number':3},working=[secret])
        self.save()
        diagnostics.transition(self.root,self.s,'preview/play',time.time())
        for i in range(3):
            diagnostics.command(self.root,'curation-status',time.monotonic(),0)
        trace = self.root/'curation-trace.jsonl'
        with trace.open('a') as out:
            out.write(json.dumps(dict(run='test',command=secret,error=secret))+'\ninvalid\n')
        with patch.object(diagnostics,'ffmpeg_version',side_effect=AssertionError('browser launched a tool')):
            data=diagnostics.bundle(self.root,dict(browser=secret,events=[
                dict(event='disconnected',age_s=2,note=secret),dict(event=secret,age_s=3)]))
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            self.assertEqual(len(z.namelist()),11)
            for name in z.namelist():
                self.assertNotIn(secret.encode(),z.read(name))
            self.assertEqual(json.loads(z.read('pending-work.json')),{'photos':4})
            self.assertEqual(len(z.read('agent-operations.jsonl').splitlines()),3)
            codes=json.loads(z.read('diagnosis.json'))['codes']
            for code in ('AGENT_ACTIVITY_STALE','REPEATED_NO_PROGRESS','SERVICE_DISCONNECTED'):
                self.assertIn(code,codes)

    def test_real_changes_only_and_recovery_diagnosis(self):
        state = self.s
        state.update(status='review',working=['a','b'],remaining={'photos':2})
        diagnostics.transition(self.root,state,'photos/inspect',100)
        diagnostics.transition(self.root,state,'photos/inspect',200)
        self.assertEqual(state['operation_at'],100)
        state['photo'] = {'focus':['b']}
        diagnostics.transition(self.root,state,'photos/inspect',250)
        self.assertEqual(state['operation_at'],250)
        self.save()
        journal.save(self.root/diagnostics.STATE_FILENAME,dict(current_round=1,status='moving'))
        with zipfile.ZipFile(io.BytesIO(diagnostics.bundle(self.root,mismatch=True))) as archive:
            codes=json.loads(archive.read('diagnosis.json'))['codes']
            self.assertIn('RECOVERY_REQUIRED',codes)
            self.assertIn('VERSION_MISMATCH',codes)

    def test_pair_only_recovered_unambiguous_live_stills(self):
        import scan
        def still(key):
            return dict(id=key, kind='photo', path=key+'.heic', asset_id=key)
        def motion(key):
            return dict(id='v'+key, kind='video_unverified', path=key+'.mov',
                        video_metadata={'tags': {'com.apple.quicktime.content.identifier': key}})
        photos = [still(k) for k in 'abcd']
        photos[1]['paired_id'] = 'existing'
        videos = [motion(k) for k in 'abcd']
        scan.identify_videos(photos + videos + [dict(still('x'), asset_id='c')], {'a','b','c'})
        self.assertEqual(photos[0]['paired_id'], 'va')
        self.assertEqual(videos[0]['paired_id'], 'a')
        self.assertEqual(photos[1]['paired_id'], 'existing')
        self.assertTrue(all(i['kind'] == 'video_unverified' for i in videos[1:]))

    def test_missing_photo_evidence_is_diagnosed_without_paths(self):
        self.s.update(status='review', remaining={'photos':2})
        self.save()
        items = [dict(kind='photo', id=str(n)*20, path='private-photo', error='private-error')
                 for n in range(2)]
        items[0]['preview'] = str(self.root/'previews'/('0'*20+'.jpg'))
        journal.save(self.root/diagnostics.STATE_FILENAME, dict(items=items))
        with zipfile.ZipFile(io.BytesIO(diagnostics.bundle(self.root))) as archive:
            self.assertEqual(json.loads(archive.read('run-summary.json'))['missing_photo_previews'], 2)
            result = json.loads(archive.read('diagnosis.json'))
            self.assertIn('PHOTO_PREVIEW_INCOMPLETE', result['codes'])
            self.assertIn('PHOTO_GRID_INCOMPLETE', result['codes'])
            self.assertIn('curate', result['advice'])
            for name in archive.namelist():
                self.assertNotIn(b'private-', archive.read(name))

    def test_rotation_and_link_guard(self):
        self.save()
        path=self.root/'curation-trace.jsonl'
        path.write_bytes(b'X'*diagnostics.LIMIT)
        diagnostics.command(self.root,'curate',time.monotonic(),1)
        self.assertLess(path.stat().st_size,1024)
        path.unlink()
        try:
            path.symlink_to(self.path)
        except OSError:
            self.skipTest('links unavailable')
        before=self.path.read_bytes()
        diagnostics.command(self.root,'curate',time.monotonic(),1)
        self.assertEqual(self.path.read_bytes(),before)
        self.assertEqual(diagnostics.history(self.root,self.s),[])


class DiagnosticRouteTest(unittest.TestCase):
    def test_local_export_during_review(self):
        d=test_feedback.FeedbackTest()
        self.addCleanup(d.doCleanups)
        d.setUp()
        record=d.runtime/'curation-progress.json'
        journal.save(record,dict(run='test',scope='all',status='review',remaining={'photos':2},
                                 started=time.time(),updated=time.time(),folder=str(d.root)))
        before=[p.read_bytes() for p in (record,d.state)]
        req=Request(d.url+'diagnostics',data=b'{}')
        with self.assertRaises(HTTPError) as denied:
            urlopen(req,timeout=5)
        self.assertEqual(denied.exception.code,403)
        denied.exception.close()
        req.add_header('Origin',d.url.rstrip('/').rsplit('/',1)[0])
        with urlopen(req,timeout=10) as res:
            self.assertEqual(res.headers.get_content_type(),'application/zip')
            with zipfile.ZipFile(io.BytesIO(res.read())) as z:
                self.assertIn(b'AGENT_REVIEW_PENDING',z.read('diagnosis.json'))
                for name in z.namelist():
                    self.assertNotIn(str(d.root).encode(),z.read(name))
        cli=[sys.executable,'-B',workspace.__file__,'--root',str(d.root)]
        info=json.loads(subprocess.check_output(cli+['curation-next','--run','test']))
        self.assertFalse(info['may_finish'])
        file=Path(subprocess.check_output(cli+['diagnostics'],text=True).strip())
        self.addCleanup(file.unlink)
        with zipfile.ZipFile(file) as z:
            self.assertIn(b'curation-next',z.read('agent-operations.jsonl'))
        self.assertEqual(before,[p.read_bytes() for p in (record,d.state)])


class GuidedReviewTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.grids = self.root/'grids'
        self.grids.mkdir()
        self.state = dict(run='test',status='review',desk='events',rows={},started=time.time())
        self.ids = [f'{n:020x}' for n in range(223)]
        self.pending = dict(photos=self.ids, finish=True, visual=['v1','v2','v3','v4'], events=True)
        journal.save(self.grids/'index.json',[dict(number=i,id=uid,path='private') for i,uid in enumerate(self.ids,1)])
        for n in range(1,15):
            (self.grids/f'grid-{n:02d}.jpg').touch()
        self.record()

    def record(self):
        control.record_requirements(self.state,self.pending,False)
        diagnostics.transition(self.root,self.state,'photos/general',time.time())
        journal.save(self.root/'curation-progress.json',self.state)

    def report(self):
        with zipfile.ZipFile(io.BytesIO(diagnostics.bundle(self.root))) as z:
            for name in z.namelist():
                self.assertNotIn(self.ids[0].encode(),z.read(name))
                self.assertNotIn(b'grid-01',z.read(name))
            return json.loads(z.read('diagnosis.json')),json.loads(z.read('run-summary.json'))

    def test_handoff_then_14_actual_sheets(self):
        result,summary=self.report()
        self.assertIn('REVIEW_NOT_CLAIMED',result['codes'])
        self.assertFalse(summary['first_batch_claimed'])
        for n in range(1,15):
            task=control.claim(self.root,self.state,self.pending)['task']
            self.assertEqual(task['batch'],n)
            self.assertEqual(task['total_batches'],14)
            self.assertEqual(task['ids'],self.ids[16*(n-1):16*n])
            self.assertNotIn('private',json.dumps(task))
            self.record()
            at=self.state['operation_at']
            self.assertTrue(control.claim(self.root,self.state,self.pending)['task']['repeated'])
            self.record()
            self.assertEqual(at,self.state['operation_at'])
            if n==1:
                with workspace.file_lock(self.root/'curation.lock'):
                    result,summary=self.report()
                self.assertEqual(summary['worker_lock'],'held')
                self.assertEqual(summary['active_requirement'],'photos')
                self.assertIn('REVIEW_SUBMISSION_PENDING',result['codes'])
                self.assertEqual(summary['submitted'],0)
            left=self.pending.pop('photos')[16:]
            if left:
                self.pending['photos']=left
            self.record()
        _,summary=self.report()
        self.assertEqual(summary['submitted'],14)
        self.assertEqual(summary['claimed'],14)
        self.assertEqual(summary['last_claimed_requirement'],'photos')
        self.assertEqual(control.claim(self.root,self.state,self.pending)['task']['requirement'],'finish')
        del self.pending['finish']
        self.record()
        self.assertEqual(control.claim(self.root,self.state,self.pending)['task']['ids'],['v1'])

    def test_grid_integrity_and_partial_batch(self):
        self.pending['photos']=self.ids[14:20]
        self.record()
        task=control.claim(self.root,self.state,self.pending)['task']
        self.assertEqual([v['number'] for v in task['cells']],[15,16])
        self.pending['photos']=self.ids[15:20]
        self.record()
        self.assertEqual(self.state.get('submitted',0),0)
        residual=control.claim(self.root,self.state,self.pending)['task']
        self.assertEqual(residual['ids'],[self.ids[15]])
        self.assertEqual(residual['number'],task['number'])
        self.assertTrue(residual['repeated'])
        (self.grids/'grid-01.jpg').unlink()
        with self.assertRaises(ValueError):
            control.claim(self.root,self.state,self.pending)
        self.assertFalse(control.verified(self.state))
