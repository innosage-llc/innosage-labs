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
        self.runtime = Path(folder.name).resolve() / '.photo-curator-v2'
        self.runtime.mkdir()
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

    def test_real_mixed_launch_and_reconnect(self):
        if sys.platform not in ('darwin','win32'):
            self.skipTest('Requires native media helpers')
        from test_v2_workbench import write_synthetic_jpeg, write_synthetic_mp4
        root = self.runtime.parent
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
        root = self.runtime.parent
        job = subprocess.run([sys.executable,'-B','-X','utf8',str(SCRIPTS/'workspace.py'),
                              '--root',str(root),*args,'--no-open'],capture_output=True,
                             encoding='utf-8',check=False,timeout=120)
        self.assertEqual(job.returncode, 0, job.stderr+job.stdout)
        return json.loads(job.stdout),job.stderr

    def test_photo_menu_reaches_matching_verification(self):
        if sys.platform not in ('darwin','win32'):
            self.skipTest('Requires native media helpers')
        from test_v2_workbench import write_synthetic_jpeg
        root = self.runtime.parent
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
