"""Exercise the shared journal through the Event Review and collection routes."""
import time
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import test_feedback


class EventDeskTest(unittest.TestCase):
    def setUp(self):
        self.desk = desk = test_feedback.FeedbackTest()
        self.addCleanup(desk.doCleanups)
        desk.setUp()
        self.api = desk.api
        self.root = desk.root
        self.journal = test_feedback.journal
        state = self.journal.load(desk.state)
        state['items'][0]['captured'] = '2026-01-01 10:00:00'
        state['items'][1]['captured'] = '2026-01-02 11:00:00'
        self.journal.save(desk.state, state)

    def mark(self, event, model):
        self.api('event-progress', dict(key=event['key'], revision=event['revision'],
                                        token=model['token'], status='done'))
        return self.api('events')

    def confirm(self, model):
        self.api('confirm', dict(event_token=model['token'], layout='unified-v1'))

    def test_event_completion_collection_export_and_archive_restore(self):
        initial = self.api('events')
        self.assertEqual([e['day'] for e in initial['events']], ['2026-01-01', '2026-01-02'])
        self.assertTrue(all(e['daily'] for e in initial['events']))
        self.assertEqual(self.api('highlights?events=1')['events'], [])
        with self.assertRaises(HTTPError) as blocked:
            self.confirm(initial)
        self.assertEqual(blocked.exception.code, 409)
        first = self.mark(initial['events'][0], initial)
        self.assertEqual(len(self.api('highlights?events=1')['events']), 1)
        complete = self.mark(first['events'][1], first)
        collection = self.api('highlights?events=1')['events']
        self.assertFalse((self.root / '精选集').exists())
        picks = [tile['pick_key'] for event in collection for tile in event['tiles']]
        state_digest = self.journal.digest(self.desk.state)

        def export():
            job = self.api('library-export', dict(tiles=picks, by_event=True))
            deadline = time.monotonic() + 10
            while job['active']:
                self.assertLess(time.monotonic(), deadline)
                time.sleep(.02)
                job = self.api('library-export/' + job['id'])
            self.assertEqual(job['error'], '')
            return job

        self.assertEqual(export()['files'], 2)
        self.assertEqual(export()['reused'], 2)
        self.assertEqual(self.journal.digest(self.desk.state), state_digest)
        originals = {p.name: self.journal.digest(p) for p in self.root.glob('p*.jpg')}
        self.assertEqual({p.name: self.journal.digest(p)
                          for p in (self.root / '精选集').glob('*/*.jpg')}, originals)

        rejected = initial['state']['items'][0]['id']
        self.api('selection', dict(id=rejected, selection=False))
        with self.assertRaises(HTTPError) as stale:
            self.confirm(complete)
        self.assertEqual(stale.exception.code, 409)
        updated = self.api('events')
        self.assertEqual([e['status'] for e in updated['events']], ['active', 'done'])
        self.confirm(self.mark(updated['events'][0], updated))
        self.desk.wait_status('organized')
        self.assertEqual(self.journal.digest(self.root / '待删除/p0.jpg'), originals['p0.jpg'])
        self.assertEqual(self.journal.digest(self.root / '保留/p1.jpg'), originals['p1.jpg'])

        self.api('restore', {})
        self.desk.wait_status('awaiting_visual_review')
        restored = self.api('state')
        self.assertNotIn('archive_layout', restored)
        self.assertFalse(restored['items'][0]['selection'])
        self.assertEqual({p.name: self.journal.digest(p) for p in self.root.glob('p*.jpg')}, originals)
        self.assertEqual(len(list((self.root / '精选集').glob('*/*.jpg'))), 2)

    def test_event_confirmation_cannot_reclassify_a_classic_round(self):
        self.api('selection', dict(id=self.desk.items[0]['id'], selection=False))
        self.api('confirm', {})
        self.desk.wait_status('organized')
        self.api('continue', {})
        model = self.api('events')
        with self.assertRaises(HTTPError) as conflict:
            self.confirm(model)
        self.assertEqual(conflict.exception.code, 409)
        self.assertTrue((self.root / '待删除照片/p0.jpg').is_file())
        self.assertFalse((self.root / '待删除').exists())

    def test_all_movie_styles_render_cross_event_selection(self):
        model = self.api('events')
        for index in range(len(model['events'])):
            model = self.mark(model['events'][index], model)
        picks = [tile['pick_key'] for event in self.api('highlights?events=1')['events']
                 for tile in event['tiles']]
        args = dict(tiles=picks, by_event=True, brief='不要配乐')
        estimate = self.api('event-movie', dict(args, mode='estimate'))['versions']
        state_digest = self.journal.digest(self.desk.state)
        for style in ('memory', 'reel', 'diary'):
            with self.subTest(style=style):
                job = self.api('event-movie', dict(args, style=style))
                route = 'event-movie/' + job['job']
                try:
                    deadline = time.monotonic() + 90
                    while not job['ready'] and not job['error']:
                        self.assertLess(time.monotonic(), deadline)
                        time.sleep(.1)
                        job = self.api(route)
                    self.assertIsNone(job['error'])
                    self.assertEqual(job['details']['count'], 2)
                    self.assertEqual(job['details']['seconds'], estimate[style]['seconds'])
                    request = Request(self.desk.url + route + '/preview.mp4',
                                      headers={'Range': 'bytes=0-31'})
                    with urlopen(request, timeout=10) as response:
                        self.assertEqual(response.status, 206)
                        self.assertIn(b'ftyp', response.read())
                finally:
                    self.api('event-movie', dict(close=job['job']))
        self.assertEqual(self.journal.digest(self.desk.state), state_digest)
        self.assertEqual(list(self.root.glob('*.mp4')), [])
