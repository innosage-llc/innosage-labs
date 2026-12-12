"""One optional listening cue from local preview levels. No speech or content inference."""
import math
import os
import re
from statistics import median
import subprocess

import journal
from platform_io import Path, is_link


def _levels(path, offset, span):
    # Only quarter-second timestamps and RMS levels leave ffmpeg, never audio samples.
    filters = ('aresample=8000,asetnsamples=n=2000:p=0,'
               'astats=metadata=1:reset=1:measure_perchannel=none:measure_overall=RMS_level,'
               'ametadata=mode=print:key=lavfi.astats.Overall.RMS_level:file=-')
    result = subprocess.run(
        ['ffmpeg', '-nostdin', '-v', 'error', '-protocol_whitelist', 'file',
         '-ss', str(offset), '-t', str(span), '-i', os.fspath(path),
         '-map', '0:a:0', '-vn', '-af', filters, '-frames:a', str(math.ceil(span * 4)),
         '-f', 'null', '-'], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        check=True, timeout=12)
    return [(offset + float(t), float(level)) for t, level in re.findall(
        rb'pts_time:([\d.e+-]+)\s+lavfi\.astats\.Overall\.RMS_level=(-inf|[-\d.]+)', result.stdout)]


def suggest(path, duration):
    """Suggest a six-second window around a sustained rise, or abstain."""
    if type(duration) not in (int, float) or not math.isfinite(duration) or duration < 2:
        return None
    # Bound long recordings to one minute each at the beginning, middle and end.
    span = duration if duration <= 180 else 60
    offsets = [0] if span == duration else [0, (duration - span) / 2, duration - span]
    best = None
    try:
        path = Path(path)
        journal.check_parents(path)
        if is_link(path) or not path.is_file():
            return None
        for offset in offsets:
            levels = _levels(path, offset, span)
            for i in range(4, len(levels) - 3):
                # Compare one second on each side. Require three elevated bins,
                # so that a click or a short transient cannot win by loudness.
                window = levels[i-4:i+4]
                if any(abs(b[0] - a[0] - .25) > .02 for a, b in zip(window, window[1:])):
                    continue
                before = max(-60, median(v for _, v in window[:4]))
                after = sorted(v for _, v in window[4:])[1]
                rise = after - before
                at = levels[i][0]
                if after >= -36 and rise >= 9 and 0 <= at < duration and (not best or rise > best[0]):
                    best = (rise, at)
    except (OSError, RuntimeError, ValueError, subprocess.SubprocessError):
        return None
    if best:
        start = max(0, min(round(best[1] - 2, 3), duration - 6))
        return {'at': start, 'end': min(duration, round(start + 6, 3))}
    return None
