"""Optional, read-only observations for one Event Review worker."""
from contextlib import contextmanager
from contextvars import ContextVar
import math
import os
import subprocess
import threading
import time

from platform_io import run_media_process

_current = ContextVar('video_progress', default=None)


@contextmanager
def observe(publish):
    token = _current.set(Reporter(publish) if publish else None)
    try:
        yield
    finally:
        _current.reset(token)


class Reporter:
    def __init__(self, publish):
        self.publish = publish
        self.data = {}

    def update(self, **fields):
        data = dict(self.data, **fields)
        if data == self.data:
            return
        data['changed'] = time.time()
        self.data = data
        try:
            self.publish(data)
        except (OSError, ValueError, RuntimeError):
            # Missing telemetry cannot invalidate a playable video.
            pass

    def read_clock(self, pipe):
        for line in pipe:
            if not line.startswith(b'out_time_us='):
                continue
            try:
                seconds = int(line.partition(b'=')[2]) / 1_000_000
            except (ValueError, OverflowError):
                continue
            if seconds > (self.data.get('position') or 0):
                self.update(position=seconds)


def begin(key, number, analysis=None):
    reporter = _current.get()
    if reporter:
        analysis = analysis or {}
        reporter.data = {}
        reporter.update(id=key, number=number, stage='check', duration=analysis.get('duration'),
                        **frame_slots(analysis.get('frames', [])))


def frame_slots(frames):
    # Numeric identifiers only. No filenames or paths cross the progress API.
    names = {f'{n:02}.jpg': n for n in range(12)}
    return dict(frames=[names.get(f.get('file')) for f in frames[:12]],
                times=[f.get('at') for f in frames[:12]])


def step(stage, **fields):
    reporter = _current.get()
    if reporter and reporter.data:
        reporter.update(stage=stage, position=None, length=None, **fields)


def run_pass(args, stage, *, timeout, span=None, offset=0, stderr=subprocess.DEVNULL):
    """Consume FFmpeg's clock only for passes whose stdout carries no media."""
    reporter = _current.get()
    options = dict(stdin=subprocess.DEVNULL, stderr=stderr, timeout=timeout, check=True)
    if not reporter or not reporter.data:
        return run_media_process(args, stdout=subprocess.PIPE, **options)
    length = span or reporter.data.get('duration')
    if not isinstance(length, (int, float)) or not math.isfinite(length) or length <= 0:
        length = None
    reporter.update(stage=stage, position=None, length=length, offset=offset)
    # subprocess.run still owns timeout, process cleanup and stderr. Drain stdout
    # concurrently, including on Windows where select cannot poll anonymous pipes.
    try:
        read_fd, write_fd = os.pipe()
    except OSError:
        return run_media_process(args, stdout=subprocess.PIPE, **options)
    with os.fdopen(read_fd, 'rb') as pipe:
        reader = threading.Thread(target=reporter.read_clock, args=(pipe,), daemon=True)
        with os.fdopen(write_fd, 'wb') as writer:
            try:
                reader.start()
            except RuntimeError:
                return run_media_process(args, stdout=subprocess.PIPE, **options)
            try:
                return run_media_process([args[0], '-progress', 'pipe:1', '-nostats', *args[1:]],
                                         stdout=writer, **options)
            finally:
                writer.close()
                reader.join()
