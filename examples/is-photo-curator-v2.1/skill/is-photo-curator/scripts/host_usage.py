"""Read the response that issued this submission, never a thread or account total."""
import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import time
import uuid

import curation_control
from platform_io import is_link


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


def _active_call(path):
    # Only the outstanding tool call and its adjacent per-response receipt.
    # Skip history, user messages, tool outputs, instructions and account data.
    with path.open('rb') as stream:
        stream.seek(max(0, os.fstat(stream.fileno()).st_size - 512 * 1024))
        lines = stream.read(512 * 1024).splitlines()
    usage = None
    for line in reversed(lines):
        if b'"type":"token_usage_record"' in line[:100]:
            if usage:
                return
            usage = json.loads(line)
        elif b'"type":"response_item"' in line[:100]:
            if not usage or not re.search(rb'"payload":\{"type":"(?:custom_tool_call|function_call)"', line[:150]):
                return
            return json.loads(line)['payload'], usage
        elif b'"type":"event_msg"' not in line[:100] or b'"type":"item_completed"' not in line[:160]:
            return


def submission(state, command):
    """Codex 0.177.4 local host. No input, thread ID or path from the album selects a log."""
    thread = os.environ.get('CODEX_THREAD_ID')
    session = os.environ.get('CODEX_SESSION_ID')
    tool = os.environ.get('CODEX_TOOL_CALL_ID')
    if (not thread or not session or not tool or os.environ.get('PC_REVIEWER_ID')
            or state.get('review_owner') != curation_control.reviewer(state)
            or not state.get('begun') or not state.get('claim')):
        return
    path = _current_file(thread)
    pair = path and _active_call(path)
    if not pair:
        return
    call, event = pair
    row = event['payload']
    at = datetime.datetime.fromisoformat(event['timestamp'].replace('Z', '+00:00')).timestamp()
    if (row['thread_id'] != thread or row['session_id'] != session or not row['turn_id']
            or not row['response_id'] or at < state['claimed_at'] or not 0 <= time.time() - at <= 120):
        return
    # A nested shell can have a different ID than the outer host tool. Bind
    # that wrapper to the literal run and batch in its still-outstanding call.
    args = call.get('arguments') or call.get('input') or ''
    if command not in args:
        return
    if call['call_id'] != tool:
        if command == 'curation-submit':
            if state['run'] not in args or not re.search(
                    r'--batch[\s=\\\x22\x27,]+' + str(state['claimed']) + r'\b', args):
                return
        elif 'workspace.py' not in args or '--root' not in args:
            return
    values = row['usage']
    counts = [values.get(k) for k in ('input_tokens', 'cached_input_tokens',
                                     'output_tokens', 'reasoning_output_tokens')]
    import review_usage
    if (not review_usage.valid(counts) or type(values.get('total_tokens')) is not int
            or values['total_tokens'] != counts[0] + counts[2] or not values['total_tokens']):
        return
    # Neither the thread creator nor ambient login proves this response's auth.
    key = hashlib.sha256(json.dumps([thread, session, row['turn_id'], row['response_id']]).encode()).hexdigest()
    return dict(source='codex_host', key=key, counts=counts, method='unknown', incomplete=False)
