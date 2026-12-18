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
