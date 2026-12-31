import subprocess
import sys
import unittest
from pathlib import Path


class Workbench(unittest.TestCase):
    def check_case(self, promise):
        completed = subprocess.run(['node', 'tests/cases.mjs', promise], text=True,
                                   cwd=Path(__file__).resolve().parents[1],
                                   stdout=subprocess.PIPE, timeout=60)
        if completed.returncode or completed.stdout.strip() != f'{promise} passed':
            print(f'{promise} did not pass', file=sys.stderr)
            self.fail(f'{promise} behavior missing or failed')

    def test_launch(self):
        self.check_case('AW-01')

    def test_terminal(self):
        self.check_case('AW-02')

    def test_browser(self):
        self.check_case('AW-03')

    def test_context(self):
        self.check_case('AW-04')

    def test_selection(self):
        self.check_case('AW-05')

    def test_install(self):
        self.check_case('AW-06')

    def test_shared(self):
        self.check_case('AW-07')

    def test_dedicated(self):
        self.check_case('AW-08')

    def test_guide(self):
        from guide import check_guide
        check_guide(self)
