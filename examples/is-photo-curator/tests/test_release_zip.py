"""Exercise the installable package in the existing offline Photo Curator gate."""
from pathlib import Path
import subprocess
import tempfile
import unittest
import zipfile


REPO = Path(__file__).resolve().parents[3]
TOOLS = REPO / 'scripts' / 'releases'


class PublishedSkillLayoutTest(unittest.TestCase):
    def test_zip_of_the_checked_out_example(self):
        commit = subprocess.check_output(['git','-C',str(REPO),'rev-parse','HEAD']).decode().strip()
        with tempfile.TemporaryDirectory() as folder:
            zip_path = Path(folder) / 'is-photo-curator.zip'
            subprocess.run(['python3','-B',str(TOOLS/'photo_curator_zip.py'),
                            '--repo',str(REPO),'--commit',commit,'--out',str(zip_path)],
                           check=True, stdout=subprocess.PIPE)
            with zipfile.ZipFile(zip_path) as bundle:
                prefix='is-photo-curator/'
                names=set(bundle.namelist())
                self.assertEqual({prefix.rstrip('/')}, {n.split('/')[0] for n in names})
                self.assertIn(prefix+'SKILL.md',names)
                self.assertIn(prefix+'references/runtime.sha256',names)
                self.assertIsNone(bundle.testzip())


def load_tests(loader, tests, pattern):
    tests.addTests(unittest.TestLoader().discover(str(TOOLS), pattern='test_*.py',top_level_dir=str(TOOLS)))
    return tests
