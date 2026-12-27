"""PC-15. Automatic review efficiency without a provider, user profile or real media."""
import copy
import datetime
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock

if __package__:
    from . import usage_demo as demo
else:
    import usage_demo as demo

sys.path.insert(0, str(demo.SKILL / 'scripts'))
import host_usage
import review_usage
import review_work


THREAD = '01900000-0000-7123-8456-000000000001'
SESSION = 'private-session'
TOOL = 'private-tool-call'


def write_events(path, tool=TOOL, **changes):
    counts = dict(input_tokens=1000, cached_input_tokens=400, output_tokens=200,
                  reasoning_output_tokens=50, total_tokens=1200)
    payload = dict(thread_id=THREAD, turn_id='turn-one', session_id=SESSION, response_id='response-one',
                   usage=counts, turn_token_usage=dict(input_tokens=80000), thread_token_usage=dict(input_tokens=99999))
    payload.update(changes)
    event = dict(timestamp=datetime.datetime.now(datetime.timezone.utc).isoformat(),
                 type='token_usage_record', payload=payload)
    item = dict(type='event_msg', payload=dict(type='item_completed', thread_id=THREAD, turn_id='turn-one',
                item=dict(type='CommandExecution', id=tool, command='private', aggregated_output='private')))
    path.write_text(''.join(json.dumps(row, separators=(',', ':')) + '\n'
                            for row in [event, item, dict(type='event_msg', payload=dict(type='token_count'))]))


def host(root):
    day = datetime.datetime.fromtimestamp(int(THREAD.replace('-', '')[:12], 16) / 1000, datetime.timezone.utc)
    folder = root / 'sessions' / day.strftime('%Y/%m/%d')
    folder.mkdir(parents=True)
    path = folder / f'rollout-sample-{THREAD}.jsonl'
    path.touch()
    return path, dict(CODEX_HOME=str(root), CODEX_THREAD_ID=THREAD, CODEX_TOOL_CALL_ID=TOOL,
                      CODEX_SESSION_ID=SESSION, PC_REVIEWER_ID='', OPENAI_API_KEY='unused')


class OrdinaryUsage(unittest.TestCase):
    def test_verified_usage_sources_and_gaps(self):
        job = [sys.executable, '-B', str(Path(__file__).with_name('ordinary_usage.py'))]
        summary = json.loads(subprocess.check_output(job))
        self.assertEqual(summary, json.loads(subprocess.check_output(job)))
        self.assertEqual((summary['photos']['reviewed'], summary['photos']['total']), (98, 98))
        self.assertEqual((summary['live_photos']['total'], summary['live_photos']['sound_reviewed']), (71, 29))
        self.assertEqual((summary['videos']['grounded'], summary['videos']['total']), (17, 18))
        self.assertEqual(summary['events']['total_events'], 8)
        self.assertEqual(summary['verification'], dict(status='passed', passed=True, pending_count=0))
        u = summary['usage']
        self.assertEqual((u['status'], u['method'], u['raw'], u['usd']), ('estimated', 'unknown', None, None))
        self.assertEqual(u['estimate'], dict(version='pc-payload-v1', legacy=True, partial=True,
                                            images=7, unit='total', raw=15000, value=25000))
        cases = json.loads(subprocess.check_output([*job, '--cases']))
        for name in ('absent', 'stale', 'insufficient'):
            gap = cases[name]
            self.assertEqual((gap['status'], gap['raw'], gap['value'], gap['usd']),
                             ('unavailable', None, None, None), name)
            self.assertNotIn('estimate', gap, name)
        self.assertEqual(cases['estimate']['status'], 'estimated')
        self.assertEqual(cases['estimate']['estimate']['value'], 20000)
        self.assertIsNone(cases['estimate']['raw'])
        for name, method, raw in [('host', 'unknown', 1200), ('direct', 'api_key', 5250)]:
            measured = cases[name]
            self.assertEqual((measured['status'], measured['method'], measured['raw'], measured['usd']),
                             ('measured', method, raw, None))
        self.assertEqual(cases['host']['host_calls'], 1)
        self.assertEqual(cases['direct']['host_calls'], 0)
        partial = cases['partial']
        self.assertEqual((partial['status'], partial['raw'], partial['estimate']['value']),
                         ('partial', 1200, 20000))
        self.assertEqual((cases['local']['status'], cases['local']['raw']), ('no_calls', 0))

    def test_only_completed_command_in_current_session(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            path, env = host(root)
            with mock.patch.dict(os.environ, env):
                self.assertEqual(path, host_usage._current_file(THREAD))
                write_events(path)
                result = host_usage.response(path, TOOL, 0)
                self.assertEqual(result['counts'], [1000, 400, 200, 50])
                self.assertEqual(result['method'], 'unknown')
                self.assertNotIn('private', json.dumps(result))
                lines = path.read_text().splitlines(keepends=True)
                path.write_text(lines[0] + ''.join(lines))
                self.assertEqual(host_usage.response(path, TOOL, 0), result)
                conflict = json.loads(lines[0])
                conflict['payload']['usage'].update(input_tokens=1500, total_tokens=1700)
                path.write_text(json.dumps(conflict, separators=(',', ':')) + '\n' + ''.join(lines))
                self.assertIsNone(host_usage.response(path, TOOL, 0))
                write_events(path)
                self.assertIsNone(host_usage.response(path, TOOL, time.time()+100))
                self.assertIsNone(host_usage.response(path, 'different', 0))
                for change in [dict(thread_id='foreign'), dict(session_id='foreign'),
                               dict(turn_id='foreign'), dict(response_id=None), dict(usage={}),
                               dict(usage=dict(input_tokens=10, cached_input_tokens=50,
                                               output_tokens=1, total_tokens=11))]:
                    write_events(path, **change)
                    self.assertIsNone(host_usage.response(path, TOOL, 0))
                path.unlink()
                self.assertIsNone(host_usage._current_file(THREAD))
                if sys.platform != 'win32':
                    path.symlink_to(root / 'foreign')
                    self.assertIsNone(host_usage._current_file(THREAD))

    def test_slow_writer_does_not_drop_counters_or_overwrite_the_next_run(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            path, env = host(root)
            progress = root / 'curation-progress.json'
            with mock.patch.dict(os.environ, env):
                write_events(path)
                stamp = host_usage.binding('first', TOOL)
                row = dict(version='pc-payload-v1', output=7, ticket=stamp, since=0, collecting_until=time.time()-1)
                state = dict(run='first', status='review')
                review_usage.begin(state)
                review_usage.scope(state, {}, dict(photos=['p']), [])
                state['usage_record'].update(unmetered=[row], external=True)
                self.assertFalse(review_usage.summary(state, {}).get('collecting'))
                progress.write_text(json.dumps(state))
                with host_usage.file_lock(root / 'curation.lock'):
                    job = subprocess.Popen([sys.executable, '-B', host_usage.__file__, str(root)])
                    time.sleep(2.5)
                    state['submitted'] = 1
                    progress.write_text(json.dumps(state))
                self.assertEqual(job.wait(timeout=10), 0)
                settled = json.loads(progress.read_text())
                self.assertEqual(settled['submitted'], 1)
                self.assertEqual(settled['usage_record']['unmetered'], [])
                self.assertEqual(review_usage.summary(settled, {})['raw'], 1200)
                state['run'] = state['usage_record']['run'] = 'next'
                progress.write_text(json.dumps(state))
                host_usage.finish(root, TOOL, host_usage.response(path, TOOL, 0))
                self.assertEqual(json.loads(progress.read_text()), state)

    def test_saved_sound_advice_has_same_estimate_in_help_and_desk(self):
        import review_help
        photo = dict(id='p', kind='photo', recommendation=True, reason='Portrait', paired_id='m')
        data = dict(items=[photo, dict(id='m', kind='live_attachment', paired_id='p')])
        reason = '笑声与招手的动作同步。' * 7
        desk = copy.deepcopy(data)
        desk['items'][0]['live_sound_advice'] = reason
        state = dict(run='one', status='ready', remaining={}, audio=True,
                     verification=dict(run='one', pending_count=0, result='passed'))
        review_usage.begin(state)
        review_usage.scope(state, data, {}, [])
        review_usage.external(state)
        def view(scan):
            notes = dict(p=dict(cue='example', reason=reason))
            with mock.patch.object(review_help.cur, 'load', return_value=state), \
                    mock.patch.object(review_help, 'read', side_effect=[notes, {}]):
                return review_help.build_review_summary(scan, dict(items=[]))['usage']
        self.assertEqual(view(data), view(desk))
        visible = view(data)['estimate']['value']
        state['audio'] = False
        self.assertGreater(visible, view(desk)['estimate']['value'])
        self.assertNotIn('live_sound_advice', photo)

    def test_event_candidate_sheet_and_nearby_photo(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            sheet = root / 'short-clip-grids' / 'example.png'
            photo = root / 'previews' / 'nearby.png'
            for file in (sheet, photo):
                file.parent.mkdir()
                file.write_bytes(b'\x89PNG\r\n\x1a\n' + bytes(8) + (320).to_bytes(4, 'big') * 2)
            nearby = [dict(preview=str(photo))]
            packet = dict(candidates=[dict(artifact=str(sheet), nearby=nearby)],
                          items=[dict(preview='previews/nearby.png')])
            row = review_work.evidence(packet, root)
            self.assertEqual((row['images'], row['vision'], row['missing']), (2, 200, 0))
            sheet.unlink()
            self.assertEqual(review_work.evidence(packet, root)['missing'], 1)

    def test_scoped_estimate_replay_interruption_and_incremental(self):
        state = dict(run='one', status='review', begun='sheet-1', started=1, claim={'requirement': 'photos'})
        review_usage.begin(state)
        review_usage.scope(state, {}, dict(photos=['new', 'new']), [])
        with mock.patch.dict(os.environ, PC_REVIEWER_ID='external', OPENAI_API_KEY='ignored'), \
                mock.patch.object(host_usage.subprocess, 'Popen', side_effect=AssertionError):
            report = dict(items=[dict(number=1, id='private', cues=['short'])])
            review_usage.offer(state, report, None)
            review_usage.judgment(state, demo.PHOTO)
            record = state['usage_record']
            self.assertNotIn('private', json.dumps(record))
            first = review_usage.summary(state, {})['estimate']
            state['status'] = 'paused'
            review_usage.scope(state, {}, {}, [])
            self.assertEqual(review_usage.summary(state, {})['estimate'], first)
            state.update(status='review', begun='sheet-2')
            review_usage.judgment(state, demo.PHOTO)
            self.assertTrue(record['unmetered'][-1]['missing'])
            self.assertNotIn('text', record['unmetered'][-1])
            self.assertGreater(review_usage.summary(state, {})['estimate']['raw'], first['raw'])
            state.update(status='ready', remaining={}, verification=dict(run='one', pending_count=0, result='passed'))
            measured = dict(source='codex_host', key='one', counts=[1000, 400, 200, 50], method='unknown', incomplete=False)
            record['attempts'] = [measured, measured.copy()]
            result = review_usage.summary(state, {})
            self.assertEqual((result['status'], result['calls'], result['raw']), ('partial', 1, 1200))
            self.assertEqual(result['recorded_index'], dict(value=162000, unit='photos'))
            self.assertTrue(result['estimate']['partial'])
            self.assertIsNone(result['usd'])
            self.assertEqual(review_usage.summary(state, dict(items=[dict(id='different')])), review_usage.empty())
            self.assertEqual(review_usage.summary(dict(state, run='different'), {}), review_usage.empty())

    def test_duplicate_partial_receipt_does_not_add_an_estimate_to_known_work(self):
        a = dict(source='codex', method='chatgpt', key='same', incomplete=True,
                 work=dict(version='pc-payload-v1', text=17, output=6))
        b = dict(source='codex', method='chatgpt', key='same', incomplete=False, counts=[500, 400, 30, 0])
        state = dict(run='one', status='ready', remaining={},
                     verification=dict(run='one', pending_count=0, result='passed'))
        review_usage.begin(state)
        review_usage.scope(state, {}, dict(photos=['p']), [])
        for attempts in ([a, b, b], [b, a, a]):
            state['usage_record']['attempts'] = attempts
            result = review_usage.summary(state, {})
            self.assertEqual((result['raw'], result['calls'], result['status']), (530, 1, 'partial'))
            self.assertNotIn('estimate', result)
        state['usage_record']['unmetered'] = [None]
        self.assertEqual(review_usage.summary(state, {})['raw'], 530)

    def test_legacy_reconstruction_is_bound_read_only_and_requires_evidence(self):
        import event_desk
        state = dict(status='ready', remaining={}, run='old', submitted=1, audio=False,
                     verification=dict(run='old', pending_count=0, result='passed'))
        data = dict(items=[dict(kind='photo', id='p', recommendation=True, reason='Clear', size=10, mtime_ns=100)])
        self.assertEqual(review_usage.summary(state, data)['status'], 'unavailable')
        state['timing_inventory'] = event_desk.digest([['p', 10, 100]])
        before = copy.deepcopy((state, data))
        value = review_usage.summary(state, data)
        self.assertTrue(value['estimate']['legacy'])
        self.assertEqual(value['estimate']['unit'], 'total')
        self.assertEqual(before, (state, data))
        data['items'][0].pop('recommendation')
        self.assertEqual(review_usage.summary(state, data)['status'], 'unavailable')
        data['items'][0].update(recommendation=True, size=11)
        self.assertEqual(review_usage.summary(state, data)['status'], 'unavailable')

    @unittest.skipUnless(sys.platform == 'darwin', 'Disposable macOS install with native previews')
    def test_normal_menu_resume_retries_reopen_and_incremental(self):
        for source in ('external', 'codex', 'mixed'):
            with self.subTest(source=source), tempfile.TemporaryDirectory() as temp:
                path, env = host(Path(temp))
                with mock.patch.dict(os.environ, env), demo.album() as (launch, runtime, url):
                    import hero_sample
                    progress = runtime / 'curation-progress.json'
                    def submit(step, body=None, *, tool='local', counter=False):
                        args = ['curation-submit', '--run', step['run'], '--batch', str(step['task']['number'])]
                        if body:
                            packet = Path(temp) / 'packet.json'
                            packet.write_text(json.dumps(body))
                            args.append(str(packet))
                        with mock.patch.dict(os.environ, CODEX_TOOL_CALL_ID=tool if counter else ''):
                            path.touch()
                            receipt = launch(*args, '--begin-next')
                            if counter:
                                write_events(path, tool, response_id='response-' + tool)
                                for _ in range(80):
                                    if not any(row.get('ticket') for row in json.loads(
                                            progress.read_text())['usage_record'].get('unmetered', [])):
                                        break
                                    time.sleep(.1)
                                else:
                                    self.fail('Host usage was never reconciled')
                        return receipt

                    first = launch('curate', '--menu', '1', '--begin-first')
                    state = json.loads(progress.read_text())
                    state['usage_record']['simulated'] = True
                    progress.write_text(json.dumps(state))
                    launch('curation-status', '--pause')
                    resumed = launch('curate', '--menu', '1', '--begin-first')
                    self.assertEqual(resumed['run'], first['run'])
                    finish = submit(resumed, demo.PHOTO, tool='photos', counter=source != 'external')
                    counted = json.loads(progress.read_text())['usage_record']
                    submit(resumed, demo.PHOTO, tool='duplicate', counter=source != 'external')
                    self.assertEqual(json.loads(progress.read_text())['usage_record'], counted)
                    events = submit(finish)
                    done = submit(events, demo.EVENT, tool='events', counter=source == 'codex')
                    self.assertTrue(done['completed'] and done['may_finish'])
                    receipt = demo.usage(url)
                    self.assertTrue(receipt['simulated'])
                    self.assertIsNone(receipt['usd'])
                    self.assertEqual(receipt['method'], 'unknown')
                    if source == 'external':
                        self.assertEqual((receipt['status'], receipt['raw']), ('estimated', None))
                        self.assertGreater(receipt['estimate']['images'], 0)
                    elif source == 'codex':
                        self.assertEqual((receipt['status'], receipt['raw'], receipt['host_calls']),
                                         ('simulated', 2400, 2))
                        self.assertNotIn('estimate', receipt)
                    else:
                        self.assertEqual((receipt['status'], receipt['raw']), ('partial', 1200))
                        self.assertGreater(receipt['estimate']['value'], 0)
                    launch('open-curated')
                    self.assertEqual(receipt, demo.usage(url))
                    hero_sample._write_jpeg(runtime.parent.parent / 'notes.jpg', hero_sample._draw_desk_notebook(),
                                            captured='2026:10:05 16:20:00')
                    new = launch('curate', '--menu', '1', '--begin-first')
                    self.assertNotEqual(new['run'], first['run'])
                    scope = json.loads(progress.read_text())['usage_record']
                    self.assertEqual((scope['photos'], scope['attempts']), (1, []))
                    self.assertNotIn('unmetered', scope)

    def test_reference_examples_and_unknown_images(self):
        self.assertEqual(review_work.patches(1440, 1200), 1710)
        self.assertEqual(review_work.patches(33, 31), 2)
        self.assertEqual(review_work.patches(1024, 1024), 1024)
        self.assertEqual(review_work.patches(4096, 4096), 2500)
        for case, expected in [('Clear smile in the park.', 6), ('保留笑容自然、光线柔和的照片。', 15),
                               (dict(decisions=[dict(numbers=[1], keep=True, reason='Clear smile in the park.')]), 23)]:
            self.assertEqual(review_work.text(case), expected)
        with tempfile.TemporaryDirectory() as root:
            packet = review_work.evidence(dict(artifact='../other', video=dict(evidence=dict(grid_image='grids/gone.jpg'))), Path(root))
            self.assertEqual((packet['missing'], packet['images']), (2, 0))
            sample = review_work.estimate([packet], 0, 2, 30)
            self.assertTrue(sample['partial'])
            self.assertEqual(sample['unit'], 'video')
            self.assertIsNone(review_work.estimate([dict(version='unknown', text=5000)], 0, 2, 30))
