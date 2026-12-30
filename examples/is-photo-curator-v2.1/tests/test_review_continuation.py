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
        # Run in-process with platform mocked to darwin (or win32 on Windows) so Linux CI exercises full coverage.
        platform_name = 'win32' if sys.platform == 'win32' else 'darwin'
        out, err = io.StringIO(), io.StringIO()
        with mock.patch.object(sys, 'platform', platform_name), \
             mock.patch.object(sys, 'argv', ['workspace.py', '--root', str(self.root),
                                             'curation-next', '--run', self.state['run']]), \
             contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = self.w.main()
        self.assertEqual(code, 0, err.getvalue())
        stdout_text, stderr_text = out.getvalue(), err.getvalue()
        report = json.loads(stdout_text)
        self.assertEqual(report['status'], 'blocked')
        self.assertIn('files', report['build']['reasons'])
        self.assertEqual(report['next_action']['type'], 'diagnose_blocker')
        self.assertEqual(report['next_action']['reasons'], ['SCAN_ACCESS_DENIED'])
        self.assertEqual(report['next_action']['command'], f"curate --menu 1 --run {self.state['run']} --begin-first")
        self.assertEqual(report['scan_issue']['scope'], 'root')
        self.assertEqual(report['progress'], {})
        self.assertFalse(report['may_finish'])
        with zipfile.ZipFile(io.BytesIO(self.w.diagnostics.bundle(self.runtime))) as z:
            exported = b''.join(z.read(n) for n in z.namelist())
            self.assertEqual(json.loads(z.read('diagnosis.json'))['scan_issue'], report['scan_issue'])
            self.assertNotIn('counts', json.loads(z.read('run-summary.json')))
        for private in ('private-tag', self.root.name):
            self.assertNotIn(private.encode(), exported + stdout_text.encode() + stderr_text.encode())
        self.assertEqual(before, (inventory.read_bytes(), self.path.read_bytes()))

    def test_membership_respects_cleanup_links_and_standalone_scope(self):
        scan = self.c.workflow.scan
        path = self.root/'visible.mp4'
        path.write_bytes(b'clip')
        archived = self.root/'待清理'
        archived.mkdir()
        (archived/'removed.jpg').touch()
        if sys.platform != 'win32':
            (self.root/'alias.mp4').symlink_to(path)
            (self.root/'archive-link').symlink_to(archived, target_is_directory=True)
        video = dict(path=str(path), sha256=scan.fingerprint(path))
        removed = dict(path=str(self.root/'removed.jpg'), cleared=True)
        self.assertTrue(scan.inventory_current(self.root, [video, removed]))
        self.assertFalse(scan.inventory_current(self.root, [video, video]))
        (self.root/'visible.jpg').touch()
        self.assertFalse(scan.inventory_current(self.root, [video]))
        self.assertTrue(scan.inventory_current(self.root, [video], standalone=True))
        (self.root/'extra.mov').touch()
        self.assertFalse(scan.inventory_current(self.root, [video], standalone=True))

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

    def assert_immediate_takeover(self, payload, message):
        # A run ID or the elapsed contact age may contain the digits 15.
        self.assertEqual(payload['next_action']['type'], 'confirm_takeover')
        self.assertIn('immediate', payload['instruction'].lower())
        self.assertNotRegex(message + ' ' + payload['instruction'],
                            r'(?i)(?:15\s*-?\s*(?:min|分钟)|900\s*-?\s*(?:sec|秒))')

    def test_stale_reviewer_cannot_submit_after_explicit_handoff(self):
        control = self.w.control
        s = self.state
        s.update(run='sample15', status='review', submitted=40, claimed=41, begun='old', counts=dict(photos=50, videos=7),
                 claim=dict(requirement='video',ids=['a']), remaining=dict(video=7,events=1))
        with mock.patch.dict('os.environ',PC_REVIEWER_ID='first-session'):
            control.contact(s,time.time())
            self.assertEqual(s['owner_epoch'], 1)
        with mock.patch.dict('os.environ',PC_REVIEWER_ID='replacement'):
            # Rule B: without --take-over, returns structured TakeoverRequired with saved progress (no 15-min wait).
            with self.assertRaises(control.TakeoverRequired) as req:
                control.authorize(s)
            self.assertEqual(req.exception.payload['status'], 'takeover_required')
            self.assertEqual(req.exception.payload['code'], 'TAKEOVER_REQUIRED')
            self.assertEqual(req.exception.payload['saved_progress']['submitted_batches'], 40)
            self.assert_immediate_takeover(req.exception.payload, str(req.exception))
            self.assertNotIn('first-session', json.dumps(req.exception.payload))
            # Check MID_REVIEW_STALE diagnostics telemetry remains accurate when contact ages.
            s['review_contact'] -= 11*3600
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
            # Stateless --take-over succeeds immediately (0s wait) even with fresh contact timestamp.
            s['review_contact'] = time.time()
            self.assertTrue(control.authorize(s, True))
            self.assertEqual(s['owner_epoch'], 2)
            self.assertEqual(s['takeovers'], 1)
            self.assertNotIn('begun',s)
            task = control.claim(self.runtime,s,dict(video=['a'],events=True))['task']
            self.assertTrue(task['repeated'])
            self.assertEqual(task['number'],41)
            control.contact(s,time.time())
            self.save()
        # Rule C: old Session 1 is immediately fenced out with OwnerSuperseded on both authorize() and follow().
        with mock.patch.dict('os.environ',PC_REVIEWER_ID='first-session'):
            with self.assertRaises(control.OwnerSuperseded) as sup:
                control.authorize(s)
            self.assertEqual(sup.exception.payload['status'], 'owner_superseded')
            self.assertEqual(sup.exception.payload['code'], 'OWNER_SUPERSEDED')
            self.assertEqual(sup.exception.payload['next_action'], dict(type='stop_superseded'))
            self.assertEqual(sup.exception.payload['owner_epoch'], 2)
            follow_report = control.follow(self.runtime, expected=s['run'])
            self.assertEqual(follow_report['status'], 'owner_superseded')
            self.assertFalse(follow_report['may_finish'])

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

    def test_stateless_takeover_rules_a_b_c_and_restart_fresh_end_to_end(self):
        if sys.platform not in ('darwin', 'win32'):
            self.skipTest('Requires native media helpers')
        import os
        from test_v2_workbench import write_synthetic_jpeg
        root = self.root
        w = self.w
        w.deploy(w.runtime_for(root))
        self.path.unlink()
        write_synthetic_jpeg(root / 'p1.jpg', width=480, height=320, seed=1)
        write_synthetic_jpeg(root / 'p2.jpg', width=480, height=320, seed=2)

        def run_cli(session_id, *args):
            env = dict(os.environ)
            env.pop('CODEX_THREAD_ID', None)
            if session_id is None:
                env.pop('PC_REVIEWER_ID', None)
            else:
                env['PC_REVIEWER_ID'] = session_id
            job = subprocess.run(
                [sys.executable, '-B', '-X', 'utf8', str(SCRIPTS / 'workspace.py'),
                 '--root', str(root), *args],
                capture_output=True, encoding='utf-8', env=env, timeout=120,
            )
            payload = json.loads(job.stdout.splitlines()[-1]) if job.stdout.strip() else {}
            return job.returncode, payload, job.stderr

        # Rule A: unstarted scan-blocked run owned by session-a auto-recovers immediately from anonymous/other session.
        self.state.update(status='blocked', submitted=0, counts={}, rows={},
                          scan_issue=dict(code='SCAN_ACCESS_DENIED', operation='list_directory', scope='root', errno=1))
        with mock.patch.dict('os.environ', PC_REVIEWER_ID='session-a'):
            self.state['review_owner'] = w.control.reviewer(self.state)
            self.state['owner_epoch'] = 1
        self.save()
        with self.local_server():
            code, recovered, err = run_cli('session-1', 'curate', '--menu', '1', '--begin-first', '--no-open')
            self.assertEqual(code, 0, err)
            self.assertEqual(recovered['task']['requirement'], 'photos')
            self.assertEqual(recovered['checkpoint']['owner_epoch'], 2)
            run1 = recovered['run']
            # Prior owner session-a was fenced by Rule A auto-recovery.
            code, sa_next, _ = run_cli('session-a', 'curation-next', '--run', run1)
            self.assertEqual(code, 0)
            self.assertEqual(sa_next['status'], 'owner_superseded')
            # Same session auto-resumes immediately with no takeover prompt.
            code, same_res, err = run_cli('session-1', 'curation-step', '--run', run1, '--begin', '--follow', '--no-open')
            self.assertEqual(code, 0, err)
            self.assertEqual(same_res['task']['number'], recovered['task']['number'])
            # Session 1 submits batch 1 (photos) so saved progress > 0 exists.
            with tempfile.TemporaryDirectory() as td:
                dec = Path(td) / 'dec.json'
                dec.write_text(json.dumps({'decisions': [
                    dict(numbers=[1], keep=True, reason='Clear swatch 1'),
                    dict(numbers=[2], keep=False, reason='Test discard 2'),
                ]}), encoding='utf-8')
                code, after_s1, err = run_cli('session-1', 'curation-submit', '--run', run1, '--batch',
                                              str(recovered['task']['number']), str(dec), '--begin-next', '--no-open')
            self.assertEqual(code, 0, err)
            self.assertEqual(after_s1['checkpoint']['submitted'], 1)
            # Simulate manual user keep/reject choices in scan-v5.json.
            inv_path = self.runtime / 'scan-v5.json'
            inv = json.loads(inv_path.read_text(encoding='utf-8'))
            photos = sorted([i for i in inv['items'] if i['kind'] == 'photo'], key=lambda x: x['path'])
            photos[0].update(selection=False, user_modified=True)
            photos[1].update(user_hold=True, selection=True)
            inv_path.write_text(json.dumps(inv, ensure_ascii=False), encoding='utf-8')

            # Rule B without --take-over: Session 2 gets structured takeover_required with saved_progress, zero 15-min wait.
            code, prompt_payload, err = run_cli('session-2', 'curate', '--menu', '1', '--begin-first', '--no-open')
            self.assertEqual(code, 1)
            self.assertEqual(prompt_payload['status'], 'takeover_required')
            self.assertEqual(prompt_payload['code'], 'TAKEOVER_REQUIRED')
            self.assertEqual(prompt_payload['saved_progress']['submitted_batches'], 1)
            self.assertEqual(prompt_payload['saved_progress']['photos_reviewed'], 2)
            self.assertEqual(prompt_payload['saved_progress']['photos_total'], 2)
            self.assertEqual(prompt_payload['next_action']['default_option'], 'resume')
            self.assertIn('--take-over', prompt_payload['next_action']['resume_command'])
            self.assertIn('--restart-fresh', prompt_payload['next_action']['restart_fresh_command'])
            self.assert_immediate_takeover(prompt_payload, err)
            self.assertNotIn('session-1', err + json.dumps(prompt_payload))

            # Rule B with --take-over (default resume): succeeds immediately (0s wait), increments owner_epoch, preserves progress & manual choices.
            code, resumed, err = run_cli('session-2', 'curate', '--menu', '1', '--run', run1,
                                         '--begin-first', '--take-over', '--no-open')
            self.assertEqual(code, 0, err)
            self.assertEqual(resumed['run'], run1)
            self.assertEqual(resumed['checkpoint']['owner_epoch'], 3)
            self.assertEqual(resumed['checkpoint']['submitted'], 1)
            self.assertEqual(resumed['task']['requirement'], 'finish')
            inv_after_resume = json.loads(inv_path.read_text(encoding='utf-8'))
            p_after = sorted([i for i in inv_after_resume['items'] if i['kind'] == 'photo'], key=lambda x: x['path'])
            self.assertTrue(p_after[0]['user_modified'] and p_after[0]['selection'] is False)
            self.assertTrue(p_after[1]['user_hold'])

            # Rule C: old Session 1 is fenced out on curation-next, curation-step, curation-submit, and open-curated.
            before_state = self.path.read_bytes()
            code, s1_next, _ = run_cli('session-1', 'curation-next', '--run', run1)
            self.assertEqual(code, 0)
            self.assertEqual(s1_next['status'], 'owner_superseded')
            self.assertEqual(s1_next['next_action']['type'], 'stop_superseded')
            code, s1_step, _ = run_cli('session-1', 'curation-step', '--run', run1, '--begin', '--no-open')
            self.assertEqual(code, 1)
            self.assertEqual(s1_step['status'], 'owner_superseded')
            code, s1_submit, _ = run_cli('session-1', 'curation-submit', '--run', run1, '--batch',
                                         str(resumed['task']['number']), '--no-open')
            self.assertEqual(code, 1)
            self.assertEqual(s1_submit['status'], 'owner_superseded')
            code, s1_open, _ = run_cli('session-1', 'open-curated', '--no-open')
            self.assertEqual(code, 1)
            self.assertEqual(s1_open['status'], 'owner_superseded')
            self.assertEqual(self.path.read_bytes(), before_state)

            # Rule B opt-in --restart-fresh: Session 3 takes over, bumps owner_epoch to 4, resets AI judgments, preserves manual choices.
            code, fresh_res, err = run_cli('session-3', 'curate', '--menu', '1', '--run', run1,
                                           '--begin-first', '--take-over', '--restart-fresh', '--no-open')
            self.assertEqual(code, 0, err)
            self.assertNotEqual(fresh_res['run'], run1)
            self.assertEqual(fresh_res['checkpoint']['owner_epoch'], 4)
            self.assertEqual(fresh_res['checkpoint']['submitted'], 0)
            self.assertEqual(fresh_res['task']['requirement'], 'photos')
            self.assertEqual(len(fresh_res['task']['ids']), 2)
            inv_after_fresh = json.loads(inv_path.read_text(encoding='utf-8'))
            self.assertFalse(inv_after_fresh.get('analysis_complete'))
            p_fresh = sorted([i for i in inv_after_fresh['items'] if i['kind'] == 'photo'], key=lambda x: x['path'])
            self.assertIsNone(p_fresh[0]['recommendation'])
            self.assertIsNone(p_fresh[1]['recommendation'])
            self.assertTrue(p_fresh[0]['user_modified'] and p_fresh[0]['selection'] is False)
            self.assertTrue(p_fresh[1]['user_hold'])
            # Session 2 (previous owner) is now fenced out even across the new run ID!
            code, s2_next, _ = run_cli('session-2', 'curation-next', '--run', run1)
            self.assertEqual(code, 0)
            self.assertEqual(s2_next['status'], 'owner_superseded')
            code, s2_open, _ = run_cli('session-2', 'open-curated', '--no-open')
            self.assertEqual(code, 1)
            self.assertEqual(s2_open['status'], 'owner_superseded')

    def test_issue_425_preflight_denial_and_stale_restricted_server_auto_restart(self):
        if sys.platform not in ('darwin', 'win32'):
            self.skipTest('Requires native media helpers')
        import os
        import urllib.request
        from test_v2_workbench import write_synthetic_jpeg
        root = self.root
        w = self.w
        write_synthetic_jpeg(root / 'photo.jpg', width=480, height=320, seed=7)
        self.path.unlink()

        def stop_any_server():
            try:
                if w.service_url(self.runtime):
                    w.idle_upgrade(self.runtime, allow_unreadable_server=True)
            except Exception:
                pass
            pid = w._LAST_SERVER_PID.pop(str(self.runtime), None)
            if pid:
                try:
                    os.kill(pid, 15)
                except OSError:
                    pass

        self.addCleanup(stop_any_server)

        with tempfile.TemporaryDirectory() as injection:
            Path(injection, 'sitecustomize.py').write_text(
                'import os, sys\n'
                'def deny(op, args):\n'
                '    if op == "os.scandir" and not isinstance(args[0], int) and '
                'os.path.basename(args[0]) == ' + repr(root.name) + ':\n'
                '        raise PermissionError(1, "private-tcc-tag", args[0])\n'
                'sys.addaudithook(deny)\n',
                encoding='utf-8',
            )
            env_a = dict(os.environ, PYTHONPATH=injection, PC_REVIEWER_ID='process-a')
            env_a.pop('CODEX_THREAD_ID', None)
            env_b = dict(os.environ, PC_REVIEWER_ID='process-b')
            env_b.pop('PYTHONPATH', None)
            env_b.pop('CODEX_THREAD_ID', None)

            # 1. Fresh denied Process A: preflight blocks before spawning app_v2.py (service.url absent, no scan-v5.json).
            job_a = subprocess.run(
                [sys.executable, '-B', '-X', 'utf8', str(SCRIPTS / 'workspace.py'),
                 '--root', str(root), 'curate', '--menu', '1', '--begin-first', '--no-open'],
                capture_output=True, encoding='utf-8', env=env_a, timeout=60,
            )
            self.assertEqual(job_a.returncode, 1)
            report_a = json.loads(job_a.stdout.splitlines()[-1])
            self.assertEqual(report_a['status'], 'blocked')
            self.assertEqual(report_a['scan_issue']['code'], 'SCAN_ACCESS_DENIED')
            self.assertEqual(report_a['scan_issue']['scope'], 'root')
            self.assertFalse((self.runtime / 'service.url').exists())
            self.assertFalse((self.runtime / 'scan-v5.json').exists())
            self.assertNotIn('private-tcc-tag', job_a.stdout + job_a.stderr)

            # 2. Simulate stale TCC-restricted app_v2.py + legacy 9f6d742 scan-v5.json + blocked progress owned by Process A.
            w.deploy(w.runtime_for(root))
            for mode in ('curation-step', 'curate'):
                stop_any_server()
                restricted_srv = subprocess.Popen(
                    [sys.executable, '-B', 'app_v2.py', '--no-open'],
                    cwd=self.runtime, env=env_a, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                )
                try:
                    for _ in range(100):
                        if w.service_url(self.runtime):
                            break
                        time.sleep(0.05)
                    old_url, old_health = w._service_health(self.runtime)
                    self.assertIsNotNone(old_url)
                    self.assertIs(old_health.get('root_readable'), False)

                    run_id = 'legacy425' + ('1' if mode == 'curation-step' else '2')
                    legacy_inv = dict(
                        items=[], total=0, done=0, status='awaiting_visual_review',
                        roots=[str(root)],
                        errors=[str(PermissionError(1, 'private-tcc-tag', str(root)))],
                    )
                    (self.runtime / 'scan-v5.json').write_text(json.dumps(legacy_inv), encoding='utf-8')
                    with mock.patch.dict('os.environ', PC_REVIEWER_ID='process-a'):
                        owner_a = w.control.reviewer(dict(run=run_id))
                    self.state = dict(
                        run=run_id, status='blocked', desk='unified', scope='all', audio=False,
                        rows={}, started=time.time(), updated=time.time(), counts={},
                        review_owner=owner_a, review_contact=time.time(),
                    )
                    self.save()

                    # curation-next surfaces structured blocker + actionable command, privacy-safe.
                    chk = subprocess.run(
                        [sys.executable, '-B', str(SCRIPTS / 'workspace.py'),
                         '--root', str(root), 'curation-next', '--run', run_id],
                        capture_output=True, encoding='utf-8', env=env_b, timeout=30,
                    )
                    self.assertEqual(chk.returncode, 0, chk.stderr)
                    chk_data = json.loads(chk.stdout)
                    self.assertEqual(chk_data['status'], 'blocked')
                    self.assertEqual(chk_data['next_action']['reasons'], ['SCAN_ACCESS_DENIED'])
                    self.assertIn(run_id, chk_data['next_action']['command'])
                    self.assertNotIn('private-tcc-tag', chk.stdout + chk.stderr)

                    # Authorized Process B recovers immediately (0s wait), bouncing restricted app_v2.py to a readable PID.
                    cmd = (['curation-step', '--run', run_id, '--begin', '--follow', '--take-over', '--no-open']
                           if mode == 'curation-step'
                           else ['curate', '--menu', '1', '--run', run_id, '--begin-first', '--take-over', '--no-open'])
                    job_b = subprocess.run(
                        [sys.executable, '-B', '-X', 'utf8', str(SCRIPTS / 'workspace.py'),
                         '--root', str(root), *cmd],
                        capture_output=True, encoding='utf-8', env=env_b, timeout=120,
                    )
                    self.assertEqual(job_b.returncode, 0, job_b.stderr + job_b.stdout)
                    recovered = json.loads(job_b.stdout.splitlines()[-1])
                    self.assertEqual(recovered['task']['requirement'], 'photos')
                    self.assertNotIn('scan_issue', recovered)
                    # Old restricted server process must have exited cleanly via upgrade.request.
                    self.assertIsNotNone(restricted_srv.wait(timeout=10))
                    new_url, new_health = w._service_health(self.runtime)
                    self.assertIsNotNone(new_url)
                    self.assertNotEqual(new_url, old_url)
                    self.assertIs(new_health.get('root_readable'), True)
                    rebuilt = json.loads((self.runtime / 'scan-v5.json').read_text(encoding='utf-8'))
                    self.assertEqual(rebuilt['errors'], [])
                    self.assertEqual(len(rebuilt['items']), 1)
                    with zipfile.ZipFile(io.BytesIO(w.diagnostics.bundle(self.runtime))) as z:
                        diag = json.loads(z.read('diagnosis.json'))
                        self.assertIn('SCAN_ACCESS_DENIED', diag['recovered'])
                finally:
                    if restricted_srv.poll() is None:
                        restricted_srv.terminate()
                        restricted_srv.wait(timeout=5)
                    stop_any_server()

            # 3. Manual `workspace.py scan` escape hatch repairs legacy failed scan-v5.json without deadlocking.
            legacy_inv = dict(
                items=[], total=0, done=0, status='awaiting_visual_review',
                roots=[str(root)],
                errors=[str(PermissionError(1, 'private-tcc-tag', str(root)))],
            )
            (self.runtime / 'scan-v5.json').write_text(json.dumps(legacy_inv), encoding='utf-8')
            self.state = dict(
                run='legacy425scan', status='blocked', desk='unified', scope='all', audio=False,
                rows={}, started=time.time(), updated=time.time(), counts={},
            )
            self.save()
            scan_job = subprocess.run(
                [sys.executable, '-B', '-X', 'utf8', str(SCRIPTS / 'workspace.py'), '--root', str(root), 'scan'],
                capture_output=True, encoding='utf-8', env=env_b, timeout=120,
            )
            self.assertEqual(scan_job.returncode, 0, scan_job.stderr + scan_job.stdout)
            repaired = json.loads((self.runtime / 'scan-v5.json').read_text(encoding='utf-8'))
            self.assertEqual(repaired['errors'], [])
            self.assertEqual(len(repaired['items']), 1)

    def test_mid_review_unreadable_subfolder_blocks_open_curated_completion(self):
        import os
        c = self.c
        sub = self.root / 'private-sub'
        sub.mkdir()
        photo = self.root / 'only.jpg'
        photo.write_bytes(b'jpeg-data')
        st = photo.stat()
        pid = 'a' * 20
        (self.runtime / 'previews').mkdir(exist_ok=True)
        (self.runtime / 'previews' / f'{pid}.jpg').write_bytes(b'preview')
        inv_path = self.runtime / 'scan-v5.json'
        inv = dict(
            version=2, status='awaiting_visual_review', roots=[str(self.root)], errors=[],
            analysis_complete=True, review_strength='smart', desired_strength='smart',
            items=[dict(
                id=pid, path=str(photo), root=str(self.root), kind='photo',
                size=st.st_size, mtime_ns=st.st_mtime_ns,
                recommendation=True, selection=True, reason='Sharp test frame',
                preview=str(self.runtime / 'previews' / f'{pid}.jpg'),
            )],
            groups=[], candidate_groups=[],
        )
        inv_path.write_text(json.dumps(inv), encoding='utf-8')
        # Also write matching event-map so ordinary Menu 1 has 0 pending items.
        media, _ = c.events.catalog(inv)
        plan_path = self.runtime / 'event-map.json'
        plan_path.write_text(json.dumps(dict(
            inventory=c.events.digest(media),
            events=[dict(title='Test', summary='One photo', idea='Test', scenes=[
                dict(title='S1', items=[pid], advice='Keep'),
            ])],
        )), encoding='utf-8')
        state = dict(run='ordinary01', status='checking', scope='all', desk='unified', audio=False,
                     rows={}, counts={}, started=time.time(), updated=time.time())
        orig_scandir = os.scandir

        def deny_sub(folder):
            if not isinstance(folder, int) and Path(folder).name == 'private-sub':
                raise PermissionError(13, 'private-sub', str(sub))
            return orig_scandir(folder)

        with mock.patch.object(c, 'HERE', self.runtime), mock.patch.object(c, 'STATE', self.path), \
             mock.patch.object(c.vr, 'HERE', self.runtime), mock.patch.object(c.vr, 'PHOTO_STATE', inv_path), \
             mock.patch.object(c.vr, 'STATE', self.runtime / 'video-review.json'), \
             mock.patch.object(c.events, 'PLAN', plan_path), \
             mock.patch.object(c.workflow, 'HERE', self.runtime), \
             mock.patch.object(os, 'scandir', deny_sub):
            with self.assertRaises(c.scan_issue.Failure) as raised:
                c.inspect(state, final=True)
            self.assertEqual(raised.exception.issue['code'], 'SCAN_ACCESS_DENIED')
            self.assertEqual(raised.exception.issue['scope'], 'subfolder')
            self.assertNotEqual(state.get('status'), 'ready')
            self.assertNotIn('verification', state)

    def test_staged_preview_cache_preserves_previews_and_state_on_late_read_failure(self):
        if sys.platform not in ('darwin', 'win32'):
            self.skipTest('Requires native media helpers')
        from test_v2_workbench import write_synthetic_jpeg
        w = self.w
        w.deploy(w.runtime_for(self.root))
        p_a = self.root / 'a.jpg'
        p_b = self.root / 'b.jpg'
        write_synthetic_jpeg(p_a, width=320, height=240, seed=11)
        write_synthetic_jpeg(p_b, width=320, height=240, seed=22)

        import workflow
        import scan as scan_mod
        with mock.patch.object(workflow, 'HERE', self.runtime), \
             mock.patch.object(workflow, 'STATE', self.runtime / 'scan-v5.json'), \
             mock.patch.object(scan_mod, 'HERE', self.runtime):
            workflow.scan_workspace(posters=False)
            inv_path = self.runtime / 'scan-v5.json'
            inv_before = inv_path.read_bytes()
            items = {Path(i['path']).name: i for i in json.loads(inv_before)['items']}
            prev_a = self.runtime / 'previews' / (items['a.jpg']['id'] + '.jpg')
            prev_b = self.runtime / 'previews' / (items['b.jpg']['id'] + '.jpg')
            bytes_a = prev_a.read_bytes()
            bytes_b = prev_b.read_bytes()
            grids_dir = self.runtime / 'grids'
            grids_dir.mkdir(exist_ok=True)
            grid_index = grids_dir / 'index.json'
            grid_index.write_text('[{"number":1}]', encoding='utf-8')
            grid_before = grid_index.read_bytes()

            # Modify BOTH a.jpg and b.jpg so rescan renders a.jpg first, then hits EACCES reading b.jpg.
            write_synthetic_jpeg(p_a, width=480, height=320, seed=33)
            write_synthetic_jpeg(p_b, width=480, height=320, seed=44)
            orig_fp = scan_mod.fingerprint

            def fail_b(path):
                if Path(path).name == 'b.jpg':
                    raise PermissionError(13, 'private-b', str(path))
                return orig_fp(path)

            with mock.patch.object(scan_mod, 'fingerprint', fail_b):
                with self.assertRaises(scan_mod.scan_issue.Failure) as raised:
                    workflow.scan_workspace(posters=False)

            self.assertEqual(raised.exception.issue, dict(
                code='SCAN_ACCESS_DENIED', operation='read', scope='entry', errno=13,
            ))
            # scan-v5.json, both live previews, and grids/index.json must be byte-for-byte unchanged!
            self.assertEqual(inv_path.read_bytes(), inv_before)
            self.assertEqual(prev_a.read_bytes(), bytes_a)
            self.assertEqual(prev_b.read_bytes(), bytes_b)
            self.assertEqual(grid_index.read_bytes(), grid_before)
            # Staging temp directory must be cleaned up.
            self.assertEqual(list(self.runtime.glob('.previews.pending-*')), [])

    def test_directory_stat_oserror_aborts_without_dropping_subtree_or_resetting_manual_choices(self):
        import os
        scan_mod = self.c.workflow.scan
        sub = self.root / 'family-trip'
        sub.mkdir()
        root_photo = self.root / 'root.jpg'
        sub_photo = sub / 'keep.jpg'
        root_photo.write_bytes(b'root')
        sub_photo.write_bytes(b'sub')
        saved = self.runtime / 'scan-v5.json'
        previous = dict(
            version=2, status='awaiting_visual_review', roots=[str(self.root)], errors=[],
            items=[
                dict(id='1' * 20, path=str(root_photo), root=str(self.root), kind='photo',
                     size=4, mtime_ns=root_photo.stat().st_mtime_ns, selection=True, recommendation=True),
                dict(id='2' * 20, path=str(sub_photo), root=str(self.root), kind='photo',
                     size=3, mtime_ns=sub_photo.stat().st_mtime_ns,
                     selection=False, user_modified=True, recommendation=True),
            ],
            groups=[],
        )
        saved.write_text(json.dumps(previous), encoding='utf-8')
        before = saved.read_bytes()

        class FailingDirEntry:
            def __init__(self, inner):
                self._inner = inner
                self.name = inner.name
                self.path = inner.path

            def is_dir(self, *, follow_symlinks=True):
                return self._inner.is_dir(follow_symlinks=follow_symlinks)

            def stat(self, *, follow_symlinks=True):
                if self.name == 'family-trip':
                    raise PermissionError(13, 'private-sub', self.path)
                return self._inner.stat(follow_symlinks=follow_symlinks)

        class WrappedScanDir:
            def __init__(self, it):
                self._it = it

            def __enter__(self):
                self._entries = [FailingDirEntry(e) for e in self._it.__enter__()]
                return iter(self._entries)

            def __exit__(self, *exc):
                return self._it.__exit__(*exc)

        orig_scandir = os.scandir

        def wrapped_scandir(path):
            return WrappedScanDir(orig_scandir(path))

        with mock.patch.object(os, 'scandir', wrapped_scandir):
            paths, errors = scan_mod.inventory_paths([self.root])
            self.assertEqual(errors, [dict(code='SCAN_ACCESS_DENIED', operation='stat', scope='entry', errno=13)])
            with self.assertRaises(scan_mod.scan_issue.Failure) as raised:
                scan_mod.scan([self.root], saved, self.runtime / 'previews', previous=previous)
            self.assertEqual(raised.exception.issue, dict(
                code='SCAN_ACCESS_DENIED', operation='stat', scope='entry', errno=13,
            ))
        # Saved inventory, subtree item, and manual user_modified/selection=False are completely preserved.
        self.assertEqual(saved.read_bytes(), before)
        reloaded = json.loads(saved.read_text(encoding='utf-8'))
        sub_item = next(i for i in reloaded['items'] if i['path'] == str(sub_photo))
        self.assertTrue(sub_item['user_modified'])
        self.assertIs(sub_item['selection'], False)

    def test_superseded_and_unauthorized_preflight_never_mutate_state_or_spawn_daemon(self):
        if sys.platform not in ('darwin', 'win32'):
            self.skipTest('Requires native media helpers')
        import os
        from test_v2_workbench import write_synthetic_jpeg
        root = self.root
        w = self.w
        w.deploy(w.runtime_for(root))
        write_synthetic_jpeg(root / 'p1.jpg', width=320, height=240, seed=1)

        def stop_any_server():
            try:
                if w.service_url(self.runtime):
                    w.idle_upgrade(self.runtime, allow_unreadable_server=True)
            except Exception:
                pass
        self.addCleanup(stop_any_server)

        with tempfile.TemporaryDirectory() as injection:
            Path(injection, 'sitecustomize.py').write_text(
                'import os, sys\n'
                'def deny(op, args):\n'
                '    if op == "os.scandir" and not isinstance(args[0], int) and '
                'os.path.basename(args[0]) == ' + repr(root.name) + ':\n'
                '        raise PermissionError(1, "private-tcc", args[0])\n'
                'sys.addaudithook(deny)\n',
                encoding='utf-8',
            )

            def run_cli(session_id, *args, deny_root=False):
                env = dict(os.environ)
                env.pop('CODEX_THREAD_ID', None)
                env['PC_REVIEWER_ID'] = session_id
                if deny_root:
                    env['PYTHONPATH'] = injection
                else:
                    env.pop('PYTHONPATH', None)
                job = subprocess.run(
                    [sys.executable, '-B', '-X', 'utf8', str(SCRIPTS / 'workspace.py'),
                     '--root', str(root), *args],
                    capture_output=True, encoding='utf-8', env=env, timeout=60,
                )
                payload = json.loads(job.stdout.splitlines()[-1]) if job.stdout.strip() else {}
                return job.returncode, payload, job.stderr

            # Build Session 2 active review (owner_epoch=2, session-1 superseded, submitted=1), NO server running.
            run_id = 'active02'
            with mock.patch.dict('os.environ', PC_REVIEWER_ID='session-1'):
                owner1 = w.control.reviewer(dict(run=run_id))
            with mock.patch.dict('os.environ', PC_REVIEWER_ID='session-2'):
                owner2 = w.control.reviewer(dict(run=run_id))
            self.state = dict(
                run=run_id, status='review', desk='unified', scope='all', audio=False,
                submitted=1, claimed=2, claim=dict(requirement='finish', ids=[]),
                counts=dict(photos=1), rows={}, started=time.time(), updated=time.time(),
                review_owner=owner2, owner_epoch=2,
                superseded_owners=[dict(run=run_id, owner=owner1)],
                runtime_sha256=w.revision(),
            )
            self.save()
            (self.runtime / 'service.url').unlink(missing_ok=True)
            before_active = self.path.read_bytes()

            # 2a: Superseded TCC-denied Session 1 calling open-curated must NOT mutate Session 2's active review or spawn daemon.
            code, res_2a, _ = run_cli('session-1', 'open-curated', '--no-open', deny_root=True)
            self.assertEqual(code, 1)
            self.assertEqual(res_2a['status'], 'owner_superseded')
            self.assertEqual(self.path.read_bytes(), before_active)
            self.assertFalse((self.runtime / 'service.url').exists())

            # 2b: Unauthorized TCC-denied Session 3 calling curate (and curation-status) gets TAKEOVER_REQUIRED with zero mutation.
            for cmd in (['curate', '--menu', '1', '--begin-first', '--no-open'], ['curation-status']):
                code, res_2b, _ = run_cli('session-3', *cmd, deny_root=True)
                self.assertEqual(code, 1)
                self.assertEqual(res_2b['status'], 'takeover_required')
                self.assertEqual(res_2b['code'], 'TAKEOVER_REQUIRED')
                self.assertEqual(self.path.read_bytes(), before_active)
                self.assertFalse((self.runtime / 'service.url').exists())

            # 2c: Superseded readable Session 1 calling open-curated when server is stopped must NOT spawn app_v2.py.
            code, res_2c, _ = run_cli('session-1', 'open-curated', '--no-open', deny_root=False)
            self.assertEqual(code, 1)
            self.assertEqual(res_2c['status'], 'owner_superseded')
            self.assertEqual(self.path.read_bytes(), before_active)
            self.assertFalse((self.runtime / 'service.url').exists())

            # 2g: Superseded TCC-denied Session 1 calling open-curated against verified ready run must NOT wipe verification.
            self.state.update(
                status='ready', remaining={}, claim=None,
                verification=dict(run=run_id, result='passed', pending_count=0, verified_at=time.time()),
            )
            self.save()
            before_ready = self.path.read_bytes()
            code, res_2g, _ = run_cli('session-1', 'open-curated', '--no-open', deny_root=True)
            self.assertEqual(code, 1)
            self.assertEqual(res_2g['status'], 'owner_superseded')
            self.assertEqual(self.path.read_bytes(), before_ready)
            reloaded = json.loads(self.path.read_text(encoding='utf-8'))
            self.assertEqual(reloaded['status'], 'ready')
            self.assertEqual(reloaded['verification']['result'], 'passed')
            self.assertFalse((self.runtime / 'service.url').exists())

    def test_rule_a_zero_submitted_auto_recovers_and_fences_old_owner(self):
        if sys.platform not in ('darwin', 'win32'):
            self.skipTest('Requires native media helpers')
        import os
        from test_v2_workbench import write_synthetic_jpeg
        root = self.root
        w = self.w
        w.deploy(w.runtime_for(root))
        self.path.unlink()
        write_synthetic_jpeg(root / 'p1.jpg', width=480, height=320, seed=1)
        write_synthetic_jpeg(root / 'p2.jpg', width=480, height=320, seed=2)

        def run_cli(session_id, *args, deny_name=None, injection=None):
            env = dict(os.environ)
            env.pop('CODEX_THREAD_ID', None)
            env['PC_REVIEWER_ID'] = session_id
            if deny_name and injection:
                Path(injection, 'sitecustomize.py').write_text(
                    'import os, sys\n'
                    'def deny(op, args):\n'
                    '    if op == "os.scandir" and not isinstance(args[0], int) and '
                    'os.path.basename(args[0]) == ' + repr(deny_name) + ':\n'
                    '        raise PermissionError(13, "private-sub", args[0])\n'
                    'sys.addaudithook(deny)\n',
                    encoding='utf-8',
                )
                env['PYTHONPATH'] = injection
            else:
                env.pop('PYTHONPATH', None)
            job = subprocess.run(
                [sys.executable, '-B', '-X', 'utf8', str(SCRIPTS / 'workspace.py'),
                 '--root', str(root), *args],
                capture_output=True, encoding='utf-8', env=env, timeout=120,
            )
            payload = json.loads(job.stdout.splitlines()[-1]) if job.stdout.strip() else {}
            return job.returncode, payload, job.stderr

        with self.local_server(), tempfile.TemporaryDirectory() as injection:
            # 1b: Session 1 claims batch 1 (submitted=0, counts.photos=2) and exits without submitting.
            code, s1, err = run_cli('session-1', 'curate', '--menu', '1', '--begin-first', '--no-open')
            self.assertEqual(code, 0, err)
            self.assertEqual(s1['checkpoint']['submitted'], 0)
            self.assertEqual(s1['checkpoint']['owner_epoch'], 1)
            run1 = s1['run']
            # Session 2 auto-recovers immediately WITHOUT --take-over (Rule A), bumps owner_epoch, and fences Session 1.
            code, s2, err = run_cli('session-2', 'curate', '--menu', '1', '--begin-first', '--no-open')
            self.assertEqual(code, 0, err)
            self.assertEqual(s2['run'], run1)
            self.assertEqual(s2['checkpoint']['owner_epoch'], 2)
            self.assertEqual(s2['task']['requirement'], 'photos')
            code, s1_next, _ = run_cli('session-1', 'curation-next', '--run', run1)
            self.assertEqual(code, 0)
            self.assertEqual(s1_next['status'], 'owner_superseded')
            code, s1_open, _ = run_cli('session-1', 'open-curated', '--no-open')
            self.assertEqual(code, 1)
            self.assertEqual(s1_open['status'], 'owner_superseded')

            # 1c: Still at submitted=0 with active claim, Session 2 hits subfolder EACCES -> blocked.
            (root / 'denied-sub').mkdir()
            code, blocked, _ = run_cli('session-2', 'curate', '--menu', '1', '--begin-first', '--no-open',
                                       deny_name='denied-sub', injection=injection)
            self.assertEqual(code, 1)
            self.assertEqual(blocked['status'], 'blocked')
            self.assertEqual(blocked['scan_issue']['code'], 'SCAN_ACCESS_DENIED')
            # Session 3 auto-recovers immediately WITHOUT --take-over (Rule A), bumps owner_epoch to 3, and fences Session 2.
            code, s3, err = run_cli('session-3', 'curate', '--menu', '1', '--begin-first', '--no-open')
            self.assertEqual(code, 0, err)
            self.assertEqual(s3['run'], run1)
            self.assertEqual(s3['checkpoint']['owner_epoch'], 3)
            self.assertNotIn('scan_issue', s3)
            code, s2_next, _ = run_cli('session-2', 'curation-next', '--run', run1)
            self.assertEqual(code, 0)
            self.assertEqual(s2_next['status'], 'owner_superseded')

    def test_manual_scan_without_progress_file_does_not_create_malformed_progress(self):
        if sys.platform not in ('darwin', 'win32'):
            self.skipTest('Requires native media helpers')
        from test_v2_workbench import write_synthetic_jpeg
        root = self.root
        w = self.w
        w.deploy(w.runtime_for(root))
        write_synthetic_jpeg(root / 'photo.jpg', width=480, height=320, seed=5)
        self.path.unlink()  # No curation-progress.json exists!
        legacy_inv = dict(
            items=[], total=0, done=0, status='awaiting_visual_review',
            roots=[str(root)],
            errors=[str(PermissionError(1, 'private-tcc', str(root)))],
        )
        (self.runtime / 'scan-v5.json').write_text(json.dumps(legacy_inv), encoding='utf-8')
        with self.local_server():
            scan_job = subprocess.run(
                [sys.executable, '-B', '-X', 'utf8', str(SCRIPTS / 'workspace.py'), '--root', str(root), 'scan'],
                capture_output=True, encoding='utf-8', timeout=120,
            )
            self.assertEqual(scan_job.returncode, 0, scan_job.stderr + scan_job.stdout)
            repaired = json.loads((self.runtime / 'scan-v5.json').read_text(encoding='utf-8'))
            self.assertEqual(repaired['errors'], [])
            self.assertEqual(len(repaired['items']), 1)
            # Must NOT synthesize a malformed curation-progress.json when prior was empty.
            self.assertFalse(self.path.exists())
            status_job = subprocess.run(
                [sys.executable, '-B', '-X', 'utf8', str(SCRIPTS / 'workspace.py'),
                 '--root', str(root), 'curation-status'],
                capture_output=True, encoding='utf-8', timeout=60,
            )
            self.assertNotIn("'started'", status_job.stderr)
            self.assertIn('请先启动本轮筛选', status_job.stderr)

    def test_restart_fresh_with_unreadable_subfolder_preserves_prior_ai_judgments(self):
        if sys.platform not in ('darwin', 'win32'):
            self.skipTest('Requires native media helpers')
        import os
        from test_v2_workbench import write_synthetic_jpeg
        root = self.root
        w = self.w
        w.deploy(w.runtime_for(root))
        self.path.unlink()
        write_synthetic_jpeg(root / 'p1.jpg', width=480, height=320, seed=9)

        def run_cli(session_id, *args, deny_name=None, injection=None):
            env = dict(os.environ)
            env.pop('CODEX_THREAD_ID', None)
            env['PC_REVIEWER_ID'] = session_id
            if deny_name and injection:
                Path(injection, 'sitecustomize.py').write_text(
                    'import os, sys\n'
                    'def deny(op, args):\n'
                    '    if op == "os.scandir" and not isinstance(args[0], int) and '
                    'os.path.basename(args[0]) == ' + repr(deny_name) + ':\n'
                    '        raise PermissionError(13, "private-sub", args[0])\n'
                    'sys.addaudithook(deny)\n',
                    encoding='utf-8',
                )
                env['PYTHONPATH'] = injection
            else:
                env.pop('PYTHONPATH', None)
            job = subprocess.run(
                [sys.executable, '-B', '-X', 'utf8', str(SCRIPTS / 'workspace.py'),
                 '--root', str(root), *args],
                capture_output=True, encoding='utf-8', env=env, timeout=120,
            )
            payload = json.loads(job.stdout.splitlines()[-1]) if job.stdout.strip() else {}
            return job.returncode, payload, job.stderr

        with self.local_server(), tempfile.TemporaryDirectory() as injection:
            code, s1, err = run_cli('session-1', 'curate', '--menu', '1', '--begin-first', '--no-open')
            self.assertEqual(code, 0, err)
            run1 = s1['run']
            with tempfile.TemporaryDirectory() as td:
                dec = Path(td) / 'dec.json'
                dec.write_text(json.dumps({'decisions': [
                    dict(numbers=[1], keep=True, reason='Keep p1'),
                ]}), encoding='utf-8')
                code, _, err = run_cli('session-1', 'curation-submit', '--run', run1, '--batch',
                                       str(s1['task']['number']), str(dec), '--begin-next', '--no-open')
            self.assertEqual(code, 0, err)
            inv_path = self.runtime / 'scan-v5.json'
            inv_before = inv_path.read_bytes()
            photo_before = next(i for i in json.loads(inv_before)['items'] if i['kind'] == 'photo')
            self.assertIs(photo_before['recommendation'], True)

            # Subfolder becomes unreadable before Session 2 runs --take-over --restart-fresh.
            (root / 'denied-sub').mkdir()
            code, failed, _ = run_cli('session-2', 'curate', '--menu', '1', '--run', run1,
                                      '--begin-first', '--take-over', '--restart-fresh', '--no-open',
                                      deny_name='denied-sub', injection=injection)
            self.assertEqual(code, 1)
            self.assertEqual(failed['status'], 'blocked')
            self.assertEqual(failed['scan_issue']['code'], 'SCAN_ACCESS_DENIED')
            self.assertEqual(failed['scan_issue']['scope'], 'subfolder')
            # Prior scan-v5.json AI recommendations must remain completely untouched!
            self.assertEqual(inv_path.read_bytes(), inv_before)
            photo_after = next(i for i in json.loads(inv_path.read_text(encoding='utf-8'))['items'] if i['kind'] == 'photo')
            self.assertIs(photo_after['recommendation'], True)
