"""Resumable local curation protocol. A wait never owns the worker lock."""
import json
import time

from platform_io import file_lock, is_link

# In dependency order. Details and evidence are read through the existing review commands.
ACTIONS = {
    'photos': 'review_photo_batch', 'live_review': 'review_live_audio',
    'finish': 'check_groups_and_finish', 'visual': 'review_video_frames',
    'selection': 'review_video_context', 'overview': 'review_full_clip',
    'events': 'submit_event_plan',
}
REPAIRS = ('preview', 'context', 'live_audio', 'stale_photo')


def record_requirements(state, pending, final):
    state['remaining'] = {k: len(v) if isinstance(v, list) else int(bool(v))
                          for k, v in pending.items()}
    state.pop('verification', None)
    if final and not pending and state['status'] == 'ready':
        state['verification'] = dict(run=state['run'], result='passed', pending_count=0,
                                     verified_at=time.time())


def verified(state):
    receipt = state.get('verification')
    return bool(state.get('status') == 'ready' and state.get('remaining') == {}
                and isinstance(receipt, dict) and receipt.get('result') == 'passed'
                and state.get('run') and receipt.get('run') == state['run']
                and receipt.get('pending_count') == 0)


def instruction(state, busy=False):
    status = state.get('status')
    remaining = state.get('remaining', {})
    complete = verified(state) and not busy
    if busy or status == 'preparing':
        action = dict(type='wait_for_progress', command='curation-wait --timeout 60')
    elif complete:
        action = dict(type='verified_complete')
    elif status == 'paused':
        action = dict(type='paused')
    elif status == 'blocked':
        action = dict(type='diagnose_blocker', reasons=[k for k in REPAIRS if remaining.get(k)])
    elif status in ('checking', 'ready'):
        action = dict(type='verify', command='open-curated')
    elif status == 'review':
        key = next((k for k in ACTIONS if remaining.get(k)), None)
        action = (dict(type=ACTIONS[key], requirement=key, remaining=remaining[key])
                  if key else dict(type='refresh_requirements', command='curation-status'))
    else:
        action = dict(type='check_workspace')
    return dict(run=state.get('run'), completed=complete, may_finish=complete, next_action=action)


def snapshot(runtime):
    path = runtime / 'curation-progress.json'
    if is_link(path):
        raise ValueError('进度文件不能是链接。')
    if not path.exists():
        return {}
    data = json.loads(path.read_text(encoding='utf-8'))
    if not isinstance(data, dict):
        raise ValueError('进度记录异常。')
    return data


def follow(runtime, timeout=0, expected=None):
    """Read the receipt under the worker lock when idle. Never take over a running job."""
    deadline = time.monotonic() + timeout
    lock = runtime / 'curation.lock'
    if is_link(lock):
        raise ValueError('任务锁位置异常。')
    while True:
        busy = False
        if lock.exists():
            try:
                with file_lock(lock):
                    state = snapshot(runtime)
            except BlockingIOError:
                busy = True
                state = snapshot(runtime)
        else:
            state = snapshot(runtime)
        run = state.get('run')
        if expected and run != expected:
            return dict(status='changed', completed=False, may_finish=False,
                        next_action=dict(type='check_workspace'))
        expected = run
        left = deadline - time.monotonic()
        if not busy or left <= 0:
            break
        time.sleep(min(.75, left))
    result = instruction(state, busy)
    if not busy and state.get('status') == 'preparing':
        # The preparation owner holds this lock for its entire lifetime.
        result['next_action'] = dict(type='resume_interrupted_preparation')
    result.update(status=state.get('status', 'missing'), remaining=state.get('remaining', {}),
                  worker_busy=busy, timed_out=busy and timeout > 0)
    for key in ('scope','desk','audio'):
        if key in state:
            result[key] = state[key]
    result['progress'] = {name: {k: row[k] for k in ('done','total','failed') if k in row}
                          for name, row in state.get('rows', {}).items()
                          if row.get('status') == 'running'}
    if result['completed']:
        result['verification'] = state['verification']
    return result
