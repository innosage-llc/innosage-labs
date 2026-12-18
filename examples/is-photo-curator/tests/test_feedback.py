"""Whole-workspace feedback tests. Only temporary synthetic inputs are used."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'skill' / 'is-photo-curator' / 'scripts'))
import journal
import quiet_fixtures
import workspace
from platform_io import STATE_FILENAME


class FeedbackTest(unittest.TestCase):
    def setUp(self):
        # Other suites reuse this fixture directly, so gate before deploying here.
        if sys.platform not in ('darwin', 'win32'):
            self.skipTest('local workbench requires macOS or Windows')
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.runtime = workspace.runtime_for(self.root)
        workspace.deploy(self.runtime)
        self.state = self.runtime / STATE_FILENAME
        self.items = []
        for n in range(2):
            uid = f'{n:020x}'
            photo = self.root / f'p{n}.jpg'
            subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i',
                            f'color={"red" if n else "orange"}:s=320x180', '-frames:v', '1',
                            str(photo)], check=True)
            preview = self.runtime / 'previews' / (uid + '.jpg')
            shutil.copyfile(photo, preview)
            self.items.append(dict(id=uid, path=str(photo), kind='photo', sha256=journal.digest(photo),
                                   preview=str(preview), recommendation=False, selection=True,
                                   user_modified=True, size=photo.stat().st_size, reason='Old reason'))
        journal.save(self.state, dict(status='awaiting_visual_review', roots=[str(self.root)],
                                      items=self.items, groups=[[i['id'] for i in self.items]],
                                      analysis_complete=True, review_strength='smart', desired_strength='smart'))
        self.launch()

    def launch(self):
        self.server = subprocess.Popen([sys.executable, '-B', str(self.runtime / 'app_v2.py'), '--no-open'],
                                       cwd=self.runtime, stdout=subprocess.DEVNULL)
        self.addCleanup(self.server.wait, 10)
        self.addCleanup(self.server.terminate)
        deadline = time.monotonic() + 10
        while not (url := workspace.service_url(self.runtime)):
            self.assertIsNone(self.server.poll())
            self.assertLess(time.monotonic(), deadline)
            time.sleep(.05)
        self.url = url

    def video(self):
        original = self.root / 'one.mp4'
        quiet_fixtures.encode('glance', original)
        copy = self.root / 'two.mp4'
        shutil.copyfile(original, copy)
        state = journal.load(self.state)
        for n, path in enumerate((original, copy), 2):
            state['items'].append(dict(id=f'{n:020x}', kind='video', path=str(path), size=path.stat().st_size,
                                       sha256=journal.digest(path)))
        journal.save(self.state, state)
        self.api('video/prepare', {'action': 'prepare'})

    def api(self, route='feedback', payload=None):
        request = Request(self.url + route)
        if payload is not None:
            request.add_header('Origin', self.url.rstrip('/').rsplit('/', 1)[0])
            request.add_header('Content-Type', 'application/json')
            request.data = json.dumps(payload).encode()
        with urlopen(request, timeout=40) as response:
            return json.load(response)

    def cli(self, *args, error=False):
        result = subprocess.run([sys.executable, '-B', workspace.__file__, '--root', str(self.root),
                                 'feedback', *args], capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode, int(error), result.stderr)
        return json.loads(result.stderr if error else result.stdout)

    def create(self, n, field='reason', **kwargs):
        t = next(t for t in self.api()['targets'] if t['id'] == f'{n:020x}')
        payload = dict(action='create', media_id=t['id'], token=t['token'], field=field,
                       note='Look here', tag='incorrect', anchor={})
        return self.api(payload={**payload, **kwargs})['items'][0]

    def agent(self, row, action='apply', error=False, **kwargs):
        payload = dict(id=row['id'], version=row['version'], reply='Reviewed', **kwargs)
        path = self.runtime / 'proposal.json'
        journal.save(path, payload)
        return self.cli(action, str(path), error=error)

    def owner(self, row, action, **kwargs):
        result = self.api(payload=dict(action=action, id=row['id'], version=row['version'], **kwargs))
        return next(t for t in result['items'] if t['id'] == row['id'])

    def test_photo_pins_comparison_conflicts_and_owner_lifecycle(self):
        a, b = self.api()['targets']
        peer = self.create(0, 'recommendation', tag='prefer', peer_id=b['id'], peer_token=b['token'],
                           anchor={'x': .2, 'y': .6})
        self.assertEqual(peer['peer_id'], b['id'])
        bad = self.create(0)
        note = self.create(0, note='<script>alert(1)</script>')
        self.server.terminate()
        self.server.wait(10)
        self.launch()
        self.assertEqual(len(self.cli('list')), 3)
        self.assertNotIn('feedback_threads', self.api('state'))
        self.assertEqual(self.cli('inspect', note['id'])['note'], note['note'])
        with self.assertRaises(HTTPError):
            self.owner(note, 'accept')
        proposal = {'field': 'reason', 'value': 'New explanation'}
        self.agent(note, change=dict(field='recommendation', value='keep'), error=True)
        self.agent(note, change={'field': 'selection', 'value': False}, error=True)
        pending = self.agent(note, change=proposal)
        self.assertEqual(pending['status'], 'needs_review')
        self.assertEqual(self.api('state')['items'], self.items)
        self.agent(note, change=proposal, error=True)
        retry = self.owner(pending, 'reject')
        self.assertEqual(retry['status'], 'open')
        self.assertEqual(self.api('state')['items'], self.items)
        done = self.owner(self.agent(retry, change=proposal), 'accept')
        self.assertEqual(done['status'], 'resolved')
        self.assertEqual([e['action'] for e in done['history']], ['create', 'apply', 'reject', 'apply', 'accept'])
        self.assertEqual(self.api('state')['items'], [dict(self.items[0], reason='New explanation', feedback_fields=['reason']), self.items[1]])
        self.assertTrue(self.cli('inspect', bad['id'])['stale'])
        self.agent(bad, change=proposal, error=True)
        self.assertFalse(self.cli('inspect', peer['id'])['stale'])
        proposal = self.agent(peer, change=dict(field='recommendation', value='keep'))
        effect = self.cli('inspect', peer['id'])['effect']
        self.owner(proposal, 'accept', decision_token=effect['token'])
        self.assertTrue(self.api('state')['items'][0]['recommendation'])
        reopened = self.owner(done, 'reopen')
        blocked = self.agent(reopened, 'block')
        self.assertEqual(blocked['status'], 'blocked')
        self.assertEqual(self.owner(blocked, 'reopen')['status'], 'open')
        self.assertEqual(self.api('state')['groups'], [[a['id'], b['id']]])

    def propose_photo(self, n, value):
        row = self.create(n, 'recommendation')
        self.agent(row, change={'field': 'recommendation', 'value': value})
        return self.cli('inspect', row['id'])

    def wait_status(self, expected):
        deadline = time.monotonic() + 10
        while (status := self.api('state')['status']) != expected:
            self.assertLess(time.monotonic(), deadline, status)
            time.sleep(.05)

    def test_photo_filing_requires_choice_and_pending_threads_lock_until_restore(self):
        data = journal.load(self.state)
        data['items'][0].update(user_modified=False, selection=False)
        data['items'][1].update(user_modified=False, recommendation=True)
        journal.save(self.state, data)
        a = self.propose_photo(0, 'keep')
        b = self.propose_photo(1, 'discard')
        for proposal in (a, b):
            with self.assertRaises(HTTPError):
                self.owner(proposal, 'accept', decision_token=proposal['effect']['token'])
        self.assertIn('待删除照片', a['effect']['current'])
        self.assertIn('待删除照片', b['effect']['alternative'])
        self.owner(a, 'accept', decision_token=a['effect']['token'], choice='sync')
        self.owner(b, 'accept', decision_token=b['effect']['token'], choice='preserve')
        x, y = self.api('state')['items']
        self.assertEqual((x['recommendation'], y['recommendation']), (True, False))
        self.assertTrue(x['selection'] and y['selection'])
        pending = self.create(1, 'reason')
        self.api('confirm', {})
        self.wait_status('organized')
        for item in (x, y):
            self.assertEqual(journal.digest(item['path']), item['sha256'])
        self.api('continue', {})
        blocked = self.cli('inspect', pending['id'])
        self.assertTrue(blocked['locked'])
        self.assertFalse(blocked['stale'])
        self.assertEqual(blocked['status'], 'blocked')
        self.agent(pending, error=True)
        self.api('restore', {})
        self.wait_status('awaiting_visual_review')
        self.assertEqual(self.cli('inspect', pending['id'])['status'], 'open')
        self.assertEqual(self.api('state')['items'], [x, y])

    def test_newer_manual_choice_and_hold_cannot_be_overridden(self):
        data = journal.load(self.state)
        for item in data['items']:
            item.update(user_modified=False, selection=False)
        journal.save(self.state, data)
        for n, name in enumerate(('selection', 'hold')):
            old = self.propose_photo(n, 'keep')
            self.api(name, {'id': self.items[n]['id'], name: name == 'hold'})
            before = self.api('state')['items'][n]
            effect = self.cli('inspect', old['id'])['effect']
            self.assertTrue(effect['protected'])
            self.assertIsNone(effect['alternative'])
            with self.assertRaises(HTTPError):
                self.owner(old, 'accept', decision_token=old['effect']['token'], choice='sync')
            with self.assertRaises(HTTPError):
                self.owner(old, 'accept', decision_token=effect['token'], choice='sync')
            self.owner(old, 'accept', decision_token=effect['token'])
            after = self.api('state')['items'][n]
            self.assertEqual(after, dict(before, recommendation=True, feedback_fields=['recommendation']))

    def test_bulk_refresh_cannot_undo_owner_approved_photo_fields(self):
        note = self.create(0)
        self.owner(self.agent(note, change=dict(field='reason', value='Owner agreed')), 'accept')
        row = self.propose_photo(1, 'keep')
        self.owner(row, 'accept', decision_token=row['effect']['token'])
        idx = self.runtime / 'grids' / 'index.json'
        idx.parent.mkdir(exist_ok=True)
        journal.save(idx, [dict(number=i+1, id=item['id']) for i, item in enumerate(self.items)])
        before = journal.digest(self.state)
        batch = self.runtime / 'batch.json'
        for spec in (dict(decisions=[dict(numbers=[1], keep=False, reason='Old')]),
                     dict(decisions=[dict(numbers=[2], keep=False, reason='Old')]),
                     dict(unavailable=[dict(id=self.items[0]['id'], reason='Old')]),
                     dict(screenshots=[2])):
            journal.save(batch, spec)
            result = subprocess.run([sys.executable, '-B', str(self.runtime / 'merge_review.py'), str(batch)],
                                    capture_output=True, text=True, timeout=15)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('采纳', result.stderr)
            self.assertEqual(journal.digest(self.state), before)

    def test_fallback_cover_is_not_a_still_and_acknowledgment_is_safe(self):
        data = journal.load(self.state)
        data['items'][0].update(live_cover_source='video', recommendation=True)
        data['items'][1].update(analysis_unavailable=True, recommendation=None)
        journal.save(self.state, data)
        self.assertTrue(self.api()['targets'][1]['playable'])
        self.assertFalse(self.api()['targets'][0]['playable'])
        t = self.create(0, 'recommendation')
        self.cli('evidence', t['id'], error=True)
        self.agent(t, change={'field': 'recommendation', 'value': 'discard'}, error=True)
        self.owner(self.agent(t, 'block'), 'reopen')
        positive = self.create(1, 'media', tag='love')
        self.cli('evidence', positive['id'], error=True)
        self.agent(positive, change={'field': 'recommendation', 'value': 'discard'}, error=True)
        self.owner(self.agent(positive), 'accept')
        self.assertEqual(self.api('state')['items'], data['items'])
        self.assertEqual([t['id']], [row['id'] for row in self.cli('list')])

    def test_bad_anchor_stale_asset_and_agent_authority(self):
        for anchor in ({'at': 0}, {'x': 2, 'y': .5}, {'x': .1}, {'x': True, 'y': False}):
            with self.assertRaises(HTTPError):
                self.create(0, anchor=anchor)
        thread = self.create(0)
        with self.assertRaises(HTTPError):
            self.owner(thread, 'apply')
        self.agent(thread, action_override='accept', error=True)
        marked = self.agent(thread)
        file = Path(self.items[0]['path'])
        stamp = file.stat()
        file.write_bytes(bytes(stamp.st_size))
        os.utime(file, ns=(stamp.st_atime_ns, stamp.st_mtime_ns))
        with self.assertRaises(HTTPError):
            self.owner(marked, 'accept')
        self.assertEqual(self.api('state')['items'], self.items)

    def test_video_missed_event_copy_isolation_and_reopen(self):
        self.video()
        initial = self.api('video-state')
        self.api('video/choose', dict(id=initial['items'][1]['id'], selection='keep', revision=initial['revision']))
        first, other = self.api('video-state')['items']
        original_sha = other['sha256']
        for anchor in ({'at': -1}, {'at': 4, 'end': 3}, {'at': 0, 'end': 99}, {'end': 4}):
            with self.assertRaises(HTTPError):
                self.create(3, 'highlight', anchor=anchor)
        note = self.create(3, 'highlight', tag='missed', anchor={'at': 9.5, 'end': 11.5})
        reason = self.create(3)
        proof = self.cli('evidence', note['id'])
        image = Path(proof['image'])
        mtime = image.stat().st_mtime_ns
        self.assertEqual(self.cli('evidence', note['id']), proof)
        self.assertEqual(mtime, image.stat().st_mtime_ns)
        window = proof['windows'][0]
        ids = window['frames']
        value = dict(at=window['at'], end=window['end'], frames=[ids[0], ids[len(ids)//2], ids[-1]],
                     evidence=proof['evidence'], kind='interaction', reason='Their gazes meet',
                     phases=['Ahead', 'Turning', 'Facing each other'])
        def change(**updates):
            return {'field': 'highlight', 'value': {**value, **updates}}
        self.agent(note, change=change(frames=ids[:2]), error=True)
        self.agent(note, change=change(evidence='stale'), error=True)
        pending = self.agent(note, change=change())
        self.assertEqual([first, other], self.api('video-state')['items'])
        self.owner(pending, 'accept')
        self.owner(self.agent(reason, change=dict(field='reason', value='Updated')), 'accept')
        self.api('video/prepare', {'action': 'prepare'})
        a, b = self.api('video-state')['items']
        self.assertEqual(a, first)
        self.assertEqual(b['selection'], 'keep')
        self.assertEqual(b['segments']['highlight']['kind'], 'interaction')
        self.assertEqual(b['segments']['representative'], other['segments']['representative'])
        self.assertEqual(b['visual_review']['reason'], 'Updated')
        self.assertEqual(journal.digest(b['path']), original_sha)
        t = self.create(3, 'representative', anchor={'at': 10.5})
        proof = self.cli('evidence', t['id'])
        w = proof['windows'][0]
        sample = dict(at=w['at'], end=w['end'], frames=[w['frames'][2]], label='The glance', evidence=proof['evidence'])
        pending = self.agent(t, change=dict(field='representative', value=sample))
        image = Path(proof['image'])
        image.write_bytes(b'changed')
        with self.assertRaises(HTTPError):
            self.owner(pending, 'accept')
        self.cli('evidence', t['id'], error=True)
        self.owner(pending, 'reject')
        t = self.cli('inspect', t['id'])
        self.cli('evidence', t['id'])
        self.owner(self.agent(t, change=dict(field='representative', value=sample)), 'accept')
        a, b = self.api('video-state')['items']
        self.assertEqual(a, first)
        self.assertEqual(b['segments']['representative']['label'], 'The glance')
        self.assertEqual(self.api('state')['items'][:2], self.items)
