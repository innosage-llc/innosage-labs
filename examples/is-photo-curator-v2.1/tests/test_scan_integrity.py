"""Installed, offline regressions for scan failure, review evidence and final certification."""
import hashlib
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
import urllib.request
import zipfile

from test_v2_workbench import write_synthetic_jpeg

EXAMPLE = Path(__file__).resolve().parents[1]

# Apply faults to only the foreground worker in this disposable installation.
HOOK = """
import errno, os, sys
from pathlib import Path
if (Path(sys.argv[0]).stem == 'workspace' and os.environ.get('FAULT') == 'preflight'
        or os.environ.get('FAULT') == 'persistent'):
    def deny(event, args):
        if event == 'os.scandir' and str(args[0]) == os.environ['FIXTURE']:
            raise PermissionError(errno.EPERM, 'fixture-private')
    sys.addaudithook(deny)
if Path(sys.argv[0]).stem == 'curation':
    root = Path(os.environ['FIXTURE'])
    fault = os.environ['FAULT']
    original, stat = os.scandir, Path.stat
    class Entry:
        def __init__(self, entry):
            self.entry = entry
        def __getattr__(self, name):
            return getattr(self.entry, name)
        def stat(self, *args, **kwargs):
            if self.name == 'first.jpg' and fault == 'stat':
                raise OSError(errno.EIO, 'fixture-private')
            return self.entry.stat(*args, **kwargs)
        def is_dir(self, *args, **kwargs):
            if self.name == 'nested' and fault == 'classify':
                raise OSError(errno.EIO, 'fixture-private')
            return self.entry.is_dir(*args, **kwargs)
    class Listing:
        def __init__(self, folder):
            self.it = original(folder)
        def __enter__(self):
            return self
        def __exit__(self, *args):
            self.it.close()
        def __iter__(self):
            return self
        def __next__(self):
            if fault == 'iteration':
                raise OSError(errno.EIO, 'fixture-private')
            return Entry(next(self.it))
    def listing(folder):
        if isinstance(folder, int):
            return original(folder)
        path = Path(folder)
        if path == root:
            Path(os.environ['LISTED']).touch()
            if fault == 'root':
                raise PermissionError(errno.EPERM, 'fixture-private')
            if fault in ('classify', 'iteration', 'stat'):
                return Listing(folder)
        if path == root/'nested' and fault == 'child':
            raise PermissionError(errno.EACCES, 'fixture-private')
        return original(folder)
    def late(path, **kw):
        if path == root/'z.jpg' and staged and kw.get('follow_symlinks', True):
            if fault == 'restart_stop':
                os._exit(19)
            if fault == 'restart_stat':
                raise OSError(errno.EIO, 'fixture-private')
        if path == root/'z.jpg' and kw.get('follow_symlinks', True) and written:
            if fault == 'interrupt':
                os._exit(19)
            if fault == 'late':
                raise OSError(errno.EIO, 'fixture-private')
        return stat(path, **kw)
    written = staged = False
    def record(op, args):
        global written, staged
        if op == 'os.rename':
            if str(args[1]).endswith('scan.pending.json'):
                staged = True
            if fault == 'restart_commit' and str(args[1]).endswith('curation-progress.json') and (
                    root/'.photo-curator/v2.1/review-transition.json').exists():
                os._exit(19)
            if str(args[1]).endswith('.jpg'):
                written = True
            if written and str(args[1]).endswith('scan-v5.json'):
                if fault == 'publish':
                    os._exit(19)
                if fault == 'swap':
                    raise OSError(errno.EIO, 'fixture-private')
    os.scandir, Path.stat = listing, late
    sys.addaudithook(record)
"""


@unittest.skipUnless(sys.platform == 'darwin', 'Native macOS installer, Swift preview and grid helpers')
class InstalledScan(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        cls.home = Path(temp.name).resolve()
        cls.env = dict(PATH=os.environ['PATH'], LANG='en_US.UTF-8', HOME=str(cls.home),
                       TMPDIR=str(cls.home), PYTHONDONTWRITEBYTECODE='1', PC_REVIEWER_ID='synthetic')
        checkout = cls.home/'repo'/EXAMPLE.name
        checkout.mkdir(parents=True)
        shutil.copytree(EXAMPLE/'skill', checkout/'skill', ignore=shutil.ignore_patterns('__pycache__'))
        shutil.copyfile(EXAMPLE/'setup.sh', checkout/'setup.sh')

        def run(*args):
            return subprocess.check_output(args, cwd=checkout, env=cls.env, text=True, stderr=subprocess.PIPE)
        def install():
            run('git', 'add', '.')
            run('git', '-c', 'user.name=Fixture', '-c', 'user.email=test@example.com', 'commit', '-qm', 'fixture')
            revision = run('git', 'rev-parse', 'HEAD').strip()
            setup = ['bash', 'setup.sh', '--revision', revision]
            plan = re.search(r'^PLAN (\w+)', run(*setup, '--plan'), re.M)[1]
            run(*setup, '--expect-plan', plan)
        run('git', 'init', '-q')
        install()
        cls.install = staticmethod(install)
        cls.source = checkout/'skill/is-photo-curator'
        cls.skill = cls.home/'.agents/skills/is-photo-curator'
        (cls.home/'sitecustomize.py').write_text(HOOK)

    def setUp(self):
        self.root = self.home/self._testMethodName
        self.root.mkdir()
        self.rt = self.root/'.photo-curator/v2.1'
        self.scan = self.rt/'scan-v5.json'
        self.progress = self.rt/'curation-progress.json'
        self.listed = self.home/'listed'
        self.addCleanup(self.retire)
        self.photo('first.jpg', 1)

    def photo(self, name, seed):
        path = self.root/name
        path.parent.mkdir(exist_ok=True)
        write_synthetic_jpeg(path, width=480, height=320, seed=seed)
        # Keep the same local day, even for a test run spanning midnight.
        os.utime(path, (1700000000, 1700000000))

    def retire(self):
        (self.rt/'recovery.instance').unlink(missing_ok=True)
        if not hasattr(self, 'url'):
            return
        health = self.get('health')
        self.assertTrue(health['workspace'] == str(self.root))
        (self.rt/'upgrade.request').write_text(health['upgrade_key'])
        # Give the server its idle interval before another request.
        for _ in range(10):
            time.sleep(.35)
            try:
                self.get('health')
            except OSError:
                return
        self.fail('Fixture service did not retire')

    def get(self, route):
        with urllib.request.urlopen(self.url+route, timeout=5) as response:
            return json.load(response)

    def launch(self, *args, fault='', exit_code=0):
        self.listed.unlink(missing_ok=True)
        env = dict(self.env, PYTHONPATH=str(self.home), FIXTURE=str(self.root), FAULT=fault, LISTED=str(self.listed))
        if args[0] == 'curation-submit':
            batch = int(args[args.index('--batch') + 1])
            env['PC_HOST_METRICS'] = json.dumps(dict(scope='request', run=args[args.index('--run') + 1],
                                                    batch=batch, response_id=f'fixture-metric-{batch}',
                                                    input_tokens=10, output_tokens=2))
        p = subprocess.run([sys.executable, '-B', 'scripts/workspace.py', '--root', str(self.root), *args],
                           cwd=self.skill, capture_output=True, env=env, text=True, timeout=120)
        if marker := re.search(r'WORKBENCH_URL (\S+)', p.stderr):
            if 'Read-only recovery' in p.stderr:
                self.recovery = marker[1]
            else:
                self.url = marker[1].split('?')[0]
        self.assertFalse('fixture-private' in p.stdout + p.stderr)
        self.assertFalse('Error in sitecustomize' in p.stderr)
        self.assertEqual(p.returncode, exit_code, args[0])
        if args[0] == 'diagnostics':
            return Path(p.stdout.strip())
        if args[0] == 'open':
            return p.stdout.strip()
        return json.loads(p.stdout.splitlines()[-1]) if p.stdout.strip() else {}

    def menu(self, fault='', exit_code=0):
        return self.launch('curate', '--menu', '1', '--begin-first', '--no-open', fault=fault, exit_code=exit_code)

    def submit(self, d, fault=''):
        task = d['task']
        args = ['curation-submit', '--run', d['run'], '--batch', str(task['number']), '--no-open', '--begin-next']
        if task['requirement'] == 'photos':
            payload = dict(decisions=[dict(numbers=[c['number'] for c in task['cells']], keep=True,
                                           reason='Distinct color swatch')])
        elif task['requirement'] == 'events':
            count = len(json.loads(self.scan.read_bytes())['items'])
            payload = dict(events=[dict(title='Study', summary='Swatches', idea='Color study',
                                       scenes=[dict(title='Palette', numbers=list(range(1, count+1)),
                                                    advice='Distinct colors')])])
        else:
            self.assertEqual(task['requirement'], 'finish')
            checks = d['begin']['pending_checks']
            if checks['edges']:
                packet = self.home/'check.json'
                packet.write_text(json.dumps(dict(scene_separations=[
                    dict(numbers=edge['numbers'], reason='The foreground changes to a different swatch color')
                    for edge in checks['edges']])))
                self.launch('apply-review', str(packet))
            payload = None
        if payload:
            if token := d['begin'].get('review_token'):
                payload['review_token'] = token
            packet = self.home/'submission.json'
            packet.write_text(json.dumps(payload))
            args.append(str(packet))
        return self.launch(*args, fault=fault)

    def finish(self, first, fault=''):
        d = first
        for _ in range(4):
            if not d.get('task'):
                break
            final = d['task']['requirement'] == 'events'
            d = self.submit(d, fault)
            if not final and d.get('task'):
                self.assertFalse(self.listed.exists(), 'Ordinary batches must not enumerate the folder')
        return d

    def blocked(self, d, code, operation):
        self.assertEqual(d['status'], 'blocked')
        self.assertFalse(d['may_finish'] or d['completed'])
        self.assertEqual(d['next_action']['reasons'], [code])
        issue = d['scan_issue']
        self.assertEqual(issue['operation'], operation)
        for view in [self.launch('curation-next'), self.get('workbench'), self.get('review-help'),
                     self.get('curation-progress?run='+d['run'])]:
            self.assertEqual(view['scan_issue'], issue)
            self.assertFalse(view.get('completed'))
            self.assertNotIn('verification', view)
        with zipfile.ZipFile(self.launch('diagnostics')) as z:
            self.assertEqual(json.loads(z.read('diagnosis.json'))['scan_issue'], issue)
            self.assertFalse(json.loads(z.read('run-summary.json'))['verified'])
            raw = b''.join(z.read(n) for n in z.namelist())
            for marker in [b'fixture-private', b'fixture-metric-', b'first.jpg', str(self.root).encode(), self.url.encode()]:
                self.assertFalse(marker in raw, 'Diagnostics contain fixture details')

    def assert_recovery_page(self, url, *, denied=True):
        self.assertTrue(url.startswith('http://127.0.0.1:'))
        with urllib.request.urlopen(url, timeout=5) as page:
            self.assertEqual(page.status, 200)
            html = page.read().decode()
            self.assertIn('Read-only recovery', html)
            self.assertNotIn(str(self.root), html)
            self.assertNotIn('first.jpg', html)
            self.assertNotIn('Reset & Analyze', html)
        for route in ('workbench', 'review-help', 'curation-progress'):
            with urllib.request.urlopen(url + route, timeout=5) as response:
                view = json.load(response)
            self.assertTrue(view['read_only'])
            self.assertFalse(view['completed'] or view['may_finish'] or view['can_reset'] or view['can_fresh'])
            if denied:
                self.assertEqual(view['scan_issue']['operation'], 'list_directory')
                self.assertEqual(view['scan_issue']['errno'], 1)
            else:
                self.assertNotIn('scan_issue', view)
        with self.assertRaises(urllib.error.HTTPError) as error:
            urllib.request.urlopen(url+'review-help', data=b'{}', timeout=5)
        self.assertEqual(error.exception.code, 405)

    def test_open_only_before_any_inventory_works_during_denial(self):
        self.assert_recovery_page(self.launch('open', '--no-open', fault='persistent'))
        self.assertFalse(self.scan.exists() or self.progress.exists() or (self.rt/'service.url').exists())
        self.assertTrue(self.finish(self.menu())['completed'])
        self.assertFalse((self.rt/'recovery.instance').exists())

    def independent_review(self):
        self.url = self.launch('open', '--no-open').split('?')[0]
        def request(op, **kwargs):
            data = json.dumps(dict(action='fresh', op=op, **kwargs)).encode()
            req = urllib.request.Request(self.url+'review-help', data=data,
                                         headers={'Origin': self.url.rsplit('/', 2)[0],
                                                  'Content-Type': 'application/json'})
            with urllib.request.urlopen(req, timeout=10) as response:
                return json.load(response)

        grant = request('confirm', token=request('preview')['token'])
        ticket = re.search(r'--fresh-request ([a-f0-9]+)', grant['prompts'][0])[1]
        self.env = dict(self.env, PC_REVIEWER_ID='first')
        return self.launch('curate', '--menu', '1', '--begin-first', '--no-open', '--fresh-request', ticket)

    def upgrade(self):
        # Use an actual second managed install while the previous server is alive.
        module = self.source/'scripts/app_v2.py'
        manifest = self.source/'references/runtime.sha256'
        old = hashlib.sha256(module.read_bytes()).hexdigest()
        module.write_bytes(module.read_bytes()+b'\n# Fixture upgrade\n')
        manifest.write_text(manifest.read_text().replace(old, hashlib.sha256(module.read_bytes()).hexdigest()))
        self.install()
        self.env = dict(self.env, PC_REVIEWER_ID='second')

    def test_completed_independent_review_denied_recheck_then_ownerless_recovery(self):
        self.assertTrue(self.finish(self.independent_review())['completed'])
        saved = json.loads(self.progress.read_bytes())
        self.upgrade()
        self.retire()
        del self.url
        blocked = self.menu('persistent', 1)
        self.assertEqual(blocked['status'], 'blocked')
        self.assertFalse(blocked['completed'] or blocked['may_finish'])
        self.assertEqual(blocked['checkpoint']['owner'], 'unknown')
        self.assert_recovery_page(self.recovery)
        self.assert_recovery_page(self.launch('open', '--no-open', fault='persistent'))
        self.assertEqual(self.launch('curation-next')['issue_source'], 'saved')
        takeover = self.launch('curation-step', '--run', saved['run'], '--take-over', '--begin',
                               '--no-open', fault='persistent', exit_code=1)
        self.assertEqual(takeover['checkpoint']['owner'], 'same')
        self.assertEqual(takeover['issue_source'], 'launcher')
        with zipfile.ZipFile(self.launch('diagnostics')) as z:
            trace = [json.loads(line) for line in z.read('execution-timeline.jsonl').splitlines()]
            self.assertTrue(json.loads(z.read('run-summary.json'))['recheck_after_completion'])
            self.assertEqual([e['scan_origin'] for e in trace if e.get('scan_origin')],
                             ['launcher', 'open', 'launcher'])
        result = self.menu()
        self.assertTrue(result['completed'] and result['may_finish'])
        self.assertEqual(result['verification']['run'], saved['run'])
        current = json.loads(self.progress.read_bytes())
        for k in ('submitted', 'last_receipt', 'usage_record'):
            self.assertTrue(current[k] == saved[k], k)

    def test_installed_step_takeover_and_blocked_retry_load_the_managed_revision(self):
        pending = self.submit(self.independent_review())
        saved = json.loads(self.progress.read_bytes())
        self.upgrade()
        self.env.pop('PC_SKILL_REVISION', None)
        step = ('curation-step', '--run', saved['run'], '--begin', '--no-open')
        resumed = self.launch(*step, '--take-over')
        self.assertEqual(resumed['task']['number'], pending['task']['number'])
        current = json.loads(self.progress.read_bytes())
        self.assertEqual(current['skill_revision'], current['resume_build']['revision'])
        self.assertEqual(current['owner_epoch'], saved['owner_epoch'] + 1)
        self.assertEqual(self.menu('persistent', 1)['status'], 'blocked')
        retry = self.launch(*step)
        self.assertEqual(retry['task']['number'], pending['task']['number'])
        restored = json.loads(self.progress.read_bytes())
        for key in ('submitted', 'usage_record', 'last_receipt', 'fresh_build', 'run'):
            self.assertTrue(restored[key] == saved[key], key)
        for key in ('review_owner', 'owner_epoch', 'skill_revision', 'resume_build'):
            self.assertTrue(restored[key] == current[key], key)
        self.assertTrue(self.finish(retry)['completed'])

    def test_consumed_help_request_upgrades_without_clearing_on_takeover(self):
        pending = self.submit(self.independent_review())
        before = self.progress.read_bytes()
        saved = json.loads(before)
        data = json.loads(self.scan.read_bytes())
        data['items'][0].update(selection=False, user_modified=True)
        self.scan.write_text(json.dumps(data))
        inventory = self.scan.read_bytes()
        preview = Path(data['items'][0]['preview'])
        picture = preview.read_bytes()
        self.upgrade()
        self.assertEqual(self.launch('curation-next')['status'], 'version_mismatch')
        self.assert_recovery_page(self.launch('open', '--no-open'), denied=False)
        self.assert_recovery_page(self.launch('open', '--no-open', fault='persistent'))
        self.assertEqual(self.menu('persistent', 1)['status'], 'takeover_required')
        self.assertTrue(self.progress.read_bytes() == before)
        args = ('curate', '--menu', '1', '--run', saved['run'], '--begin-first', '--no-open', '--take-over')
        blocked = self.launch(*args, fault='persistent', exit_code=1)
        self.assertEqual(blocked['issue_source'], 'launcher')
        self.assert_recovery_page(self.recovery)
        self.assertEqual(self.launch('curation-next')['issue_source'], 'saved')
        failed = json.loads(self.progress.read_bytes())
        self.assertEqual(failed['owner_epoch'], saved['owner_epoch'] + 1)
        self.assertTrue(self.scan.read_bytes() == inventory and preview.read_bytes() == picture)
        for key in ('submitted', 'run', 'claim', 'last_receipt', 'fresh_build', 'skill_revision', 'usage_record'):
            self.assertTrue(failed[key] == saved[key], key)
        self.env = dict(self.env, PC_REVIEWER_ID='first')
        self.assertEqual(self.launch('curation-next')['status'], 'owner_superseded')
        self.assertEqual(self.menu(exit_code=1)['status'], 'owner_superseded')
        self.env = dict(self.env, PC_REVIEWER_ID='second')
        resumed = self.menu()
        self.assertEqual(resumed['run'], saved['run'])
        self.assertEqual(resumed['task']['number'], pending['task']['number'])
        current = json.loads(self.progress.read_bytes())
        self.assertTrue(current['fresh_build'] == saved['fresh_build'])
        self.assertTrue(current['resume_build'] != saved['fresh_build'])
        self.assertTrue(current['usage_record'] == saved['usage_record'])
        self.assertTrue(self.finish(resumed)['completed'])
        item = json.loads(self.scan.read_bytes())['items'][0]
        self.assertTrue(item['user_modified'] and not item['selection'] and item['recommendation'])

    def test_denied_child_at_completion(self):
        self.add_during_review('child', 'SCAN_ACCESS_DENIED', 'list_directory')

    def test_readable_addition_at_completion(self):
        self.add_during_review('', 'SCAN_MEMBERSHIP_CHANGED', 'inventory')

    def test_classification_error_at_completion(self):
        self.add_during_review('classify', 'SCAN_INCOMPLETE', 'classify_entry')

    def add_during_review(self, fault, code, operation):
        first = self.menu()
        self.photo('nested/new.jpg', 2)
        blocked = self.finish(first, fault)
        self.blocked(blocked, code, operation)
        self.assertEqual(blocked['accepted_batch']['requirement'], 'events')
        prior = json.loads(self.progress.read_bytes())
        self.assertEqual(prior['submitted'], 3)
        attempts = prior['usage_record']['attempts']
        self.assertEqual(len(attempts), 2)
        retry = self.menu()
        self.assertEqual(retry['run'], first['run'])
        self.assertEqual(json.loads(self.progress.read_bytes())['usage_record']['attempts'], attempts)
        old, new = json.loads(self.scan.read_bytes())['items']
        self.assertTrue(old['recommendation'])
        self.assertEqual([c['id'] for c in retry['task']['cells']], [new['id']])
        ready = self.finish(retry)
        self.assertTrue(ready['completed'])
        self.assertEqual(ready['verification']['pending_count'], 0)
        self.assertEqual(ready['checkpoint']['submitted'], 6)
        saved = json.loads(self.progress.read_bytes())
        self.assertEqual(saved['last_scan_issue']['code'], code)
        self.assertEqual(saved['usage_record']['attempts'][:2], attempts)
        self.assertEqual(len(saved['usage_record']['attempts']), 4)

    def test_denied_completion_retains_receipt_without_duplicate_submission(self):
        first = self.menu()
        events = self.submit(self.submit(first))
        blocked = self.submit(events, 'root')
        self.blocked(blocked, 'SCAN_ACCESS_DENIED', 'list_directory')
        before = json.loads(self.progress.read_bytes())
        self.assertTrue(self.submit(events)['repeated'])
        ready = self.menu()
        self.assertTrue(ready['completed'])
        self.assertEqual(ready['checkpoint']['submitted'], 3)
        state = json.loads(self.progress.read_bytes())
        self.assertEqual(state['usage_record']['attempts'], before['usage_record']['attempts'])
        self.assertEqual(state['last_scan_issue']['errno'], 1)
        reopened = self.launch('open-curated', '--no-open', fault='iteration', exit_code=1)
        self.blocked(reopened, 'SCAN_INCOMPLETE', 'iterate_directory')
        self.assertTrue(self.menu()['completed'])

    def test_unchanged_then_stat_failure_during_explicit_verification(self):
        ready = self.finish(self.menu())
        self.assertTrue(ready['completed'] and ready['may_finish'])
        self.assertTrue(self.listed.exists())
        self.assertTrue(self.launch('curation-next')['completed'])
        self.assertFalse(self.listed.exists())
        failed = self.launch('open-curated', '--no-open', fault='stat', exit_code=1)
        self.blocked(failed, 'SCAN_INCOMPLETE', 'stat')
        self.assertTrue(self.menu()['completed'])

    def test_same_size_and_mtime_replacement_needs_new_review(self):
        path = self.root/'first.jpg'
        path.write_bytes(path.read_bytes().ljust(8192, bytes(1)))
        events = self.submit(self.submit(self.menu()))
        old = json.loads(self.scan.read_bytes())['items'][0]
        self.assertTrue(old['recommendation'])
        self.photo('first.jpg', 3)
        path.write_bytes(path.read_bytes().ljust(old['size'], bytes(1)))
        os.utime(path, ns=(old['mtime_ns'], old['mtime_ns']))
        self.assertEqual(path.stat().st_size, old['size'])
        self.blocked(self.submit(events), 'SCAN_MEMBERSHIP_CHANGED', 'inventory')
        new = self.menu()
        item = json.loads(self.scan.read_bytes())['items'][0]
        self.assertNotEqual(item['id'], old['id'])
        self.assertIsNone(item['recommendation'])
        self.assertTrue(self.finish(new)['completed'])

    def test_classification_preserves_both_manual_choices(self):
        self.photo('nested/a.jpg', 2)
        self.photo('nested/b.jpg', 3)
        self.assertTrue(self.finish(self.menu())['completed'])
        choices = {}
        for item in json.loads(self.scan.read_bytes())['items']:
            if Path(item['path']).parent.name == 'nested':
                choices[item['id']] = Path(item['path']).name == 'a.jpg'
                req = urllib.request.Request(self.url+'selection',
                       data=json.dumps(dict(id=item['id'], selection=choices[item['id']])).encode(),
                       headers={'Origin': self.url.rsplit('/', 2)[0], 'Content-Type': 'application/json'})
                with urllib.request.urlopen(req, timeout=5) as response:
                    self.assertTrue(json.load(response)['saved'])
        self.assertEqual(set(choices.values()), {True, False})
        original = self.scan.read_bytes()
        self.blocked(self.menu('classify', 1), 'SCAN_INCOMPLETE', 'classify_entry')
        self.assertTrue(self.scan.read_bytes() == original)
        self.assertTrue(self.menu()['completed'])
        self.assertTrue(self.scan.read_bytes() == original)
        self.photo('added.jpg', 4)
        self.menu()
        rebuilt = json.loads(self.scan.read_bytes())
        self.assertEqual({i['id']: i['selection'] for i in rebuilt['items'] if i.get('user_modified')}, choices)

    def test_restart_late_stat_failure_resumes_saved_work(self):
        self.restart_failure('restart_stat')

    def test_restart_empty_folder_resumes_saved_work(self):
        self.restart_failure('empty')

    def test_restart_preflight_denial_fences_the_previous_owner(self):
        self.restart_failure('preflight')

    def test_interrupted_restart_resumes_saved_work(self):
        self.restart_failure('restart_stop')

    def test_interrupted_restart_commit_recovers_saved_work(self):
        self.restart_failure('restart_commit')

    def restart_failure(self, fault):
        if fault != 'empty':
            self.photo('z.jpg', 2)
        pending = self.submit(self.menu())
        self.assertEqual(pending['task']['requirement'], 'finish')
        data = json.loads(self.scan.read_bytes())
        first = data['items'][0]
        self.assertIs(first['recommendation'], True)
        first.update(user_modified=True, selection=False)
        self.scan.write_text(json.dumps(data, ensure_ascii=False, indent=2))
        saved = json.loads(self.progress.read_bytes())
        self.assertEqual(len(saved['usage_record']['attempts']), 1)
        preview = Path(first['preview'])
        original = self.scan.read_bytes()
        self.env = dict(self.env, PC_REVIEWER_ID='next-reviewer')
        prompt = self.menu(exit_code=1)
        self.assertEqual(prompt['status'], 'takeover_required')
        self.assertEqual(prompt['next_action']['default_option'], 'resume')
        if fault == 'empty':
            (self.root/'first.jpg').rename(self.home/'aside.jpg')
        restart = ('curate', '--menu', '1', '--run', saved['run'], '--begin-first', '--no-open',
                   '--take-over', '--restart-fresh')
        if fault == 'preflight':
            self.retire()
            del self.url
            stale = list(restart)
            stale[4] = 'stalerun'
            self.launch(*stale, fault=fault, exit_code=1)
            self.assertTrue(json.loads(self.progress.read_bytes()) == saved)
        interrupted = fault in ('restart_stop', 'restart_commit')
        result = self.launch(*restart, fault=fault, exit_code=19 if interrupted else 1)
        if fault == 'preflight':
            self.assertEqual(result['scan_issue']['code'], 'SCAN_ACCESS_DENIED')
            self.assertEqual(self.launch('curation-next')['checkpoint']['submitted'], 1)
        elif not interrupted:
            code, op = ('NO_REVIEWABLE_MEDIA', 'inventory') if fault == 'empty' else ('SCAN_INCOMPLETE', 'stat')
            self.blocked(result, code, op)
            self.assertEqual(result['checkpoint']['submitted'], 1)
        failed = json.loads(self.progress.read_bytes())
        for key in ('run', 'submitted', 'claimed', 'claim', 'last_receipt', 'usage_record'):
            self.assertTrue(failed[key] == saved[key], key)
        self.assertEqual(failed['owner_epoch'], saved['owner_epoch'] + 1)
        if fault != 'restart_commit':
            self.assertTrue(self.scan.read_bytes() == original)
        self.assertEqual(hashlib.sha256(preview.read_bytes()).hexdigest(), first['review_preview_sha256'])
        self.env = dict(self.env, PC_REVIEWER_ID='synthetic')
        self.assertEqual(self.launch('curation-next')['next_action']['type'], 'stop_superseded')
        self.assertEqual(self.menu(exit_code=1)['status'], 'owner_superseded')
        self.assertTrue(json.loads(self.progress.read_bytes()) == failed)
        self.env = dict(self.env, PC_REVIEWER_ID='next-reviewer')
        if fault == 'empty':
            (self.home/'aside.jpg').rename(self.root/'first.jpg')
        resumed = self.menu()
        self.assertEqual(resumed['run'], saved['run'])
        self.assertEqual(resumed['task']['number'], pending['task']['number'])
        self.assertEqual(resumed['task']['requirement'], 'finish')
        self.assertEqual(resumed['checkpoint']['submitted'], 1)
        self.assertTrue(json.loads(self.progress.read_bytes())['usage_record'] == saved['usage_record'])
        item = json.loads(self.scan.read_bytes())['items'][0]
        self.assertTrue(item['recommendation'] and item['user_modified'] and not item['selection'])
        if fault == 'empty':
            ready = self.finish(resumed)
            self.assertTrue(ready['completed'])
            self.assertEqual(ready['checkpoint']['submitted'], 3)
            self.assertEqual(len(json.loads(self.progress.read_bytes())['usage_record']['attempts']), 2)
            return
        self.env = dict(self.env, PC_REVIEWER_ID='fresh-reviewer')
        fresh = self.launch(*restart)
        self.assertNotEqual(fresh['run'], saved['run'])
        self.assertEqual(fresh['checkpoint']['submitted'], 0)
        self.assertEqual(fresh['task']['requirement'], 'photos')
        item = json.loads(self.scan.read_bytes())['items'][0]
        self.assertIsNone(item['recommendation'])
        self.assertTrue(item['user_modified'] and not item['selection'])
        self.assertTrue(self.finish(fresh)['completed'])
        self.env = dict(self.env, PC_REVIEWER_ID='next-reviewer')
        self.assertEqual(self.launch('curation-next')['next_action']['type'], 'stop_superseded')

    def test_late_stat_keeps_previous_evidence_until_publication(self):
        self.photo('z.jpg', 2)
        first = self.submit(self.menu())
        self.assertEqual(first['task']['requirement'], 'finish')
        state = json.loads(self.scan.read_bytes())
        original, other = state['items']
        original.update(selection=False, user_modified=True)
        self.scan.write_text(json.dumps(state))
        saved = json.loads(self.progress.read_bytes())
        self.assertEqual(len(saved['usage_record']['attempts']), 1)
        paths = [self.scan, Path(original['preview']), Path(other['preview']),
                 self.rt/'grids/index.json', self.rt/'grids/grid-01.jpg']
        digests = [hashlib.sha256(p.read_bytes()).hexdigest() for p in paths]
        self.assertEqual(digests[1], original['review_preview_sha256'])
        self.photo('first.jpg', 4)
        for fault in ('late', 'interrupt', 'publish', 'swap'):
            if fault in ('late', 'swap'):
                self.blocked(self.menu(fault, 1), 'SCAN_INCOMPLETE', 'stat' if fault == 'late' else 'publish')
            else:
                self.menu(fault, 19)
            self.assertEqual([hashlib.sha256(p.read_bytes()).hexdigest() for p in paths], digests)
            failed = json.loads(self.progress.read_bytes())
            for key in ('claimed', 'claim', 'begun', 'submitted', 'last_receipt', 'usage_record'):
                self.assertTrue(saved[key] == failed[key], key)
        retry = self.menu()
        self.assertGreater(retry['task']['number'], first['task']['number'])
        replaced = json.loads(self.scan.read_bytes())['items'][0]
        self.assertNotEqual(replaced['sha256'], original['sha256'])
        self.assertNotEqual(replaced['preview'], original['preview'])
        self.assertEqual([hashlib.sha256(p.read_bytes()).hexdigest() for p in paths[1:3]], digests[1:3])
        self.assertFalse(replaced.get('user_modified'))
        self.assertIsNone(replaced['recommendation'])
        self.assertEqual(hashlib.sha256(Path(replaced['preview']).read_bytes()).hexdigest(),
                         replaced['review_preview_sha256'])
        self.assertEqual([c['id'] for c in retry['task']['cells']], [replaced['id']])
        self.assertTrue(self.finish(retry)['completed'])
