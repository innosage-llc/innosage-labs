"""Exercise the installed review and both usage views with generated photos and in-memory replies."""
import contextlib
import copy
import io
import json
import os
import subprocess
import sys
import unittest
from unittest import mock

import usage_demo as demo
import usage_loopback as fixture


@unittest.skipUnless(sys.platform == 'darwin', 'Disposable macOS installation and native previews')
class UsageCoverage(unittest.TestCase):
    def setUp(self):
        stack = contextlib.ExitStack()
        self.addCleanup(stack.close)
        for name in ('workspace', 'hero_sample'):
            if name not in sys.modules:
                stack.callback(sys.modules.pop, name, None)
        stack.enter_context(mock.patch.dict(os.environ, PC_REVIEWER_ID='fixture-owner',
                                            OPENAI_API_KEY=fixture._DUMMY))
        self.launch, self.runtime, self.url = stack.enter_context(demo.album())
        self.root = self.runtime.parent.parent
        mods = stack.enter_context(demo.deployed_review(self.runtime))
        self.curation = mods['curation']
        client = mods['codex_review_usage']
        stack.enter_context(mock.patch.object(client, 'start_server', side_effect=AssertionError))
        self.http = stack.enter_context(mock.patch.object(client, 'HTTPSConnection'))

    def helper(self, *args, success=True):
        job = subprocess.run([sys.executable, '-B', str(demo.SKILL / 'scripts' / 'workspace.py'),
                              '--root', str(self.root), *args], capture_output=True, text=True, timeout=60)
        self.assertEqual(job.returncode == 0, success, job.stderr)
        return job.stdout

    def submit(self, task, reply=None, *, consent=True):
        before = self.http.return_value.request.call_count
        if reply is not None:
            response = list(fixture._stream(before + 1, reply, fixture.USAGE, 'gpt-6-luna', 'default'))[-1]
            result = self.http.return_value.getresponse.return_value
            result.status = 200
            result.read.return_value = json.dumps(response['response']).encode()
        with contextlib.redirect_stdout(io.StringIO()) as out:
            self.curation.run('curation-submit', expected=task['run'], batch=task['task']['number'],
                              no_open=True, begin_next=True, openai_api=True, allow_api_cost=consent)
        self.assertEqual(self.http.return_value.request.call_count, before + int(reply is not None))
        return json.loads(out.getvalue())

    def test_changed_event_media_never_reaches_client(self):
        import base64
        import hero_sample

        first = self.launch('curate', '--menu', '1', '--begin-first')
        events = self.submit(self.submit(first, demo.PHOTO))
        original = self.root / 'portrait.jpg'
        preview = self.runtime / events['begin']['items'][0]['preview']
        data, stamp = preview.read_bytes(), preview.stat()

        def rejected():
            with self.assertRaisesRegex(ValueError, 'No review request sent'):
                self.submit(events, demo.EVENT)
            self.assertEqual(self.http.return_value.request.call_count, 1)

        hidden = original.rename(self.root.parent / 'removed.jpg')
        rejected()
        hidden.rename(original)
        hero_sample._write_jpeg(preview, hero_sample.Canvas(bg=(10, 80, 120)),
                                captured='2026:10:05 09:20:00', gps=hero_sample.GPS_PARK)
        self.assertIn(b'Exif', preview.read_bytes())
        rejected()
        # Matching length and timestamp are insufficient proof of preview identity.
        preview.write_bytes(data[:-4] + b'GPS!')
        os.utime(preview, ns=(stamp.st_atime_ns, stamp.st_mtime_ns))
        rejected()
        preview.write_bytes(data)
        os.utime(preview, ns=(stamp.st_atime_ns, stamp.st_mtime_ns))
        self.assertTrue(self.submit(events, demo.EVENT)['completed'])
        sent = json.loads(self.http.return_value.request.call_args.kwargs['body'])
        image = next(x for x in sent['input'][0]['content'] if x['type'] == 'input_image')
        jpeg = base64.b64decode(image['image_url'].split(',', 1)[1])
        self.assertNotEqual(jpeg, data)
        self.assertFalse(b'Exif' in jpeg)

    def test_external_event_write_after_local_finish_has_partial_coverage(self):
        first = self.launch('curate', '--menu', '1', '--begin-first')
        self.submit(first, demo.PHOTO)
        self.helper('finish')
        self.assertNotIn('claim', self.curation.load())
        listing = json.loads(self.helper('event-plan'))
        plan = copy.deepcopy(demo.EVENT)
        scene = plan['events'][0]['scenes'][0]
        scene['ids'] = [listing['items'][0]['id']]
        del scene['numbers']
        path = self.root.parent / 'event.json'
        path.write_text(json.dumps(plan), encoding='utf-8')
        self.helper('event-plan', str(path), success=False)
        self.assertFalse(self.curation.load()['usage_record']['external'])
        plan['inventory'] = listing['inventory']
        path.write_text(json.dumps(plan), encoding='utf-8')
        with mock.patch.dict(os.environ, PC_REVIEWER_ID='another-reviewer'):
            self.helper('event-plan', str(path), success=False)
        with self.curation.file_lock(self.runtime / 'curation.lock'):
            self.helper('event-plan', str(path), success=False)
        self.assertFalse(self.curation.load()['usage_record']['external'])
        self.helper('event-plan', str(path))
        self.assertTrue(self.launch('open-curated')['completed'])
        usage = demo.usage(self.url)
        self.assertEqual((usage['status'], usage['calls'], usage['raw']), ('partial', 1, 2432))
        for field in ('weighted', 'value', 'usd', 'price_date'):
            self.assertIsNone(usage[field])

    def test_listing_during_active_claim_preserves_measured_run(self):
        first = self.launch('curate', '--menu', '1', '--begin-first')
        events = self.submit(self.submit(first, demo.PHOTO))
        self.assertEqual(events['task']['requirement'], 'events')
        self.helper('event-plan')
        self.assertTrue(self.submit(events, demo.EVENT)['completed'])
        usage = demo.usage(self.url)
        self.assertEqual((usage['status'], usage['calls'], usage['raw']), ('measured', 2, 4864))
        self.assertIsNotNone(usage['value'])
        self.assertIsNone(usage['usd'])
        self.assertEqual(usage['efficiency']['photo']['measured']['raw_per_unit'], 2432)
        self.assertEqual(usage['efficiency']['stages']['events']['measured']['raw'], 2432)

    def first_check_page(self):
        import hero_sample
        for n in range(1, 12):
            hero_sample._write_jpeg(self.root / f'photo-{n}.jpg', hero_sample.Canvas(bg=(20*n, 80, 120)),
                                    captured=f'2026:10:05 09:{20+n}:00')
        first = self.launch('curate', '--menu', '1', '--begin-first')
        page = self.submit(first, dict(decisions=[dict(numbers=list(range(1, 13)), keep=True,
                                                       reason='Distinct color samples.')]))
        checks = page['begin']['pending_checks']
        self.assertEqual((len(checks['edges']), checks['remaining_edges']), (10, 11))
        return page

    def decisions(self, task):
        return dict(scene_separations=[dict(numbers=e['numbers'], reason='Color change.')
                                       for e in task['begin']['pending_checks']['edges']])

    def test_interactive_finish_accepts_original_batch_only_for_local_validation(self):
        page = self.first_check_page()
        flags = ('--run', page['run'], '--batch', str(page['task']['number']))
        path = self.root.parent / 'boundaries.json'
        path.write_text(json.dumps(self.decisions(page)), encoding='utf-8')
        self.helper('apply-review', str(path))
        with self.assertRaises(ValueError):
            self.submit(page)
        self.helper('curation-submit', *flags, success=False)
        tail = json.loads(self.helper('review-checks'))
        self.assertEqual(tail['remaining_edges'], 1)
        path.write_text(json.dumps(self.decisions(dict(begin=dict(pending_checks=tail)))), encoding='utf-8')
        self.helper('apply-review', str(path))
        events = self.launch('curation-submit', *flags, '--begin-next')
        self.assertEqual(events['task']['requirement'], 'events')
        self.assertEqual(self.http.return_value.request.call_count, 1)
        import review_work
        record = self.curation.load()['usage_record']
        self.assertTrue(record['external'])
        first, last = record['unmetered']
        self.assertGreater(first['text'], last['text'])
        self.assertEqual(last['text'], review_work.text(tail))

    def test_apply_review_returns_next_page_without_a_separate_listing(self):
        import review_work
        page = self.first_check_page()
        path = self.root.parent / 'boundaries.json'
        path.write_text(json.dumps(self.decisions(page)), encoding='utf-8')
        tail = json.loads(self.helper('apply-review', str(path)))
        self.assertEqual(tail['remaining_edges'], 1)
        path.write_text(json.dumps(self.decisions(dict(begin=dict(pending_checks=tail)))), encoding='utf-8')
        final = json.loads(self.helper('apply-review', str(path)))
        self.assertEqual(final['remaining_edges'], 0)
        first, last = self.curation.load()['usage_record']['unmetered']
        self.assertGreater(first['text'], last['text'])
        self.assertEqual((last['missing'], last['text']), (0, review_work.text(tail)))
        self.assertEqual(self.http.return_value.request.call_count, 1)

    def test_finish_pages_are_separate_paid_checkpoints(self):
        page = self.first_check_page()
        next_page = self.submit(page, self.decisions(page))
        self.assertFalse(next_page['completed'] or next_page['may_finish'])
        self.assertEqual(next_page['accepted_batch']['number'], page['task']['number'])
        self.assertEqual(next_page['task']['requirement'], 'finish')
        self.assertEqual(next_page['checkpoint']['submitted'], 2)
        self.assertGreater(next_page['task']['number'], page['task']['number'])
        self.assertEqual(next_page['begin']['pending_checks']['remaining_edges'], 1)
        self.assertEqual(next_page['task']['checks']['edges_done'], 10)
        self.assertFalse(self.curation.journal.load(self.curation.vr.PHOTO_STATE)['analysis_complete'])
        replay = self.submit(page)
        self.assertTrue(replay['repeated'])
        self.assertEqual(replay['checkpoint']['batch'], next_page['task']['number'])
        with self.assertRaises(ValueError):
            self.submit(next_page, consent=False)
        self.assertEqual(self.http.return_value.request.call_count, 2)
        events = self.submit(next_page, self.decisions(next_page))
        self.assertEqual(events['task']['requirement'], 'events')
        self.assertTrue(self.curation.journal.load(self.curation.vr.PHOTO_STATE)['analysis_complete'])
        self.assertEqual(events['checkpoint']['submitted'], 3)
        self.assertTrue(self.submit(next_page)['repeated'])
        self.assertEqual(len(self.curation.load()['usage_record']['attempts']), 3)

    def test_interrupt_after_real_finish_merge_never_reuses_paid_batch(self):
        page = self.first_check_page()
        merger = self.curation.workflow.merge_review
        merge = merger.merge

        def interrupt(*args, **kwargs):
            merge(*args, **kwargs)
            raise KeyboardInterrupt

        with mock.patch.object(merger, 'merge', interrupt), self.assertRaises(KeyboardInterrupt):
            self.submit(page, self.decisions(page))
        data = self.curation.journal.load(self.curation.vr.PHOTO_STATE)
        self.assertEqual(len(data['scene_separations']), 10)
        self.assertFalse(data['analysis_complete'])
        with self.assertRaises(ValueError):
            self.submit(page)
        self.assertEqual(self.http.return_value.request.call_count, 2)
        recovered = self.launch('curation-step', '--run', page['run'], '--begin')
        self.assertEqual(recovered['begin']['pending_checks']['remaining_edges'], 1)
        self.assertGreater(recovered['task']['number'], page['task']['number'])
        self.assertEqual(recovered['checkpoint']['submitted'], 2)
        self.assertFalse(recovered['may_finish'])
        replay = self.submit(page)
        self.assertTrue(replay['repeated'])
        self.assertEqual(replay['accepted_batch']['number'], page['task']['number'])
        with self.assertRaises(ValueError):
            self.submit(recovered, consent=False)
        self.assertEqual(self.http.return_value.request.call_count, 2)
        events = self.submit(recovered, self.decisions(recovered))
        self.assertEqual(events['task']['requirement'], 'events')
        self.assertEqual(events['checkpoint']['submitted'], 3)
        self.assertEqual(len(self.curation.load()['usage_record']['attempts']), 3)

    def test_interrupted_before_photo_write_never_acknowledges_unsaved_page(self):
        page = self.first_check_page()
        save = self.curation.journal.save

        def interrupt(path, data):
            if path == self.curation.vr.PHOTO_STATE:
                raise KeyboardInterrupt
            save(path, data)

        with mock.patch.object(self.curation.journal, 'save', interrupt), self.assertRaises(KeyboardInterrupt):
            self.submit(page, self.decisions(page))
        recovered = self.launch('curation-step', '--run', page['run'], '--begin')
        self.assertEqual(recovered['begin']['pending_checks'], page['begin']['pending_checks'])
        self.assertGreater(recovered['task']['number'], page['task']['number'])
        self.assertEqual(recovered['checkpoint']['submitted'], 1)
        self.assertEqual(self.curation.load()['last_receipt']['requirement'], 'photos')
        with self.assertRaises(ValueError):
            self.submit(page)
        self.assertEqual(self.http.return_value.request.call_count, 2)
