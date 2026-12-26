"""Manual zero-token checks only. No CI, threshold or promise registry hook."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

import albums
import codex_review
import report
import review
from usage import FIELDS, Meter, score

PHOTOS = dict(eligible=20, seconds=0, mixed=False)


def event(*values):
    return dict(zip(FIELDS, values), reasoning_output_tokens=10)


class Accounting(unittest.TestCase):
    def test_reference_example_and_units(self):
        result = score((10000, 8000, 500), PHOTOS)
        self.assertEqual((result['raw'], result['weighted'], result['value']), (10500, 4900, 24500))
        for scope, expected in [(dict(seconds=30), 9800), (dict(eligible=0), 4900),
                                (dict(mixed=True, seconds=30), 4900)]:
            self.assertEqual(score((10000, 8000, 500), dict(PHOTOS, **scope))['value'], expected)
        for values in [None, (1, 2, 3), (1, None, 2), (1, 1), (10, 8, False)]:
            self.assertIsNone(score(values, PHOTOS)['value'])

    def test_exclusive_child_retry_and_cumulative_replay(self):
        meter = Meter('synthetic')
        meter.observe('parent', 2, event(8000, 7000, 400), cumulative=True)
        meter.observe('parent', 1, event(5000, 4200, 300), cumulative=True)
        meter.observe('parent', 2, event(8000, 7000, 400), cumulative=True)
        meter.observe('child', 1, event(1000, 500, 50))  # rejected
        meter.observe('child', 2, event(1000, 500, 50))  # actual retry
        self.assertEqual(meter.totals(), (10000, 8000, 500))
        self.assertEqual(meter.counts['duplicate_events'], 1)
        meter.observe('parent', 3, event(50, 0, 20), cumulative=True)
        self.assertIsNone(meter.totals())

    def test_invalid_is_never_zero(self):
        for bad in [None, {}, event(2, 3, 10), event(1, 0, -1), event(True, 0, 1),
                    event(2, 0), event(2, 0, 1.5)]:
            meter = Meter('unknown')
            meter.observe('t', 1, bad)
            self.assertIsNone(meter.totals())
        meter = Meter('missing')
        meter.request(1, 1, [])
        self.assertIsNone(meter.totals())

    def test_codex_repeated_turn_and_reused_thread(self):
        done = dict(type='turn.completed', usage=event(10000, 8000, 500))
        packet = '\n'.join(map(json.dumps, [dict(type='thread.started', thread_id='a'),
                                           dict(type='turn.started'), done, done]))
        threads = set()
        meter = Meter('test')
        codex_review.parse(packet, meter, threads)
        self.assertEqual(meter.totals(), (10000, 8000, 500))
        self.assertEqual(meter.counts['duplicate_events'], 1)
        other = Meter('test')
        with self.assertRaises(ValueError):
            codex_review.parse(packet, other, threads)
        self.assertIsNone(other.totals())

    def test_failed_invocation_preserves_only_attributed_usage(self):
        start = [dict(type='thread.started', thread_id='a'), dict(type='turn.started')]
        done = dict(type='turn.completed', usage=event(10000, 8000, 500))
        error = dict(type='error', message='synthetic failure')
        with tempfile.TemporaryDirectory() as folder, mock.patch('subprocess.run') as cmd:
            rt = Path(folder)
            (rt / 'grids').mkdir()
            (rt / 'grids/grid-01.jpg').write_bytes(b'test')
            cmd.return_value.returncode = 1
            cmd.return_value.stderr = b''
            for suffix, expected in [([done], (10000, 8000, 500)),
                                     ([done, error], (10000, 8000, 500)),
                                     ([error], None), ([dict(type='turn.completed')], None),
                                     ([done, dict(done, usage=event(5000, 0, 1))], None)]:
                cmd.return_value.stdout = '\n'.join(map(json.dumps, start + suffix)).encode()
                meter = Meter('fresh-100')
                with self.assertRaises(ValueError):
                    codex_review.review(rt, [1, 2, 3, 4], meter, set())
                self.assertEqual(meter.counts['calls'], 1)
                self.assertEqual(meter.counts['rejected'], 1)
                self.assertEqual(meter.totals(), expected)
                self.assertTrue(meter.failure or meter.gap)
                row = dict(score(meter.totals(), PHOTOS), status='partial', gap=meter.failure)
                self.assertEqual(report.compare(row, row)['direction'], 'inconclusive')

    def test_unavailable_login_has_no_zeros_or_calls(self):
        scope = dict(PHOTOS, fixture='demo')
        args = mock.Mock(compare=True, live=True, extra_frame=False, explanation=None, evidence=None)
        with mock.patch.object(sys, 'path', sys.path.copy()), \
                mock.patch.object(review, 'resolve', return_value=dict(baseline='a', candidate='b')), \
                mock.patch.object(review, 'extract', return_value='.'), \
                mock.patch.dict(sys.modules, hero_sample=mock.Mock()), \
                mock.patch.object(albums, 'generate'), \
                mock.patch.object(albums, 'fixture', return_value=(None, None, None, scope)), \
                mock.patch.object(codex_review, 'login', return_value=None), \
                mock.patch.object(review, 'measure') as run:
            result = review.execute(args)
        run.assert_not_called()
        for scenario in result['scenarios']:
            self.assertEqual(scenario['summary']['direction'], 'inconclusive')
            for pair in scenario['pairs']:
                for side in ('candidate', 'baseline'):
                    self.assertIsNone(pair[side]['raw'])
                    self.assertEqual(pair[side]['status'], 'blocked')
        self.assertIn('ChatGPT sign-in or CLI unavailable', report.render(result))

    def test_no_api_or_ambient_auth(self):
        with mock.patch.dict('os.environ', {'OPENAI_API_KEY': 'fake', 'CODEX_API_KEY': 'fake'}):
            self.assertFalse({'OPENAI_API_KEY', 'CODEX_API_KEY'} & codex_review.environment().keys())
        with mock.patch('subprocess.run') as cmd:
            cmd.return_value.returncode = 0
            cmd.return_value.stdout, cmd.return_value.stderr = b'Using API key', b''
            self.assertIsNone(codex_review.login())

    def test_main_resolution_ignores_concurrent_fetch_head(self):
        main, head = 'a' * 40, 'b' * 40
        def fake_git(command, *args):
            if command == 'remote':
                return 'https://github.com/innosage-llc/innosage-labs.git'
            if command == 'ls-remote':
                return main + '\trefs/heads/main'
            if command == 'rev-parse':
                return head if args == ('HEAD',) else 'c' * 40
            return ''
        with mock.patch.object(review, 'git', side_effect=fake_git) as git:
            self.assertEqual(review.resolve(True), dict(baseline=main, candidate=head))
            git.assert_any_call('fetch', '--quiet', '--no-tags', '--no-write-fetch-head', 'origin', main)

    def test_only_matched_complete_pairs(self):
        a = dict(report.settings('one', 'simulated', None), **PHOTOS, case='one', fixture='seed',
                 unit='per 100', completed=20, missing=0, status='verified', value=100)
        b = dict(a, value=120)
        self.assertEqual(report.compare(a, b), dict(direction='increased', change=20, percent=20))
        self.assertEqual(report.compare(b, a)['direction'], 'decreased')
        self.assertEqual(report.compare(a, a)['direction'], 'unchanged')
        self.assertIsNone(report.compare(dict(a, value=0), b)['percent'])
        for mismatch in [dict(source='measured'), dict(missing=1), dict(status='paused'),
                         dict(completed=18), dict(fixture='changed'), dict(cache='warm'),
                         dict(metric='v2'), dict(eligible=25), dict(model='other'), dict(value=None)]:
            self.assertEqual(report.compare(a, dict(b, **mismatch))['direction'], 'inconclusive')
        self.assertEqual(report.compare(None, b)['direction'], 'inconclusive')

    def test_paired_statistics(self):
        pairs = [dict(baseline=dict(value=x), candidate=dict(value=y), change=y-x)
                 for x, y in [(10, 13), (12, 9), (20, 21)]]
        self.assertEqual(report.summarize(pairs, 3)['change'], dict(median=1, low=-3, high=3))
        self.assertEqual(report.summarize(pairs[:-1], 3)['direction'], 'inconclusive')


def inspect_matrix(path):
    """Check coverage and accounting in a real manual suite without comparing efficiency."""
    doc = json.loads(Path(path).read_text())
    assert doc['source'] == 'simulated' and doc['advisory']
    assert {s['case'] for s in doc['scenarios']} == set(albums.CASES)
    for side in doc['revisions']:
        rows = {s['case']: s['pairs'][0][side] for s in doc['scenarios']}
        for name, row in rows.items():
            assert row['source'] == 'simulated' and len(row['fixture']) == 64
            assert row['missing'] == int(name in ('corrupt', 'cancel')), name
            assert row['completed'] + row['missing'] == row['eligible'], name
            assert row['status'] == {'cancel': 'paused', 'fresh-0': 'empty'}.get(name, 'verified'), name
            assert (row['value'] is None) == (name == 'missing'), name
            if name != 'missing':
                assert row['raw'] == row['I'] + row['O']
        for n in albums.SCALE:
            row = rows[f'fresh-{n}']
            assert row['completed'] == n and row['work']['sheets'] == (n+15)//16
        assert rows['add-20']['eligible'] == 20 and rows['add-20']['reused'] == 100
        assert rows['add-20']['work']['context_cells'] == 4
        assert rows['selection']['quality']['exact'] == 2
        assert rows['selection']['quality']['no_capture'] == 1
        assert rows['selection']['quality']['burst'] >= 2
        for name in albums.CLIPS:
            assert rows[name]['work']['frames'] and rows[name]['unit'] == 'per minute'
        for name in ('sound-on', 'sound-off'):
            q = rows[name]['quality']
            assert q['live_pairs'] == 1 and q['live_suggestions'] == 1 and q['reviewed_clips'] == 3
            assert rows[name]['unit'] == 'total' and q['events'] == 3
            hints = 3 if name == 'sound-on' else 0
            assert rows[name]['work']['event_cues'] == hints
            assert rows[name]['work']['cues'] == 3 + hints
        for name in ('preview', 'reopen', 'browse', 'change-pick', 'export'):
            assert rows[name]['work']['calls'] == 0
        assert rows['export']['work']['exported'] == 1
        assert rows['edit']['completed'] == 1 and rows['remove']['reused'] == 7
        assert rows['reassess']['rechecked'] == 3 and rows['reset']['completed'] == 8
        for name in ('resume', 'partial', 'retry', 'stale'):
            work = rows[name]['work']
            assert work['retries'] == work['repeats'] == 1
            assert work['rejected'] == int(name != 'resume')
        assert rows['warm']['C'] > 0 and rows['cold']['C'] == 0
        assert rows['repeated']['work']['duplicate_events'] == rows['repeated']['work']['calls']
    print(f"Inspected {len(albums.CASES)} cases per revision")


if __name__ == '__main__':
    if len(sys.argv) > 1:
        for filename in sys.argv[1:]:
            inspect_matrix(filename)
    else:
        unittest.main()
