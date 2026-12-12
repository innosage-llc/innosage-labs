"""Optional real browser check, using a temporary local workbench and generated clips."""
from pathlib import Path
import subprocess
import sys

from test_feedback import FeedbackTest


def check(engine):
    if engine not in ('chrome', 'webkit'):
        raise SystemExit('Choose chrome or webkit')
    desk = FeedbackTest()
    try:
        desk.setUp()
        # This fixture leaves two recordings with distinct per-copy decisions.
        desk.test_video_missed_event_copy_isolation_and_reopen()
        script = Path(__file__).with_suffix('.cjs')
        subprocess.run(['node', str(script), engine], input=desk.url, text=True, check=True, timeout=150)
    finally:
        desk.doCleanups()


if __name__ == '__main__':
    check(sys.argv[1] if len(sys.argv) > 1 else 'chrome')
