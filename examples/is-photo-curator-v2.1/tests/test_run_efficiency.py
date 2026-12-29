"""Exercise the shipped receipt model and ZIP with synthetic records only."""
import copy
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import time
import unittest
from unittest import mock
import zipfile

import ordinary_usage

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'skill/is-photo-curator/scripts'))
import codex_review_usage as provider
import curation_diagnostics as diagnostics
import host_usage
import review_usage as usage


def fixture(photos=2, seconds=60):
    state = dict(run='privateRun', status='ready', remaining={}, submitted=1,
                 started=time.time()-20, updated=time.time(), claimed=1, desk='unified',
                 timing=dict(active='ready', totals={'videos/video': 45, 'videos/general': 30,
                                                      'preview/general': 225}),
                 verification=dict(run='privateRun', result='passed', pending_count=0))
    data = dict(items=[])
    usage.begin(state)
    videos = [] if seconds is False else [dict(id='secret', analysis=dict(duration=seconds, frames=[0, 1, 2]))]
    pending = dict(photos=list(range(photos)), video=[v['id'] for v in videos], overview=[v['id'] for v in videos])
    usage.scope(state, data, pending, videos)
    return state, data


def sample(key, stage, counts, **meta):
    return dict(key=key, stage=stage, counts=counts, method='unknown', source='codex_host',
                incomplete=False, **meta)


class RunEfficiency(unittest.TestCase):
    def test_weighted_cache_share_matched_subset_and_missing_details(self):
        state, data = fixture()
        state['usage_record']['attempts'] = [
            sample('a', 'photos', [100, 100, 40, 20]),
            sample('b', 'video', [900, 0, 60, None]),
            sample('c', 'events', [400, None, 10, None]),
            sample('d', 'video', [500, None, None, None])]
        u = usage.summary(state, data)
        self.assertEqual((u['status'], u['raw'], u['weighted'], u['usd']), ('partial', 1510, None, None))
        e = u['efficiency']
        m = e['measured']
        self.assertEqual((m['input'], m['output'], m['reasoning'], m['reasoning_coverage']), (1900, 110, 20, 1))
        self.assertEqual((m['cache_percent'], m['cache_coverage'], m['matched_input'], m['uncached']), (10, 2, 1000, 900))
        self.assertEqual((m['raw_coverage'], m['count']), (3, 4))
        self.assertEqual(e['photo']['measured']['raw_per_unit'], 70)
        self.assertEqual(e['photo']['measured']['uncached_per_unit'], 0)
        self.assertEqual(e['video']['measured']['raw_per_unit'], 960)
        self.assertEqual(e['video']['measured']['per_frame'], 320)
        self.assertEqual(e['seconds_per_minute'], 75)
        self.assertEqual(e['stages']['events']['measured']['raw'], 410)
        self.assertIsNone(e['retry_count'])

    def test_large_mixed_run_and_time_groups(self):
        cases = ordinary_usage.efficiency_cases()
        for kind, u in cases.items():
            self.assertEqual(u['status'], kind)
            e = u['efficiency']
            self.assertEqual((e['observed'], e['photos'], e['videos'], e['seconds_per_minute']), (207, 240, 165, 79))
            self.assertEqual((e['retry_count'], e['sampled_frames']), (1, 660))
            self.assertLessEqual(len(e['timeline']), 6)
            for source in ('measured', 'estimated'):
                self.assertEqual(sum(t.get(source, {}).get('raw', 0) for t in e['timeline']), e[source]['raw'] or 0)
        local = cases['estimated']
        self.assertEqual((local['estimate']['raw'], local['estimate']['value']), (1500000, 1700000))
        self.assertIsNone(local['efficiency']['measured']['cache_percent'])
        self.assertEqual(local['efficiency']['retries']['estimated']['input'], 7000)
        self.assertEqual(local['efficiency']['video']['estimated']['raw_per_unit'], 166 * 7250 / 22.5)
        self.assertEqual(cases['partial']['efficiency']['measured']['cache_coverage'], 99)

    def test_rates_need_eligible_denominators_and_real_attribution(self):
        for photos, seconds, stage in [(2, False, 'photos'), (0, 30, 'visual'), (0, None, 'video'),
                                        (0, 0, 'video'), (0, False, 'photos')]:
            state, data = fixture(photos, seconds)
            state['usage_record']['attempts'] = [sample('private', stage, [0, 0, 100, 20])]
            e = usage.summary(state, data)['efficiency']
            self.assertIsNone(e['measured']['cache_percent'])
            if photos:
                self.assertEqual(e['photo']['measured']['raw_per_unit'], 50)
            elif seconds:
                self.assertEqual(e['video']['measured']['raw_per_unit'], 200)
            else:
                self.assertNotIn('raw_per_unit', e['video' if stage == 'video' else 'photo']['measured'])
                self.assertNotIn('seconds_per_minute', e)
        state, data = fixture()
        state['usage_record'].update(external=True, unmetered=[dict(version='pc-payload-v1', text=50, output=20)])
        e = usage.summary(state, data)['efficiency']
        self.assertEqual(e['stages']['shared']['estimated']['raw'], 70)
        self.assertFalse(e['video'] or e['photo'] or e['timeline'])
        self.assertIsNone(e['retry_count'])

    def test_launch_adapter_binding_retries_context_and_export_privacy(self):
        state, data = fixture()
        state.update(status='review', begun='private-stamp', claim=dict(requirement='video', ids=['secret']),
                     clip=dict(id='secret', number=1))
        supplied = dict(run=state['run'], batch=1, scope='request', response_id='private-response',
                        input_tokens=1200, cached_tokens=400, output_tokens=200, reasoning_output_tokens=50,
                        context_tokens=3000, thread_token_usage=dict(input_tokens=95000))
        with mock.patch.dict(os.environ, PC_REVIEWER_ID='controlled'):
            state['review_owner'] = host_usage.curation_control.reviewer(state)
            for changes in [dict(batch=2), dict(run='foreign'), dict(scope='turn'), dict(response_id=''),
                            dict(cached_tokens=1400), dict(total_tokens=9000), dict(output_tokens=True)]:
                os.environ['PC_HOST_METRICS'] = json.dumps(dict(supplied, **changes))
                self.assertIsNone(host_usage.supplied(state))
            for n in range(2):
                os.environ['PC_HOST_METRICS'] = json.dumps(dict(supplied, response_id='private-'+str(n),
                                                               context_tokens=3000+n*300))
                usage.offer(state, dict(requirement='video', video=dict(id='secret')), None)
                usage.judgment(state, dict(reason='secret'))
        record = state['usage_record']
        self.assertNotIn('secret', json.dumps(record))
        record['attempts'][0]['parts'][0]['elapsed_ms'] = 500
        state.update(status='ready')
        result = usage.summary(state, data)
        e = result['efficiency']
        self.assertEqual([row['context'] for row in e['timeline']], [3000, 3300])
        self.assertEqual((e['first_context'], e['last_context']), (3000, 3300))
        self.assertEqual(e['retries']['measured']['input'], 1200)
        self.assertEqual(e['retry_count'], 1)
        self.assertEqual(result['raw'], 2800)
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(diagnostics, 'audio_report', return_value={}):
            runtime = Path(tmp)
            (runtime / diagnostics.STATE_FILENAME).write_text(json.dumps(data))
            (runtime / 'curation-progress.json').write_text(json.dumps(state))
            diagnostics.append(runtime, state, phase='videos', action='video', clip=1)
            diagnostics.append(runtime, state, phase='events', action='general')
            with zipfile.ZipFile(io.BytesIO(diagnostics.bundle(runtime))) as z:
                report = json.loads(z.read('review-usage.json'))
                self.assertEqual(report['efficiency'], e)
                video = json.loads(z.read('video-performance.jsonl'))
                self.assertEqual((video['input_tokens'], video['cached_tokens'], video['output_tokens'],
                                  video['reasoning_tokens']), (2400, 800, 400, 100))
                for name in z.namelist():
                    self.assertNotRegex(z.read(name), b'privateRun|private-|secret|response_id|last_offer|ticket|review_owner')
        state['run'] = 'stale'
        self.assertNotIn('efficiency', usage.summary(state, data))

    def test_async_settlement_preserves_stage_shared_response_is_counted_once(self):
        state, data = fixture()
        state.update(status='review', begun='private-stamp', claim=dict(requirement='photos', ids=['p']))
        attempt = sample('same-response', 'photos', [1000, 0, 40, None])
        del attempt['stage']
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(host_usage, 'ticket', return_value='ticket'), \
                mock.patch.object(host_usage, 'binding', return_value='ticket'):
            runtime = Path(tmp)
            usage.offer(state, dict(requirement='photos'), None)
            usage.judgment(state, dict(keep=True))
            state['claim']['requirement'] = 'events'
            state['status'] = 'ready'
            (runtime / 'curation-progress.json').write_text(json.dumps(state))
            host_usage.finish(runtime, 'tool', attempt)
            state = diagnostics.snapshot(runtime)
            e = usage.summary(state, data)['efficiency']
            self.assertEqual(e['photo']['measured']['raw_per_unit'], 520)
            attempts = state['usage_record']['attempts']
            attempts.append(copy.deepcopy(attempts[0]))
            attempts[-1]['parts'][0].update(stage='events', sequence=2)
            u = usage.summary(state, data)
            self.assertEqual((u['calls'], u['raw']), (1, 1040))
            self.assertEqual(u['efficiency']['stages']['shared']['measured']['raw'], 1040)
            self.assertFalse(u['efficiency']['photo'])

    def test_response_copies_keep_only_reliable_counters_and_attribution(self):
        state, data = fixture()
        def project(*rows):
            state['usage_record']['attempts'] = list(rows)
            return usage.summary(state, data)

        photo = sample('same', 'photos', [1000, 1000, 100, 20], sequence=1, retry=False)
        self.assertEqual(project(photo), project(photo, copy.deepcopy(photo)))
        event = dict(photo, stage='events', sequence=2, counts=[1000, 0, 100, 20])
        for pair in ([photo, event], [event, photo], [photo, event, photo]):
            u = project(*pair)
            self.assertEqual((u['status'], u['calls'], u['raw'], u['reasoning']), ('partial', 1, 1100, 20))
            e = u['efficiency']
            self.assertEqual(list(e['stages']), ['shared'])
            self.assertFalse(e['photo'] or e['video'])
            self.assertEqual(e['measured']['cache_coverage'], 0)
            for name in ('cached', 'matched_input', 'cache_percent', 'uncached'):
                self.assertIsNone(e['measured'][name])
            other = sample('other', 'photos', [800, 200, 100, 10])
            e = project(*pair, other)['efficiency']
            self.assertEqual(e['photo']['measured']['raw_per_unit'], 450)
            self.assertEqual((e['measured']['cache_coverage'], e['measured']['cache_percent']), (1, 25))
        mixed = project(photo, dict(event, counts=photo['counts']))['efficiency']
        self.assertEqual(mixed['measured']['cached'], 1000)
        self.assertFalse(mixed['photo'])
        # A disputed parent cannot support its paired detail. Other fields survive.
        for counts, expected in [([1200, 1000, 100, 20], [None, None, 100, 20]),
                                 ([1000, 1000, 150, 20], [1000, 1000, None, None]),
                                 ([1000, 1000, 100, 30], [1000, 1000, 100, None])]:
            other = dict(event, counts=counts)
            self.assertEqual(project(photo, other), project(other, photo))
            self.assertEqual([project(photo, other)[k] for k in usage.METRICS], expected)

    def test_shared_response_preserves_common_stage_and_counts_resubmissions_separately(self):
        state, data = fixture(photos=1)
        first = dict(stage='photos', sequence=1, retry=False)
        correction = dict(first, sequence=2, retry=True)
        row = dict(source='host', key='one', method='unknown', incomplete=False, counts=[1000, 500, 100, None])
        event = sample('two', 'events', row['counts'], retry=False)
        for copies in ([dict(row, parts=[first, correction])],
                       [dict(row, parts=[correction]), dict(row, parts=[first]), dict(row, parts=[first])]):
            state['usage_record']['attempts'] = [*copies, event]
            u = usage.summary(state, data)
            e = u['efficiency']
            self.assertEqual((u['raw'], e['observed'], e['submissions']), (2200, 2, 3))
            self.assertEqual(e['photo']['measured']['raw_per_unit'], 1100)
            self.assertEqual((e['retry_count'], e['retry_coverage'], e['retry_input_coverage']), (1, 3, 0))
            self.assertFalse(e['retries'])
        for n, same in [(1, True), (2, False)]:
            clips = {}
            a = dict(first, stage='video', clip=1, round=1)
            b = dict(correction, stage='video', clip=n, round=1)
            state['usage_record']['attempts'] = [dict(row, parts=[a, b])]
            e = usage.summary(state, data, clips=clips)['efficiency']
            self.assertEqual('video:1' in clips, same)
            self.assertEqual(e['video']['measured']['raw_per_unit'], 1100)

    def test_reopened_legacy_events_and_live_notes_agree_in_help_and_export(self):
        import event_desk
        import review_help
        import usage_demo
        state, _ = fixture(photos=1, seconds=False)
        state.pop('usage_record')
        state['timing_inventory'] = event_desk.digest([['photo', 123, 456]])
        photo = dict(id='photo', kind='photo', recommendation=True, size=123, mtime_ns=456,
                     reason=usage_demo.PHOTO['decisions'][0]['reason'], paired_id='motion')
        data = dict(status='adjusting', items=[photo, dict(id='motion', kind='live_attachment', paired_id='photo')])
        plan = copy.deepcopy(usage_demo.EVENT)
        plan['events'][0]['scenes'][0]['ids'] = ['photo']
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(diagnostics, 'audio_report', return_value={}):
            runtime = Path(tmp).resolve()
            (runtime / diagnostics.STATE_FILENAME).write_text(json.dumps(data))
            (runtime / 'video-context').mkdir()
            (runtime / 'video-context/live-notes.json').write_text(json.dumps(dict(photo=dict(reason='Private laughter.'))))
            for audio, events in ((False, {}), (False, plan), (True, plan)):
                state['audio'] = audio
                (runtime / 'curation-progress.json').write_text(json.dumps(state))
                (runtime / 'event-map.json').write_text(json.dumps(events))
                with mock.patch.object(review_help.cur, 'load', return_value=state), mock.patch.object(review_help, 'HERE', runtime):
                    e = review_help.build_review_summary(data, dict(items=[]))['usage']['efficiency']
                with zipfile.ZipFile(io.BytesIO(diagnostics.bundle(runtime))) as z:
                    report = z.read('review-usage.json')
                    self.assertEqual(json.loads(report)['efficiency'], e)
                    self.assertNotRegex(report, b'Private laughter|open smile|Sunny park')
                raw = e['estimated']['raw']
                if audio:
                    self.assertGreater(raw, 61)
                else:
                    self.assertEqual(raw, 61 if events else 16)

    def test_provider_optional_cache_reasoning_and_rollups(self):
        direct = {}
        provider.response_usage(direct, dict(object='response', id='test', status='completed',
            usage=dict(input_tokens=900, output_tokens=100, total_tokens=1000)))
        self.assertEqual(direct['counts'], [900, None, 100, None])
        turn = {}
        for _ in range(2):
            provider.observe(turn, dict(total=dict(inputTokens=900, outputTokens=100, totalTokens=1000),
                                        last=dict(inputTokens=500, outputTokens=100, totalTokens=600)))
        self.assertEqual(turn['counts'], direct['counts'])
        self.assertNotIn('gap', turn)
