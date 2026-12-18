"""Exercise numbered curation through the installed launcher's CLI on synthetic media."""
import json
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
