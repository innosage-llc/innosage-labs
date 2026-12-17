"""On-demand Codex thread counters. Independent of the photo workspace."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import threading
import uuid


def summarize(result, thread):
    usage = result.get('threadUsage')
    if not isinstance(usage, dict) or usage.get('threadId') != thread:
        return None
    groups = usage.get('groups')
    if not isinstance(groups, list) or not groups or not all(isinstance(g, dict) for g in groups):
        return None

    def total(key):
        values = [group.get(key) for group in groups]
        if all(type(v) is int and v >= 0 for v in values):
            return sum(values)
        return None

    inputs = total('inputTokens')
    outputs = total('outputTokens')
    cached = total('cachedInputTokens')
    if inputs is None and outputs is None and cached is None:
        return None
    if cached is not None and any(type(g.get('inputTokens')) is int and
                                  g['cachedInputTokens'] > g['inputTokens'] for g in groups):
        cached = None
    rate = round(100 * cached / inputs, 1) if inputs and cached is not None else None
    return dict(input_tokens=inputs, output_tokens=outputs, cached_input_tokens=cached,
                input_cache_hit_percent=rate)


def request(proc, thread):
    def send(message):
        proc.stdin.write(json.dumps(message).encode() + b'\n')
        proc.stdin.flush()

    def receive(key):
        for line in proc.stdout:
            message = json.loads(line)
            if message.get('id') == key:
                return message.get('result')
        return None

    send(dict(id=1, method='initialize', params=dict(clientInfo=dict(
        name='photo_curator', title='Photo Curator', version='1.0'))))
    if not isinstance(receive(1), dict):
        return None
    send(dict(method='initialized'))
    send(dict(id=2, method='account/usage/read', params=dict(threadId=thread)))
    result = receive(2)
    return summarize(result, thread) if isinstance(result, dict) else None


def current_usage():
    thread = os.environ.get('CODEX_THREAD_ID', '')
    if not thread or str(uuid.UUID(thread)) != thread:
        return None
    cli = os.environ.get('CODEX_APP_RUNTIME_CLI_PATH') or shutil.which('codex')
    if not cli or not Path(cli).is_absolute() or Path(cli).name not in ('codex', 'codex.exe'):
        return None
    # One short-lived stdio client. Never resume a thread or submit a model turn.
    with subprocess.Popen([cli, 'app-server', '--stdio'], cwd=Path.home(),
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL) as proc:
        deadline = threading.Timer(12, proc.kill)
        deadline.start()
        try:
            return request(proc, thread)
        finally:
            try:
                proc.stdin.close()
                proc.wait(timeout=2)
            except (OSError, subprocess.TimeoutExpired):
                proc.kill()
            finally:
                deadline.cancel()


if __name__ == '__main__':
    try:
        report = current_usage()
    except (OSError, ValueError, AttributeError, OverflowError, subprocess.SubprocessError):
        report = None
    print(json.dumps(report or {'status': 'unavailable'}))
