"""Discovery corrections use the same owner gate and local, disposable footage."""
from copy import deepcopy
import unittest
from urllib.error import HTTPError

import test_feedback


class DiscoveryFeedbackTest(unittest.TestCase):
    def setUp(self):
        self.desk = desk = test_feedback.FeedbackTest()
        self.addCleanup(desk.doCleanups)
        desk.setUp()
        desk.video()
        state = test_feedback.journal.load(desk.state)
        videos = state['video_review']
        videos['reviewed'] = True
        for item in videos['items']:
            item['selection'] = 'keep'
            item['discovery'] = dict(
                key=item['segment_plan']['key'], note='original', sound=dict(at=2, end=4),
                picks=[dict(id='D1', kind='memory', reason='A shared table', use='Diary',
                            at=8, end=9, times=[8.5], frames=['A']),
                       dict(id='D2', kind='visual', reason='Visible faces', use='Portrait',
                            at=9.5, end=11.5, times=[10.5], frames=['B'])])
        test_feedback.journal.save(desk.state, state)

    def test_targeted_discovery_revisions(self):
        desk = self.desk
        before = desk.api('video-state')['items']
        d1 = desk.create(3, 'discovery:D1')
        d2 = desk.create(3, 'discovery:D2', tag='timing', anchor=dict(at=9.5, end=11.5))
        old = desk.create(3, 'discovery:D1')
        self.assertIn('A shared table', d1['before'])
        self.assertEqual(d2['field'], 'discovery:D2')
        with self.assertRaises(HTTPError):
            desk.create(3, 'discovery:D3')
        for other in ('discovery:D2', 'highlight', 'representative', 'reason'):
            desk.agent(d1, change=dict(field=other, value=None), error=True)
        for bad in ({}, dict(use=''), dict(kind='audio'), dict(kind='emotion'), dict(reason='x'*101),
                    dict(id='D2'), dict(at=10, end=11), dict(selection='discard')):
            desk.agent(d1, change=dict(field=d1['field'], value=bad), error=True)
        desk.agent(d1, change=dict(field=d1['field'], value={'kind':'narrative'}), error=True)
        edit = dict(kind='visual', reason='The table establishes a setting', use='Opening shot')
        pending = desk.agent(d1, change=dict(field=d1['field'], value=edit))
        self.assertIn(edit['reason'], desk.cli('inspect', d1['id'])['after'])
        self.assertEqual(desk.api('video-state')['items'], before)
        desk.owner(pending, 'accept')
        self.assertTrue(desk.cli('inspect', old['id'])['stale'])
        self.assertFalse(desk.cli('inspect', d2['id'])['stale'])
        expected = deepcopy(before)
        result = expected[1]['discovery']
        result['picks'][0].update(edit)
        result['feedback_override'] = True
        self.assertEqual(desk.api('video-state')['items'], expected)

        proof = desk.cli('evidence', d2['id'])
        self.assertEqual(proof['focus'], d2['anchor'])
        mid = min(proof['frames'], key=lambda f: abs(f['at'] - 10.5))
        timings = dict(at=10, end=11, evidence=proof['evidence'], frames=[mid['id']])
        overlap = desk.agent(d2, change=dict(field=d2['field'], value={**timings, 'at': 8.95}), error=True)
        self.assertIn('重叠', overlap['error'])
        for bad in (dict(evidence='stale'), dict(frames=['missing']), dict(kind='emotion')):
            desk.agent(d2, change=dict(field=d2['field'], value={**timings, **bad}), error=True)
        pending = desk.agent(d2, change=dict(field=d2['field'], value=timings))
        self.assertEqual(desk.cli('inspect', d2['id'])['proposed_anchor'], dict(at=10, end=11))
        self.assertEqual(desk.api('video-state')['items'], expected)
        desk.owner(pending, 'accept')
        result['picks'][1].update(at=10, end=11, frames=[mid['id']], times=[mid['at']])
        after = desk.api('video-state')
        self.assertTrue(after['reviewed'])
        self.assertEqual(after['items'], expected)

        # A changed emotional reading needs a real comparison, not one still.
        note = desk.create(3, 'discovery:D2')
        proof = desk.cli('evidence', note['id'])
        self.assertEqual(proof['focus'], dict(at=10, end=11))
        window = proof['windows'][0]
        ids = window['frames']
        change = dict(at=9.8, end=11.2, frames=[ids[1], ids[len(ids)//2], ids[-2]],
                      evidence=proof['evidence'], kind='emotion')
        pending = desk.agent(note, change=dict(field=note['field'], value=change))
        desk.owner(pending, 'accept')
        revised = desk.api('video-state')['items'][1]['discovery']['picks'][1]
        self.assertEqual(revised['kind'], 'emotion')
        self.assertEqual(len(set(revised['times'])), 3)

        # An absent field is a stale annotation, not a server error.
        note = desk.create(3, 'discovery:D2')
        state = test_feedback.journal.load(desk.state)
        state['video_review']['items'][1]['discovery']['picks'].pop()
        test_feedback.journal.save(desk.state, state)
        self.assertTrue(desk.cli('inspect', note['id'])['stale'])
        desk.agent(note, error=True)
