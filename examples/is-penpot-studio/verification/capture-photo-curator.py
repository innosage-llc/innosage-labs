"""Capture a disposable example: python3 -B .../capture-photo-curator.py SOURCE OUT.

Requires macOS or Windows, ffmpeg, Chrome and Playwright for Node. SOURCE is a
clean innosage-labs checkout; OUT must not exist. Nothing is uploaded here.
"""
import argparse
import json
from pathlib import Path
import subprocess
import sys


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('out', type=Path)
    args = parser.parse_args()
    tests = args.source.resolve() / 'examples/is-photo-curator/tests'
    out = args.out.resolve()
    if out.is_relative_to(args.source.resolve()):
        parser.error('Keep captures outside the source checkout')
    sys.path.insert(0, str(tests))
    from test_event_desk import EventDeskTest

    desk = EventDeskTest()
    try:
        desk.setUp()  # starts the real workbench with ffmpeg-generated stills
        model = desk.api('events')
        for event in model['events']:
            model = desk.mark(event, model)
        out.mkdir(parents=True, exist_ok=False)
        subprocess.run(['node', str(Path(__file__).with_suffix('.cjs')), str(out)],
                       input=json.dumps({'base': desk.desk.url}), text=True,
                       check=True, timeout=120)
    finally:
        desk.doCleanups()


if __name__ == '__main__':
    main()
