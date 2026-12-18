"""On-demand display envelope of the local player track. Never used to rank clips."""
import math
import os
import re
import subprocess
import threading

import journal
from platform_io import is_link, run_media_process
import video_analysis
import video_review
import video_segments

_RATE = 16000
_BINS = 4096
# Single server per workspace. Coalesce simultaneous requests for the same preview
# and allow at most two decoders without ever locking review or playback.
_WORKERS = [threading.Lock(), threading.Lock()]


def _snapshot(identifier, digest):
    state = video_review.read(verify=False)
    item = next((i for i in state['items'] if i.get('id') == identifier and i.get('sha256') == digest), None)
    if not item or not item.get('analysis') or item.get('preview_unavailable'):
        raise ValueError
    if (state['status'] == 'review' and not state.get('archive_active')
            and item.get('mtime_ns') is not None and item.get('size') is not None
            and not video_review.source_current(item)):
        raise ValueError
    directory = video_review.CACHE / digest
    analysis = item['analysis']
    duration = analysis['duration']
    if type(duration) not in (int, float) or not math.isfinite(duration) or duration <= 0:
        raise ValueError
    stamp = video_segments.fingerprint_for(directory, duration, digest)
    plan = item.get('segment_plan')
    if (is_link(directory / 'skim.mp4') or not video_analysis.playback_current(directory, analysis)
            or (plan and video_segments.plan_key(plan, stamp) != plan.get('key'))):
        raise ValueError
    return duration, bool(analysis.get('has_audio')), stamp


def _decode(play, duration):
    # FFmpeg streams the decoded audio through fixed buckets. Only the peak levels
    # reach Python. Fill any leading timestamp gap before grouping samples.
    samples = max(1, round(duration * _RATE))
    width = max(80, math.ceil(samples / _BINS))
    if width > 2**22:  # Bound a single filter frame even for a malformed duration.
        raise ValueError
    count = math.ceil(samples / width)
    filters = (f'aresample={_RATE}:async=1:first_pts=0,atrim=end_sample={samples},'
               f'asetnsamples=n={width}:p=0,'
               'astats=metadata=1:reset=1:measure_perchannel=none:measure_overall=Peak_level,'
               'ametadata=mode=print:key=lavfi.astats.Overall.Peak_level:file=-')
    output = run_media_process(
        ['ffmpeg', '-nostdin', '-v', 'error', '-xerror', '-threads', '1',
         '-protocol_whitelist', 'file', '-format_whitelist', 'mov', '-i', os.fspath(play),
         '-map', '0:a:0', '-vn', '-af', filters, '-frames:a', str(count), '-f', 'null', '-'],
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=True, timeout=180).stdout
    levels = [float(x) for x in re.findall(rb'lavfi\.astats\.Overall\.Peak_level=(\S+)', output)]
    if not levels or len(levels) > count or any(math.isnan(x) or x > 100 for x in levels):
        raise ValueError
    # Preserve the empty tail of a short audio stream. A square-root response
    # shows quiet speech without amplifying background hiss into a full bar.
    ref = max(-30., max(levels))
    peaks = [round(10**((x-ref)/40), 4) if x > -72 else 0. for x in levels]
    return peaks + [0.] * (count-len(peaks))


def _cached(cache, stamp):
    try:
        if is_link(cache) or not cache.is_file() or cache.stat().st_size > 128 * 1024:
            return
        data = journal.load(cache)
        if data['version'] == 1 and data['stamp'] == stamp:
            peaks = data['peaks']
            if (isinstance(peaks, list) and 0 < len(peaks) <= _BINS
                    and all(type(x) in (int, float) and 0 <= x <= 1 for x in peaks)):
                return peaks
    except (ValueError, OSError, KeyError, TypeError):
        pass  # A damaged envelope is disposable.


def waveform(identifier, digest):
    if not re.fullmatch('[a-f0-9]{20}', identifier) or not re.fullmatch('[a-f0-9]{64}', digest):
        raise ValueError
    with _WORKERS[int(digest[0], 16) % len(_WORKERS)]:
        snapshot = _snapshot(identifier, digest)
        duration, audio, stamp = snapshot
        if not audio:
            return dict(duration=duration, status='no_audio', peaks=[], reason='没有音轨')
        folder = video_review.CACHE / digest
        cache = folder / 'waveform.json'
        peaks = _cached(cache, stamp)
        if peaks is None:
            try:
                peaks = _decode(folder / 'play.mp4', duration)
            except (ValueError, OSError, subprocess.SubprocessError, OverflowError):
                return dict(duration=duration, status='failed', peaks=[], reason='原声波形暂不可用，仍可按时间选段。')
            if _snapshot(identifier, digest) != snapshot:
                raise ValueError
            try:
                if not is_link(cache) and not is_link(cache.with_suffix('.json.tmp')):
                    journal.save(cache, dict(version=1, stamp=stamp, peaks=peaks))
            except OSError:
                pass  # A read-only cache need not prevent playback.
        return dict(duration=duration, status='ready' if any(peaks) else 'silent', peaks=peaks)
