"""Elapsed intervals are local to one run and include reporting latency."""
from pathlib import Path
from contextlib import redirect_stdout
import io
import json
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'skill' / 'is-photo-curator' / 'scripts'))
import curation


class TimingTest(unittest.TestCase):
    def test_revisits_pause_and_final_snapshot(self):
        s = dict(scope='all', started=100, status='review', rows={})
        def action(task, now):
            s['clip'] = dict(stage='review', task=task, id='private')
            curation.record_timing(s, now)
        action('frames', 100)
        action('frames', 105)
        action('moments', 110)
        s['status'] = 'paused'
        curation.record_timing(s, 115)
        s['status'] = 'review'
        action('frames', 135)
        s['status'] = 'checking'
        curation.record_timing(s, 137)
        s['status'] = 'ready'
        curation.record_timing(s, 140)
        curation.record_timing(s, 900)
        self.assertEqual(s['timing'], dict(active='ready', since=140,
            recent=['checking','videos/frames','paused','videos/moments'], totals={
            'videos/frames':12, 'videos/moments':5, 'paused':20, 'checking':3}))

    def test_completed_legacy_run_has_no_invented_report(self):
        s = dict(scope='all', started=100, status='ready', rows={})
        curation.record_timing(s, 100000)
        self.assertNotIn('timing', s)

    def test_summary_uses_frozen_report_after_reopening(self):
        s = dict(scope='all', started=100, status='checking', rows={}, counts={})
        curation.record_timing(s, 100)
        s['status'] = 'ready'
        curation.record_timing(s, 109)
        curation.record_timing(s, 100000)
        with redirect_stdout(io.StringIO()) as out:
            curation.summary(s)
        self.assertEqual(json.loads(out.getvalue())['elapsed_seconds'], 9)

    def test_legacy_and_other_desks(self):
        s = dict(scope='all', desk='split', started=100, status='preparing',
                 rows={'preview':dict(status='running')}, clip=dict(stage='play'))
        curation.record_timing(s, 105)
        self.assertNotIn('timing', s)
        s['desk'] = 'events'
        curation.record_timing(s, 130)
        s['clip']['stage'] = 'verify'
        curation.record_timing(s, 140)
        self.assertEqual(s['timing']['totals'], {'unknown':30, 'preview/play':10})
