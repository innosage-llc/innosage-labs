"""Time local video preparation and candidate detection on one disposable cache."""
from pathlib import Path
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'skill' / 'is-photo-curator' / 'scripts'))
import journal
import video_analysis
import video_progress as progress
import video_segments


def measure(source):
    digest = journal.digest(source)
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp).resolve()
        samples = []
        with progress.observe(lambda s: samples.append((time.monotonic(), s))):
            start = time.monotonic()
            progress.begin('benchmark', 1)
            info = video_analysis.analyze(source, folder)
            prepared = time.monotonic()
            plan = video_segments.prepare(folder, info['duration'], digest)
            end = time.monotonic()
        print('Local preparation (s)', round(prepared-start, 3))
        print('Through local candidates (s)', round(end-start, 3))
        first = next((t for t, s in samples if any(type(i) is int for i in s.get('frames', []))), None)
        print('First published sample (s)', round(first-start, 3) if first else 'none')
        print('Completed strip slots during playback encode', sorted({
            sum(type(i) is int for i in s.get('frames', [])) for _, s in samples if s['stage'] == 'play'
        }))
        print('Candidates', len(plan['events']), 'representatives (s)',
              [round(r['at'], 2) for r in plan['representatives']])
        if journal.digest(source) != digest:
            raise RuntimeError('Source changed during benchmark')


if __name__ == '__main__':
    if len(sys.argv) != 2:
        raise SystemExit('Pass the path of a local test recording.')
    measure(Path(sys.argv[1]).resolve())
