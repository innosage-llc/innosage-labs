"""Local help controls for Photo Curator v2. Operates only on review metadata."""
import copy
import hashlib
import json
import re
import secrets
import threading
import time

import curation as cur
import journal
import review_usage
import scan_issue
import fresh_review
import operations
import video_context as context
import video_jobs
import video_review as vr
from platform_io import RUNTIME, active_v1_round, file_lock, workspace_root

HERE = vr.HERE
REQUEST = HERE / 'pause-request.json'
BEFORE = HERE / 'review-before.json'
PENDING = HERE / 'review-transition.json'
ACTIVE = ('preparing', 'review', 'checking')
ACTIONS = ('recommendations', 'reassess', 'undo')
HANDOFF = fresh_review.Handoff()
MUTEX = threading.Lock()


def read(path):
    return review_usage.read_saved(path)


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def editable(data):
    return (data.get('status') in vr.EDITABLE and not data.get('errors')
            and not data.get('current_round') and not context._safe(vr.STATE).exists())


def build_review_summary(state_data=None, video_view=None, desk=None):
    """Pure read-only verification summary for /workbench and /review-help.

    Contains only fixed enum strings, booleans, and non-negative counts — never
    local paths, filenames, session tokens, or private transcript text.
    """
    data = state_data if isinstance(state_data, dict) else read(vr.PHOTO_STATE)
    items = data.get('items', []) if isinstance(data.get('items'), list) else []
    active_items = [i for i in items if isinstance(i, dict) and not i.get('cleared')]
    active_by_id = {i['id']: i for i in active_items if 'id' in i}

    photos = [i for i in active_items if i.get('kind') == 'photo']
    reviewed_ids = set(data.get('visually_reviewed', []) or [])
    reviewed_photos = sum(
        1 for p in photos
        if p.get('id') in reviewed_ids or p.get('recommendation') is not None
    )
    kept_photos = sum(1 for p in photos if p.get('selection', True) and not p.get('user_hold'))
    discarded_photos = sum(1 for p in photos if p.get('selection') is False and not p.get('user_hold'))
    held_photos = sum(1 for p in photos if p.get('user_hold'))
    quality_tagged = sum(
        1 for p in photos
        if isinstance(p.get('observations'), list) and len(p['observations']) > 0
    )
    coherence = data.get('scene_coherence')
    separations = data.get('scene_separations')
    groups_checked = len(coherence) if isinstance(coherence, (dict, list)) else 0
    boundaries_checked = len(separations) if isinstance(separations, (dict, list)) else 0

    def is_active_live(photo):
        pair = active_by_id.get(photo.get('paired_id'))
        return bool(pair and pair.get('kind') == 'live_attachment' and pair.get('paired_id') == photo.get('id'))

    live_photos = [p for p in photos if is_active_live(p)]
    live_best_moment = sum(
        1 for p in live_photos
        if isinstance(p.get('live_suggestion'), dict) and p['live_suggestion'].get('frame') is not None
    )
    v_items, event_map, evidence = review_usage.saved_review_data(HERE, data, video_view, read)
    live_note_items = evidence['live_notes']
    live_sound_reviewed = sum(
        1 for p in live_photos
        if isinstance(live_note_items.get(p.get('id')), dict)
        or bool(p.get('live_sound_advice'))
        or bool(p.get('live_sound_keep'))
    )

    videos_by_id = {v['id']: v for v in v_items if isinstance(v, dict) and 'id' in v}
    # Help may run without a desk or prepared videos. Use the same source
    # classification as the workbench, even before a preview is available.
    screens = set(desk['extras'].get('screen', [])) if desk and 'extras' in desk else {
        i.get('id') for i in active_items if i.get('kind') == 'video' and cur.events.is_screen_video(i)
    }
    non_screen_videos = []
    for item in active_items:
        if item.get('kind') != 'video' or item.get('paired_id') or item['id'] in screens:
            continue
        v = videos_by_id.get(item['id'])
        if v and v.get('screen_recording'):
            continue
        # A retained decision can inform usage without proving current coverage.
        non_screen_videos.append({'unprepared': True} if not v or v.get('preview_unavailable') else v)

    # Preparation defaults to "review" with no visual evidence. A submitted
    # visual review can also say "review" and leave the choice to the user.
    grounded_videos = protected_videos = 0
    for v in non_screen_videos:
        if v.get('unprepared'):
            continue
        if ((v.get('visual_review') or {}).get('recommendation') in ('keep', 'discard', 'review')
                or v.get('recommendation') in ('keep', 'discard')):
            grounded_videos += 1
        elif v.get('analysis') and cur.batches.selection_protected(v):
            # The review gate preserves existing edits in lieu of a new decision.
            protected_videos += 1
    highlight_videos = sum(
        1 for v in non_screen_videos
        if not v.get('unprepared') and (
            (v.get('discovery') or {}).get('picks')
            or ((v.get('segments') or {}).get('highlight') or {}).get('source') == 'visual'
        )
    )
    excerpt_videos = sum(
        1 for v in non_screen_videos
        if not v.get('unprepared') and ((v.get('discovery') or {}).get('retention') or {}).get('mode') == 'excerpts'
    )
    silent_kept_videos = sum(
        1 for v in non_screen_videos
        if not v.get('unprepared')
        and (v.get('analysis') or {}).get('has_audio') is False
        and vr.effective(v) == 'keep'
    )

    event_list = evidence['events']
    # Saved clip-only events also appear on the desk. They are manual groups,
    # separate from the decision evidence used to reconstruct usage.
    clip_events = event_map.get('clip_events') if isinstance(event_map.get('clip_events'), list) else []
    daily_snapshots = sum(1 for e in event_list if isinstance(e, dict) and e.get('daily'))
    boundary_review = event_map.get('boundary_review')
    boundary_reviewed = 1 if isinstance(boundary_review, dict) and bool(boundary_review.get('reason')) else 0
    boundary_flags = boundary_reviewed

    receipt = cur.load()
    ver = receipt.get('verification') if isinstance(receipt.get('verification'), dict) else {}
    pending_raw = ver.get('pending_count')
    if receipt.get('status') == 'ready' and ver.get('result') == 'passed' and int(pending_raw or 0) == 0:
        ver_status = 'passed'
        pending_count = 0
        ver_passed = True
    elif receipt.get('status') in ACTIVE:
        ver_status = 'in_progress'
        pending_count = len(receipt.get('pending') or [])
        ver_passed = False
    elif reviewed_photos > 0 or grounded_videos > 0:
        ver_status = 'pending'
        pending_count = int(pending_raw or 0)
        ver_passed = False
    else:
        ver_status = 'not_started'
        pending_count = 0
        ver_passed = False

    # A later opt-in or local fill does not change what this review covered.
    audio_on = bool(receipt.get('audio'))
    return {
        'storage_slot': RUNTIME,
        'usage': review_usage.summary(receipt, data, **evidence),
        'scope': 'visual_and_sound' if audio_on else 'visual_only',
        'photos': {
            'total': len(photos),
            'reviewed': reviewed_photos,
            'kept': kept_photos,
            'discarded': discarded_photos,
            'held': held_photos,
            'quality_tagged': quality_tagged,
            'groups_checked': groups_checked,
            'boundaries_checked': boundaries_checked,
        },
        'live_photos': {
            'total': len(live_photos),
            'best_moment_suggested': live_best_moment,
            'sound_reviewed': live_sound_reviewed,
        },
        'videos': {
            'total': len(non_screen_videos),
            'grounded': grounded_videos,
            'protected': protected_videos,
            'highlights': highlight_videos,
            'excerpts': excerpt_videos,
            'silent_kept': silent_kept_videos,
        },
        'events': {
            'total_events': len(event_list) + len(clip_events),
            'daily_snapshots': daily_snapshots,
            'boundary_flags': boundary_flags,
            'boundary_reviewed': boundary_reviewed,
        },
        'verification': {
            'status': ver_status,
            'pending_count': pending_count,
            'passed': ver_passed,
        },
    }


def status():
    state = cur.load()
    data = read(vr.PHOTO_STATE)
    v1_guard = active_v1_round(workspace_root(HERE))
    phase = state.get('status', 'idle')
    pending = context._safe(PENDING).exists()
    issue = scan_issue.current(HERE, state, data)
    if issue and not (state.get('clearing') or pending or v1_guard):
        return dict(run=state.get('run'), phase='blocked', scan_issue=scan_issue.describe(issue),
                    can_pause=False, can_fresh=False, can_reset=False, can_undo=False,
                    fresh_handoff=HANDOFF.status(None), recommended=False, review_summary=None)
    can_fresh = (phase in ('idle', 'ready', 'paused', 'blocked') and not pending and not v1_guard
                 and data.get('status') in vr.EDITABLE and not data.get('current_round')
                 and not context._safe(vr.STATE).exists() and not state.get('clearing'))
    if state.get('clearing'):
        phase = 'recovery'
    elif pending:
        phase = 'interrupted'
    elif v1_guard:
        phase = 'v1_guard'
    elif data and not editable(data) and data.get('status') != 'scanning':
        phase = 'recovery'
    elif phase in ACTIVE and cur.requested(state):
        phase = 'pausing'
    rows = state.get('rows', {})
    current = next((k for k in cur.LABELS if rows.get(k, {}).get('status') == 'running'), None)
    row = rows.get(current, {})
    stamp = state.get('operation_at') if phase == 'review' else None
    stamp = stamp or state.get('updated')
    revision = state.get('skill_revision') or ''
    # A cleanup or rescan can invalidate the saved preview inventory. Match
    # the desk's current coverage even when old recommendations still exist.
    unified = data.get('status') in (*vr.EDITABLE, 'organized') and isinstance(data.get('items'), list)
    video_view = vr.mixed_view(data) if unified else None
    return dict(
        run=state.get('run'), phase=phase, step=current, done=row.get('done'), total=row.get('total'),
        age=max(0, int(time.time() - stamp)) if stamp else None,
        v1_guard=v1_guard,
        desk='unified', scope=state.get('scope', 'all'), audio=state.get('audio', True),
        independent_review=state.get('independent_review') is True and phase != 'ready',
        can_pause=phase in ACTIVE, can_fresh=can_fresh, fresh_handoff=HANDOFF.status(HERE if can_fresh else None),
        recommended=bool(data.get('analysis_complete') and any(i['kind'] == 'photo' and not i.get('cleared') for i in data.get('items', []))),
        can_reset=editable(data) and phase in ('idle', 'paused', 'blocked', 'ready'),
        can_undo=not state.get('clearing') and context._safe(BEFORE).is_file(),
        revision=revision[:8] if re.fullmatch('[0-9a-f]{40}', revision) else None,
        review_summary=build_review_summary(state_data=data, video_view=video_view),
    )


def settle(run, wait):
    with file_lock(context._safe(HERE / 'curation.lock'), wait=wait):
        state = cur.load()
        if read(REQUEST).get('run') == run:
            if state.get('run') == run:
                cur.acknowledge(state)
            REQUEST.unlink(missing_ok=True)


def pause(run):
    with MUTEX:
        live = status()
        if not run or live['run'] != run or not live['can_pause']:
            raise ValueError('changed')
        context._write(REQUEST, dict(run=run))
        try:
            settle(run, False)
        except BlockingIOError:
            threading.Thread(target=settle, args=(run, True), daemon=True).start()
        return status()


def paths(data):
    files = {'plan': cur.events.PLAN, 'events': cur.events.PROGRESS, 'live': context._live_notes()}
    for item in data.get('video_review', {}).get('items', []):
        files['overview-' + item['id']] = context._index_note(item)
        files['speech-' + item['id']] = context._voice_path(item)
    return files


def capture(data):
    return dict(data=data, state=cur.load(), notes={k: read(p) for k, p in paths(data).items()})


def write(bundle, *, publish=False):
    data = bundle['data']
    if not editable(data):
        raise ValueError('locked')
    for key, path in paths(data).items():
        note = bundle['notes'][key]
        if note or context._safe(path).exists():
            context._write(path, note)
    context._write(vr.PHOTO_STATE, data)
    if publish:
        cur.publish(bundle['state'])
    else:
        context._write(cur.STATE, bundle['state'])


def inventory(data):
    return sorted((i['path'], i.get('sha256'), i.get('size'), i.get('mtime_ns'))
                  for i in data['items'] if not i.get('cleared'))


def protect(item):
    old = item.get('discovery', {})
    return (item.get('save_excerpts') or item.get('feedback_text') or item.get('pending_review')
            or item.get('segments', {}).get('feedback_override')
            or any(old.get(k) for k in ('owner_edited', 'trims', 'feedback_override', 'excluded_ranges')))


def remove(record, *keys):
    for key in keys:
        record.pop(key, None)


def revise(bundle, action):
    data = bundle['data']
    if action == 'recommendations':
        context.attach_live(data)
    for item in data['items']:
        if item.get('cleared'):
            continue
        if item['kind'] != 'photo':
            continue
        if action == 'recommendations':
            item['selection'] = bool(item.get('live_sound_keep') or item.get('recommendation') is not False)
            remove(item, 'user_hold', 'selection_before_hold', 'user_modified', 'live_sound_keep', 'live_sound_advice')
            continue
        if item.get('feedback_fields'):
            continue
        if not (item.get('user_modified') or item.get('user_hold')):
            item['selection'] = True
        remove(item, 'priority', 'analysis_unavailable', 'observations', 'first_live_review', 'live_sound_keep',
               'live_sound_advice', 'feedback_fields')
        item.update(recommendation=None, reason='尚未由 AI 查看画面')
    if action == 'recommendations':
        bundle['notes']['events'] = {}
        return
    remove(data, 'visually_reviewed', 'manual_groups', 'scene_coherence', 'scene_separations', 'bursts', 'review_strength')
    data.update(analysis_complete=False, groups=data.get('candidate_groups', []))
    notes = bundle['notes']
    notes.update(plan={}, events={}, live={})
    review = data.get('video_review')
    if review:
        review['reviewed'] = False
        remove(review, 'excerpts')
        for item in review['items']:
            if protect(item):
                continue
            remove(item, 'visual_review', 'discovery', 'take_comparison')
            if item.get('segment_plan'):
                item['segments'] = vr.video_segments.local_segments(item['segment_plan'])
            notes['overview-' + item['id']] = {}
            notes['speech-' + item['id']] = {}


def commit_restart(data, state):
    """Under the curation and operation locks, publish the new run last."""
    before = capture(data)
    after = dict(data=copy.deepcopy(data), notes=dict(before['notes']), state=state)
    revise(after, 'reassess')
    if 'video_review' in data:
        after['data']['video_review']['revision'] = data['video_review'].get('revision', 0) + 1
    # The rollback copy includes the new owner's fence, never the old lease.
    context._write(PENDING, dict(before, restart_run=state['run']))
    try:
        write(after, publish=True)
    except (Exception, KeyboardInterrupt):
        write(before)
        PENDING.unlink()
        raise
    PENDING.unlink()


def recover_restart(state):
    """Menu 1 can roll back an interrupted replacement without replaying consent."""
    with operations.exclusive(HERE, recovering=True):
        pending = read(PENDING)
        replacement = pending.get('restart_run')
        if not replacement:
            raise ValueError('上次重置中断，请在帮助中恢复。')
        if state.get('run') != replacement:
            prior = pending['state']
            live = read(vr.PHOTO_STATE)
            if (not editable(live) or inventory(live) != inventory(pending['data'])
                    or any(state.get(k) != prior.get(k) for k in ('run', 'review_owner', 'owner_epoch'))):
                raise ValueError('上次重置中断，请在帮助中恢复。')
            write(dict(pending, state=state))
        PENDING.unlink()


def preview(action):
    state = status()
    if action not in ACTIONS or not state['can_reset'] or (action == 'undo' and not state['can_undo']):
        raise ValueError('locked')
    before = capture(read(vr.PHOTO_STATE))
    data = before['data']
    photos = [i for i in data['items'] if i['kind'] == 'photo' and not i.get('cleared')]
    videos = data.get('video_review', {}).get('items', [])
    if action == 'recommendations' and (not photos or not data.get('analysis_complete')):
        raise ValueError('unfinished')
    previous = read(BEFORE) if action == 'undo' else {}
    if action == 'undo' and (not previous or inventory(previous['data']) != inventory(data)):
        raise ValueError('changed')
    detail = dict(
        photos=len(photos), videos=len(videos),
        choices=sum(bool(p.get('user_modified') or p.get('user_hold')) for p in photos),
        protected=sum(bool(protect(i)) for i in videos),
        token=digest([action, before, previous]),
    )
    return before, previous, detail


def change(payload):
    action = payload.get('action')
    recovering = action == 'recover'
    with MUTEX, file_lock(context._safe(HERE / 'curation.lock')), \
            file_lock(context._safe(HERE / 'video-prepare.lock')), file_lock(context._safe(HERE / 'video-context.lock')), \
            operations.exclusive(HERE, recovering=recovering):
        if video_jobs.local_active():
            raise ValueError('busy')
        if recovering:
            pending = read(PENDING)
            live = read(vr.PHOTO_STATE)
            if (not pending or payload.get('token') != digest(pending) or not editable(live)
                    or inventory(live) != inventory(pending['data'])):
                raise ValueError('changed')
            write(pending)
            PENDING.unlink()
            return status()
        before, previous, detail = preview(action)
        if payload.get('token') != detail['token']:
            raise ValueError('changed')
        data = before['data']
        active_items = [i for i in data['items'] if not i.get('cleared')]
        files, errors = cur.workflow.scan.inventory_paths([workspace_root(HERE)])
        if (errors or {str(p) for _, p in files} != {i['path'] for i in active_items}
                or not all(vr.source_current(i) for i in active_items)):
            raise ValueError('changed')
        after = previous or copy.deepcopy(before)
        if not previous:
            revise(after, action)
        if action != 'recommendations':
            s = after['state']
            after['state'] = dict(
                run=secrets.token_hex(12), status='paused', desk='unified',
                scope='all', audio=cur.control.audio_enabled(HERE),
                folder=workspace_root(HERE).name, rows={}, counts={}, started=time.time(), updated=time.time(),
                resume_preparation=True, skill_revision=s.get('skill_revision'),
            )
            review_usage.begin(after['state'])
            if action == 'reassess' or (s.get('independent_review') and s.get('status') != 'ready'):
                after['state']['independent_review'] = True
            if 'video_review' in after['data']:
                after['data']['video_review']['revision'] = data.get('video_review', {}).get('revision', 0) + 1
        context._write(PENDING, before)
        try:
            write(after)
            context._write(BEFORE, before)
        except Exception:
            write(before)
            PENDING.unlink()
            raise
        PENDING.unlink()
        return status()


def handle(payload):
    op = payload.get('op')
    if payload.get('action') == 'fresh':
        import event_movie
        import library_export
        with MUTEX:
            if video_jobs.local_active() or library_export.active() or event_movie.rendering():
                raise ValueError('busy')
            return HANDOFF.handle(HERE, payload)
    if op == 'pause':
        return pause(payload.get('run'))
    if op == 'preview':
        if payload.get('action') == 'recover':
            return dict(token=digest(read(PENDING)))
        return preview(payload.get('action'))[2]
    if op == 'confirm':
        return change(payload)
    raise ValueError('unsupported')
