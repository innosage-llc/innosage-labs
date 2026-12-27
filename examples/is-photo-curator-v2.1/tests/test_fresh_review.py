"""No real library, enabled agent host or AI session is used by these tests."""
import argparse
import contextlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock
import urllib.request

SKILL = Path(__file__).resolve().parents[1] / 'skill' / 'is-photo-curator'


class FreshReview(unittest.TestCase):
    def setUp(self):
        old = set(sys.modules)
        sys.path.insert(0, str(SKILL / 'scripts'))

        def restore():
            sys.path.pop(0)
            for name in set(sys.modules) - old:
                if Path(getattr(sys.modules[name], '__file__', '') or '').parent == SKILL / 'scripts':
                    sys.modules.pop(name, None)
        self.addCleanup(restore)
        import workspace, fresh_review
        self.w, self.f = workspace, fresh_review
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        base = Path(temp.name).resolve()
        self.package = base / SKILL.name
        shutil.copytree(SKILL, self.package, ignore=shutil.ignore_patterns('__pycache__', '*.pyc'))
        self.install()
        self.root = base / '测试 album'
        self.rt = workspace.slot_dir(self.root)
        for name in ('previews', workspace.SHARED_ASSETS):
            (self.rt / name).mkdir(parents=True)
        workspace.ensure_storage_metadata(self.root)
        self.original = self.root / 'original.jpg'
        self.original.write_bytes(b'placeholder')
        self.scan = self.rt / workspace.STATE_FILENAME
        self.before = self.rt / 'review-before.json'
        self.scan.write_text(json.dumps(dict(roots=[str(self.root)], status='adjusting', items=[])))
        self.before.write_text('{"unwanted": true}')
        self.progress = self.rt / 'curation-progress.json'
        self.progress.write_text(json.dumps(dict(run='old', status='ready', audio=True, submitted=11)))
        self.help = fresh_review.Handoff()
        env = mock.patch.dict(os.environ, PC_INSTALLED_SKILL=str(self.package), PC_REVIEWER_ID='issuer',
                              ORCA_CLI_COMMAND='', CODEX_THREAD_ID='')
        env.start()
        self.addCleanup(env.stop)

    def install(self, revision='a'):
        files = sorted((p.relative_to(self.package).as_posix(), p.read_bytes())
                       for p in self.package.rglob('*') if p.is_file() and p.name != self.f.RECEIPT)
        listing = b''.join(('./%s\0%s\n' % (k, self.f._blob(v))).encode() for k, v in files)
        (self.package / self.f.RECEIPT).write_bytes((revision * 40 + '\n' + self.f._blob(listing) + '\n').encode())

    def request(self, op, **fields):
        with mock.patch.object(self.f.shutil, 'which', return_value='/tools'), \
                mock.patch.object(self.f, 'WINDOWS', False):
            return self.help.handle(self.rt, dict(op=op, action='fresh', **fields))

    def confirm(self):
        response = self.request('confirm', token=self.request('preview')['token'])
        self.assertEqual(response['phase'], 'waiting')
        self.assertFalse(response['automatic'])
        tickets = [re.search(r'--fresh-request ([0-9a-f]{64})', text)[1] for text in response['prompts']]
        self.assertEqual(tickets[0], tickets[1])
        self.assertIn(json.dumps(str(self.root), ensure_ascii=False), response['prompts'][0])
        self.assertIn(json.dumps(str(self.package), ensure_ascii=False), response['prompts'][1])
        return dict(ticket=tickets[0], reviewer='another', package=str(self.package),
                    build=self.f.installed(self.package))

    def test_late_counter_settlement_preserves_reset_confirmation(self):
        import host_usage
        state = json.loads(self.progress.read_text())
        state['usage_record'] = dict(run='old', external=True, attempts=[], photos=2,
                                     unmetered=[dict(ticket=host_usage.binding('old', 'tool'))])
        self.progress.write_text(json.dumps(state))
        args = self.confirm()
        host_usage.finish(self.rt, 'tool', dict(key='one', method='unknown', counts=[200, 0, 100, 0],
                                                source='codex_host', incomplete=False))
        self.assertFalse(json.loads(self.progress.read_text())['usage_record']['external'])
        self.assertIn('scope', self.request('claim', **args))
        args = self.confirm()
        state['usage_record']['photos'] = 3
        self.progress.write_text(json.dumps(state))
        with self.assertRaises(ValueError):
            self.request('claim', **args)

    def test_expired_changed_replaced_and_replayed_are_distinct_and_recoverable(self):
        args = self.confirm()
        old = self.help.status()
        self.assertEqual(old, dict(sequence=1, phase='waiting'))
        with mock.patch.object(self.f, 'TTL', 0):
            self.assertEqual(self.help.status()['phase'], 'expired')
            with self.assertRaisesRegex(ValueError, '^expired$'):
                self.request('claim', **args)
        self.assertEqual(self.help.status()['phase'], 'expired')
        preview = self.request('preview', replace=old['sequence'])
        self.assertFalse(preview['automatic'])
        result = self.request('confirm', token=preview['token'])
        with self.assertRaisesRegex(ValueError, '^replaced$'):
            self.request('preview', replace=old['sequence'])
        with self.assertRaisesRegex(ValueError, '^replaced$'):
            self.request('claim', **args)
        args['ticket'] = re.search(r'--fresh-request (\w+)', result['prompts'][1])[1]
        self.before.write_text('{"late_edit": true}')
        with self.assertRaisesRegex(ValueError, '^changed$'):
            self.request('claim', **args)
        self.assertEqual(self.help.status()['phase'], 'changed')
        self.assertEqual(json.loads(self.before.read_text()), {'late_edit': True})
        args = self.confirm()
        self.request('claim', **args)
        self.assertEqual(self.help.status()['phase'], 'claimed')
        with self.assertRaisesRegex(ValueError, '^inactive$'):
            self.request('claim', **args)

    def test_replace_cancels_waiting_ticket_even_if_confirmation_is_cancelled(self):
        args = self.confirm()
        self.request('preview', replace=self.help.status()['sequence'])
        with self.assertRaisesRegex(ValueError, '^inactive$'):
            self.request('claim', **args)
        self.assertEqual(self.help.status()['phase'], 'replaced')
        self.assertTrue(self.before.exists())

    def test_verification_clocks_can_settle_but_result_and_owner_stay_bound(self):
        state = dict(status='ready', run='old', remaining={}, review_owner='issuer',
                     verification=dict(run='old', pending_count=0, result='passed', verified_at=1))
        self.progress.write_text(json.dumps(state))
        args = self.confirm()
        state['updated'] = state['verification']['verified_at'] = 2
        self.progress.write_text(json.dumps(state))
        self.request('claim', **args)
        for change in (dict(run='other'), dict(review_owner='other'), dict(status='paused'),
                       dict(verification=dict(state['verification'], pending_count=1))):
            self.progress.write_text(json.dumps(state))
            args = self.confirm()
            self.progress.write_text(json.dumps(dict(state, **change)))
            with self.assertRaisesRegex(ValueError, 'changed'):
                self.request('claim', **args)

    def test_brief_writer_contention_releases_locks_before_single_claim(self):
        args = self.confirm()
        lock = self.f.file_lock(self.rt / 'curation.lock')
        lock.__enter__()

        def settle(_):
            with self.f.file_lock(self.rt / 'operation.lock'):
                lock.__exit__(None, None, None)

        def claim(*_):
            # A browser writer ahead of the claim must be able to drain.
            with self.f.file_lock(self.rt / 'operation.lock'):
                pass
            return self.request('claim', **args)

        def retire(_):
            with self.f.file_lock(self.rt / 'operation.lock'):
                self.scan.write_bytes(self.scan.read_bytes())

        with mock.patch.object(self.w.time, 'sleep', side_effect=settle) as wait, \
                mock.patch.object(self.f, 'redeem', side_effect=claim) as redeem, \
                mock.patch.object(self.f.shutil, 'which', return_value='/tools'), \
                mock.patch.object(self.f, 'WINDOWS', False), mock.patch.object(self.w, 'idle_upgrade', retire):
            with self.w.startup(self.rt, dict(ticket=args['ticket'])):
                # A queued usage writer cannot slip in during deployment.
                with self.assertRaises(BlockingIOError), self.f.file_lock(self.rt / 'curation.lock'):
                    pass
        wait.assert_called_once()
        redeem.assert_called_once()

    @unittest.skipUnless(sys.platform in ('darwin', 'win32'), 'Requires native launcher')
    def test_open_curated_arriving_between_claim_and_deployment_cannot_block_startup(self):
        args = self.confirm()
        def retire(_):
            self.assertEqual(self.help.status(self.rt)['phase'], 'claimed')
            old = subprocess.run([sys.executable, '-B', '-X', 'utf8', str(self.package / 'scripts/workspace.py'),
                                  '--root', str(self.root), 'open-curated', '--no-open'],
                                 timeout=5, capture_output=True, encoding='utf-8')
            self.assertEqual(old.returncode, 1)
            self.assertIn('Wait for the current operation', old.stderr)

        with mock.patch.object(self.f, 'redeem', side_effect=lambda *_: self.request('claim', **args)), \
                mock.patch.object(self.f.shutil, 'which', return_value='/tools'), \
                mock.patch.object(self.f, 'WINDOWS', False), mock.patch.object(self.w, 'idle_upgrade', retire):
            with self.w.startup(self.rt, dict(ticket=args['ticket'])):
                self.assertTrue(self.before.is_file())
        with self.assertRaisesRegex(ValueError, 'inactive'):
            self.request('claim', **args)

    def test_late_sound_advice_invalidates_consent_but_generated_cues_do_not(self):
        folder = self.rt / 'video-context'
        folder.mkdir()
        for name in ('live-notes.json', '0' * 20 + '.speech.json', '0' * 20 + '.overview.json'):
            args = self.confirm()
            (folder / name).write_text('{"saved":true}')
            with self.assertRaisesRegex(ValueError, 'changed'):
                self.request('claim', **args)
            self.assertTrue((folder / name).is_file())
        args = self.confirm()
        (folder / ('0' * 20 + '.json')).write_text('{"cues":[]}')
        self.assertIn('scope', self.request('claim', **args))

    def test_late_edit_while_retiring_service_aborts_before_deployment(self):
        args = self.confirm()
        def save(_):
            with self.f.file_lock(self.rt / 'operation.lock'):
                self.before.write_text('{"edit":true}')
        with mock.patch.object(self.f, 'redeem', side_effect=lambda *_: self.request('claim', **args)), \
                mock.patch.object(self.f.shutil, 'which', return_value='/tools'), \
                mock.patch.object(self.f, 'WINDOWS', False), mock.patch.object(self.w, 'idle_upgrade', save), \
                self.assertRaisesRegex(ValueError, 'changed'):
            with self.w.startup(self.rt, dict(ticket=args['ticket'])):
                self.fail('Cannot deploy after an edit')
        self.assertEqual(json.loads(self.before.read_text()), {'edit': True})

    def test_queued_writers_after_deployment_settle_before_fresh_commit(self):
        import curation
        args = self.confirm()
        grant = dict(self.request('claim', **args), build=args['build'], package=args['package'])
        usage = self.f.file_lock(self.rt / 'curation.lock')
        helper = self.f.file_lock(self.rt / 'review-helper.lock')
        usage.__enter__()
        helper.__enter__()
        pending = [usage, helper]

        def settle(_):
            pending.pop(0).__exit__(None, None, None)

        def prepare(*args, fresh):
            self.f.begin(self.rt, fresh, dict(run='new', status='preparing'),
                         lambda state: self.progress.write_text(json.dumps(state)))

        with mock.patch.dict(os.environ, PC_FRESH_START=json.dumps(grant)), \
                mock.patch.multiple(curation, HERE=self.rt, STATE=self.progress, locked_run=prepare), \
                mock.patch.object(self.f.time, 'sleep', side_effect=settle), \
                mock.patch.object(self.f, 'WINDOWS', False), \
                mock.patch.object(self.f.shutil, 'which', return_value='/tools'), \
                mock.patch.object(self.f, 'ready', return_value=True):
            curation.run('curate')
        self.assertFalse(pending)
        self.assertEqual(json.loads(self.progress.read_text())['run'], 'new')
        self.assertFalse(self.before.exists())

    def test_claimed_but_service_could_not_retire_allows_new_confirmation(self):
        args = self.confirm()
        seq = self.help.status()['sequence']

        def busy(_):
            self.assertEqual(self.help.status(self.rt)['phase'], 'claimed')
            with self.assertRaisesRegex(ValueError, 'replaced'):
                self.request('preview', replace=seq)
            raise RuntimeError(self.w.UPGRADE_WAIT)

        with mock.patch.object(self.f, 'redeem', side_effect=lambda *_: self.request('claim', **args)), \
                mock.patch.object(self.w, 'idle_upgrade', side_effect=busy), self.assertRaisesRegex(ValueError, 'busy'):
            with self.w.startup(self.rt, dict(ticket=args['ticket'])):
                self.fail('Service did not retire')
        self.assertEqual(self.help.status(self.rt)['phase'], 'not_started')
        self.assertTrue(self.before.exists())
        with self.assertRaisesRegex(ValueError, 'inactive'):
            self.request('claim', **args)
        preview = self.request('preview', replace=seq)
        self.assertEqual(self.request('confirm', token=preview['token'])['sequence'], seq + 1)

    def test_deferred_one_use_bound_to_install_folder_and_reviewer(self):
        before = [p.read_bytes() for p in (self.scan, self.before, self.progress)]
        args = self.confirm()
        for invalid in (dict(ticket='0' * 64), dict(package='another'),
                        dict(reviewer=self.f.control.reviewer({'run': args['ticket']}))):
            with self.assertRaises(ValueError):
                self.request('claim', **dict(args, **invalid))
        self.assertEqual([p.read_bytes() for p in (self.scan, self.before, self.progress)], before)
        self.request('claim', **args)
        with self.assertRaises(ValueError):
            self.request('claim', **args)
        args = self.confirm()
        with mock.patch.object(self.f, 'TTL', -1), self.assertRaises(ValueError):
            self.request('claim', **args)
        with mock.patch.object(sys, 'argv', ['workspace', '--root', str(self.root.parent / 'missing'),
                                           'curate', '--menu', '1', '--fresh-request', args['ticket']]), \
                contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(self.w.main(), 1)
        self.assertFalse((self.root.parent / 'missing').exists())

    def test_changes_busy_locks_and_unverified_package_fail_closed(self):
        token = self.request('preview')['token']
        for name in ('startup', 'curation', *self.f.LOCKS):
            with self.subTest(name=name), self.f.file_lock(self.rt / (name + '.lock')), \
                    self.assertRaises(BlockingIOError):
                self.request('confirm', token=token)
        self.original.write_bytes(b'changed')
        with self.assertRaises(ValueError):
            self.request('confirm', token=token)
        args = self.confirm()
        self.scan.write_text(self.scan.read_text().replace('"items": []', '"items": [1]'))
        with self.assertRaises(ValueError):
            self.request('claim', **args)
        args = self.confirm()
        (self.package / 'references/video-review.md').write_bytes(b'new criteria\n')
        with self.assertRaisesRegex(ValueError, 'installation'):
            self.request('claim', **args)
        self.install('b')
        with self.assertRaises(ValueError):
            self.request('claim', **args)
        self.assertNotEqual(self.f.installed(self.package), args['build'])
        (self.package / 'scripts/workspace.py').write_bytes(b'changed\n')
        self.install('c')
        with self.assertRaisesRegex(ValueError, 'installation'):
            self.request('preview')
        self.assertTrue(self.before.is_file())

    def test_wrong_slot_folder_and_unsafe_derivative_are_rejected(self):
        meta = self.rt / 'storage.json'
        saved = meta.read_bytes()
        meta.write_text(json.dumps(dict(json.loads(saved), writer_version='2.0')))
        with self.assertRaises(ValueError):
            self.request('preview')
        meta.write_bytes(saved)
        data = self.scan.read_bytes()
        self.scan.write_text(json.dumps(dict(json.loads(data), roots=[str(self.root.parent)])))
        with self.assertRaises(ValueError):
            self.request('preview')
        self.scan.write_bytes(data)
        try:
            (self.rt / 'event-map.json').symlink_to(self.original)
        except OSError:
            self.skipTest('Symlink creation unavailable')
        with self.assertRaises(ValueError):
            self.request('preview')
        self.assertEqual(self.original.read_bytes(), b'placeholder')

    def test_explicit_audio_only_and_revocation_invalidates_consent(self):
        self.progress.write_text('{"run":"old","status":"paused","audio":true}')
        self.assertFalse(self.request('preview')['audio'])
        pref = self.rt / 'audio-preference.json'
        pref.write_text('{"enabled":true}')
        self.assertTrue(self.request('preview')['audio'])
        args = self.confirm()
        pref.write_text('{"enabled":false}')
        with self.assertRaises(ValueError):
            self.request('claim', **args)
        self.assertFalse(self.request('preview')['audio'])
        self.assertFalse(self.request('claim', **self.confirm())['scope']['audio'])

    def test_host_is_fixed_and_launch_failure_offers_the_same_ticket(self):
        env = dict(ORCA_CLI_COMMAND=sys.executable, ORCA_AGENT_SESSION_ID='local', CODEX_THREAD_ID='old')
        match = mock.Mock(stdout=json.dumps(dict(result=dict(worktree=dict(path=str(self.root))))))
        other = mock.Mock(stdout=json.dumps(dict(result=dict(worktree=dict(path=str(self.root.parent))))))
        with mock.patch.dict(os.environ, env), mock.patch.object(self.f.subprocess, 'run') as run:
            run.side_effect = [other, match, match, OSError(), match, match, mock.Mock()]
            self.assertFalse(self.request('preview')['automatic'])
            for succeeds in (False, True):
                preview = self.request('preview')
                self.assertTrue(preview['automatic'])
                response = self.request('confirm', token=preview['token'], command='ignored')
                self.assertEqual(response['automatic'], succeeds)
                cmd = run.call_args.args[0]
                self.assertEqual(cmd[:-1], [sys.executable, 'agent', 'launch', '--environment', 'local',
                                           '--worktree', 'path:' + str(self.root), '--agent', 'codex',
                                           '--surface', 'chat', '--focus', '--json', '--prompt'])
                self.assertIn(re.search(r'--fresh-request [a-f0-9]+', cmd[-1])[0], response['prompts'][0])
                self.assertTrue(all('--codex' not in p and '--allow-api-cost' not in p for p in response['prompts']))
                with self.assertRaises(ValueError):
                    self.request('confirm', token=preview['token'])
        self.assertTrue(self.before.is_file())

    def test_start_failure_never_clears_and_foreign_helpers_cannot_write(self):
        args = self.confirm()
        grant = dict(self.request('claim', **args), build=args['build'], package=args['package'])
        old = self.scan.read_bytes()
        with mock.patch.object(self.w, 'PACKAGE', self.package), \
                mock.patch.object(self.f, 'redeem', return_value=grant), \
                mock.patch.object(self.w, 'idle_upgrade'), \
                mock.patch.object(subprocess, 'Popen', side_effect=OSError('failed to start')), \
                self.assertRaisesRegex(OSError, 'failed to start'):
            self.w.start(self.rt, False, fresh=dict(ticket=args['ticket']))
        self.assertEqual(self.scan.read_bytes(), old)
        self.assertTrue(self.before.is_file())
        state = dict(status='ready', fresh_build=args['build'], run='new', review_owner='someone')
        with self.assertRaises(ValueError):
            self.f.authorize_helper(argparse.Namespace(command='apply-review'), state)

    def test_clear_removes_only_review_artifacts_and_can_finish_after_interruption(self):
        cache = 'video-preview/' + '0' * 64 + '/'
        remove = [self.before, self.rt / 'event-map.json', self.rt / cache / 'analysis.json',
                  self.rt / cache / 'segments.json', self.rt / 'video-grids/index.json']
        preserve = [self.rt / 'cleanup-history.json', self.rt / 'journal.json', self.rt / 'library-exports/a.json',
                    self.rt / 'video-grids/owner.txt', self.rt.parent / 'v2/scan-v5.json',
                    self.root / '.photo-curator-v2/scan-v5.json']
        for path in remove + preserve:
            path.parent.mkdir(exist_ok=True, parents=True)
            path.write_text('{"old": true}')
        args = self.confirm()
        grant = dict(self.request('claim', **args), build=args['build'], package=args['package'])
        state = dict(run='new', status='preparing')
        def publish(s):
            self.progress.write_text(json.dumps(s))

        with mock.patch.object(self.f, 'WINDOWS', False), \
                mock.patch.object(self.f.shutil, 'which', return_value='/tools'), \
                mock.patch.object(self.f, 'ready', return_value=False), self.assertRaises(ValueError):
            self.f.begin(self.rt, grant, state, publish)
        self.assertEqual(json.loads(self.progress.read_text())['run'], 'old')
        self.assertTrue(all(p.is_file() for p in remove))
        with mock.patch.object(self.f, 'WINDOWS', False), \
                mock.patch.object(self.f.shutil, 'which', return_value='/tools'), \
                mock.patch.object(self.f, 'ready', return_value=True), \
                mock.patch.object(Path, 'unlink', side_effect=OSError('interruption')), \
                self.assertRaisesRegex(OSError, 'interruption'):
            self.f.begin(self.rt, grant, state, publish)
        self.assertTrue(json.loads(self.progress.read_text())['clearing'])
        self.f.begin(self.rt, None, json.loads(self.progress.read_text()), publish)
        self.assertFalse(any(p.exists() for p in remove))
        self.assertTrue(all(json.loads(p.read_text()) == {'old': True} for p in preserve))
        self.assertEqual(self.original.read_bytes(), b'placeholder')
        self.assertEqual(json.loads(self.scan.read_text())['items'], [])
        saved = json.loads(self.progress.read_text())
        self.assertEqual(saved['run'], 'new')
        self.assertTrue(saved['independent_review'])
        self.assertNotIn('clearing', saved)

    @unittest.skipUnless(sys.platform in ('darwin', 'win32'), 'Requires native media helpers')
    def test_older_running_service_keeps_ticket_and_directs_updated_launcher_to_option_three(self):
        # Simulate the old health response while retaining observable pending
        # state to prove the launcher never sent a claim to the older service.
        self.w.deploy(self.rt)
        app = self.rt / 'app_v2.py'
        app.write_bytes(app.read_bytes().replace(b"'fresh_handoff': fresh_review.HANDOFF_VERSION,", b''))
        server = subprocess.Popen([sys.executable, '-B', 'app_v2.py', '--no-open'], cwd=self.rt,
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            for _ in range(100):
                url = self.w.service_url(self.rt)
                if url:
                    break
                time.sleep(.1)
            self.assertTrue(url)
            self.install('b')
            def request(op, **fields):
                req = urllib.request.Request(url + 'review-help',
                    data=json.dumps(dict(action='fresh', op=op, **fields)).encode(),
                    headers={'Origin': url.rsplit('/', 2)[0], 'Content-Type': 'application/json'})
                with urllib.request.urlopen(req, timeout=5) as response:
                    return json.load(response)
            pending = request('confirm', token=request('preview')['token'])
            command = next(line for line in pending['prompts'][0].splitlines() if line.startswith('curate '))
            job = subprocess.run([sys.executable, '-B', '-X', 'utf8', str(self.package / 'scripts/workspace.py'),
                                  '--root', str(self.root), *command.split(), '--no-open'],
                                 env=dict(os.environ, PC_REVIEWER_ID='other'), capture_output=True,
                                 encoding='utf-8', timeout=10)
            self.assertEqual(job.returncode, 1)
            self.assertIn('选项 3', job.stderr)
            self.assertIn('Reopen the same folder with option 3', job.stderr)
            self.assertNotIn('Get new prompt', job.stderr)
            with urllib.request.urlopen(url + 'review-help', timeout=5) as response:
                self.assertEqual(json.load(response)['fresh_handoff']['phase'], 'waiting')
            self.assertTrue(self.before.exists())
        finally:
            server.terminate()
            server.wait(timeout=10)

    @unittest.skipUnless(sys.platform in ('darwin', 'win32'), 'Requires native media helpers')
    def test_current_installed_build_restarts_review_and_verifies_a_skipped_photo(self):
        from test_v2_workbench import write_synthetic_jpeg
        self.scan.unlink()
        write_synthetic_jpeg(self.original, width=480, height=320, seed=1)
        self.w.deploy(self.rt)
        self.w.ensure_inventory(self.rt)
        old = json.loads(self.scan.read_text(encoding='utf-8'))
        old['items'][0].update(kind='screenshot', user_hold=True, user_modified=True, selection=False,
                               recommendation=False, reason='OLD', analysis_unavailable=True)
        old.update(analysis_complete=True, feedback_threads=[{'id': 'OLD'}])
        self.scan.write_text(json.dumps(old))
        (self.rt / 'event-map.json').write_text('{"old":true}')
        pref = self.rt / 'audio-preference.json'
        pref.write_text('{"enabled":true}')
        server = subprocess.Popen([sys.executable, '-B', 'app_v2.py', '--no-open'], cwd=self.rt,
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

        def stop():
            if server.poll() is None:
                server.terminate()
            server.wait(timeout=10)
            # Retire only this fixture's replacement service, even if a batch assertion failed.
            try:
                url = self.w.service_address(self.rt)
                with urllib.request.urlopen(url + 'health', timeout=2) as response:
                    health = json.load(response)
            except (ValueError, OSError):
                return
            self.assertEqual(health['workspace'], str(self.root))
            (self.rt / 'upgrade.request').write_text(health['upgrade_key'])
            for _ in range(100):
                try:
                    with self.w.file_lock(self.rt / f'server-v{self.w.APP_PROTOCOL}.lock'):
                        return
                except BlockingIOError:
                    time.sleep(.1)
            self.fail('Synthetic server did not retire')
        self.addCleanup(stop)
        for _ in range(100):
            url = self.w.service_url(self.rt)
            if url:
                break
            time.sleep(.1)
        self.assertTrue(url)

        def request(op, **kwargs):
            data = json.dumps(dict(op=op, action='fresh', **kwargs)).encode()
            req = urllib.request.Request(url + 'review-help', data=data,
                                         headers={'Origin': url.rsplit('/', 2)[0], 'Content-Type': 'application/json'})
            with urllib.request.urlopen(req, timeout=10) as response:
                return json.load(response)

        def run(*args, reject=False, reason=None):
            job = subprocess.run([sys.executable, '-B', '-X', 'utf8', str(self.package / 'scripts/workspace.py'),
                                  '--root', str(self.root), *args, '--no-open'], capture_output=True,
                                 encoding='utf-8', timeout=120)
            self.assertEqual(job.returncode == 0, not reject, job.stderr)
            if reason:
                self.assertIn(reason, job.stderr)
                self.assertIn('获取新指令', job.stderr)
                self.assertIn('Get new prompt', job.stderr)
            return None if reject else json.loads(job.stdout)

        preview = request('preview')
        guide = self.package / 'references/editorial-rubric.md'
        guide.write_bytes(guide.read_bytes() + b'\nNew highlight rules\n')
        self.install('b')
        with self.assertRaises(urllib.error.HTTPError) as rejected:
            request('confirm', token=preview['token'])
        self.assertEqual(json.load(rejected.exception)['error'], 'installation')
        pending = request('confirm', token=request('preview')['token'])
        ticket = re.search(r'--fresh-request ([a-f0-9]+)', pending['prompts'][0])[1]
        args = ('curate', '--menu', '1', '--begin-first', '--fresh-request', ticket)
        run(*args, reject=True, reason='new chat with a distinct reviewer')  # same chat
        self.assertTrue(self.before.exists())
        os.environ['PC_REVIEWER_ID'] = 'new-chat'
        work = run(*args)
        self.assertTrue(work['independent_review'])
        self.assertEqual(work['fresh_build'], self.f.installed(self.package))
        self.assertEqual(work['task']['number'], 1)
        self.assertEqual(work['begin']['numbers'], [1])
        self.assertNotEqual(url, self.w.service_address(self.rt))
        self.assertTrue(json.loads(self.progress.read_text())['audio'])
        self.assertFalse(self.before.exists())
        self.assertNotIn('OLD', self.scan.read_text(encoding='utf-8'))
        run(*args, reject=True, reason='already active')
        run_id = work['run']
        self.assertNotEqual(run_id, 'old')
        self.assertEqual(run('curation-step', '--run', 'old', '--begin')['status'], 'changed')
        payload = self.root.parent / 'decision.json'
        for _ in range(5):
            if work['completed']:
                break
            task = work['begin']
            args = ['curation-submit', '--run', run_id, '--batch', str(work['task']['number'])]
            if task['requirement'] != 'finish':
                if task['requirement'] == 'photos':
                    decision = dict(decisions=[dict(numbers=[1], keep=True, reason='Blue study')])
                    payload.write_text(json.dumps(decision))
                    run(*args, str(payload), reject=True)  # missing review token
                else:
                    self.assertEqual(task['requirement'], 'events')
                    decision = dict(events=[dict(title='Study', summary='One swatch', idea='Color',
                                                 scenes=[dict(title='Blue', numbers=[1], advice='Primary swatch')])])
                payload.write_text(json.dumps(dict(decision, review_token=task['review_token'])))
                args.append(str(payload))
            work = run(*args, '--begin-next')
        self.assertTrue(work['completed'] and work['may_finish'])
        self.assertEqual(work['verification']['pending_count'], 0)
        self.assertEqual(work['verification']['run'], run_id)
        with urllib.request.urlopen(self.w.service_url(self.rt) + 'review-help') as response:
            usage = json.load(response)['review_summary']['usage']
        self.assertEqual(usage['status'], 'estimated')
        self.assertGreater(usage['estimate']['value'], 0)
        self.assertEqual(len(json.loads(self.progress.read_text())['usage_record']['unmetered']), 3)
        self.assertFalse(self.before.exists())

        # Help can be used as soon as verification completes. The finishing
        # chat is still instructed to run open-curated, which republishes it.
        url = self.w.service_url(self.rt)
        pending = request('confirm', token=request('preview')['token'])
        copied = next(line for line in pending['prompts'][0].splitlines() if line.startswith('curate '))
        before = self.scan.read_bytes()
        previous = json.loads(self.progress.read_text())
        run('open-curated')
        self.assertNotEqual(previous['verification']['verified_at'],
                            json.loads(self.progress.read_text())['verification']['verified_at'])
        self.assertEqual(before, self.scan.read_bytes())
        os.environ['PC_REVIEWER_ID'] = 'another-independent-chat'
        fresh = run(*copied.split())
        self.assertNotEqual(fresh['run'], run_id)
        self.assertTrue(fresh['independent_review'])
        self.assertEqual(fresh['task']['number'], 1)
        self.assertNotIn('Blue study', self.scan.read_text())
        run(*copied.split(), reject=True, reason='already active')
