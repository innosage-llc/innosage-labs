"""Exercise numbered curation through the installed launcher's CLI on synthetic media."""
import json
from pathlib import Path
import shutil
import subprocess
import sys
import unittest

import test_feedback
from test_feedback import journal, workspace


class MenuTest(unittest.TestCase):
    def setUp(self):
        self.desk = d = test_feedback.FeedbackTest()
        self.addCleanup(d.doCleanups)
        d.setUp()
        self.progress = d.runtime / 'curation-progress.json'
        self.cli = [sys.executable, '-B', workspace.__file__, '--root', str(d.root)]

    def menu(self, number, error=None):
        result = subprocess.run([*self.cli, 'curate', '--menu', str(number), '--no-open'],
                                capture_output=True, text=True, timeout=90)
        if error:
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(error, result.stderr)
            return
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout.strip().splitlines()[-1])

    def test_legacy_events_require_short_clip_decisions_before_verified_resume(self):
        self.check_legacy_clips(complete=True)

    def test_incomplete_manual_event_requires_full_submission(self):
        self.check_legacy_clips(complete=False)

    def check_legacy_clips(self, complete):
        import event_desk as events
        import scan
        d = self.desk
        data = journal.load(d.state)
        for i in data['items']:
            i['captured'] = '2026:10:05 10:00:00'
        path = d.root / '20261005_100005.MOV'
        subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=15',
                        '-t','2','-c:v','libx264',str(path)],check=True)
        sha = journal.digest(path)
        data['items'].append(dict(id='a'*20, path=str(path), kind='video_unverified', sha256=sha,
                                  size=path.stat().st_size, video_metadata=scan.video_metadata(path)))
        journal.save(d.state, data)
        media = events.catalog(data)[0]
        plan = dict(inventory=events.digest(media), events=[dict(title='Morning',summary='Swatches',
                    daily=True,scenes=[dict(ids=list(media),advice='Two colours')])])
        dest = d.runtime / 'event-map.json'
        if not complete:
            del plan['events'][0]['scenes'][0]['advice']
        journal.save(dest, plan)
        first = self.menu(2)
        self.assertTrue(first['pending']['events'])
        def command(name, *args, error=False):
            result = subprocess.run([*self.cli, 'curation-'+name, '--run', first['run'], '--no-open', *args],
                                    text=True,capture_output=True,timeout=40)
            self.assertEqual(bool(result.returncode), error, result.stderr)
            if not error:
                return json.loads(result.stdout.splitlines()[-1])
        task = command('step')['task']
        self.assertEqual(task['requirement'], 'events')
        args = ('--batch',str(task['number']))
        evidence = command('begin',*args)
        clip, = evidence['candidates']
        self.assertEqual(len(clip['times']), 5)
        self.assertEqual(clip['nearby'][0]['offset_seconds'], -5)
        self.assertTrue(Path(clip['artifact']).is_file())
        batch = d.runtime/'clips.json'
        link = dict(candidate=1,title='Pattern',advice='Moving test pattern next to swatches')
        reuse = dict(reuse_events=True,links=[dict(link,event=1)])
        if complete:
            self.assertEqual(evidence['existing_events'][0]['title'], 'Morning')
            invalid, valid = dict(reuse_events=True), reuse
        else:
            self.assertNotIn('existing_events',evidence)
            invalid = reuse
            valid = dict(events=[dict(title='Morning',summary='Swatches',daily=True,related=[link],
                          scenes=[dict(numbers=[1,2],advice='Two colours')])])
        journal.save(batch,invalid)
        command('submit',*args,batch,error=True)
        self.assertEqual(journal.load(dest),plan)
        journal.save(batch,valid)
        result = command('submit',*args,batch)
        self.assertTrue(result['may_finish'])
        self.assertEqual(self.menu(2)['pending'], {})
        self.assertEqual(journal.load(dest)['events'][0]['related'][0]['sha'],sha)
        self.assertEqual(journal.digest(path),sha)

    def test_resume_repairs_failed_and_missing_previews_before_first_claim(self):
        d = self.desk
        d.state.unlink()
        run = self.menu(2)['run']
        state = journal.load(d.state)
        first, second = state['items']
        first.update(error='missing preview helper', selection=False, user_modified=True)
        first.pop('preview')
        for item in state['items']:
            (d.runtime/'previews'/(item['id']+'.jpg')).unlink()
        journal.save(d.state, state)
        index = d.runtime/'grids'/'index.json'
        journal.save(index, [dict(number=1, id=second['id'], path=second['path'])])
        self.assertEqual(self.menu(2)['run'], run)
        restored = journal.load(d.state)['items']
        self.assertNotIn('error', restored[0])
        self.assertFalse(restored[0]['selection'])
        self.assertTrue(restored[0]['user_modified'])
        for item in restored:
            self.assertEqual(item['sha256'], journal.digest(item['path']))
            self.assertTrue((d.runtime/'previews'/(item['id']+'.jpg')).stat().st_size)
            self.assertIsNone(item['recommendation'])
        page = index.parent/'grid-01.jpg'
        for damage in ('partial index', 'missing page'):
            if damage == 'partial index':
                journal.save(index, journal.load(index)[:1])
            else:
                page.unlink()
            self.assertEqual(self.menu(2)['run'], run)
            self.assertEqual(len(journal.load(index)), 2)
            self.assertGreater(page.stat().st_size, 0)
        result = subprocess.run([*self.cli, 'curation-step', '--run', run, '--no-open'],
                                text=True, capture_output=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stderr)
        task = json.loads(result.stdout.splitlines()[-1])['task']
        self.assertEqual(task['requirement'], 'photos')
        self.assertEqual(task['number'], 1)
        page.unlink()
        self.assertEqual(self.menu(2)['run'], run)
        result = subprocess.run([*self.cli, 'curation-step', '--run', run, '--no-open'],
                                text=True, capture_output=True, timeout=30, check=True)
        self.assertEqual(json.loads(result.stdout.splitlines()[-1])['task']['number'], 2)

    def test_failed_decode_blocks_without_making_a_visual_decision(self):
        d = self.desk
        d.state.unlink()
        (d.root/'broken.jpg').write_bytes(b'unreadable')
        self.menu(2, error='1 张照片缺少预览')
        self.assertEqual(journal.load(self.progress)['status'], 'blocked')
        broken = next(i for i in journal.load(d.state)['items'] if i.get('error'))
        self.assertIsNone(broken['recommendation'])
        self.assertFalse(broken.get('analysis_unavailable'))
        self.assertNotIn(broken['id'], [e['id'] for e in journal.load(d.runtime/'grids'/'index.json')])

    def test_bound_tasks_reject_stale_duplicate_or_unseen_cells(self):
        d = self.desk
        d.state.unlink()
        run = self.menu(2)['run']
        def command(name, batch, *extra, error=False, expected=run):
            args = [*self.cli, 'curation-'+name, '--run', expected, '--no-open']
            if batch:
                args.extend(['--batch',str(batch)])
            result = subprocess.run([*args,*extra],text=True,capture_output=True,timeout=30)
            self.assertEqual(result.returncode!=0,error,result.stderr)
            if not error:
                return json.loads(result.stdout.splitlines()[-1])
        task = command('step',None)['task']
        self.assertEqual(task['number'],1)
        path = d.runtime/'result.json'
        before = d.state.read_bytes()
        command('submit',1,path,error=True)
        command('begin',2,error=True)
        self.assertEqual(command('begin',1,expected='changed')['status'],'changed')
        self.assertEqual(command('begin',1)['numbers'],[1,2])
        age = journal.load(self.progress)['operation_at']
        command('begin',1)
        self.assertEqual(journal.load(self.progress)['operation_at'],age)
        for numbers in ([1,1],[1],[1,3],[True,2]):
            journal.save(path,dict(decisions=[dict(numbers=numbers,keep=True,reason='Colour swatches')]))
            command('submit',1,path,error=True)
            self.assertEqual(before,d.state.read_bytes())
        journal.save(path,dict(decisions=[dict(numbers=[1,2],keep=True,reason='Colour swatches')],
            groups=[[1,2]],scene_coherence=[dict(numbers=[1,2],subject='Colours',continuity='Solid swatches')]))
        self.assertEqual(command('submit',1,path)['task']['requirement'],'finish')
        saved = d.state.read_bytes()
        command('submit',1,path,error=True)
        self.assertEqual(saved,d.state.read_bytes())
        command('begin',2)
        self.assertEqual(command('submit',2)['task']['requirement'],'events')
        self.assertEqual(len(command('begin',3)['items']),2)
        journal.save(path,dict(events=[dict(daily=True,title='Study',summary='Two samples',
            scenes=[dict(numbers=[1,2],advice='Keep both colours')])]))
        receipt = command('submit',3,path)
        self.assertEqual(receipt['accepted_batch'],dict(run=run,number=3,requirement='events'))
        self.assertTrue(receipt['may_finish'])
        self.assertEqual(receipt['verification']['run'],run)
        self.assertEqual(journal.load(self.progress)['submitted'],3)
        command('submit',3,path,error=True)

    def test_changed_photo_evidence_preserves_saved_state(self):
        d = self.desk
        d.state.unlink()
        run = self.menu(2)['run']
        task = json.loads(subprocess.check_output([*self.cli,'curation-step','--run',run]))['task']
        flags = ['--run',run,'--batch',str(task['number']),'--no-open']
        subprocess.check_output([*self.cli,'curation-begin',*flags])
        before = d.state.read_bytes()
        path = d.runtime/'result.json'
        journal.save(path,dict(decisions=[dict(numbers=[1,2],keep=True,reason='Two warm colours')]))
        sheet = d.runtime/'grids'/'grid-01.jpg'
        original = sheet.read_bytes()
        for source in (sheet, d.root/'p0.jpg'):
            with self.subTest(source=source.name):
                source.write_bytes(b'changed')
                result = subprocess.run([*self.cli,'curation-submit',*flags,path],
                                        text=True,capture_output=True,timeout=30)
                self.assertNotEqual(result.returncode,0,result.stdout)
                self.assertEqual(before,d.state.read_bytes())
                self.assertEqual(journal.load(self.progress).get('submitted',0),0)
                sheet.write_bytes(original)

    def test_begun_video_preserves_clock_and_rejects_wrong_clip(self):
        self.desk.video()
        run = self.menu(2)['run']
        def call(action,*args):
            return json.loads(subprocess.check_output([*self.cli,action,'--run',run,'--no-open',*args],
                              text=True,timeout=30).splitlines()[-1])
        task = call('curation-step')['task']
        self.assertEqual(task['requirement'],'video')
        flags = ['--batch',str(task['number'])]
        packet = call('curation-begin',*flags)
        evidence = packet['video']['evidence']
        self.assertTrue(Path(evidence['grid_image']).is_file())
        self.assertTrue(Path(evidence['retention_image']).is_file())
        self.assertNotIn('detail_image', evidence)
        self.assertNotIn('one.mp4', json.dumps(evidence))
        self.assertNotIn('two.mp4', json.dumps(evidence))
        for k, v in evidence.items():
            if k.endswith('_image'):
                self.assertIn('.photo-curator', v)
        first = journal.load(self.progress)
        self.assertGreater(first['clip']['changed'],0)
        repeat = call('curation-begin',*flags)
        self.assertEqual(repeat['video']['evidence']['retention_image'], evidence['retention_image'])
        second = journal.load(self.progress)
        self.assertEqual(first['clip'],second['clip'])
        self.assertEqual(first['operation_at'],second['operation_at'])
        path = self.desk.runtime/'wrong.json'
        journal.save(path,dict(decisions=[dict(id='another')]))
        before = self.desk.state.read_bytes()
        result = subprocess.run([*self.cli,'curation-submit','--run',run,*flags,path],
                                capture_output=True,text=True,timeout=30)
        self.assertNotEqual(result.returncode,0)
        self.assertIn('decision',result.stderr)
        self.assertEqual(self.desk.state.read_bytes(),before)
        bad_decision = dict(
            decision=dict(recommendation='invalid',event='Glance',reason='Check 00:08',
                          highlight=None,highlight_note='None'),
            selection=dict(retention=dict(mode='review',reason='Check'),picks=[]),
            overview=dict(summary='Glance',moments=[],
                          sections=[dict(at=0,end=packet['video']['duration'],speed='normal',label='Glance')]),
        )
        journal.save(path, bad_decision)
        result = subprocess.run([*self.cli,'curation-submit','--run',run,*flags,path],
                                capture_output=True,text=True,timeout=30)
        self.assertNotEqual(result.returncode,0)
        self.assertIn('[decision]',result.stderr)
        self.assertEqual(self.desk.state.read_bytes(),before)

    def test_guided_clip_receipt_and_empty_selection(self):
        self.desk.video()
        run = self.menu(2)['run']
        flags = ['--run',run,'--no-open']
        def call(*args, stdin=None, error=False):
            result = subprocess.run([*self.cli,*args], input=stdin, capture_output=True, text=True, timeout=60)
            self.assertEqual(bool(result.returncode), error, result.stderr if not error else result.stdout)
            if not error:
                return json.loads(result.stdout.splitlines()[-1])
            return result.stderr
        response = call('curation-step',*flags,'--begin')
        task = response['task']
        self.assertEqual(task['requirement'],'video')
        packet = response['begin']
        clip = packet['video']
        self.assertEqual(task['ids'],[clip['id']])
        self.assertEqual(set(packet['submission_shape']),{'decision','selection','overview'})
        self.assertTrue(Path(clip['evidence']['grid_image']).is_file())
        self.assertTrue(Path(clip['evidence']['retention_image']).is_file())
        self.assertNotIn('detail_image', clip['evidence'])
        options = [*flags,'--batch',str(task['number'])]
        valid_payload = dict(
            decision=dict(recommendation='review',event='Glance',reason='Look at 00:08',
                          highlight=None,highlight_note='Check the exchange'),
            selection=dict(retention=dict(mode='review',reason='Check the whole exchange'),picks=[]),
            overview=dict(summary='Two figures',moments=[],
                          sections=[dict(at=0,end=clip['duration'],speed='normal',label='Glance')]),
        )
        # Atomic rollback when overview validation fails: neither scan state nor overview note mutates.
        bad_overview = json.loads(json.dumps(valid_payload))
        bad_overview['overview']['sections'] = [
            dict(at=2,end=6,speed='normal',label='First'),
            dict(at=4,end=8,speed='fast',label='Overlap'),
        ]
        before = self.desk.state.read_bytes()
        note_path = self.desk.runtime/'video-context'/(clip['id']+'.overview.json')
        err = call('curation-submit',*options,'--', '-', stdin=json.dumps(bad_overview), error=True)
        self.assertIn('[overview]', err)
        self.assertEqual(self.desk.state.read_bytes(), before)
        self.assertFalse(note_path.exists())
        self.assertEqual(journal.load(self.progress).get('submitted',0), 0)
        # Atomic rollback when selection validation fails.
        bad_selection = json.loads(json.dumps(valid_payload))
        bad_selection['selection']['picks'] = [dict(
            at=0,end=clip['duration']+5,kind='visual',sources=['visual'],
            reason='Out of range',use='Invalid',detail='d'*16,frames=['F1'])]
        err = call('curation-submit',*options,'--', '-', stdin=json.dumps(bad_selection), error=True)
        self.assertIn('[selection]', err)
        self.assertEqual(self.desk.state.read_bytes(), before)
        self.assertFalse(note_path.exists())
        # Valid unified single-pass submission via stdin with --begin-next advances directly to events.
        response = call('curation-submit',*options,'--begin-next','--', '-', stdin=json.dumps(valid_payload))
        self.assertEqual(response['accepted_batch'],dict(run=run,number=task['number'],requirement='video'))
        self.assertFalse(response['may_finish'])
        self.assertEqual(response['task']['requirement'],'events')
        self.assertIn('begin',response)
        self.assertEqual(response['begin']['requirement'],'events')
        progress = journal.load(self.progress)
        # Fixture desk.video() has one original and one byte-identical copy.
        self.assertEqual(progress['rows']['videos']['done'], 2)
        self.assertEqual(progress['rows']['videos']['total'], 2)
        self.assertIn('videos/video', progress['timing']['totals'])
        self.assertTrue(any(row[0] == 'video:1' and row[1] == 'videos/video'
                            for row in progress['timing']['intervals']))
        self.assertFalse(any(row[1] == 'videos/general'
                             for row in progress['timing']['intervals']))
        recovered = call('curation-step',*flags)
        self.assertNotIn('accepted_batch',recovered)
        self.assertEqual(recovered['task']['number'],response['task']['number'])

    def test_three_videos_inventory_order_visual_pick_and_diagnostics(self):
        import zipfile
        d = self.desk
        # Replace fixture stills with three distinct videos whose IDs differ from inventory order.
        for item in d.items:
            Path(item['path']).unlink()
        videos = []
        for idx, (uid, color) in enumerate((('c'*20, 'red'), ('a'*20, 'green'), ('b'*20, 'blue')), 1):
            path = d.root / f'20261005_10150{idx}.mp4'
            subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i',
                            f'color={color}:s=320x180:d=3:r=15','-c:v','libx264',
                            '-preset','ultrafast',str(path)],check=True)
            videos.append(dict(id=uid, kind='video', path=str(path), size=path.stat().st_size,
                               sha256=journal.digest(path)))
        journal.save(d.state, dict(status='awaiting_visual_review', roots=[str(d.root)],
                                   items=videos, groups=[], analysis_complete=True,
                                   review_strength='smart', desired_strength='smart'))
        d.api('video/prepare', {'action': 'prepare'})
        started = self.menu(2)
        run = started['run']
        state = journal.load(d.state)
        expected_order = [i['id'] for i in state['video_review']['items']]
        self.assertEqual(expected_order, ['c'*20, 'a'*20, 'b'*20])
        self.assertNotEqual(expected_order, sorted(expected_order))
        self.assertEqual(started['pending']['video'], expected_order)
        flags = ['--run', run, '--no-open']
        def call(*args, stdin=None, error=False):
            result = subprocess.run([*self.cli,*args], input=stdin, capture_output=True, text=True, timeout=60)
            self.assertEqual(bool(result.returncode), error, result.stderr if not error else result.stdout)
            return json.loads(result.stdout.splitlines()[-1]) if not error else result.stderr
        resp = call('curation-step', *flags, '--begin')
        seen = []
        for idx in range(3):
            task = resp['task']
            self.assertEqual(task['requirement'], 'video')
            packet = resp['begin']
            clip = packet['video']
            ev = clip['evidence']
            seen.append(clip['id'])
            self.assertTrue(Path(ev['grid_image']).is_file())
            self.assertTrue(Path(ev['detail_image']).is_file())
            grid_index = journal.load(d.runtime / 'video-grids' / 'index.json')
            self.assertEqual(len(grid_index['sheets']), idx + 1)
            self.assertTrue(all(len(sheet['rows']) == 1 for sheet in grid_index['sheets']))
            f0 = ev['detail_frames'][0]
            start = max(0.0, f0['at'] - 0.1)
            end = min(clip['duration'], max(f0['at'] + 0.5, start + 0.5))
            mid = round((start + end) / 2, 3)
            if not start <= f0['at'] < end:
                start, end = 0.0, min(clip['duration'], f0['at'] + 0.25)
                mid = round(f0['at'], 3)
            payload = dict(
                decision=dict(recommendation='keep', event=f'Clip {idx+1}',
                              reason='00:01 · Clear solid color sample.',
                              highlight=None, highlight_note='Steady sample'),
                selection=dict(retention=dict(mode='excerpts', reason='Keep clear opening beat.'),
                               picks=[dict(at=start, end=end, kind='visual', sources=['visual'],
                                           detail=ev['detail_id'], frames=[f0['id']],
                                           reason='Clear sample frame', use='Reference shot')]),
                overview=dict(summary=f'Short clip {idx+1}',
                              moments=[dict(pick='D1', at=mid, label=f'Sample {idx+1}')],
                              sections=[dict(at=0, end=clip['duration'], speed='normal', label='Sample')]),
            )
            resp = call('curation-submit', *flags, '--batch', str(task['number']), '--begin-next', '--', '-',
                        stdin=json.dumps(payload))
            self.assertEqual(journal.load(self.progress)['rows']['videos']['done'], idx + 1)
        self.assertEqual(seen, expected_order)
        self.assertEqual(resp['task']['requirement'], 'events')
        # Submit events plan to finish cleanly.
        ev_payload = dict(events=[dict(daily=True, title='Color clips', summary='Three test clips.',
                                       scenes=[dict(numbers=[1, 2, 3], advice='Keep all samples.')])])
        done = call('curation-submit', *flags, '--batch', str(resp['task']['number']), '--', '-',
                    stdin=json.dumps(ev_payload))
        self.assertTrue(done['may_finish'])
        self.assertEqual(done['verification']['result'], 'passed')
        prog = journal.load(self.progress)
        self.assertIn('videos/video', prog['timing']['totals'])
        subjects = [row[0] for row in prog['timing']['intervals'] if row[1] == 'videos/video']
        self.assertEqual(subjects, ['video:1', 'video:2', 'video:3'])
        self.assertFalse(any(row[1] == 'videos/general' for row in prog['timing']['intervals']))
        # Diagnostics ZIP includes videos/video timing without leaking paths or filenames.
        diag_path = Path(subprocess.check_output([*self.cli, 'diagnostics'], text=True, timeout=30).strip())
        self.addCleanup(diag_path.unlink)
        with zipfile.ZipFile(diag_path) as z:
            timing_report = json.loads(z.read('timing-report.json'))
            self.assertIn('videos/video', timing_report)
            for name in z.namelist():
                blob = z.read(name)
                self.assertNotIn(str(d.root).encode(), blob)
                self.assertNotIn(b'20261005_101501', blob)

    def test_video_partial_protected_fallback_and_independent_review(self):
        import sys as _sys
        from unittest.mock import patch
        self.desk.video()
        run = self.menu(2)['run']
        flags = ['--run', run, '--no-open']
        def call(*args, stdin=None, error=False):
            result = subprocess.run([*self.cli,*args], input=stdin, capture_output=True, text=True, timeout=60)
            self.assertEqual(bool(result.returncode), error, result.stderr if not error else result.stdout)
            return json.loads(result.stdout.splitlines()[-1]) if not error else result.stderr
        # Test independent_review token enforcement on unified video batch.
        prog = journal.load(self.progress)
        prog['independent_review'] = True
        journal.save(self.progress, prog)
        resp = call('curation-step', *flags, '--begin')
        task = resp['task']
        packet = resp['begin']
        clip = packet['video']
        token = packet['review_token']
        payload = dict(
            decision=dict(recommendation='review', event='Glance', reason='Look at 00:08',
                          highlight=None, highlight_note='Check exchange'),
            selection=dict(retention=dict(mode='review', reason='Keep for review'), picks=[]),
            overview=dict(summary='Two figures', moments=[],
                          sections=[dict(at=0, end=clip['duration'], speed='normal', label='Glance')]),
        )
        err = call('curation-submit', *flags, '--batch', str(task['number']), '--', '-',
                   stdin=json.dumps(payload), error=True)
        self.assertIn('review_token', err)
        payload['review_token'] = 'wrongtoken000000'
        err = call('curation-submit', *flags, '--batch', str(task['number']), '--', '-',
                   stdin=json.dumps(payload), error=True)
        self.assertIn('review_token', err)
        # Verify partial visual-saved -> selection fallback, protected -> overview fallback, and >30s evidence.
        import curation
        import curation_batch
        s_sel = dict(status='review', rows={}, clip=dict(stage='review'), claim=dict(requirement='selection'))
        self.assertEqual(curation.timing_key(s_sel), 'videos/selection')
        s_ov = dict(status='review', rows={}, clip=dict(stage='review'), claim=dict(requirement='overview'))
        self.assertEqual(curation.timing_key(s_ov), 'videos/overview')
        s_vid = dict(status='review', rows={}, clip=dict(stage='review'), claim=dict(requirement='video'))
        self.assertEqual(curation.timing_key(s_vid), 'videos/video')
        # Verify partial/protected routing inside inspect().
        state = journal.load(self.desk.state)
        vid = state['video_review']['items'][0]
        vid['segments'] = dict(vid['segments'], review_key=vid['segment_plan']['key'])
        journal.save(self.desk.state, state)
        prog = journal.load(self.progress)
        prog.pop('independent_review', None)
        prog.pop('claim', None)
        prog.pop('begun', None)
        journal.save(self.progress, prog)
        partial = call('curation-step', *flags)
        self.assertEqual(partial['task']['requirement'], 'selection')
        state['video_review']['items'][0]['discovery'] = dict(owner_edited=True, picks=[])
        journal.save(self.desk.state, state)
        prog = journal.load(self.progress)
        prog.pop('claim', None)
        prog.pop('begun', None)
        journal.save(self.progress, prog)
        protected = call('curation-step', *flags)
        self.assertEqual(protected['task']['requirement'], 'overview')
        # Verify 12s < duration <= 30s clip uses single-clip retention_image instead of full-clip detail_image.
        report = dict(requirement='selection', video=dict(id=vid['id']))
        long_item = dict(vid, analysis=dict(vid['analysis'], duration=15.0))
        fake_view = dict(status='review', items=[long_item], groups=[], revision=1, mixed=True)
        fake_entry = dict(duration=15.0, plan=vid['segment_plan']['key'], key='k', sha256=vid['sha256'])
        fake_sheet = dict(sheets=[dict(file='overview-abc.jpg', rows=[dict(id=vid['id'], evidence=[dict(id='F1', at=0.0)], windows=[])])])
        with patch.object(curation_batch.vr, 'HERE', self.desk.runtime), \
             patch.object(curation_batch.vr, 'read', return_value=fake_view), \
             patch.object(curation_batch.vr, 'source_current', return_value=True), \
             patch.object(curation_batch.context, '_context', return_value=fake_entry), \
             patch.object(curation_batch.context, 'detail_cached', side_effect=AssertionError('must not detail >12s')), \
             patch('video_grids.build_retention', return_value=fake_sheet) as mock_ret:
            curation_batch.prepare_video_evidence(report, lambda: None)
        mock_ret.assert_called_once()
        self.assertEqual(mock_ret.call_args.kwargs.get('only_id'), vid['id'])
        self.assertIn('retention_image', report['video']['evidence'])
        self.assertNotIn('detail_image', report['video']['evidence'])

    def test_begin_next_preserves_accepted_batch_on_pause_and_begin_error(self):
        self.desk.video()
        run = self.menu(2)['run']
        flags = ['--run', run, '--no-open']
        def call(*args, stdin=None):
            result = subprocess.run([*self.cli, *args], input=stdin, capture_output=True, text=True, timeout=60)
            self.assertEqual(result.returncode, 0, result.stderr)
            return json.loads(result.stdout.splitlines()[-1])
        first = call('curation-step', *flags, '--begin')
        task = first['task']
        clip = first['begin']['video']
        payload_path = self.desk.runtime / 'valid-video.json'
        journal.save(payload_path, dict(
            decision=dict(recommendation='review', event='Glance', reason='Look at 00:08',
                          highlight=None, highlight_note='Check'),
            selection=dict(retention=dict(mode='review', reason='Keep for review'), picks=[]),
            overview=dict(summary='Two figures', moments=[],
                          sections=[dict(at=0, end=clip['duration'], speed='normal', label='Glance')]),
        ))
        script = (
            "import json, sys; from unittest.mock import patch; "
            f"sys.path.insert(0, {str(self.desk.runtime)!r}); import curation; "
            "err = RuntimeError('simulated begin failure'); "
            f"rc = None\n"
            "with patch.object(curation, '_begin_claimed', side_effect=err): "
            f"rc = curation.run('curation-submit', no_open=True, expected={run!r}, batch={task['number']!r}, decisions={str(payload_path)!r}, begin_next=True); "
            "sys.exit(rc)"
        )
        proc = subprocess.run([sys.executable, '-B', '-c', script], capture_output=True, text=True, timeout=60)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        recovered = json.loads(proc.stdout.splitlines()[-1])
        self.assertEqual(recovered['accepted_batch'], dict(run=run, number=task['number'], requirement='video'))
        self.assertEqual(recovered['begin_error'], 'simulated begin failure')
        self.assertEqual(recovered['task']['requirement'], 'events')
        self.assertNotIn('begin', recovered)
        next_begin = call('curation-begin', *flags, '--batch', str(recovered['task']['number']))
        self.assertEqual(next_begin['requirement'], 'events')
        # Also verify PauseRequested preserves accepted_batch.
        # Reset to a fresh video workspace using a second copy with a pause triggered after batch 1.
        d2 = test_feedback.FeedbackTest()
        self.addCleanup(d2.doCleanups)
        d2.setUp()
        d2.video()
        cli2 = [sys.executable, '-B', workspace.__file__, '--root', str(d2.root)]
        run2 = json.loads(subprocess.check_output([*cli2, 'curate', '--menu', '2', '--no-open'],
                                                  text=True, timeout=90).splitlines()[-1])['run']
        first2 = json.loads(subprocess.check_output([*cli2, 'curation-step', '--run', run2, '--no-open', '--begin'],
                                                    text=True, timeout=60).splitlines()[-1])
        p2 = d2.runtime / 'valid-video.json'
        journal.save(p2, dict(
            decision=dict(recommendation='review', event='Glance', reason='Look at 00:08',
                          highlight=None, highlight_note='Check'),
            selection=dict(retention=dict(mode='review', reason='Keep for review'), picks=[]),
            overview=dict(summary='Two figures', moments=[],
                          sections=[dict(at=0, end=first2['begin']['video']['duration'], speed='normal', label='Glance')]),
        ))
        pause_script = (
            "import sys\nfrom unittest.mock import patch\n"
            f"sys.path.insert(0, {str(d2.runtime)!r})\nimport curation\n"
            "with patch.object(curation, '_begin_claimed', side_effect=curation.PauseRequested()):\n"
            f"    rc = curation.run('curation-submit', no_open=True, expected={run2!r}, batch={first2['task']['number']!r}, decisions={str(p2)!r}, begin_next=True)\n"
            "sys.exit(rc)\n"
        )
        proc2 = subprocess.run([sys.executable, '-B', '-c', pause_script], capture_output=True, text=True, timeout=60)
        self.assertEqual(proc2.returncode, 0, proc2.stderr)
        paused = json.loads(proc2.stdout.splitlines()[-1])
        self.assertEqual(paused['status'], 'paused')
        self.assertEqual(paused['accepted_batch'], dict(run=run2, number=first2['task']['number'], requirement='video'))

    def test_non_review_numbers_never_start_a_scan(self):
        for number in (3, 4, 5):
            self.menu(number, '--menu')
        self.assertFalse(self.progress.exists())

    def test_classic_reuses_completed_photos_and_split_includes_video(self):
        d = self.desk
        d.video()
        before = d.state.read_bytes()
        classic = self.menu(1)
        self.assertEqual(classic['status'], 'ready')
        self.assertEqual(classic['counts']['videos'], 0)
        self.assertEqual(journal.load(self.progress)['desk'], 'classic')
        self.assertEqual(self.menu(1)['pending'], {})
        self.assertEqual(d.state.read_bytes(), before)
        split = self.menu('split')
        self.assertEqual(journal.load(self.progress)['desk'], 'split')
        self.assertEqual(split['counts']['videos'], 2)
        self.assertIn('video', split['pending'])
        self.assertNotIn('events', split['pending'])
        self.assertTrue(all(i['selection'] and i['user_modified']
                            for i in journal.load(d.state)['items'] if i['kind']=='photo'))

    def test_new_folder_resume_pause_and_rejoin_while_locked(self):
        d = self.desk
        d.state.unlink()
        first = self.menu(2)
        self.assertEqual(first['status'], 'review')
        self.assertEqual(len(first['pending']['photos']), 2)
        self.assertTrue(first['pending']['events'])
        run = journal.event_run(d.runtime)
        self.assertTrue(run)
        before = d.state.read_bytes()
        subprocess.check_output([*self.cli, 'curation-status', '--pause'])
        self.assertEqual(self.menu(2)['pending'], first['pending'])
        self.assertEqual(journal.event_run(d.runtime), run)
        self.assertEqual(d.state.read_bytes(), before)
        progress = journal.load(self.progress)
        progress['status'] = 'preparing'
        journal.save(self.progress, progress)
        with workspace.file_lock(d.runtime / 'curation.lock'):
            self.assertEqual(self.menu(2)['status'], 'preparing')
            self.menu('split', '另一项任务')
            self.assertEqual(journal.load(self.progress), progress)

    def test_step_cannot_claim_replaced_paused_busy_or_interrupted_run(self):
        self.desk.state.unlink()
        started = self.menu(2)
        run = started['run']
        def step(expected):
            lines = subprocess.check_output([*self.cli,'curation-step','--run',expected,
                                             '--timeout','1','--no-open'],text=True,timeout=20)
            report = json.loads(lines.splitlines()[-1])
            self.assertFalse(report['may_finish'])
            self.assertNotIn('task',report)
            return report
        before = self.progress.read_bytes()
        self.assertEqual(step('other')['status'],'changed')
        self.assertEqual(self.progress.read_bytes(),before)
        subprocess.check_output([*self.cli,'curation-status','--pause'])
        self.assertEqual(step(run)['next_action']['type'],'paused')
        s = journal.load(self.progress)
        s['status'] = 'preparing'
        journal.save(self.progress,s)
        with workspace.file_lock(self.desk.runtime/'curation.lock'):
            self.assertTrue(step(run)['timed_out'])
        self.assertEqual(step(run)['next_action']['type'],'resume_interrupted_preparation')
        self.assertEqual(journal.load(self.progress),s)

    def test_changed_inventory_needs_new_review(self):
        d = self.desk
        self.assertEqual(self.menu(1)['status'], 'ready')
        shutil.copy2(d.root/'p0.jpg', d.root/'another.jpg')
        updated = self.menu(1)
        self.assertEqual(updated['counts']['photos'], 3)
        self.assertEqual(updated['status'], 'review')
        self.assertNotIn('events', updated['pending'])

    def test_recovery_takes_precedence_in_both_directions(self):
        d = self.desk
        state = journal.load(d.state)
        state.update(status='organized', current_round='existing')
        for layout, same, other in [(None,1,2), ('unified-v1',2,'split')]:
            state.update(archive_layout=layout)
            journal.save(d.state, state)
            self.menu(other, '一键还原')
            self.menu(same, '继续调整')
            view = subprocess.check_output([*self.cli, 'events', '--view-results', '--no-open'], text=True)
            self.assertEqual(view.strip(), d.url+'?next=1&events=1')
            self.assertFalse(self.progress.exists())
            self.assertEqual(journal.load(d.state), state)

    def test_only_short_clips_can_form_their_own_event(self):
        d = self.desk
        # Remove the two synthetic stills from this disposable fixture.
        for item in d.items:
            Path(item['path']).unlink()
        d.state.unlink()
        for n in range(2):
            path = d.root / f'20261005_10150{n}.MOV'
            subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i','testsrc2=size=320x180:rate=15',
                            '-t','1','-c:v','libx264',str(path)], check=True)
        run = self.menu(2)['run']

        def command(name,*args):
            out = subprocess.check_output([*self.cli, 'curation-'+name, '--run',run,'--no-open',*args],
                                          text=True,timeout=90)
            return json.loads(out.splitlines()[-1])
        task = command('step')['task']
        self.assertEqual(task['requirement'],'events')
        flags = ['--batch',str(task['number'])]
        evidence = command('begin',*flags)
        self.assertEqual(len(evidence['candidates']),2)
        self.assertFalse(evidence['items'])
        batch = d.runtime/'clips.json'
        journal.save(batch, dict(events=[],clip_events=[dict(title='Test patterns',related=[
            dict(candidate=n,title='Colours',advice='Matching rotating shapes') for n in (1,2)])]))
        receipt = command('submit', *flags,batch)
        self.assertTrue(receipt['may_finish'])
        self.assertEqual(self.menu(2)['pending'],{})

    def test_unified_video_route_validates_against_new_decision(self):
        d = self.desk
        for item in d.items:
            Path(item['path']).unlink()
        path = d.root / '20261005_101501.mp4'
        subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i',
                        'testsrc2=size=320x180:d=3:r=15','-an','-c:v','libx264',
                        '-preset','ultrafast',str(path)],check=True)
        uid = 'd'*20
        journal.save(d.state, dict(status='awaiting_visual_review', roots=[str(d.root)],
                                   items=[dict(id=uid, kind='video', path=str(path),
                                               size=path.stat().st_size, sha256=journal.digest(path))],
                                   groups=[], analysis_complete=True,
                                   review_strength='smart', desired_strength='smart'))
        d.api('video/prepare', {'action': 'prepare'})
        # Case 1: local recommendation is 'keep', but new decision is 'review' -> route must be rejected.
        state = journal.load(d.state)
        vid = state['video_review']['items'][0]
        vid['recommendation'] = 'keep'
        vid['analysis']['flags'] = []
        journal.save(d.state, state)
        run = self.menu(2)['run']
        flags = ['--run', run, '--no-open']
        def call(*args, stdin=None, error=False):
            result = subprocess.run([*self.cli, *args], input=stdin, capture_output=True, text=True, timeout=60)
            self.assertEqual(bool(result.returncode), error, result.stderr if not error else result.stdout)
            return json.loads(result.stdout.splitlines()[-1]) if not error else result.stderr
        resp = call('curation-step', *flags, '--begin')
        task = resp['task']
        clip = resp['begin']['video']
        opts = [*flags, '--batch', str(task['number'])]
        reject_payload = dict(
            decision=dict(recommendation='review', event='Walk', reason='00:01 · Check steadiness.',
                          highlight=None, highlight_note='Unconfirmed'),
            selection=dict(retention=dict(mode='whole', reason='Quiet path.'), picks=[]),
            overview=dict(summary='Walk', moments=[],
                          sections=[dict(at=0, end=clip['duration'], speed='fast', label='Walk')],
                          use='route'),
        )
        before = d.state.read_bytes()
        err = call('curation-submit', *opts, '--', '-', stdin=json.dumps(reject_payload), error=True)
        self.assertIn('[overview]', err)
        self.assertEqual(d.state.read_bytes(), before)
        # Case 2: local recommendation is 'review', but new decision is 'keep' -> route must be accepted.
        state = journal.load(d.state)
        state['video_review']['items'][0]['recommendation'] = 'review'
        state['video_review']['items'][0]['analysis']['flags'] = []
        journal.save(d.state, state)
        accept_payload = dict(
            decision=dict(recommendation='keep', event='Walk', reason='00:01 · Steady path.',
                          highlight=None, highlight_note='No single peak'),
            selection=dict(retention=dict(mode='whole', reason='Steady walk along path.'), picks=[]),
            overview=dict(summary='Steady walk', moments=[],
                          sections=[dict(at=0, end=clip['duration'], speed='fast', label='Steady walk')],
                          use='route'),
        )
        accepted = call('curation-submit', *opts, '--', '-', stdin=json.dumps(accept_payload))
        self.assertEqual(accepted['accepted_batch'], dict(run=run, number=task['number'], requirement='video'))
        note = journal.load(d.runtime / 'video-context' / (uid + '.overview.json'))
        self.assertEqual(note['use'], 'route')
