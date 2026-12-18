"""Local help controls. Operate only on review metadata, never on filing journals."""
import copy
import hashlib
import json
import re
import secrets
import threading
import time

import curation as cur
import journal
import operations
import video_context as context
import video_jobs
import video_review as vr
from platform_io import file_lock

HERE = vr.HERE
REQUEST = HERE/'pause-request.json'
BEFORE = HERE/'review-before.json'
PENDING = HERE/'review-transition.json'
ACTIVE = ('preparing', 'review', 'checking')
ACTIONS = ('recommendations', 'reassess', 'fresh', 'undo')
MUTEX = threading.Lock()


def read(path):
    return journal.load(path) if context._safe(path).is_file() else {}


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def editable(data):
    return (data.get('status') in vr.EDITABLE and not data.get('errors')
            and not data.get('current_round') and not context._safe(vr.STATE).exists())


def status():
    state = cur.load()
    data = read(vr.PHOTO_STATE)
    standalone = not data and read(vr.STATE)
    filed = bool(data.get('current_round') or standalone and standalone.get('round'))
    phase = state.get('status', 'idle')
    pending = context._safe(PENDING).exists()
    if pending:
        phase = 'interrupted'
    elif filed:
        phase = 'filed'
    elif data and not editable(data) and data.get('status')!='scanning':
        phase = 'recovery'
    elif phase in ACTIVE and cur.requested(state):
        phase = 'pausing'
    rows = state.get('rows', {})
    current = next((k for k in cur.LABELS if rows.get(k, {}).get('status')=='running'), None)
    row = rows.get(current, {})
    stamp = state.get('operation_at') if phase=='review' else None
    stamp = stamp or state.get('updated')
    revision = state.get('skill_revision') or ''
    return dict(run=state.get('run'), phase=phase, step=current, done=row.get('done'), total=row.get('total'),
                age=max(0, int(time.time()-stamp)) if stamp else None, filed=filed,
                desk=state.get('desk'), scope=state.get('scope'), audio=state.get('audio', True),
                independent_review=state.get('independent_review') is True and phase!='ready',
                standalone=bool(standalone), can_pause=phase in ACTIVE,
                recommended=bool(data.get('analysis_complete') and any(i['kind']=='photo' for i in data.get('items',[]))),
                can_reset=editable(data) and phase in ('idle','paused','blocked','ready'),
                can_undo=context._safe(BEFORE).is_file(), revision=revision[:8] if re.fullmatch('[0-9a-f]{40}',revision) else None)


def settle(run, wait):
    with file_lock(context._safe(HERE/'curation.lock'), wait=wait):
        state = cur.load()
        if read(REQUEST).get('run')==run:
            if state.get('run')==run:
                cur.acknowledge(state)
            REQUEST.unlink(missing_ok=True)


def pause(run):
    with MUTEX:
        live = status()
        if not run or live['run']!=run or not live['can_pause']:
            raise ValueError('changed')
        context._write(REQUEST, dict(run=run))
        try:
            settle(run, False)
        except BlockingIOError:
            # A checkpoint in prepare() can end long jobs between files.
            # The waiter covers short batch commits and interrupted processes.
            threading.Thread(target=settle, args=(run, True), daemon=True).start()
        return status()


def paths(data):
    # Derive every destination locally. No filenames from a request or backup.
    files = {'plan': cur.events.PLAN, 'events': cur.events.PROGRESS, 'live': context._live_notes()}
    for item in data.get('video_review', {}).get('items', []):
        files['overview-'+item['id']] = context._index_note(item)
        files['speech-'+item['id']] = context._voice_path(item)
    return files


def capture(data):
    return dict(data=data, state=cur.load(), notes={k:read(p) for k,p in paths(data).items()})


def write(bundle):
    data = bundle['data']
    if not editable(data):
        raise ValueError('locked')
    for key,path in paths(data).items():
        note = bundle['notes'][key]
        if note or context._safe(path).exists():
            context._write(path,note)
    context._write(vr.PHOTO_STATE,data)
    context._write(cur.STATE,bundle['state'])


def inventory(data):
    return sorted((i['path'],i.get('sha256'),i.get('size'),i.get('mtime_ns')) for i in data['items'])


def protect(item):
    old = item.get('discovery',{})
    return (item.get('save_excerpts') or item.get('feedback_text') or item.get('pending_review')
            or item.get('segments',{}).get('feedback_override')
            or any(old.get(k) for k in ('owner_edited','trims','feedback_override','excluded_ranges')))


def remove(record, *keys):
    for key in keys:
        record.pop(key,None)


def revise(bundle, action):
    data = bundle['data']
    fresh = action=='fresh'
    if action=='recommendations':
        context.attach_live(data)
    for item in data['items']:
        if fresh:
            remove(item,'video_choice','screen_archive','live_mode','user_hold','selection_before_hold','user_modified')
        if item['kind']!='photo':
            continue
        if action=='recommendations':
            item['selection'] = bool(item.get('live_sound_keep') or item.get('recommendation') is not False)
            remove(item,'user_hold','selection_before_hold','user_modified','live_sound_keep','live_sound_advice')
            continue
        if item.get('feedback_fields') and not fresh:
            continue
        if fresh or not (item.get('user_modified') or item.get('user_hold')):
            item['selection']=True
        remove(item,'priority','analysis_unavailable','observations','first_live_review','live_sound_keep',
               'live_sound_advice','feedback_fields')
        item.update(recommendation=None,reason='尚未由 Codex 查看画面')
    if action=='recommendations':
        bundle['notes']['events']={}
        return
    remove(data,'visually_reviewed','manual_groups','scene_coherence','scene_separations','bursts','review_strength')
    data.update(analysis_complete=False,groups=data.get('candidate_groups',[]))
    if fresh:
        remove(data,'desired_strength','archive_kept_photos','feedback_threads')
    notes=bundle['notes']
    notes.update(plan={},events={},live={})
    review=data.get('video_review')
    if review:
        review['reviewed']=False
        remove(review,'excerpts')
        for item in review['items']:
            if not fresh and protect(item):
                continue
            if fresh:
                remove(item,'selection','pending_review','save_excerpts','feedback_text')
            remove(item,'visual_review','discovery','take_comparison')
            if item.get('segment_plan'):
                item['segments']=vr.video_segments.local_segments(item['segment_plan'])
            notes['overview-'+item['id']]={}
            notes['speech-'+item['id']]={}


def preview(action):
    state=status()
    if action not in ACTIONS or not state['can_reset'] or (action=='undo' and not state['can_undo']):
        raise ValueError('locked')
    before=capture(read(vr.PHOTO_STATE))
    data=before['data']
    photos=[i for i in data['items'] if i['kind']=='photo']
    videos=data.get('video_review',{}).get('items',[])
    if action=='recommendations' and (not photos or not data.get('analysis_complete')):
        raise ValueError('unfinished')
    previous=read(BEFORE) if action=='undo' else {}
    if action=='undo' and (not previous or inventory(previous['data'])!=inventory(data)):
        raise ValueError('changed')
    detail=dict(photos=len(photos),videos=len(videos),
                choices=sum(bool(p.get('user_modified') or p.get('user_hold')) for p in photos),
                protected=sum(bool(protect(i)) for i in videos),
                token=digest([action,before,previous]))
    return before,previous,detail


def change(payload):
    action=payload.get('action')
    recovering=action=='recover'
    with MUTEX, file_lock(context._safe(HERE/'curation.lock')), \
            file_lock(context._safe(HERE/'video-prepare.lock')), file_lock(context._safe(HERE/'video-context.lock')), \
            operations.exclusive(HERE, recovering=recovering):
        if video_jobs.local_active():
            raise ValueError('busy')
        if recovering:
            pending=read(PENDING)
            live=read(vr.PHOTO_STATE)
            if (not pending or payload.get('token')!=digest(pending) or not editable(live)
                    or inventory(live)!=inventory(pending['data'])):
                raise ValueError('changed')
            write(pending)
            PENDING.unlink()
            return status()
        before,previous,detail=preview(action)
        if payload.get('token')!=detail['token']:
            raise ValueError('changed')
        data=before['data']
        files,errors=cur.workflow.scan.inventory_paths([HERE.parent])
        if (errors or {str(p) for _,p in files}!={i['path'] for i in data['items']}
                or not all(vr.source_current(i) for i in data['items'])):
            raise ValueError('changed')
        after=previous or copy.deepcopy(before)
        if not previous:
            revise(after, action)
        if action!='recommendations':
            s=after['state']
            desk=s.get('desk') or payload.get('desk','events')
            if desk not in ('events','classic','split'):
                raise ValueError('desk')
            # A fresh ID fences old tabs and late AI submissions. Recheck even
            # restored results against the actual sources before handing off.
            after['state']=dict(run=secrets.token_hex(12),status='paused',desk=desk,
                scope=s.get('scope','photos' if desk=='classic' else 'all'),audio=s.get('audio',True),
                folder=HERE.parent.name,rows={},counts={},started=time.time(),updated=time.time(),
                resume_preparation=True,skill_revision=s.get('skill_revision'))
            if action in ('reassess','fresh') or (s.get('independent_review') and s.get('status')!='ready'):
                after['state']['independent_review']=True
            if 'video_review' in after['data']:
                after['data']['video_review']['revision']=data.get('video_review',{}).get('revision',0)+1
        context._write(PENDING,before)
        try:
            write(after)
            context._write(BEFORE,before)
        except Exception:
            write(before)
            PENDING.unlink()
            raise
        PENDING.unlink()
        return status()


def handle(payload):
    op=payload.get('op')
    if op=='pause':
        return pause(payload.get('run'))
    if op=='preview':
        if payload.get('action')=='recover':
            return dict(token=digest(read(PENDING)))
        return preview(payload.get('action'))[2]
    if op=='confirm':
        return change(payload)
    raise ValueError('unsupported')
