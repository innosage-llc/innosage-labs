"""Run-bound review usage. No provider access, machine login or user media."""
import copy
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

import usage_demo as demo
import usage_loopback as loopback

sys.path.insert(0, str(demo.SKILL / 'scripts'))
import codex_review_usage as client
import review_usage as usage


def receipt(photos=20, durations=()):
    state = dict(run='one', remaining={}, status='ready',
                 verification=dict(run='one', result='passed', pending_count=0))
    usage.begin(state)
    clips = [dict(id=str(n), analysis=dict(duration=t)) for n, t in enumerate(durations)]
    pending = dict(photos=list(range(photos)), visual=[row['id'] for row in clips],
                   overview=[row['id'] for row in clips])
    usage.scope(state, {}, pending, clips)
    return state


def event(i, c, o, r):
    return dict(total=dict(inputTokens=i, cachedInputTokens=c, outputTokens=o,
                           reasoningOutputTokens=r, totalTokens=i + o))


class UsageTest(unittest.TestCase):
    def setUp(self):
        self.state = receipt()
        self.record = self.state['usage_record']

    def send(self, method='chatgpt', *, paid=False, transform=None, **kwargs):
        server = self.server = demo.stream(method, demo.PHOTO, **kwargs)
        if transform:
            data = [json.loads(line) for line in server.stdout]
            transform(data)
            server.stdout = io.BytesIO(b''.join(json.dumps(row).encode() + b'\n' for row in data))
        self.saved = []
        with mock.patch.object(client, 'start_server', return_value=server):
            payload = client.analyze(dict(input=[]), paid, self.record,
                                     lambda: self.saved.append(copy.deepcopy(self.state)))
        self.assertEqual(payload, demo.PHOTO)
        return usage.summary(self.state, {})

    def test_persist_before_request_deduplicate_and_never_query_login_on_reopen(self):
        measured = self.send()
        self.assertEqual(usage.summary(self.saved[0], {})['status'], 'unavailable')
        record = json.dumps(self.saved[-1])
        for private in (demo.PRIVATE, 'fixture-thread', 'fixture-turn', 'Clear smile', 'authorization'):
            self.assertNotIn(private, record)
        self.assertEqual((measured['method'], measured['calls'], measured['raw'], measured['usd']),
                         ('chatgpt', 1, 5250, None))
        with mock.patch.dict(os.environ, OPENAI_API_KEY=demo.PRIVATE), mock.patch.object(client, 'Popen') as spy:
            self.assertEqual(usage.summary(json.loads(record), {}), measured)
            spy.assert_not_called()
        self.assertEqual(self.send(), measured)  # Same attributed turn, repeated receipt
        self.record['attempts'][1]['counts'][0] += 1
        self.assertEqual(usage.summary(self.state, {})['status'], 'partial')

    def direct(self, number, model=client.MODEL, tier='default', usage_data=None):
        body = usage_data or dict(input_tokens=5000, input_tokens_details=dict(cached_tokens=4000),
                                  output_tokens=250, output_tokens_details=dict(reasoning_tokens=100),
                                  total_tokens=5250)
        response = list(loopback._stream(number, demo.PHOTO, body, model, tier))[-1]['response']
        connection = mock.Mock()
        connection.getresponse.return_value.status = 200
        connection.getresponse.return_value.read.return_value = json.dumps(response).encode()
        with mock.patch.object(client, 'HTTPSConnection', return_value=connection) as connect, \
                mock.patch.dict(os.environ, OPENAI_API_KEY=loopback._DUMMY, OPENAI_BASE_URL=demo.PRIVATE):
            actual = client.analyze(dict(input=[]), True, self.record, lambda: None, direct=True)
        connect.assert_called_once_with('api.openai.com', timeout=180)
        self.assertEqual(connection.request.call_args.args, ('POST', '/v1/responses'))
        self.assertEqual(actual, demo.PHOTO)
        self.assertNotIn(loopback._DUMMY, json.dumps(self.record))
        return usage.summary(self.state, {})

    def test_api_totals_and_incremental_retries(self):
        first = self.direct(1)
        second = self.direct(2)
        self.assertEqual(first['calls'], 1)
        self.assertEqual([second[k] for k in ('input', 'cached', 'output', 'reasoning', 'raw')],
                         [10000, 8000, 500, 200, 10500])
        self.assertEqual([second[k] for k in ('weighted', 'value', 'unit', 'usd', 'price_date')],
                         [4900, 24500, 'photos', None, None])

    def test_codex_missing_effective_model_never_infers_tariff(self):
        result = self.send('apiKey', paid=True)
        self.assertEqual((result['raw'], result['usd'], result['model']), (5250, None, None))
        request = [json.loads(line) for line in self.server.stdin.getvalue().splitlines()]
        thread = next(r['params'] for r in request if r['method'] == 'thread/start')
        self.assertTrue(thread['ephemeral'])
        self.assertEqual(thread['modelProvider'], 'openai')
        self.assertEqual(next(r['params']['serviceTierForTurn'] for r in request if r['method'] == 'turn/start'),
                         'default')

    def test_unsupported_tariff_never_guessed(self):
        result = self.send('apiKey', paid=True, reroute=True)
        self.assertEqual(result['status'], 'measured')
        self.assertIsNone(result['usd'])
        self.assertNotIn(demo.PRIVATE, json.dumps(self.record))
        for model, tier in [(demo.PRIVATE, 'default'), (client.MODEL, 'priority'), (client.MODEL, None)]:
            self.record['attempts'].clear()
            result = self.direct(1, model, tier)
            self.assertEqual((result['raw'], result['usd']), (5250, None))
            self.assertNotIn(demo.PRIVATE, json.dumps(self.record))
        self.record['attempts'].clear()
        self.direct(2)
        attempt = self.record['attempts'][0]
        for extra in (dict(model=demo.PRIVATE), dict(model=client.MODEL, standard=False),
                      dict(model=client.MODEL, standard=True, counts=[272001, 0, 50, 0])):
            attempt.update(extra)
            public = usage.summary(self.state, {})
            self.assertIsNone(public['usd'])
            self.assertNotIn(demo.PRIVATE, json.dumps(public))
        attempt['counts'] = [272000, 0, 0, 0]
        self.assertIsNone(usage.summary(self.state, {})['usd'])

    def test_direct_requires_explicit_authorization_and_successful_response(self):
        with mock.patch.object(client, 'HTTPSConnection') as connect, \
                mock.patch.dict(os.environ, OPENAI_API_KEY=loopback._DUMMY):
            with self.assertRaises(ValueError):
                client.analyze(dict(input=[]), False, self.record, lambda: None, direct=True)
            connect.assert_not_called()
            connect.return_value.getresponse.return_value.status = 307
            with self.assertRaises(ValueError) as failed:
                client.analyze(dict(input=[]), True, self.record, lambda: None, direct=True)
            self.assertEqual(connect.return_value.request.call_count, 1)
            self.assertNotIn(loopback._DUMMY, str(failed.exception))
            self.assertEqual(usage.summary(self.state, {})['method'], 'unknown')
        with mock.patch.dict(os.environ, OPENAI_API_KEY=''), mock.patch.object(client, 'HTTPSConnection') as connect:
            with self.assertRaises(ValueError):
                client.analyze(dict(input=[]), True, self.record, lambda: None, direct=True)
            connect.assert_not_called()

    def test_no_inference_on_auth_conflict_or_custom_provider(self):
        for auth, paid, change in [
            ('apiKey', False, None), ('chatgpt', True, None), ('unrecognized', False, None),
            ('chatgpt', False, lambda r: r[1]['result']['config'].update(openai_base_url=demo.PRIVATE)),
            ('chatgpt', False, lambda r: r[1]['result']['config'].update(model_providers={'openai': {'env_key': 'ALT'}})),
            ('chatgpt', False, lambda r: r[2]['result'].update(requiresOpenaiAuth=False)),
            ('chatgpt', False, lambda r: r[3]['result'].update(modelProvider='alternate')),
            ('chatgpt', False, lambda r: r[4]['result']['account'].update(type='apiKey')),
        ]:
            with self.assertRaises(ValueError) as caught:
                self.send(auth, paid=paid, transform=change)
            self.assertNotIn(demo.PRIVATE, str(caught.exception))
            self.assertNotIn(b'turn/start', self.server.stdin.getvalue())
            self.assertEqual(self.record['attempts'], [])

    def test_identity_changed_within_or_across_turns(self):
        self.send()
        both = self.send('apiKey', paid=True, sequence=2)
        self.assertEqual((both['method'], both['raw'], both['usd']), ('mixed', 10500, None))
        changed = self.send(after='apiKey', sequence=3)
        self.assertEqual((changed['method'], changed['status'], changed['value']), ('ambiguous', 'partial', None))
        self.record['attempts'].clear()
        conflict = self.send(transform=lambda r: r.insert(7, dict(method='account/updated',
                                                                  params=dict(authMode='apikey'))))
        self.assertEqual(conflict['method'], 'ambiguous')

    def test_foreign_usage_missing_and_external(self):
        missing = self.send(missing=True)
        self.assertEqual((missing['method'], missing['status'], missing['raw']), ('chatgpt', 'estimated', None))
        self.assertGreater(missing['estimate']['value'], 0)
        self.assertIsNone(missing['usd'])
        partial = self.send(sequence=2)
        self.assertEqual((partial['status'], partial['raw'], partial['weighted']), ('partial', 5250, None))
        self.record['attempts'].clear()
        usage.external(self.state)
        self.assertIsNone(usage.summary(self.state, {})['raw'])
        with_external = self.send('apiKey', paid=True)
        self.assertEqual((with_external['raw'], with_external['status'], with_external['usd']),
                         (5250, 'partial', None))

    def test_frozen_denominators_video_mixed_and_zero(self):
        self.send()
        for n, durations, expected in [(0, [10, 20], ('video', 4900)), (0, [None], ('total', 2450)),
                                       (20, [30], ('total', 2450)), (0, [], ('total', 2450))]:
            state = receipt(n, durations)
            state['usage_record']['attempts'] = self.record['attempts']
            usage.scope(state, {}, {}, [])
            result = usage.summary(state, {})
            self.assertEqual((result['unit'], result['value']), expected)
        self.assertEqual(usage.summary(receipt(0), {})['status'], 'no_calls')
        self.assertIsNone(usage.summary(receipt(), {})['raw'])
        self.assertIsNone(usage.summary({}, {})['raw'])

    def test_stale_inventory_verification_damage_and_foreign_run(self):
        self.send()
        self.assertEqual(usage.summary(self.state, dict(items=[dict(id='new')])), usage.empty())
        for path, value in [('run', 'two'), ('verification', {}), ('remaining', {'photos': 1})]:
            self.assertEqual(usage.summary(dict(self.state, **{path: value}), {}), usage.empty())
        self.state['status'] = 'paused'
        self.assertEqual(usage.summary(self.state, {})['status'], 'partial')
        self.state['status'] = 'ready'
        for bad in ([1, 2, 3, 0], [True, 0, 3, 0], [-1, 0, 1, 0], [5, 4, 3, 4], [2**55, 0, 0, 0], None):
            self.record['attempts'][0]['counts'] = bad
            self.assertIsNone(usage.summary(self.state, {})['raw'])

    def test_cumulative_events_reset_and_cache_writes(self):
        row = dict(standard=True)
        for sample in [event(50, 10, 5, 0), event(120, 30, 15, 5), event(120, 30, 15, 5)]:
            sample['last'] = event(50, 10, 5, 0)['total']
            client.observe(row, sample)
        self.assertEqual(row['counts'], [120, 30, 15, 5])
        self.assertNotIn('gap', row)
        sample['total']['cacheWriteInputTokens'] = 10
        client.observe(row, sample)
        self.assertFalse(row['standard'])
        client.observe(row, event(30, 10, 2, 0))
        self.assertTrue(row['gap'])
        self.assertEqual(row['counts'], [120, 30, 15, 5])

    def test_no_credentials_or_media_paths_in_provider_metadata(self):
        with mock.patch.dict(os.environ, OPENAI_API_KEY=demo.PRIVATE, CODEX_API_KEY=demo.PRIVATE,
                             OPENAI_BASE_URL=demo.PRIVATE), mock.patch.object(client, 'Popen') as launch:
            client.start_server('.')
            self.assertNotIn(demo.PRIVATE, str(launch.call_args))
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            grid = root / 'grids' / 'grid-01.jpg'
            grid.parent.mkdir()
            grid.write_bytes(b'\xff\xd8\xff\xda\x00\x02demo\xff\xd9')
            report = dict(requirement='photos', numbers=[1], artifact=str(grid), run=demo.PRIVATE,
                          review_token=demo.PRIVATE, instruction='Review the grid',
                          submission_shape=dict(review_token=demo.PRIVATE))
            with mock.patch('review_sheets.photo', return_value=[grid.read_bytes()]):
                packet = json.dumps(client.packet(report, root))
            self.assertNotIn(demo.PRIVATE, packet)
            self.assertNotIn(str(root), packet)
            with self.assertRaises((ValueError, OSError)):
                client.packet(dict(requirement='events', items=[dict(number=1, preview='other.jpg')]), root)


@unittest.skipUnless(sys.platform == 'darwin', 'Disposable macOS installation and native previews')
class InstalledUsageTest(unittest.TestCase):
    def test_installed_workbench_both_signins_and_rejected_retry(self):
        for method in ('api_key', 'chatgpt'):
            p = subprocess.run([sys.executable, '-B', demo.__file__, method, '--check'], capture_output=True,
                               timeout=180)
            self.assertEqual(p.returncode, 0)
            result = json.loads(p.stdout)
            self.assertEqual((result['calls'], result['raw'], result['method']), (2, 10500, method))
            self.assertTrue(result['simulated'])
        p = subprocess.run([sys.executable, '-B', '-c', """
import usage_demo as demo
with demo.album() as (launch, runtime, url):
    demo.offline(launch, runtime, 'chatgpt', retry=True, switch=True)
    result = demo.usage(url)
    assert (result['calls'], result['raw'], result['method'], result['usd']) == (3, 15750, 'mixed', None)
    assert result['efficiency']['retry_count'] == 1
    assert result['efficiency']['retries']['measured']['input'] == 5000
    assert demo.usage(url) == result
"""], cwd=Path(demo.__file__).parent, capture_output=True, timeout=180)
        self.assertEqual(p.returncode, 0)
