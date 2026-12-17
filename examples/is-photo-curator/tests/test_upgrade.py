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
