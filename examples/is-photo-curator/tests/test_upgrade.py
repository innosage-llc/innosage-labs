"""Verify desk upgrades without touching any user's running server or media."""
from contextlib import redirect_stdout
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from urllib.request import urlopen

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'skill' / 'is-photo-curator' / 'scripts'))
import workspace
import journal
from platform_io import APP_PROTOCOL, SHARED_ASSETS, STATE_FILENAME, file_lock


@unittest.skipUnless(sys.platform in ('darwin', 'win32'), 'local workbench requires macOS or Windows')
class UpgradeTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.runtime = workspace.runtime_for(self.root)
        self.marker = self.runtime / 'package.revision'
        self.marker.write_text('old')
        self.asset = self.runtime / SHARED_ASSETS / 'live.js'
        self.asset.write_text('old asset')
        self.address = self.runtime / 'service.url'
        self.address.write_text('http://127.0.0.1:1/unused/')
        self.legacy = self.runtime / 'scan-v3.json'
        self.legacy.write_text(json.dumps(dict(status='awaiting_visual_review', items=[], groups=[])))

    def check_old_untouched(self):
        self.assertEqual(self.marker.read_text(), 'old')
        self.assertEqual(self.asset.read_text(), 'old asset')
        self.assertFalse((self.runtime / STATE_FILENAME).exists())
        self.assertTrue(self.legacy.exists())

    def check_status(self):
        return subprocess.run([sys.executable, '-B', workspace.__file__, '--root', str(self.root),
                               'status'], capture_output=True, text=True, timeout=10)

    def test_status_is_read_only_before_deployment_and_during_upgrade(self):
        with tempfile.TemporaryDirectory() as folder:
            output = subprocess.check_output([sys.executable, '-B', workspace.__file__,
                                              '--root', folder, 'status'])
            self.assertEqual(json.loads(output)['status'], 'not_started')
            self.assertEqual(list(Path(folder).iterdir()), [])
        self.assertNotEqual(self.check_status().returncode, 0)
        self.check_old_untouched()
        workspace.migrate_state(self.runtime)
        state = self.runtime / STATE_FILENAME
        before = state.read_bytes()
        (self.runtime / 'workflow.py').write_text('obsolete helper')
        result = self.check_status()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)['status'], 'awaiting_visual_review')
        self.assertEqual(state.read_bytes(), before)
        self.assertEqual(self.marker.read_text(), 'old')

    def test_staging_preserves_leftovers_and_last_valid_journal(self):
        incoming = self.runtime / 'workflow.py.incoming'
        incoming.write_bytes(b'prior staging file')
        workspace.deploy(self.runtime)
        self.assertEqual(incoming.read_bytes(), b'prior staging file')
        record = self.runtime / 'example.json'
        leftover = self.runtime / 'example.json.tmp'
        leftover.write_bytes(b'prior write')
        journal.save(record, {'count': 1})
        with self.assertRaises(TypeError):
            journal.save(record, {'invalid': object()})
        self.assertEqual(journal.load(record), {'count': 1})
        self.assertEqual(leftover.read_bytes(), b'prior write')
        self.assertEqual(list(self.runtime.glob('.pc-*')), [])

    def test_service_address_requires_an_exact_local_origin(self):
        with patch('urllib.request.urlopen') as request:
            for address in ('http://127.0.0.1:0/desk/', 'http://127.0.0.1:8080/desk/extra/',
                            'http://127.0.0.1:8080@other.invalid/desk/'):
                self.address.write_text(address)
                self.assertIsNone(workspace.service_url(self.runtime))
            request.assert_not_called()

    def test_live_pre_beta_server_and_unreachable_busy_server(self):
        # Older builds shared the journal protocol but omitted the application revision.
        health = {'workspace': str(self.root), 'protocol': APP_PROTOCOL}
        with patch('urllib.request.urlopen', return_value=io.BytesIO(json.dumps(health).encode())):
            with self.assertRaisesRegex(RuntimeError, '旧审核台'):
                workspace.start(self.runtime, False)
        self.check_old_untouched()
        with file_lock(self.runtime / f'server-v{APP_PROTOCOL}.lock'):
            with patch('urllib.request.urlopen', side_effect=TimeoutError):
                with self.assertRaisesRegex(RuntimeError, '旧审核台'):
                    workspace.start(self.runtime, False)
        self.check_old_untouched()

    def test_curation_requires_current_runtime_modules(self):
        workspace.deploy(self.runtime)
        (self.runtime/'curation_batch.py').write_text('# obsolete copy')
        with patch.object(subprocess,'call') as call:
            with self.assertRaisesRegex(RuntimeError,'旧审核台'):
                workspace.curation(self.runtime,'curation-step','--run','test')
            call.assert_not_called()

    def test_guided_submit_reconnects_before_handoff(self):
        workspace.deploy(self.runtime)
        progress = self.runtime / 'curation-progress.json'
        journal.save(progress,dict(run='active',status='review',claimed=2,claim=dict(requirement='finish',ids=[])))
        args = ['workspace.py','--root',str(self.root),'curation-submit','--batch','2','--run','active']
        with patch.object(sys,'argv',args), patch.object(workspace,'start',side_effect=RuntimeError(workspace.UPGRADE_WAIT)) as start, \
                patch.object(workspace,'curation',return_value=0) as submit, patch.object(sys,'stderr',io.StringIO()):
            self.assertNotEqual(workspace.main(),0)
            start.assert_called_once_with(self.runtime,False,quiet=True)
            submit.assert_not_called()
        self.assertEqual(journal.load(progress)['status'],'review')

    def test_stopped_upgrade_compatible_reuse_and_live_build_identity(self):
        # Track the one disposable process started by the production launcher.
        launch = subprocess.Popen

        def spawn(*args, **kwargs):
            process = launch(*args, **kwargs)
            self.addCleanup(process.wait, 10)
            self.addCleanup(process.terminate)
            return process

        self.address.unlink()
        with patch('subprocess.Popen', side_effect=spawn) as started, redirect_stdout(io.StringIO()):
            workspace.start(self.runtime, False)
            url = workspace.service_url(self.runtime)
            self.assertTrue(url)
            self.assertTrue((self.runtime / STATE_FILENAME).is_file())
            self.assertNotEqual(self.asset.read_text(), 'old asset')
            with patch.object(workspace, 'deploy', side_effect=AssertionError('live redeploy')):
                workspace.start(self.runtime, False)
                self.assertEqual(workspace.service_url(self.runtime), url)
                self.assertEqual(started.call_count, 1)
                # A changed file on disk must not rebrand an already loaded process.
                self.marker.write_text('new')
                with urlopen(url + 'health', timeout=2) as response:
                    self.assertEqual(json.load(response)['revision'], workspace.revision())
                with patch.object(workspace, 'revision', return_value='new'):
                    with self.assertRaisesRegex(RuntimeError, '旧审核台'):
                        workspace.start(self.runtime, False)
