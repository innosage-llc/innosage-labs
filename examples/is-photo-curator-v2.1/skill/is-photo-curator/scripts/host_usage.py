"""Read the response that issued this submission, never a thread or account total."""
import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import time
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
            or not state.get('begun') or not state.get('claim')):
        return
    path = _current_file(thread)
    # Scripts that start and finish a whole review inside a single older
    # tool invocation cannot be attributed to any new reviewer response.
    since = state.get('claimed_at', state.get('started'))
    if not path or not since or path.stat().st_mtime < since:
        return
    return binding(state['run'], tool)


def response(path, tool, since):
    """Match the host command completion to its issuing response. Never parse command/output text."""
    thread = os.environ['CODEX_THREAD_ID']
    session = os.environ['CODEX_SESSION_ID']
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
        return
    with open(path, 'rb', opener=lambda name, flags: os.open(name, flags | getattr(os, 'O_NOFOLLOW', 0))) as stream:
        if not os.path.samestat(info, os.fstat(stream.fileno())):
            return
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
            at = datetime.datetime.fromisoformat(event['timestamp'].replace('Z', '+00:00'))
            if (event['type'] != 'token_usage_record' or row['thread_id'] != thread
                    or row['session_id'] != session or row['turn_id'] != turn
                    or not turn or not isinstance(row['response_id'], str) or not row['response_id']
                    or not at.tzinfo or not since <= at.timestamp() <= time.time()):
                return
            values = row['usage']
            counts = [values.get(k) for k in ('input_tokens', 'cached_input_tokens',
                                             'output_tokens', 'reasoning_output_tokens')]
            import review_usage
            if not review_usage.consistent(counts, values.get('total_tokens')):
                return
            # A repeated response is trustworthy only when every copy agrees.
            # Compare just the exact response records in this same bounded read.
            marker = json.dumps(row['response_id']).encode()
            for sibling in lines:
                if sibling == line or b'"type":"token_usage_record"' not in sibling[:100] or marker not in sibling:
                    continue
                other = json.loads(sibling)['payload']
                if all(row[k] == other.get(k) for k in ('thread_id', 'session_id', 'turn_id', 'response_id')):
                    if json.dumps(values, sort_keys=True) != json.dumps(other.get('usage'), sort_keys=True):
                        return
            # Neither the thread creator nor ambient login proves this response's auth.
            key = hashlib.sha256(json.dumps([thread, session, turn, row['response_id']]).encode()).hexdigest()
            return dict(source='codex_host', key=key, counts=counts, method='unknown', incomplete=False)
        elif b'"type":"item_completed"' not in prefix[:160]:
            return


def supplied(state):
    """Optional command-scoped host adapter. Never promote loose diagnostics to a request."""
    import review_usage
    try:
        raw = json.loads(os.getenv('PC_HOST_METRICS', '')[:2048])
    except (ValueError, RecursionError):
        return
    if (not isinstance(raw, dict) or raw.get('scope') != 'request'
            or not state.get('review_owner') or state['review_owner'] != curation_control.reviewer(state)
            or not isinstance(raw.get('response_id'), str) or not raw['response_id'].strip()
            or not state.get('run') or raw.get('run') != state['run']
            or not review_usage.count(raw.get('batch')) or raw['batch'] != state.get('claimed')
            or not state.get('claim') or not state.get('begun') or state.get('status') != 'review'):
        return
    counts = [raw.get(k) for k in ('input_tokens', 'cached_tokens', 'output_tokens', 'reasoning_output_tokens')]
    if not review_usage.consistent(counts, raw.get('total_tokens')):
        return
    key = hashlib.sha256(json.dumps([state['run'], raw['response_id']]).encode()).hexdigest()
    attempt = dict(source='host', key=key, counts=counts, method='unknown', incomplete=False)
    if review_usage.count(raw.get('context_tokens')):
        attempt['context_tokens'] = raw['context_tokens']
    return attempt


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
    # Wait for the active writer, then re-read and re-bind under the lock.
    # A slow verification must not drop a response or overwrite a fresh run.
    with file_lock(lock, wait=True):
        state = curation_control.snapshot(runtime)
        rows = pending(state, tool)
        if not rows:
            return
        record = state['usage_record']
        if attempt:
            import review_efficiency
            record['attempts'].append(dict(attempt, parts=[review_efficiency.part(r) for r in rows]))
            record['unmetered'] = [r for r in record['unmetered'] if r not in rows]
            record['external'] = bool(record['unmetered'] or record.get('prior_gap'))
        else:
            for row in rows:
                for field in ('ticket', 'since', 'collecting_until'):
                    row.pop(field, None)
        journal.save(runtime / 'curation-progress.json', state)


def watch(runtime):
    # CommandExecution is emitted only after the shell returns. The bounded
    # local observer outlives that command, never the entire review session.
    tool = os.environ['CODEX_TOOL_CALL_ID']
    path = _current_file(os.environ['CODEX_THREAD_ID'])
    rows = pending(curation_control.snapshot(runtime), tool)
    if not rows:
        return
    size = None
    attempt = None
    for _ in range(50):
        if not path:
            break
        try:
            if size != path.stat().st_size:
                size = path.stat().st_size
                attempt = response(path, tool, max(r['since'] for r in rows))
        except (KeyError, TypeError, AttributeError, ValueError, OverflowError, OSError, RecursionError):
            # A partial final line may become readable after the next append.
            pass
        if attempt:
            break
        time.sleep(.1)
    finish(runtime, tool, attempt)


def collect(runtime):
    tool = os.environ.get('CODEX_TOOL_CALL_ID')
    if tool and pending(curation_control.snapshot(runtime), tool):
        subprocess.Popen([sys.executable, '-B', __file__, str(runtime)], cwd=Path(__file__).parent,
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                         **detached_options())


if __name__ == '__main__':
    watch(Path(sys.argv[1]))
