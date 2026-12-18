"""Read-only activity snapshots over disposable inventories and playback caches."""
import subprocess
import sys
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import test_feedback
from test_feedback import journal


class LiveEventsTest(unittest.TestCase):
    def setUp(self):
        self.desk = d = test_feedback.FeedbackTest()
        self.addCleanup(d.doCleanups)
        d.setUp()
        self.progress = d.runtime / 'curation-progress.json'
        journal.save(self.progress, dict(run='test', scope='all', desk='events', rows={},
                                         status='review', counts={}))
        self.route = 'event-activity?run=test'

    def test_first_event_open_shows_inventory_without_starting_curation(self):
        d = self.desk
        self.progress.unlink()
        d.state.unlink()
        launcher = test_feedback.workspace
        def first(url):
            self.assertEqual(url, d.url+'?next=1&events=1')
            self.assertFalse(d.state.exists())
            self.assertEqual(d.api('events'), dict(status='scanning',
                             initial_scan=dict(posters=False,done=0,total=0)))
            self.assertEqual(d.api('event-run'), dict(run=None,preview=False))
            return True
        with patch.object(launcher.webbrowser,'open',side_effect=first) as opened:
            launcher.start(d.runtime, True, events=True, quiet=True)
            opened.assert_called_once()
        self.assertNotIn('initial_scan', d.api('events'))
        before = d.state.read_bytes()
        self.assertFalse(journal.load(d.state)['analysis_complete'])
        with patch.object(launcher.webbrowser,'open') as opened:
            launcher.start(d.runtime, True, events=True, quiet=True)
            opened.assert_called_once_with(d.url+'?next=1&events=1')
        self.assertEqual(d.state.read_bytes(), before)
        self.assertFalse(self.progress.exists())
        self.assertFalse((d.runtime/'event-progress.json').exists())

    def test_scan_review_and_plan_without_writes(self):
        d = self.desk
        state = journal.load(d.state)
        state.update(status='scanning', groups=[])
        state['items'][0].update(recommendation=None)
        journal.save(d.state, state)
        with self.assertRaises(HTTPError) as stale:
            d.api('event-activity?run=old')
        self.assertEqual(stale.exception.code, 410)
        stale.exception.close()
        before = d.state.read_bytes()
        first = d.api(self.route)
        self.assertFalse(first['curated'])
        self.assertFalse(first['groups'][0]['items'][0]['reviewed'])
        self.assertNotIn(str(d.root), str(first))
        self.assertEqual(d.api(self.route+'&since='+first['version']), dict(version=first['version']))
        self.assertEqual(d.state.read_bytes(), before)
        state.update(status='awaiting_visual_review')
        state['items'][0].update(recommendation=True)
        journal.save(d.state, state)
        model = d.api('events')
        plan = dict(inventory=model['inventory'], events=[dict(title='Morning', daily=True,
                    scenes=[dict(ids=[i['id'] for i in state['items']])])])
        journal.save(d.runtime / 'event-map.json', plan)
        updated = d.api(self.route+'&since='+first['version'])
        self.assertTrue(updated['curated'])
        self.assertEqual(updated['groups'][0]['title'], 'Morning')
        self.assertTrue(updated['groups'][0]['items'][0]['reviewed'])
        self.assertFalse((d.runtime / 'event-progress.json').exists())
        self.assertEqual(journal.load(d.state), state)
        state.update(status='restoring', current_round='locked')
        journal.save(d.state, state)
        self.assertEqual(d.api(self.route)['groups'], [])

    def test_read_only_until_verified_except_recovery_and_other_desks(self):
        d = self.desk
        progress = journal.load(self.progress)
        before = d.state.read_bytes()
        for status in ('preparing', 'review', 'checking', 'paused', 'blocked'):
            journal.save(self.progress, dict(progress, status=status))
            self.assertEqual(d.api('event-run')['run'], 'test')
            with urlopen(d.url+'?next=1&events=1') as response:
                self.assertEqual(response.url, d.url+'?curating=test')
            for action in ('event-progress','selection','confirm','video/begin'):
                with self.assertRaises(HTTPError) as blocked:
                    d.api(action, {'id':d.items[0]['id'], 'selection':False})
                self.assertEqual(blocked.exception.code, 409)
                self.assertIn('仅可预览', blocked.exception.read().decode())
                blocked.exception.close()
            self.assertEqual(d.state.read_bytes(), before)
        for fields in (dict(desk='classic'),dict(desk='split'),dict(status='ready'),dict(scope='photos')):
            journal.save(self.progress, dict(progress, **fields))
            self.assertIsNone(d.api('event-run')['run'])
        journal.save(self.progress, progress)
        journal.save(d.state, dict(journal.load(d.state), current_round='protected'))
        self.assertIsNone(d.api('event-run')['run'])

    def test_photo_focus_is_ordered_validated_and_read_only(self):
        d = self.desk
        ids = [item['id'] for item in d.items]
        before = d.state.read_bytes()
        report = [sys.executable, '-B', test_feedback.workspace.__file__, '--root', str(d.root),
                  'curation-status']
        def send(*args):
            subprocess.check_output([*report, *args])
            return d.api('curation-progress?run=test')
        fields = ['--working', *ids, '--focus', *reversed(ids), '--review-step', 'compare',
                  '--criterion', 'expression']
        active = send(*fields)
        self.assertEqual(active['working'], ids)
        self.assertEqual(active['photo'], dict(focus=ids[::-1], step='compare', criterion='expression'))
        self.assertEqual(active['updated'], send(*fields)['updated'])
        single = send('--working', *ids, '--focus', ids[1], '--review-step', 'inspect')
        self.assertEqual(single['photo']['focus'], ids[1:])
        self.assertIsNone(single['photo']['criterion'])
        stable = self.progress.read_bytes()
        for args in (['--focus', ids[0]], ['--working', ids[0], '--focus', ids[1]],
                     ['--working', *ids, '--focus', *ids, ids[0]],
                     ['--working', *ids, '--focus', ids[0], ids[0]],
                     ['--working', *ids, '--criterion', 'private.jpg'],
                     ['--working', *ids, '--review-step', 'invalid']):
            result = subprocess.run([*report, *args], capture_output=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertNotIn(b'Traceback', result.stderr)
            self.assertEqual(self.progress.read_bytes(), stable)
        legacy = send('--working', *ids)
        self.assertEqual(legacy['photo']['focus'], ids)
        self.assertEqual(d.state.read_bytes(), before)
        self.assertFalse((d.runtime/'event-progress.json').exists())

    def test_only_verified_cached_clips_stream(self):
        d = self.desk
        active = journal.load(self.progress)
        self.progress.unlink()
        d.video()
        journal.save(self.progress, active)
        state = journal.load(d.state)
        clip = state['video_review']['items'][0]
        key = clip['id']
        report = [sys.executable, '-B', test_feedback.workspace.__file__, '--root', str(d.root),
                  'curation-status', '--working', key]
        invalid = subprocess.run([*report, '--review-step', 'inspect'], capture_output=True)
        self.assertNotEqual(invalid.returncode, 0)
        self.assertNotIn('photo', journal.load(self.progress))
        subprocess.check_output(report)
        first = journal.load(self.progress)['clip']
        self.assertEqual(first['stage'], 'review')
        self.assertEqual(first['duration'], clip['analysis']['duration'])
        subprocess.check_output(report)
        self.assertEqual(first, journal.load(self.progress)['clip'])
        other = state['video_review']['items'][1]['id']
        batch = [*report, other, '--review-step', 'frames']
        subprocess.check_output(batch)
        example = journal.load(self.progress)['clip']
        self.assertTrue(example['example'])
        self.assertEqual(example['task'], 'frames')
        focused = [*report, other, '--review-step', 'moments', '--focus', other]
        subprocess.check_output(focused)
        detail = journal.load(self.progress)['clip']
        self.assertFalse(detail['example'])
        self.assertEqual(detail['id'], other)
        self.assertEqual(detail['task'], 'moments')
        subprocess.check_output(focused)
        self.assertEqual(detail, journal.load(self.progress)['clip'])
        subprocess.check_output(report)
        frame = d.url + 'event-frame/' + key
        with urlopen(frame+'/0', timeout=5) as response:
            self.assertEqual(response.status, 200)
        active.update(status='preparing', started=0, updated=0,
                      rows={'preview':dict(label='test',status='running',done=0,total=2)},
                      clip=dict(id=key,frames=[0,None]))
        journal.save(self.progress,active)
        with urlopen(frame+'/0', timeout=5) as response:
            self.assertEqual(response.headers.get_content_type(), 'image/jpeg')
        for path in (frame+'/1', frame+'/12', frame+'/../0', frame.replace(key, d.items[0]['id'])+'/0'):
            with self.assertRaises(HTTPError) as bad:
                urlopen(path,timeout=5)
            self.assertEqual(bad.exception.code,404)
            bad.exception.close()
        route = d.url + 'event-clip/' + key
        before = d.state.read_bytes()
        groups = d.api(self.route)['groups']
        self.assertTrue(any(v['id'] == key and v['playable'] for g in groups for v in g['items']))
        with urlopen(Request(route, headers={'Range':'bytes=0-9'}), timeout=5) as res:
            self.assertEqual(res.status, 206)
            self.assertEqual(len(res.read()), 10)
        self.assertEqual(d.state.read_bytes(), before)
        state.pop('video_review')
        journal.save(d.state, state)
        with urlopen(Request(route, headers={'Range':'bytes=0-9'}), timeout=5) as res:
            self.assertEqual(res.status, 206)
        (d.root / 'one.mp4').write_bytes(b'changed')
        with self.assertRaises(HTTPError) as changed:
            urlopen(frame+'/0',timeout=5)
        self.assertEqual(changed.exception.code,404)
        changed.exception.close()
        with self.assertRaises(HTTPError) as stale:
            urlopen(route, timeout=5)
        self.assertEqual(stale.exception.code, 404)
        stale.exception.close()
