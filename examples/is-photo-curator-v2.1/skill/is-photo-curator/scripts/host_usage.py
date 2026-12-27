"""Read the response that issued this submission, never a thread or account total."""
import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import time
import subprocess
import sys
import uuid

import curation_control
from platform_io import detached_options, file_lock, is_link


def _current_file(thread):
    # UUIDv7 embeds creation time. Inspect at most three date directories for
    # this one exact filename suffix (local midnight and time-zone changes).
    uid = uuid.UUID(thread)
    if str(uid) != thread or uid.version != 7:
        return
    date = datetime.datetime.fromtimestamp((uid.int >> 80) / 1000, datetime.timezone.utc).date()
    root = Path(os.environ.get('CODEX_HOME') or Path.home() / '.codex') / 'sessions'
    if not root.is_absolute() or is_link(root):
        return
    matches = []
    for delta in (0, -1, 1):
        day = root / (date + datetime.timedelta(days=delta)).strftime('%Y/%m/%d')
        if not any(map(is_link, (day, day.parent, day.parent.parent))):
            matches.extend(day.glob(f'rollout-*-{thread}.jsonl'))
    if len(matches) == 1:
        path = matches[0]
        if not is_link(path) and path.is_file() and path.stat().st_nlink == 1:
            return path


def binding(run, tool):
    return hashlib.sha256(json.dumps([run, os.environ.get('CODEX_THREAD_ID'),
                                      os.environ.get('CODEX_SESSION_ID'), tool]).encode()).hexdigest()


def ticket(state):
    thread = os.environ.get('CODEX_THREAD_ID')
    tool = os.environ.get('CODEX_TOOL_CALL_ID')
    if (not thread or not os.environ.get('CODEX_SESSION_ID') or not tool
            or os.environ.get('PC_REVIEWER_ID') or state.get('status') != 'review'
            or state.get('review_owner') != curation_control.reviewer(state)
            or not state.get('begun') or not state.get('claim') or not _current_file(thread)):
        return
    return binding(state['run'], tool)


def response(path, tool, since):
    """Match the host command completion to its issuing response. Never parse command/output text."""
    thread = os.environ['CODEX_THREAD_ID']
    session = os.environ['CODEX_SESSION_ID']
    with path.open('rb') as stream:
        # Only recent metadata within the active session. Oversized, rotated,
        # incomplete, interleaved or unsupported records retain the estimate.
        stream.seek(max(0, os.fstat(stream.fileno()).st_size - 2 * 1024 * 1024))
        lines = stream.read(2 * 1024 * 1024).splitlines()
    turn = None
    for line in reversed(lines):
        prefix = line[:512]
        if turn is None:
            if b'"type":"event_msg"' not in prefix[:100] or b'"type":"item_completed"' not in prefix[:160]:
                continue
            match = re.search(rb'"thread_id":"([^"]+)","turn_id":"([^"]+)","item":\{"type":"CommandExecution","id":"([^"]+)"', prefix)
            if not match or match[3].decode() != tool:
                continue
            if match[1].decode() != thread:
                return
            turn = match[2].decode()
        elif b'"type":"token_usage_record"' in prefix[:100]:
            event = json.loads(line)
            row = event['payload']
            at = datetime.datetime.fromisoformat(event['timestamp'].replace('Z', '+00:00')).timestamp()
            if (row['thread_id'] != thread or row['session_id'] != session or row['turn_id'] != turn
                    or not turn or not row['response_id'] or at < since or at > time.time()):
                return
            values = row['usage']
            counts = [values.get(k) for k in ('input_tokens', 'cached_input_tokens',
                                             'output_tokens', 'reasoning_output_tokens')]
            import review_usage
            if (not review_usage.valid(counts) or type(values.get('total_tokens')) is not int
                    or values['total_tokens'] != counts[0] + counts[2] or not values['total_tokens']):
                return
            # Neither the thread creator nor ambient login proves this response's auth.
            key = hashlib.sha256(json.dumps([thread, session, turn, row['response_id']]).encode()).hexdigest()
            return dict(source='codex_host', key=key, counts=counts, method='unknown', incomplete=False)
        elif b'"type":"item_completed"' not in prefix[:160]:
            return


def pending(state, tool):
    record = state.get('usage_record') or {}
    if record.get('run') != state.get('run'):
        return []
    key = binding(state['run'], tool)
    return [r for r in record.get('unmetered', []) if r.get('ticket') == key]


def finish(runtime, tool, attempt):
    """Only finish this tool's pending usage under the existing writer lock."""
    import journal
    lock = runtime / 'curation.lock'
    if is_link(lock):
        return
    with file_lock(lock):
        state = curation_control.snapshot(runtime)
        rows = pending(state, tool)
        if not rows:
            return
        record = state['usage_record']
        if attempt:
            record['attempts'].append(attempt)
            record['unmetered'] = [r for r in record['unmetered'] if r not in rows]
            record['external'] = bool(record['unmetered'] or record.get('prior_gap'))
        else:
            for row in rows:
                row.pop('ticket', None)
        journal.save(runtime / 'curation-progress.json', state)


def watch(runtime):
    # CommandExecution is emitted only after the shell returns. The bounded
    # local observer outlives that command, never the entire review session.
    tool = os.environ['CODEX_TOOL_CALL_ID']
    path = _current_file(os.environ['CODEX_THREAD_ID'])
    rows = pending(curation_control.snapshot(runtime), tool)
    if not rows or not path:
        return
    size = None
    attempt = None
    for _ in range(50):
        if size != path.stat().st_size:
            size = path.stat().st_size
            attempt = response(path, tool, max(r['since'] for r in rows))
        if attempt:
            break
        time.sleep(.1)
    for _ in range(20):
        try:
            finish(runtime, tool, attempt)
            return
        except BlockingIOError:
            time.sleep(.1)


def collect(runtime):
    tool = os.environ.get('CODEX_TOOL_CALL_ID')
    if tool and pending(curation_control.snapshot(runtime), tool):
        subprocess.Popen([sys.executable, '-B', __file__, str(runtime)], cwd=Path(__file__).parent,
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                         **detached_options())


if __name__ == '__main__':
    watch(Path(sys.argv[1]))
