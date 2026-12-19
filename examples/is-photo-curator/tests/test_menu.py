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
        self.assertEqual(task['requirement'],'visual')
        flags = ['--batch',str(task['number'])]
        call('curation-begin',*flags)
        first = journal.load(self.progress)
        self.assertGreater(first['clip']['changed'],0)
        call('curation-begin',*flags)
        second = journal.load(self.progress)
        self.assertEqual(first['clip'],second['clip'])
        self.assertEqual(first['operation_at'],second['operation_at'])
        path = self.desk.runtime/'wrong.json'
        journal.save(path,dict(decisions=[dict(id='another')]))
        before = self.desk.state.read_bytes()
        result = subprocess.run([*self.cli,'curation-submit','--run',run,*flags,path],
                                capture_output=True,text=True,timeout=30)
        self.assertNotEqual(result.returncode,0)
        self.assertIn('不匹配',result.stderr)
        self.assertEqual(self.desk.state.read_bytes(),before)

    def test_guided_clip_receipt_and_empty_selection(self):
        self.desk.video()
        run = self.menu(2)['run']
        flags = ['--run',run,'--no-open']
        def call(*args):
            out = subprocess.check_output([*self.cli,*args], text=True,timeout=60)
            return json.loads(out.splitlines()[-1])
        response = call('curation-step',*flags)
        path = self.desk.runtime/'batch.json'
        for key, field in [('visual','decisions'),('selection','context_reviews'),('overview','items')]:
            task = response['task']
            self.assertEqual(task['requirement'],key)
            options = [*flags,'--batch',str(task['number'])]
            packet = call('curation-begin',*options)
            clip = packet['video']
            self.assertEqual(task['ids'],[clip['id']])
            self.assertEqual(list(packet['submission_shape']),[field])
            if key == 'visual':
                call(*clip['grid'])
                row = dict(recommendation='review',event='Glance',reason='Look at 00:08',
                           highlight=None,highlight_note='Check the exchange')
            elif key == 'selection':
                call(*clip['grid'])
                row = dict(retention=dict(mode='review',reason='Check the whole exchange'),picks=[])
            else:
                self.assertTrue(clip['selection_saved'])
                self.assertEqual(clip['picks'],[])
                self.assertEqual(packet['submission_shape']['items'][0]['moments'],[])
                row = dict(summary='Two figures',moments=[],
                           sections=[dict(at=0,end=clip['duration'],speed='normal',label='Glance')])
            journal.save(path,{field:[row]})
            response = call('curation-submit',*options,path)
            self.assertEqual(response['accepted_batch'],dict(run=run,number=task['number'],requirement=key))
            self.assertFalse(response['may_finish'])
            recovered = call('curation-step',*flags)
            self.assertNotIn('accepted_batch',recovered)
            self.assertEqual(recovered['task']['number'],response['task']['number'])
        self.assertEqual(response['task']['requirement'],'events')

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
        self.assertIn('selection', split['pending'])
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
