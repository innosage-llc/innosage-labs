"""Discovery describes footage without changing what is kept. Synthetic media only."""
import json
from pathlib import Path
import subprocess
import sys
import unittest

import test_feedback
import video_segments


class DiscoveryTest(unittest.TestCase):
    def test_missing_or_changed_primary_cannot_justify_discarding_a_copy(self):
        desk = test_feedback.FeedbackTest()
        self.addCleanup(desk.doCleanups)
        desk.setUp()
        desk.video()
        original = test_feedback.journal.digest(desk.state)
        first, other = desk.api('video-state')['items']
        self.assertEqual(first['sha256'], other['sha256'])
        path = Path(first['path'])
        path.rename(path.with_suffix('.away'))
        for state in ('missing', 'changed'):
            if state == 'changed':
                path.write_bytes(b'changed')
            primary, copy = desk.api('video-state')['items']
            self.assertTrue(primary['preview_unavailable'])
            self.assertEqual(copy, other)
            self.assertEqual(original, test_feedback.journal.digest(desk.state))

    def test_quiet_windows_and_abstention(self):
        plan = dict(key='key', events=[], representatives=[
            dict(id='R1', at=1, end=4), dict(id='R2', at=6, end=9), dict(id='R3', at=2, end=5)],
            evidence=[dict(id='A', at=2), dict(id='B', at=7), dict(id='C', at=9)])
        pick = dict(kind='visual', reason='Light on a cup', use='Opening shot', candidate='R1', frames=['A'])
        another = dict(pick, kind='memory', reason='A familiar table', candidate='R2', frames=['B'])

        def review(picks, **extra):
            answer = dict(key='key', picks=picks)
            answer.update(extra)
            return video_segments.discoveries(plan, answer, 10, {'A', 'B', 'C'})

        saved = review([pick, another])
        self.assertEqual([(p['id'], p['at'], p['end'], p['times']) for p in saved['picks']],
                         [('D1', 1, 4, [2]), ('D2', 6, 9, [7])])
        self.assertEqual(review([], note='Not enough context')['picks'], [])
        for case in ([], [dict(pick, frames=['X'])], [dict(pick, kind='emotion')],
                     [dict(pick, candidate='R2')], [dict(another, frames=['C'])],
                     [pick, dict(pick, candidate='R3')], [dict(pick, at=1)],
                     [dict(pick, use=' ')], [dict(pick, kind='sound')], [pick]*4):
            with self.subTest(case=case), self.assertRaises(ValueError):
                review(case)
        with self.assertRaises(ValueError):
            review([pick], key='old')

    def test_mixed_discovery_and_verified_copy_reuse(self):
        desk = test_feedback.FeedbackTest()
        self.addCleanup(desk.doCleanups)
        desk.setUp()
        desk.video()
        journal = test_feedback.journal
        source = journal.load(desk.state)
        view = source['video_review']
        view['reviewed'] = True
        main, copy = view['items']
        for item, choice in zip(view['items'], ('keep', 'review')):
            item['selection'] = choice
            item['segments']['review_key'] = item['segment_plan']['key']
        journal.save(desk.state, source)
        original = journal.digest(desk.state)
        batch = Path(desk.root) / 'suggestions.json'

        def launch(*args, success=True):
            result = subprocess.run([sys.executable, '-B', test_feedback.workspace.__file__,
                                     '--root', str(desk.root), *args], capture_output=True, timeout=30)
            self.assertEqual(result.returncode == 0, success, result.stderr)

        def grids(*args):
            launch('video-grids', *args)
            return journal.load(desk.runtime / 'video-grids' / 'index.json')['sheets']

        def apply(data, success=True):
            batch.write_text(json.dumps(data))
            launch('video-review', '--analysis-batch', str(batch), '--no-open', success=success)

        self.assertFalse(grids())
        sheet, = grids('--discover')
        row, = sheet['rows']
        entry = {key: row[key] for key in ('id', 'key', 'sha256')}
        event = row['events'][0]
        entry['picks'] = [dict(kind='visual', candidate=event['id'], frames=[event['frames'][1]],
                               reason='Ball on the left', use='Lead-in')]
        unsupported = dict(entry, picks=[dict(entry['picks'][0], kind='narrative')])
        apply(dict(discoveries=[unsupported]), success=False)
        for bad in (dict(discoveries=[entry, entry]), dict(discoveries=[dict(entry, sha256='bad')]),
                    dict(discoveries=[entry], decisions=[]), dict(discoveries=[dict(entry, key='stale')])):
            apply(bad, success=False)
            self.assertEqual(journal.digest(desk.state), original)
        apply(dict(discoveries=[entry], listen=True), success=False)
        self.assertEqual(journal.digest(desk.state), original)
        apply(dict(discoveries=[entry]))
        saved = journal.load(desk.state)
        self.assertEqual(saved['video_review']['revision'], view['revision'] + 1)
        for item in saved['video_review']['items']:
            suggestion = item.pop('discovery')
            self.assertEqual(suggestion['picks'][0]['use'], 'Lead-in')
            self.assertNotIn('sound', suggestion)
            self.assertIsNone(item['segments']['highlight'])
        saved['video_review']['revision'] -= 1
        self.assertEqual(saved, source)
        desk.api('video/prepare', {'action':'prepare'})
        restored = desk.api('video-state')['items']
        self.assertEqual([i['selection'] for i in restored], ['keep', 'review'])
        self.assertTrue(all(i['discovery'] == suggestion for i in restored))
        state = journal.load(desk.state)
        state['video_review']['items'][1]['discovery']['feedback_override'] = True
        journal.save(desk.state, state)
        apply(dict(discoveries=[dict(entry, picks=[], note='No usable detail')]))
        first, other = desk.api('video-state')['items']
        self.assertEqual(first['discovery']['picks'], [])
        self.assertTrue(other['discovery']['feedback_override'])
        self.assertEqual(other['discovery']['picks'], suggestion['picks'])
        image = desk.runtime / 'video-grids' / sheet['file']
        image.write_bytes(b'changed')
        apply(dict(discoveries=[entry]), success=False)
        self.assertFalse(grids('--discover'))

    def test_retention_requires_three_ordered_frames_for_actions_and_no_discard(self):
        row = dict(key='plan', evidence=[dict(id=f'F{n}', at=n, shot=1 if n<4 else 2) for n in range(1, 6)],
                   windows=[dict(at=0, end=4, frames=['F1', 'F2', 'F3'], shot=1),
                            dict(at=4, end=7, frames=['F4', 'F5'], shot=2)])
        action = dict(at=.5, end=3.5, frames=['F1', 'F2', 'F3'], kind='narrative',
                      reason='The ball leaves the table and lands', use='Opening')
        still = dict(at=4, end=6, frames=['F5'], kind='visual', reason='Warm light', use='Close')

        def decide(*picks, mode='excerpts'):
            entry = dict(retention=dict(mode=mode, reason='Keep both beats'), picks=list(picks))
            return video_segments.retention_review(entry, 7, row)

        self.assertEqual(decide(action, still)['picks'][0]['times'], [1, 2, 3])
        for mode in ('whole', 'review'):
            self.assertEqual(decide(mode=mode)['retention']['mode'], mode)
        for bad in (dict(frames=['F2']), dict(frames=['F2','F1','F3']), dict(end=2.9),
                    dict(frames=['F2','F3','F4'], end=5), dict(end=4.5), dict(reason=''),
                    dict(at=-1), dict(kind='emotion', frames=['F2']), dict(at=True)):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                decide(dict(action, **bad))
        for case in ([], [action, action], [still, action], [dict(action, at=0, end=4), dict(still, end=7)]):
            with self.assertRaises(ValueError):
                decide(*case)
        with self.assertRaises(ValueError):
            decide(mode='discard')

    def test_recheck_keeps_choices_and_requires_current_sheet(self):
        desk = test_feedback.FeedbackTest()
        self.addCleanup(desk.doCleanups)
        desk.setUp()
        desk.video()
        journal = test_feedback.journal
        source = journal.load(desk.state)
        view = source['video_review']
        main, copy = view['items']
        main['selection'] = 'review'
        main['discovery'] = dict(key=main['segment_plan']['key'], picks=[], sound=dict(at=1, end=2))
        copy['discovery'] = dict(main['discovery'], feedback_override=True)
        journal.save(desk.state, source)
        original = journal.digest(desk.state)
        path = desk.root / 'batch.json'

        def command(*args, success=True):
            r = subprocess.run([sys.executable, '-B', test_feedback.workspace.__file__, '--root', str(desk.root),
                                *args], capture_output=True, timeout=40)
            self.assertEqual(r.returncode == 0, success, r.stderr)
            if not success:
                self.assertEqual(journal.digest(desk.state), original)

        command('video-grids', '--retention')
        sheet, = journal.load(desk.runtime / 'video-retention' / 'index.json')['sheets']
        row, = sheet['rows']
        window = next(w for w in row['windows'] if len(w['frames']) >= 3)
        entry = {k:row[k] for k in ('id', 'sha256', 'key')}
        entry.update(sheet=sheet['digest'], retention=dict(mode='whole', reason='Complete interaction'),
                     picks=[dict(kind='narrative', at=window['at'], end=window['end'], frames=window['frames'][:3],
                                 reason='They turn', use='Reaction')])

        def run(record, success=False):
            journal.save(path, dict(discoveries=[record]))
            command('video-review', '--no-open', '--analysis-batch', str(path), success=success)

        run(dict(entry, sheet='stale'))
        run(dict(entry, selection='discard'))
        run(dict(entry, retention=dict(mode='copy', reason='Looks alike')))
        run(entry, success=True)
        after = journal.load(desk.state)
        result = after['video_review']['items'][0]['discovery']
        self.assertNotIn('sound', result)
        self.assertEqual(result['retention'], entry['retention'])
        self.assertEqual(len(result['picks'][0]['times']), 3)
        main['discovery'] = result
        view['revision'] += 1
        self.assertEqual(after, source)
        original = journal.digest(desk.state)
        (desk.runtime / 'video-retention' / sheet['file']).write_bytes(b'changed')
        run(entry)
