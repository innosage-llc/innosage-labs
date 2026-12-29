"""Portable protocol tests. Simulate an hour of waiting without processing user media."""
import contextlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock
import zipfile

SCRIPTS = Path(__file__).resolve().parents[1] / 'skill' / 'is-photo-curator' / 'scripts'


class ReviewContinuation(unittest.TestCase):
    def setUp(self):
        old = set(sys.modules)
        sys.path.insert(0, str(SCRIPTS))
        def restore():
            sys.path.remove(str(SCRIPTS))
            for name in set(sys.modules) - old:
                if Path(getattr(sys.modules[name], '__file__', '') or '').parent == SCRIPTS:
                    sys.modules.pop(name, None)
        self.addCleanup(restore)
        import workspace, curation
        self.w = workspace
        self.c = curation
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        self.runtime = self.root / '.photo-curator' / 'v2.1'
        self.runtime.mkdir(parents=True)
        self.path = self.runtime / 'curation-progress.json'
        self.state = dict(run='sample01', status='preparing', desk='unified', scope='all',
                          rows={}, started=time.time(), updated=time.time(), counts={})
        self.save()

    def save(self):
        self.path.write_text(json.dumps(self.state), encoding='utf-8')

    def test_hour_wait_auto_continues_then_begins_once(self):
        w = self.w
        for windows in (30, 60):
            clock = [0]
            self.state.update(status='preparing')
            self.save()
            @contextlib.contextmanager
            def lock(path):
                if clock[0] < windows*60 + 1:
                    raise BlockingIOError
                self.state.update(status='review', remaining={'photos': 1})
                self.save()
                yield
            (self.runtime/'curation.lock').touch()
            with mock.patch.object(w.control, 'file_lock', lock), \
                 mock.patch.object(time, 'sleep', lambda n: clock.__setitem__(0, clock[0]+n)), \
                 mock.patch.object(time, 'monotonic', lambda: clock[0]), \
                 mock.patch.object(w,'start'), mock.patch.object(w,'curation',return_value=0) as claim, \
                 contextlib.redirect_stderr(io.StringIO()) as output:
                self.assertEqual(w.advance(self.runtime, 'sample01', begin=True, follow=True), 0)
            claim.assert_called_once_with(self.runtime,'curation-step','--run','sample01','--begin')
            self.assertEqual(output.getvalue().count('REVIEW_PENDING'), windows)

    def test_bounded_timeout_and_private_diagnostics(self):
        w = self.w
        (self.runtime/'package.revision').write_text('a'*64)
        w.diagnostics.command(self.runtime,'curation-step',time.monotonic(),None)
        with w.file_lock(self.runtime/'curation.lock'), contextlib.redirect_stdout(io.StringIO()) as out:
            self.assertEqual(w.advance(self.runtime,'sample01',timeout=1),2)
        waiting = json.loads(out.getvalue())
        self.assertTrue(waiting['timed_out'])
        self.assertFalse(waiting['may_finish'])
        self.assertIn('--begin --follow',waiting['next_action']['command'])
        self.assertEqual(w.control.follow(self.runtime)['next_action']['type'],'resume_interrupted_preparation')
        self.state.update(status='review', remaining={'photos': 1}, skill_revision='b'*40,
                          timing=dict(active='waiting',since=time.time()-80,totals={}))
        self.save()
        archive = w.diagnostics.bundle(self.runtime, {'events':[dict(event='copied',age_s=1)]})
        with zipfile.ZipFile(io.BytesIO(archive)) as z:
            summary = json.loads(z.read('run-summary.json'))
            self.assertEqual(summary['last_request'],'curation-step')
            self.assertEqual(summary['poll_timeouts'],1)
            self.assertEqual(summary['continuation_copies'],1)
            self.assertIn('NO_FOLLOWUP_AFTER_TIMEOUT',json.loads(z.read('diagnosis.json'))['codes'])
            self.assertGreaterEqual(json.loads(z.read('timing-report.json'))['waiting'],80)
            self.assertEqual(json.loads(z.read('environment.json'))['runtime_sha256'],'a'*64)
            self.assertEqual(json.loads(z.read('environment.json'))['skill'],'b'*40)
            for name in z.namelist():
                self.assertNotIn(b'sample01',z.read(name))

    def test_run_change_pause_and_forged_completion(self):
        w = self.w
        for status in ('paused','blocked','preparing'):
            self.state.update(status=status)
            self.save()
            with mock.patch.object(w,'curation') as claim, contextlib.redirect_stdout(io.StringIO()) as out:
                w.advance(self.runtime,'sample01',begin=True,follow=True)
            self.assertFalse(json.loads(out.getvalue())['may_finish'])
            claim.assert_not_called()
        self.assertEqual(w.control.follow(self.runtime, expected='other')['status'],'changed')
        self.state.update(status='ready',remaining={},verification=dict(result='passed',run='other',pending_count=0))
        self.assertFalse(w.control.instruction(self.state)['may_finish'])
        self.state['verification']['run']='sample01'
        self.assertTrue(w.control.instruction(self.state)['may_finish'])
        self.assertFalse(w.control.instruction(self.state,busy=True)['may_finish'])

    def test_photo_preview_revalidation_and_wait_clock(self):
        grid = self.runtime/'grids'
        grid.mkdir()
        (grid/'index.json').write_text('[{"number":1,"id":"a"}]')
        sheet = grid/'grid-01.jpg'
        sheet.write_bytes(b'first')
        pending = {'photos':['a']}
        peek = self.w.control.next_batch(self.runtime,pending,'photos')
        self.state.update(status='review',remaining={'photos':1},started=100)
        self.c.record_timing(self.state,100)
        claim = self.w.control.claim(self.runtime,self.state,pending)
        self.assertEqual(peek['sheet_key'],claim['task']['sheet_key'])
        self.c.record_timing(self.state,160)
        self.assertEqual(self.state['timing']['totals']['waiting'],60)
        sheet.write_bytes(b'second')
        repeated = self.w.control.claim(self.runtime,self.state,pending)
        self.assertTrue(repeated['task']['repeated'])
        self.assertNotEqual(peek['sheet_key'],repeated['task']['sheet_key'])

    def test_warm_reports_real_clip_changes_without_writing_review(self):
        c = self.c
        self.state.update(status='review', pipeline='example', rows={'preview': {'status': 'waiting'}})
        self.save()
        inventory = self.runtime/'inventory.json'
        inventory.write_text('{}')
        seen = []

        def prepare(state, data, view, standalone, clips, targets, pairs, notify):
            c.step(state, 'preview', 14, 18, 'running')
            notify(state)
            c.vp.begin('a'*20, 15, dict(duration=21, frames=[dict(file='00.jpg', at=1)]))
            seen.append(c.media_status(state))
            c.vp.step('verify')
            seen.append(c.media_status(state))
            c.step(state, 'preview', 15, 18, 'running')
            notify(state, False)
            seen.append(c.media_status(state))
            state.pop('clip', None)
            state.pop('inspecting', None)

        with mock.patch.object(c, 'HERE', self.runtime), mock.patch.object(c, 'STATE', self.path), \
             mock.patch.object(c.vr, 'PHOTO_STATE', inventory), mock.patch.object(c.vr, 'mixed_view'), \
             mock.patch.object(c, 'plan', return_value=([], [], [], [], {})), \
             mock.patch.object(c, 'prepare_media', side_effect=prepare):
            c.warm('example')
            self.assertEqual(seen[0].get('inspecting'), 'a'*20)
            self.assertEqual(seen[0]['clip']['frames'], [0])
            self.assertEqual(seen[1]['clip']['stage'], 'verify')
            self.assertEqual(seen[2]['rows']['preview']['done'], 15)
            self.assertNotIn('clip', c.media_status(self.state))
            self.assertEqual(c.media_status(dict(pipeline='next')), {})
            self.assertEqual(c.load(), self.state)

    def test_real_mixed_launch_and_reconnect(self):
        if sys.platform not in ('darwin','win32'):
            self.skipTest('Requires native media helpers')
        from test_v2_workbench import write_synthetic_jpeg, write_synthetic_mp4
        root = self.root
        w = self.w
        w.deploy(w.runtime_for(root))
        self.path.unlink()
        write_synthetic_jpeg(root/'sample A.jpg',width=480,height=320)
        write_synthetic_mp4(root/'sample B.mp4',duration=3.0)
        with self.local_server():
            result, err = self.launch('curate','--menu','1','--begin-first')
            self.assertIn('WORKBENCH_URL',err)
            self.assertIn('REVIEW_PENDING',err)
            early = json.loads(err.split('PHOTO_PREVIEW ')[1].splitlines()[0])
            self.assertEqual(result['task']['sheet_key'],early['sheet_key'])
            self.assertTrue(result['begin'])
            self.assertFalse(result['may_finish'])
            self.assertTrue(result['remaining']['media'])
            self.assertEqual(result['checkpoint']['batch'],1)
            self.assertEqual(result['runtime_sha256'],w.revision())
            import urllib.request
            with urllib.request.urlopen(w.service_url(self.runtime)+'curation-progress?run='+result['run']) as response:
                progress=json.load(response)
                self.assertEqual(progress['workspace'],str(root))
                self.assertNotIn('review_owner',progress)
                self.assertNotIn('last_receipt',progress)
            second, _ = self.launch('curation-step','--run',result['run'],'--begin','--follow')
            self.assertTrue(second['task']['repeated'])
            self.assertEqual(second['task']['number'],1)

            # Simulate an old photo-only run with a stale claim and no video count.
            prior = json.loads(self.path.read_text())
            prior.update(scope='photos')
            prior['counts']['videos'] = 0
            self.path.write_text(json.dumps(prior))
            self.assertEqual(w.control.follow(self.runtime)['next_action']['type'], 'resume_smart_review')
            smart, _ = self.launch('curate','--menu','1','--begin-first')
            self.assertNotEqual(smart['run'], prior['run'])
            state = json.loads(self.path.read_text())
            self.assertEqual(state['scope'], 'all')
            self.assertEqual(state['counts']['videos'], 1)
            with tempfile.TemporaryDirectory() as folder:
                decision = Path(folder)/'decision.json'
                decision.write_text(json.dumps({'decisions':[dict(numbers=[1],keep=True,
                                              reason='Test swatch')]}),encoding='utf-8')
                finish,_ = self.launch('curation-submit','--run',smart['run'],'--batch',
                                       str(smart['task']['number']),str(decision),'--begin-next')
            self.assertEqual(finish['task']['requirement'],'finish')
            self.assertEqual(finish['begin']['pending_checks']['remaining_groups'],0)
            self.assertEqual(json.loads(self.path.read_text())['media_overlap']['status'],'done')
            video,_ = self.launch('curation-submit','--run',smart['run'],'--batch',str(finish['task']['number']),'--begin-next')
            self.assertEqual(video['task']['requirement'],'video')
            self.assertTrue(video['begin']['video']['evidence']['grid_image'])
            self.assertFalse(video['may_finish'])
            def submit(task,payload):
                with tempfile.TemporaryDirectory() as folder:
                    file=Path(folder)/'review.json'
                    file.write_text(json.dumps(payload),encoding='utf-8')
                    return self.launch('curation-submit','--run',smart['run'],'--batch',
                                       str(task['task']['number']),str(file),'--begin-next')[0]
            duration=video['begin']['video']['duration']
            planning=submit(video,dict(
                decision=dict(recommendation='review',event='Synthetic clip',reason='Test pattern at 0s',
                              highlight=None,highlight_note='No distinct highlight in generated pattern'),
                selection=dict(retention=dict(mode='review',reason='Test pattern'),picks=[]),
                overview=dict(summary='Generated pattern',moments=[],
                              sections=[dict(at=0,end=duration,speed='normal',label='Pattern')])))
            self.assertEqual(planning['task']['requirement'],'events')
            event=dict(title='Test',summary='Generated fixtures',idea='Test patterns',scenes=[
                dict(title='Samples',numbers=planning['begin']['numbers'],advice='Synthetic test footage')])
            if planning['begin'].get('candidates'):
                event['related']=[dict(candidate=1,title='Pattern',advice='Companion test footage')]
            # A flagged proposal must leave this claim available for a corrected retry.
            if len(planning['begin']['numbers']) > 1:
                split = [dict(title=str(n), summary='One', idea='One',
                              scenes=[dict(title='Frame',numbers=[n],advice='One sample')])
                         for n in planning['begin']['numbers']]
                with self.assertRaisesRegex(AssertionError, 'boundary_review'):
                    submit(planning,dict(events=split))
                self.assertFalse((self.runtime/'event-map.json').exists())
            done=submit(planning,dict(events=[event]))
            self.assertTrue(done['may_finish'] and done['completed'])
            self.assertEqual(done['verification']['run'],smart['run'])
            self.assertEqual(done['verification']['pending_count'],0)
            import urllib.request
            with urllib.request.urlopen(w.service_url(self.runtime)+'workbench') as response:
                payload = json.load(response)
                self.assertFalse(payload['curating'])
                self.assertEqual(payload['review_summary']['videos']['grounded'], 1)
                self.assertEqual(payload['counts']['hold_videos'], 1)
                usage = payload['review_summary']['usage']
                self.assertEqual((usage['status'], usage['photos'], usage['videos']), ('estimated', 1, 1))
                self.assertEqual(usage['estimate']['unit'], 'total')
                self.assertGreaterEqual(usage['estimate']['images'], 2)
                self.assertGreater(usage['estimate']['value'], 0)

    @contextlib.contextmanager
    def local_server(self):
        w = self.w
        server = subprocess.Popen([sys.executable,'-B','app_v2.py','--no-open'],cwd=self.runtime,
                                  stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        try:
            for _ in range(100):
                if w.service_url(self.runtime):
                    break
                time.sleep(.1)
            self.assertTrue(w.service_url(self.runtime))
            yield
        finally:
            server.terminate()
            server.wait(timeout=10)

    def launch(self,*args):
        root = self.root
        job = subprocess.run([sys.executable,'-B','-X','utf8',str(SCRIPTS/'workspace.py'),
                              '--root',str(root),*args,'--no-open'],capture_output=True,
                             encoding='utf-8',check=False,timeout=120)
        self.assertEqual(job.returncode, 0, job.stderr+job.stdout)
        return json.loads(job.stdout),job.stderr

    def test_legacy_denial_stays_private_and_explains_an_idle_upgrade(self):
        inventory = self.runtime / 'scan-v5.json'
        message = str(PermissionError(1, 'private-tag', str(self.root)))
        inventory.write_text(json.dumps(dict(items=[], errors=[message], roots=[str(self.root)],
                                             status='awaiting_visual_review')), encoding='utf-8')
        self.state.update(status='blocked', rows={'scan': dict(done=0, total=0, status='running')})
        self.save()
        before = (inventory.read_bytes(), self.path.read_bytes())
        job = subprocess.run([sys.executable, '-B', str(SCRIPTS/'workspace.py'), '--root', str(self.root),
                              'curation-next', '--run', self.state['run']], capture_output=True, timeout=10)
        self.assertEqual(job.returncode, 0)
        report = json.loads(job.stdout)
        self.assertEqual(report['status'], 'blocked')
        self.assertIn('files', report['build']['reasons'])
        self.assertEqual(report['next_action'], dict(type='diagnose_blocker', reasons=['SCAN_ACCESS_DENIED']))
        self.assertEqual(report['scan_issue']['scope'], 'root')
        self.assertEqual(report['progress'], {})
        self.assertFalse(report['may_finish'])
        with zipfile.ZipFile(io.BytesIO(self.w.diagnostics.bundle(self.runtime))) as z:
            exported = b''.join(z.read(n) for n in z.namelist())
            self.assertEqual(json.loads(z.read('diagnosis.json'))['scan_issue'], report['scan_issue'])
            self.assertNotIn('counts', json.loads(z.read('run-summary.json')))
        for private in ('private-tag', self.root.name):
            self.assertNotIn(private.encode(), exported + job.stdout + job.stderr)
        self.assertEqual(before, (inventory.read_bytes(), self.path.read_bytes()))

    def test_partial_listing_does_not_publish_or_silently_skip(self):
        import os
        scan = self.c.workflow.scan
        nested = self.root / 'private-tag'
        nested.mkdir()
        (self.root/'visible.jpg').touch()
        (nested/'hidden.jpg').touch()
        saved = self.runtime/'scan-v5.json'
        saved.write_bytes(b'old inventory')
        original = os.scandir
        for path, number, scope in ((self.root, 1, 'root'), (nested, 13, 'subfolder')):
            def deny(folder):
                if not isinstance(folder, int) and Path(folder).name == path.name:
                    raise PermissionError(number, 'private-tag', str(path))
                return original(folder)
            with mock.patch.object(os, 'scandir', deny):
                with self.assertRaises(scan.scan_issue.Failure) as raised:
                    scan.scan([self.root], saved, self.runtime/'previews')
            self.assertEqual(raised.exception.issue, dict(code='SCAN_ACCESS_DENIED', operation='list_directory',
                                                         scope=scope, errno=number))
            self.assertNotIn('private-tag', str(raised.exception))
            self.assertEqual(saved.read_bytes(), b'old inventory')
        paths, errors = scan.inventory_paths([self.root])
        self.assertFalse(errors)
        self.assertEqual(len(paths), 2)

    def test_menu_one_recovers_legacy_and_denied_rescan_without_losing_claim(self):
        if sys.platform not in ('darwin', 'win32'):
            self.skipTest('Requires native media helpers')
        import urllib.request
        from test_v2_workbench import write_synthetic_jpeg
        self.w.deploy(self.w.runtime_for(self.root))
        self.state.update(status='blocked', audio=False)
        self.save()
        inventory = self.runtime/'scan-v5.json'
        legacy = dict(items=[], errors=[str(PermissionError(1, 'private-tag', str(self.root)))],
                      roots=[str(self.root)], total=0, done=0, status='awaiting_visual_review')
        inventory.write_text(json.dumps(legacy), encoding='utf-8')
        with self.local_server(), tempfile.TemporaryDirectory() as injection:
            def menu(fault=None):
                Path(injection, 'sitecustomize.py').write_text(
                    'import os,sys\n'
                    'def deny(op, args):\n'
                    '    if op == "os.scandir" and not isinstance(args[0], int) and '
                    'os.path.basename(args[0]) == ' + repr(fault) + ':\n'
                    '        raise PermissionError(13, "private-tag", args[0])\n'
                    'sys.addaudithook(deny)\n', encoding='utf-8')
                with mock.patch.dict('os.environ', PYTHONPATH=injection):
                    task = subprocess.run([sys.executable, '-B', 'scripts/workspace.py', '--root', str(self.root),
                                           'curate', '--menu', '1', '--begin-first', '--no-open'],
                                          cwd=SCRIPTS.parent, capture_output=True, timeout=120)
                self.assertNotIn(b'private-tag', task.stderr)
                return task.returncode, json.loads(task.stdout.splitlines()[-1])

            def get(route):
                with urllib.request.urlopen(self.w.service_url(self.runtime)+route, timeout=10) as response:
                    return json.load(response)

            code, blocked = menu(self.root.name)
            self.assertEqual(code, 1)
            self.assertEqual(blocked['scan_issue']['scope'], 'root')
            self.assertEqual(json.loads(inventory.read_bytes()), legacy)
            code, empty = menu()
            self.assertEqual(code, 1)
            self.assertEqual(empty['scan_issue']['code'], 'NO_REVIEWABLE_MEDIA')
            write_synthetic_jpeg(self.root/'blue.jpg', width=480, height=320, seed=1)
            code, first = menu()
            self.assertEqual(code, 0)
            self.assertEqual(first['task']['requirement'], 'photos')
            saved = inventory.read_bytes()
            prior = json.loads(self.path.read_bytes())
            (self.root/'private-tag').mkdir()
            code, denied = menu('private-tag')
            self.assertEqual(code, 1)
            issue = denied['scan_issue']
            self.assertEqual((issue['scope'], issue['errno']), ('subfolder', 13))
            for view in [get('workbench'), get('review-help'), get('curation-progress?run='+first['run']),
                         self.w.control.follow(self.runtime)]:
                self.assertEqual(view['scan_issue'], issue)
                self.assertNotIn('private-tag', json.dumps(view))
                self.assertNotIn('counts', view)
            self.assertEqual(saved, inventory.read_bytes())
            saved_state = json.loads(self.path.read_bytes())
            for key in ('run', 'claim', 'claimed', 'usage_record'):
                self.assertEqual(saved_state[key], prior[key])
            code, again = menu()
            self.assertEqual(code, 0)
            self.assertEqual(again['run'], first['run'])
            self.assertEqual(again['task']['number'], first['task']['number'])
            self.assertNotIn('scan_issue', again)
            with zipfile.ZipFile(io.BytesIO(self.w.diagnostics.bundle(self.runtime))) as z:
                diagnosis = json.loads(z.read('diagnosis.json'))
                self.assertIn('SCAN_ACCESS_DENIED', diagnosis['recovered'])
                self.assertNotIn('SCAN_ACCESS_DENIED', diagnosis['blockers'])
                self.assertNotIn(b'private-tag', b''.join(z.read(n) for n in z.namelist()))

    def test_photo_menu_reaches_matching_verification(self):
        if sys.platform not in ('darwin','win32'):
            self.skipTest('Requires native media helpers')
        from test_v2_workbench import write_synthetic_jpeg
        root = self.root
        self.w.deploy(self.w.runtime_for(root))
        self.path.unlink()
        write_synthetic_jpeg(root/'blue.jpg',width=480,height=320,seed=1)
        with self.local_server():
            first, _ = self.launch('curate','--menu','1','--begin-first')
            run = first['run']
            self.assertFalse(first['may_finish'])
            batch = str(first['task']['number'])
            with tempfile.TemporaryDirectory() as folder:
                decision = Path(folder)/'decision.json'
                decision.write_text(json.dumps({'decisions':[dict(numbers=[1],keep=True,
                                              reason='Single blue test swatch')]}), encoding='utf-8')
                finish, _ = self.launch('curation-submit','--run',run,'--batch',batch,
                                        str(decision),'--begin-next')
                replay, _ = self.launch('curation-submit','--run',run,'--batch',batch,
                                        str(decision),'--begin-next')
                self.assertTrue(replay['repeated'])
                self.assertEqual(replay['accepted_batch'],finish['accepted_batch'])
                self.assertEqual(replay['checkpoint']['submitted'],1)
            self.assertEqual(finish['task']['requirement'],'finish')
            self.assertFalse(finish['may_finish'])
            done, _ = self.launch('curation-submit','--run',run,'--batch',str(finish['task']['number']))
            done, _ = self.launch('curation-step','--run',run,'--begin','--follow')
            self.assertEqual(done['task']['requirement'], 'events')
            with tempfile.TemporaryDirectory() as folder:
                plan = Path(folder)/'plan.json'
                plan.write_text(json.dumps(dict(events=[dict(title='Test', summary='One blue tile', idea='Blue study', scenes=[
                    dict(title='Swatch',numbers=[1],advice='Single blue test swatch')])])), encoding='utf-8')
                done, _ = self.launch('curation-submit','--run',run,'--batch',str(done['task']['number']),
                                      str(plan),'--begin-next')
            if not done['completed']:
                self.assertEqual(done['task']['requirement'], 'finish')
                done, _ = self.launch('curation-submit','--run',run,'--batch',str(done['task']['number']))
            self.assertTrue(done['may_finish'] and done['completed'])
            self.assertEqual(done['verification']['run'], run)
            self.assertEqual(done['verification']['result'], 'passed')
            self.assertEqual(done['verification']['pending_count'],0)

    def test_stale_reviewer_cannot_submit_after_explicit_handoff(self):
        control = self.w.control
        s = self.state
        s.update(status='review', submitted=40, claimed=41, begun='old',
                 claim=dict(requirement='video',ids=['a']), remaining=dict(video=7,events=1))
        with mock.patch.dict('os.environ',PC_REVIEWER_ID='first-session'):
            control.contact(s,time.time())
        with mock.patch.dict('os.environ',PC_REVIEWER_ID='replacement'):
            with self.assertRaises(ValueError):
                control.authorize(s,True)
            s['review_contact'] -= 11*3600
            with self.assertRaises(ValueError):
                control.authorize(s)
            self.save()
            s.update(timing=dict(active='videos/video',since=s['review_contact'],totals={}))
            self.save()
            with zipfile.ZipFile(io.BytesIO(self.w.diagnostics.bundle(self.runtime))) as z:
                self.assertIn('MID_REVIEW_STALE',json.loads(z.read('diagnosis.json'))['codes'])
                totals = json.loads(z.read('timing-report.json'))
                self.assertAlmostEqual(totals['videos/video'],120,delta=1)
                self.assertAlmostEqual(totals['unconfirmed'],11*3600-120,delta=1)
                self.assertNotIn(s['review_owner'].encode(), b''.join(z.read(n) for n in z.namelist()))
                self.assertIsNone(json.loads(z.read('run-summary.json'))['host_ms']['inference_ms'])
            control.authorize(s,True)
            self.assertNotIn('begun',s)
            task = control.claim(self.runtime,s,dict(video=['a'],events=True))['task']
            self.assertTrue(task['repeated'])
            self.assertEqual(task['number'],41)
            control.contact(s,time.time())
        with mock.patch.dict('os.environ',PC_REVIEWER_ID='first-session'):
            with self.assertRaises(ValueError):
                control.authorize(s)

    def test_grid_preserves_reviewed_screenshot_cells_only(self):
        import workflow
        folder = self.runtime/'grids'
        folder.mkdir()
        entries = [dict(number=i+1,id=str(i),path=str(i)) for i in range(280)]
        (folder/'index.json').write_text(json.dumps(entries))
        for n in range(1,19):
            (folder/f'grid-{n:02d}.jpg').write_bytes(b'x')
        state = dict(items=[dict(v,kind='photo' if v['number']<=274 else 'screenshot',preview=True)
                            for v in entries],visually_reviewed=[str(i) for i in range(280)])
        self.assertTrue(workflow.grid_current(state,self.runtime))
        state['visually_reviewed'].pop()
        self.assertEqual(workflow.grid_issue(state,self.runtime),'cell_changed')
        state['visually_reviewed'].append('279')
        (folder/'grid-18.jpg').unlink()
        self.assertEqual(workflow.grid_issue(state,self.runtime),'page_missing')

    def test_preclaim_wait_recovery_and_actual_build(self):
        s = dict(timing=dict(totals={'photos/general':18005}))
        events = [dict(phase='photos',action='general',done=0,batch=0,elapsed_ms=2000,pending=5),
                  dict(phase='waiting',elapsed_ms=18002000,pending=5)]
        for _ in range(2):
            self.w.diagnostics.recover_wait(s,events)
        self.assertEqual(s['timing']['totals'],{'waiting':18000,'photos/general':5})
        self.w.deploy(self.w.runtime_for(self.root))
        self.assertFalse(self.w.build_status(self.runtime)['reasons'])
        (self.runtime/self.w.SHARED_ASSETS/'activity.js').write_text('stale')
        self.assertEqual(self.w.build_status(self.runtime)['reasons'],['files'])
        with self.local_server():
            with self.w.file_lock(self.runtime/'curation.lock'):
                with self.assertRaises(RuntimeError):
                    self.w.start(self.runtime,False,ensure_scan=False)
            self.w.idle_upgrade(self.runtime)
            self.assertIsNone(self.w.service_url(self.runtime))

    def test_cue_budget_and_permission(self):
        import curation_batch as batch
        import video_context as context
        ids=['a'*20,'b'*20]
        pending = dict(live_review=ids)
        self.path.unlink()
        self.w.control.set_audio(self.runtime,True)
        state = dict(run='test',status='review',claimed=1,remaining=dict(live_review=2),
                     audio=True,claim=self.w.control.batch_identity('live_review',ids,pending))
        entries = [dict(key='one',cues=[dict(text='example')]),dict(key='two',cues=[dict(text='x'*17000)])]
        with mock.patch.object(batch.vr,'HERE',self.runtime), mock.patch.object(batch.journal,'load',return_value={}), \
                mock.patch.object(context,'_pairs',return_value=[(dict(id=i),{}) for i in ids]), \
                mock.patch.object(context,'_cached_live',side_effect=entries):
            task,_,_,_=batch.resolve(state,1,lambda _:pending,describe=True)
        self.assertEqual(task['items'][0]['cues'],entries[0]['cues'])
        self.assertNotIn('context',task['items'][0])
        self.assertIn('context',task['items'][1])
        self.assertNotIn('cues',task['items'][1])
