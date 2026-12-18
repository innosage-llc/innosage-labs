"""Help controls against a deployed workbench, with disposable local media."""
import json
import subprocess
import sys
import time
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import test_feedback
from test_feedback import journal, workspace


class ReviewHelpTest(unittest.TestCase):
    def setUp(self):
        self.d = test_feedback.FeedbackTest()
        self.addCleanup(self.d.doCleanups)
        self.d.setUp()
        self.runtime = self.d.runtime
        self.progress = self.runtime / 'curation-progress.json'
        self.originals = {p: p.read_bytes() for p in self.d.root.glob('*.jpg')}

    def tearDown(self):
        for p, original in self.originals.items():
            self.assertEqual(p.read_bytes(), original)

    def api(self, **payload):
        return self.d.api('review-help', payload or None)

    def cli(self, *args):
        result = subprocess.check_output([sys.executable, '-B', workspace.__file__, '--root',
                                         str(self.d.root), *args], text=True, timeout=50)
        return json.loads(result.strip().splitlines()[-1])

    def confirm(self, action):
        token = self.api(op='preview', action=action)['token']
        return self.api(op='confirm', action=action, token=token)

    def test_pause_resume_and_late_claim(self):
        first = self.cli('curate','--menu','2','--no-open')
        run = first['run']
        claim = self.cli('curation-step','--run',run,'--no-open')['task']
        self.assertEqual(self.api(op='pause',run=run)['phase'],'paused')
        for flags in [('curation-status',),('curation-next',),('curation-step','--run',run),
                      ('curation-begin','--run',run,'--batch',str(claim['number']))]:
            self.assertEqual(self.cli(*flags)['status'],'paused')
        self.assertEqual(self.cli('curate','--menu','2','--no-open')['run'],run)
        next_task = self.cli('curation-step','--run',run,'--no-open')['task']
        self.assertGreater(next_task['number'],claim['number'])

    def test_clean_round_resume_and_switch(self):
        first=self.cli('curate','--menu','2','--no-open','--visual-only')
        self.api(op='pause',run=first['run'])
        clean=self.confirm('fresh')
        self.assertNotEqual(first['run'],clean['run'])
        self.assertFalse(clean['audio'])
        self.assertEqual(self.cli('curation-step','--run',first['run'])['status'],'changed')
        resumed=self.cli('curate','--menu','2','--no-open','--visual-only')
        self.assertEqual(resumed['run'],clean['run'])
        self.assertEqual(resumed['next_action']['type'],'review_photo_batch')
        self.api(op='pause',run=clean['run'])
        classic=self.cli('curate','--menu','1','--no-open','--visual-only')
        self.assertEqual(classic['status'],'review')
        self.assertEqual(self.api()['desk'],'classic')

    def test_reset_rejects_previous_judgment_file(self):
        path = self.runtime / 'judgments.json'
        payload = dict(decisions=[dict(numbers=[1,2],keep=True,reason='Colour swatches')],
                       groups=[[1,2]],scene_coherence=[dict(numbers=[1,2],subject='Colours',continuity='Solid swatches')])
        journal.save(path,payload)
        for action in ('reassess','fresh'):
            reset = self.confirm(action)
            self.assertTrue(reset['independent_review'])
            run = reset['run']
            self.assertTrue(self.cli('curation-next')['independent_review'])
            self.assertEqual(self.cli('curate','--menu','2','--no-open')['run'],run)
            task = self.cli('curation-step','--run',run,'--no-open')['task']
            self.assertIn('review_token',task['instruction'])
            flags = ['--run',run,'--batch',str(task['number']),'--no-open']
            batch = self.cli('curation-begin',*flags)
            self.assertNotEqual(payload.get('review_token'),batch['review_token'])
            before = self.d.state.read_bytes()
            error = subprocess.run([sys.executable,'-B',workspace.__file__,'--root',str(self.d.root),
                                    'curation-submit',*flags,str(path)],text=True,capture_output=True,timeout=50)
            self.assertNotEqual(error.returncode,0)
            self.assertIn('review_token',error.stdout+error.stderr)
            self.assertEqual(before,self.d.state.read_bytes())
            self.assertEqual(self.cli('curation-begin',*flags)['review_token'],batch['review_token'])
            payload['review_token'] = batch['review_token']
            journal.save(path,payload)
            self.assertEqual(self.cli('curation-submit',*flags,str(path))['task']['requirement'],'finish')
            self.api(op='pause',run=run)

    def test_busy_pause_and_filing_guard(self):
        journal.save(self.progress,dict(status='preparing',run='test',desk='events',scope='all',
                     rows={},counts={},started=time.time(),updated=time.time()))
        with workspace.file_lock(self.runtime/'curation.lock'):
            self.assertEqual(self.api(op='pause',run='test')['phase'],'pausing')
            self.assertFalse(self.api()['can_reset'])
        for _ in range(100):
            if self.api()['phase']=='paused':
                break
            time.sleep(.05)
        self.assertEqual(self.api()['phase'],'paused')
        self.assertTrue(journal.load(self.progress)['resume_preparation'])
        token=self.api(op='preview',action='fresh')['token']
        journal.save(self.d.state,dict(journal.load(self.d.state),current_round='journal'))
        with self.assertRaises(HTTPError):
            self.api(op='confirm',action='fresh',token=token)
        self.assertTrue(self.api()['filed'])
        self.assertFalse((self.runtime/'review-before.json').exists())

    def test_preview_and_undo(self):
        with self.assertRaises(HTTPError) as e:
            urlopen(Request(self.d.url+'review-help', data=b'{}'))
        self.assertEqual(e.exception.code,403)
        token=self.api(op='preview',action='fresh')['token']
        journal.save(self.runtime/'event-progress.json',{'event':{'status':'done'}})
        with self.assertRaises(HTTPError):
            self.api(op='confirm',action='fresh',token=token)
        self.assertTrue(self.api()['can_reset'])
        saved=journal.load(self.d.state)
        first=self.confirm('fresh')
        self.assertEqual(first['phase'],'paused')
        self.assertFalse(journal.load(self.runtime/'event-progress.json'))
        self.assertNotIn('user_modified',journal.load(self.d.state)['items'][0])
        self.assertNotEqual(self.confirm('undo')['run'],first['run'])
        self.assertEqual(journal.load(self.d.state),saved)
        self.assertEqual(journal.load(self.runtime/'event-progress.json')['event']['status'],'done')
        self.confirm('recommendations')
        self.assertFalse(journal.load(self.d.state)['items'][0]['selection'])

    def test_reassessment_preserves_choices(self):
        self.d.video()
        data=journal.load(self.d.state)
        video,other=data['video_review']['items']
        video.update(selection='keep',discovery=dict(owner_edited=True))
        other.update(selection='discard',discovery=dict(picks=[]))
        journal.save(self.d.state,data)
        journal.save(self.runtime/'event-map.json',{'inventory':'old'})
        self.confirm('reassess')
        after=journal.load(self.d.state)
        self.assertFalse(after['analysis_complete'])
        self.assertTrue(after['items'][0]['user_modified'])
        self.assertIsNone(after['items'][0]['recommendation'])
        saved,reset=after['video_review']['items']
        self.assertEqual(saved,video)
        self.assertEqual(reset['selection'],'discard')
        self.assertNotIn('discovery',reset)
        self.assertEqual(reset['analysis'],other['analysis'])
        self.assertFalse(journal.load(self.runtime/'event-map.json'))
        self.confirm('fresh')
        for item in journal.load(self.d.state)['video_review']['items']:
            self.assertNotIn('selection',item)
            self.assertNotIn('discovery',item)

    def test_interrupted_transition_and_safe_paths(self):
        self.confirm('fresh')
        marker=self.runtime/'review-transition.json'
        journal.save(marker,journal.load(self.runtime/'review-before.json'))
        self.assertEqual(self.api()['phase'],'interrupted')
        with self.assertRaises(RuntimeError):
            with workspace.operations.exclusive(self.runtime):
                pass
        self.confirm('recover')
        self.assertFalse(marker.exists())
        self.assertTrue(journal.load(self.d.state)['analysis_complete'])
        try:
            (self.runtime/'event-map.json').unlink(missing_ok=True)
            (self.runtime/'event-map.json').symlink_to(self.d.state)
        except OSError:
            self.skipTest('links unavailable')
        with self.assertRaises(HTTPError):
            self.confirm('fresh')
