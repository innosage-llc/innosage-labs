import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).with_name('match-handoff-diagnostic.py')
SESSION = 'tx_' + 'Abcd0123' * 4
REFERENCE = 'RH1-' + hashlib.sha256(b'innosage:recorder:staging-pro-handoff:v1\0' + SESSION.encode()).hexdigest()


class Match(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.candidate = self.write(Path(root.name) / 'candidate.json', {'session_id': SESSION})
        self.receipt = self.write(Path(root.name) / 'reference.json', {'reference': REFERENCE})

    def write(self, path, obj):
        path.write_text(json.dumps(obj))
        path.chmod(0o600)
        return path

    def match(self, expected):
        run = subprocess.run([sys.executable, '-B', str(SCRIPT), '--candidate-file', str(self.candidate),
                              '--reference-file', str(self.receipt)], text=True, capture_output=True)
        self.assertEqual(run.returncode, expected)
        self.assertNotIn(SESSION, run.stdout + run.stderr)
        self.assertNotIn(REFERENCE, run.stdout + run.stderr)
        self.assertNotIn('raw-secret-fixture', run.stdout + run.stderr)
        return json.loads(run.stdout)

    def test_one_exact_match_is_not_acceptance(self):
        self.assertEqual(self.match(0), {'candidate_match': True, 'proves_acceptance': False})

    def test_same_time_or_other_candidate_cannot_match(self):
        self.write(self.candidate, {'session_id': 'tx_' + 'Z' * 32})
        self.assertEqual(self.match(1), {'candidate_match': False, 'proves_acceptance': False})

    def test_refuse_extra_fields_or_invalid_formats(self):
        self.write(self.receipt, {'reference': REFERENCE, 'other': 'raw-secret-fixture'})
        self.assertEqual(self.match(2), {'error': 'Protected input unavailable or invalid.'})
        self.write(self.receipt, {'reference': 'raw-secret-fixture'})
        self.assertEqual(self.match(2), {'error': 'Protected input unavailable or invalid.'})

    def test_refuse_open_file_or_symlink(self):
        self.receipt.chmod(0o644)
        self.assertEqual(self.match(2), {'error': 'Protected input unavailable or invalid.'})
        original = self.receipt.rename(self.receipt.with_suffix('.real'))
        original.chmod(0o600)
        self.receipt.symlink_to(original)
        self.assertEqual(self.match(2), {'error': 'Protected input unavailable or invalid.'})
