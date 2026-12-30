"""Coordinate an explicit review, keeping the decision UI closed until publication."""
import argparse
import os
import curation_control as control
import curation_batch as batches
import curation_diagnostics as diagnostics
import json
import secrets
import subprocess
import sys
import time
import webbrowser

import event_desk as events
import journal
import review_usage
import scan_issue
import fresh_review
import operations
import video_context as context
import video_review as vr
import workflow
import video_progress as vp
from platform_io import detached_options, Path, file_lock, is_link, service_address, workspace_root

HERE = vr.HERE
STATE = HERE / 'curation-progress.json'
ROUTES = {'all': '?tab=curate'}
LABELS = {
    'scan': '检查素材', 'poster': '生成封面', 'preview': '视频预览',
    'sound': '原声与画面线索', 'photos': 'AI 选照片', 'videos': 'AI 选视频',
    'events': '按内容划分事件', 'display': '正在更新视频预览',
}


def load():
    if is_link(STATE):
        raise ValueError('进度记录位置异常。')
    return journal.load(STATE) if STATE.is_file() else {}


def timing_key(state):
    """One foreground interval at a time. A report describes activity, never CPU use."""
    status = state['status']
    if status in ('ready', 'blocked', 'paused', 'checking'):
        return status
    rows = state['rows']
    clip = state.get('clip') or {}
    if status == 'preparing':
        for name in ('sound', 'preview', 'poster', 'scan'):
            if rows.get(name, {}).get('status') == 'running':
                action = clip.get('stage') if name in ('preview', 'sound') else None
                return name + '/' + (action or 'general')
        return 'prepare/general'
    if status == 'review' and not (state.get('working') or state.get('begun') or state.get('claim')):
        return 'waiting'
    if clip.get('stage') == 'review':
        req = (state.get('claim') or {}).get('requirement')
        task = clip.get('task') or (req if req in ('video', 'visual', 'selection', 'overview') else 'general')
        return 'videos/' + task
    if state.get('photo'):
        return 'photos/' + state['photo']['step']
    for name in ('photos', 'videos', 'events'):
        if rows.get(name, {}).get('status') == 'running':
            return name + '/general'
    return 'review/general'


def timing_inventory(state, photos, clips):
    """Do not pool reused ordinals after a re-scan changes the inventory."""
    stamp = events.digest([[i.get('id'), i.get('size'), i.get('mtime_ns')]
                           for i in (*photos, *clips)])
    if state.get('timing_inventory', stamp) != stamp:
        state['timing_round'] = state.get('timing_round', 1) + 1
    state['timing_inventory'] = stamp


def timing_item(state, key):
    """Use observed subjects only. A representative clip is not a focused review."""
    suffix = f":{state['timing_round']}" if 'timing_round' in state else ''
    phase = key.partition('/')[0]
    clip = state.get('clip') or {}
    if phase in ('preview', 'sound', 'videos') and not clip.get('example'):
        number = clip.get('number')
        if type(number) is int and number > 0:
            return f'video:{number}{suffix}'
    if phase == 'photos' and state.get('photo'):
        # The task counter also includes non-photo work and changes after pauses.
        page = (state.get('sheet') or {}).get('page')
        if (state.get('claim') or {}).get('requirement') == 'photos' and type(page) is int and page > 0:
            return f'photos:{page}{suffix}'
    return None


def record_timing(state, now):
    if not live_progress(state):
        return
    key = timing_key(state)
    previous = state.get('timing')
    if not previous:
        # A completed legacy run has no measured interval to close on reopen.
        if key == 'ready':
            return
        start = min(state['started'], now)
        previous = dict(active='unknown', since=start, totals={})
    old = previous['active']
    item = timing_item(state, key)
    prior_item = previous.get('item')
    gap = control.gap_seconds(state, now)
    if old == key and prior_item == item and not gap:
        return
    if old == 'ready':
        # Reopening verified results cannot bill idle time to a later review.
        previous = dict(active='unknown', since=now, totals={})
        old = 'unknown'
    since = previous['since']
    totals = dict(previous['totals'])
    delta = max(0, now - since - gap)
    if gap:
        totals['unconfirmed'] = totals.get('unconfirmed', 0) + gap
    # Item intervals are a projection of the phase clock, never extra elapsed time.
    intervals = previous.get('intervals')
    if not isinstance(intervals, list):
        intervals = []
    if delta and prior_item:
        intervals.append([prior_item, old, delta])
    if delta and (old != 'unknown' or delta >= 1):
        totals[old] = totals.get(old, 0) + delta
    # Aggregation order is first occurrence. Preserve recency explicitly across reloads.
    recent = [old] + [name for name in previous.get('recent', []) if name != old]
    state['timing'] = dict(active=key, since=max(now, since), totals=totals,
                           recent=[name for name in recent if name in totals])
    if intervals:
        state['timing']['intervals'] = intervals
    if item:
        state['timing']['item'] = item


# Only the foreground launcher writes human-readable wait markers. Keep progress
# updates independent of tool polling and preserve stdout for the final receipt.
_last_notice = time.monotonic()


def publish(state, force=True, *, contact=False):
    global _last_notice
    now = time.time()
    if force or now - state.get('updated', 0) >= .45:
        try:
            record_timing(state, now)
        except (TypeError, ValueError, KeyError, AttributeError, OverflowError):
            state.pop('timing', None)
        try:
            diagnostics.transition(HERE, state, timing_key(state), now)
        except Exception:
            pass  # The progress receipt and review are independent of telemetry.
        if contact:
            control.contact(state, now)
        state['updated'] = now
        state['review_schema'] = 2
        if os.environ.get('PC_RUNTIME_SHA256'):
            state['runtime_sha256'] = os.environ['PC_RUNTIME_SHA256']
        context._write(STATE, state)
        if (state['status']=='preparing' and os.environ.get('PC_BEGIN_FIRST')=='1'
                and time.monotonic()-_last_notice >= 60):
            _last_notice = time.monotonic()
            print('REVIEW_PENDING ' + state['run'] + ' Preparing local media. Keep waiting on this command.',
                  file=sys.stderr, flush=True)


def step(s, name, done, total, status, note='', failed=0):
    rows = s['rows']
    prior = rows.get(name, {})
    now = time.time()
    row = dict(label=LABELS[name], done=done, total=total, status=status, note=note, failed=failed)
    if status == 'running':
        # A resumed batch may already contain many decisions. Time new completions only.
        if prior.get('status') != status or done < prior['done']:
            row.update(start=now, base=done)
        else:
            row.update(start=prior['start'], base=prior['base'])
        observed = done - row['base']
        if observed >= 2 and done < total and now - row['start'] >= 1:
            if done == prior.get('done'):
                if prior.get('until'):
                    row['until'] = prior['until']
            else:
                row['until'] = now + (now-row['start']) * (total-done) / observed
    rows[name] = row


def record_scan_failure(s, issue):
    """Keep the last review and its lease. Only Menu 1 can revalidate it."""
    if not s:
        s = dict(run=secrets.token_hex(12), started=time.time(), scope='all', desk='unified',
                 audio=control.audio_enabled(HERE), counts={}, rows={})
    if s.get('status') == 'ready':
        s['scan_after_ready'] = True
        s.pop('review_owner', None)
    s.pop('verification', None)
    s.setdefault('rows', {})
    s.update(status='blocked', scan_issue=scan_issue.clean(issue))
    if os.environ.get('PC_SKILL_REVISION'):
        s['skill_revision'] = os.environ['PC_SKILL_REVISION']
    step(s, 'scan', None, None, 'error', failed=1)
    publish(s)
    try:
        diagnostics.append(HERE, s, phase='scan', outcome='error', scan_code=issue['code'],
                           operation=issue['operation'], scope=issue['scope'], errno=issue['errno'])
    except OSError:
        pass  # The durable progress receipt is authoritative.
    return s


def plan(s, data, view):
    scope = s['scope']
    media, extras = events.catalog(data) if data else ({}, {})
    photos = [p for p in data.get('items', []) if p['kind'] == 'photo' and not p.get('cleared')] if scope != 'videos' else []
    clips = vr.mixed_sources(data) if data else view['items']
    screens = set(extras.get('screen', []))
    targets = {i['id'] for i in clips if i['id'] not in screens}
    pairs = list(context._pairs(data)) if photos else []
    s['counts'] = dict(photos=len(photos), videos=len(targets), live=len(pairs),
                       screen=len(screens), screenshots=len(extras.get('screenshot', [])),
                       uncertain=len(extras.get('video_unverified', [])))
    return photos, clips, targets, (pairs if s['audio'] else []), media


def _check_result(data):
    return events.digest([data.get('scene_coherence', {}), data.get('scene_separations', {})])


def _recover_check_page(state, data):
    record = state.get('usage_record')
    if not isinstance(record, dict) or record.get('run') != state.get('run'):
        return
    write = record.pop('saving_checks', None)
    if (isinstance(write, dict) and not state.get('claim') and write.get('number') == state.get('claimed')
            and isinstance(write.get('digest'), str) and write.get('result') == _check_result(data)):
        control.retire_claim(state)
        state['last_receipt'] = dict(run=state['run'], number=write['number'], requirement='finish',
                                     measured=True, digest=write['digest'])


def inspect(s, final=False):
    """Recompute each requirement from persisted evidence, never from elapsed time."""
    data = journal.load(vr.PHOTO_STATE) if vr.PHOTO_STATE.is_file() else {}
    if data and data.get('errors'):
        legacy_issue = scan_issue.legacy(data, workspace_root(HERE))
        if legacy_issue:
            raise scan_issue.Failure(legacy_issue)
    if data and (data['status'] not in vr.EDITABLE or data.get('errors') or data.get('current_round')):
        raise ValueError('请先处理未完成的整理或扫描错误。')
    view = vr.read()
    if not data and (view.get('status')!='review' or view.get('round')):
        raise ValueError('无法读取本轮选片记录。')
    if final and not workflow.scan.inventory_current(
            workspace_root(HERE), (data or view)['items'], standalone=not data):
        raise scan_issue.Failure(dict(code=scan_issue.CHANGED))
    _recover_check_page(s, data)
    photos, clips, targets, pairs, media = plan(s, data, view)
    rows = s['rows']
    if (pending_photos(photos) or (photos and not data.get('analysis_complete'))) and not workflow.grid_current(data):
        if not final:
            raise ValueError('照片网格与清单不符，请用选项 1 修复后继续。')
    if s.get('pipeline'):
        left = pending_photos(photos)
        if not left:
            raise ValueError('请用 curation-step 跟进本轮媒体准备。')
        step(s,'photos',len(photos)-len(left),len(photos),'running',
             '同步准备视频与声音' if s.get('audio') else '同步准备视频画面')
        pending = dict(photos=left, media=True)
        s['status']='review'
        review_usage.scope(s, data, pending, [])
        control.record_requirements(s,pending,False)
        return pending
    s.pop('photo_checks', None)
    pending = {}
    def missing(key, identifier):
        pending.setdefault(key, []).append(identifier)
    if not photos:
        rows.pop('photos',None)
    if not media:
        rows.pop('events',None)
    if not photos and not clips and not (s['scope']=='all' and any(s['counts'].values())):
        if data and s['scope'] == 'all':
            raise scan_issue.Failure(dict(code=scan_issue.EMPTY))
        raise ValueError('当前范围没有可筛选的素材。')
    if clips:
        usable = {i['id']:i for i in view['items'] if i.get('analysis') and i.get('segment_plan')
                  and not i.get('preview_unavailable')}
        bad = [c['id'] for c in clips if c['id'] not in usable]
        if event_mode(s):
            bad.extend(key for key,item in usable.items() if key in targets and vr.preview_media.pending_display(item))
        if bad:
            pending['preview'] = bad
        note = f"含 {s['counts']['screen']} 条单列录屏" if s['counts']['screen'] else ''
        step(s,'preview',len(clips)-len(bad),len(clips),'error' if bad else 'ready',note,len(bad))
    else:
        usable = {}
    audio_gaps = {}
    def sound(entry):
        if s['audio']:
            for key in ('speech','ambient'):
                reason = entry[key]['status']
                if reason in ('failed','unavailable','skipped'):
                    tag = key+'_'+reason
                    audio_gaps[tag] = audio_gaps.get(tag,0)+1
    notes = events.local(context._live_notes()) if pairs else {}
    for pair in pairs:
        key = pair[0]['id']
        entry = context._cached_live(pair)
        if not entry:
            missing('live_audio',key)
        else:
            sound(entry)
            if entry.get('cues') and notes.get(key,{}).get('key') != entry['key']:
                missing('live_review',key)
    if photos:
        unavailable = 0
        for p in photos:
            if p.get('analysis_unavailable'):
                unavailable += 1
            elif type(p.get('recommendation')) is not bool or not p.get('reason'):
                missing('photos',p['id'])
            elif final and (not vr.source_current(p) or not (HERE/'previews'/(p['id']+'.jpg')).is_file()):
                missing('stale_photo',p['id'])
        n = len(photos)-len(pending.get('photos',[]))
        if (not data.get('analysis_complete') or
                data.get('review_strength','smart')!=data.get('desired_strength','smart')):
            pending['finish'] = True
        left = len(pending.get('live_review',[]))
        msg = []
        if left:
            msg.append(f'{left} 张实况待听')
        if unavailable:
            msg.append(f'{unavailable} 张无法分析，留待确认')
        if n==len(photos) and 'finish' in pending:
            msg.append('核对相似组')
            if not left and 'stale_photo' not in pending and workflow.grid_current(data):
                pending['finish'] = workflow.review_checks(data)
                index = workflow.review_index(data)
                groups = workflow.merge_review.scene_memberships(data, index)
                edges = workflow.merge_review.scene_boundaries(data, index)
                s['photo_checks'] = dict(
                    groups=len(groups), groups_done=sum(k in data.get('scene_coherence', {}) for k in groups.values()),
                    edges=len(edges), edges_done=sum(e['key'] in data.get('scene_separations', {}) for e in edges))
        ready = n==len(photos) and not left and 'finish' not in pending and 'stale_photo' not in pending
        status = ('limited' if unavailable else 'ready') if ready else 'running'
        if 'stale_photo' in pending:
            status='error'
            msg.append('原件或预览已改变')
        step(s,'photos',n,len(photos),status,' · '.join(msg))
    copies = {i for group in view['groups'] if group['kind']=='exact' for i in group['ids'][1:]}
    assessed = []
    stage_done = dict(visual=0, selection=0, overview=0)
    ordered = [i['id'] for i in view['items'] if i['id'] in targets]
    for ident in ordered:
        item = usable.get(ident)
        if not item:
            continue
        entry = context._current(item)
        if not entry:
            missing('context',ident)
            continue
        sound(entry)
        if ident in copies:
            assessed.append(ident)
            for name in stage_done:
                stage_done[name] += 1
            continue
        old = item.get('discovery',{})
        judged, protected = batches.selection_status(item, entry)
        visual = item.get('segments',{}).get('review_key') == entry['plan']
        guide = context._guide(item,entry)
        need_visual = not visual and not protected
        need_selection = not judged and not protected
        need_overview = not guide and not old.get('feedback_override')
        if not need_visual:
            stage_done['visual'] += 1
        if not need_selection:
            stage_done['selection'] += 1
        if not need_overview:
            stage_done['overview'] += 1
        if need_visual and need_selection and need_overview:
            missing('video', ident)
        else:
            if need_visual:
                missing('visual', ident)
            if need_selection:
                missing('selection', ident)
            if need_overview:
                missing('overview', ident)
        if not need_visual and not need_selection and not need_overview:
            assessed.append(ident)
    complete = len(assessed)
    if event_mode(s):
        s['reviewed_videos'] = assessed
    if targets or pairs:
        total = len(targets)+len(pairs)
        failed = sum(len(pending.get(k,[])) for k in ('context','live_audio'))+len(targets-usable.keys())
        hints = []
        if not s['audio']:
            hints.append('仅看画面')
        for name,label in [('speech','对白'),('ambient','环境声')]:
            for key,why in [('unavailable','未配置'),('failed','识别失败'),('skipped','已跳过')]:
                num = audio_gaps.get(name+'_'+key)
                if num:
                    hints.append(f'{label}{why} {num} 项')
        s['audio_gaps'] = audio_gaps
        step(s,'sound',total-failed,total,'error' if failed else ('limited' if hints else 'ready'),
             ' · '.join(hints),failed)
    if targets:
        status = 'waiting' if rows.get('photos',{}).get('status')=='running' else 'running'
        if complete == len(targets):
            note = ''
        elif pending.get('video') and not any(k in pending for k in ('visual','selection','overview')):
            note = '综合复核画面、精选与速览'
        else:
            n = len(targets)
            note = f"画面 {stage_done['visual']}/{n} · 精选 {stage_done['selection']}/{n} · 速览 {stage_done['overview']}/{n}"
        step(s,'videos',complete,len(targets),'ready' if complete==len(targets) else status,note)
    shorts = events.candidates(data) if event_mode(s) and data else {}
    if event_mode(s) and (media or shorts):
        plan_data = events.local(events.PLAN)
        matched = plan_data.get('inventory')==events.digest(media)
        if matched:
            groups = plan_data['events']
            events.validate(groups,media)
            matched = events.scenes_reviewed(groups)
        holds = events.verified_holds(plan_data, shorts, media) if matched else None
        recheck = bool(holds) and not plan_data.get('rechecked')
        matched = holds is not None and not recheck
        if matched and shorts:
            s['counts'].update(linked_clips=len(shorts)-len(holds), unmatched_clips=len(holds))
        if final and shorts and any(i['id'] in shorts and not vr.source_current(i) for i in data['items']):
            raise ValueError('短片已更改，请重新扫描后复核事件。')
        if not matched:
            pending['events'] = 'recheck' if recheck else True
        active = not (pending.keys()-{'events'})
        step(s,'events',int(matched),1,'ready' if matched else ('running' if active else 'waiting'),
             (f'{len(groups)+len(events.clip_groups(plan_data))} 组' if matched else ('再次核对未归组短片' if recheck else '核对活动与场景' if active else '等待内容分组'))
             + (f' · 含 {len(shorts)} 条候选短片' if shorts else ''))
    if not pending and final and event_mode(s):
        events.build(data,view)
    if 'poster' in rows and rows['poster'].get('failed'):
        posters=[HERE/'previews'/(p['id']+'.jpg') for p in data.get('items',[])
                 if p['kind'] in ('video','video_unverified','live_attachment')]
        misses=sum(not p.is_file() or not p.stat().st_size for p in posters)
        step(s,'poster',len(posters)-misses,len(posters),'limited' if misses else 'ready',
             '部分封面不可用，请在结果中核对' if misses else '',misses)
    s['status'] = 'blocked' if any(k in pending for k in ('preview','stale_photo','live_audio','context')) else 'review'
    if not pending:
        s['status'] = 'ready' if final else 'checking'
    review_usage.scope(s, data, pending, view['items'])
    control.record_requirements(s, pending, final)
    return pending

def event_mode(s):
    return s['scope'] == 'all'


def live_progress(s):
    return s.get('desk', 'unified') in ('unified', 'events') and s.get('scope') in ('all', 'photos', 'videos')


def direct_route(s):
    if s['scope'] == 'videos' or (not s['counts'].get('photos') and
            (s['counts'].get('videos') or s['counts'].get('screen'))):
        return '?tab=curate&media=videos'
    return '?tab=curate'


class PauseRequested(Exception):
    pass


def requested(state):
    marker = context._safe(HERE/'pause-request.json')
    return marker.is_file() and journal.load(marker).get('run') == state['run']


def checkpoint(state):
    if requested(state):
        raise PauseRequested()


def acknowledge(state):
    # Only the curation lock owner can invalidate a claim. A late submission
    # must fail even if the next model has already resumed this round.
    if state['status'] not in ('preparing', 'review', 'checking'):
        return
    if state['status']=='preparing':
        state['resume_preparation']=True
    for field in ('claim','sheet','working','photo','clip','begun','inspecting','verification'):
        state.pop(field,None)
    state['status']='paused'
    publish(state)


def pending_photos(photos):
    return [p['id'] for p in photos if not p.get('analysis_unavailable')
            and (type(p.get('recommendation')) is not bool or not p.get('reason'))]


def media_status(s):
    path = context._safe(HERE/'media-warm.json')
    result = journal.load(path) if path.is_file() else {}
    return result if s.get('pipeline') and result.get('generation') == s['pipeline'] else {}


def project_progress(s):
    """Decorate a freshly loaded snapshot only. Never publish this view."""
    joining = s.get('status') == 'preparing'
    if joining and (s.get('pipeline') or time.time()-s.get('updated', time.time()) >= 30):
        # The foreground owner must still be present, even if a detached
        # decoder is writing. Never replace its timestamps or timing ledger.
        owner = control.follow(HERE, expected=s['run'])
        s['interrupted'] = not owner.get('worker_busy')
    if not s.get('pipeline') or s.get('status') not in ('preparing', 'review'):
        return
    media = media_status(s)
    s['media_status'] = media.get('status')
    s['media_updated'] = media.get('updated')
    s['rows'].update(media.get('rows', {}))
    if joining:
        for key in ('clip', 'inspecting', 'part'):
            s.pop(key, None)
        if media.get('status') == 'running' and not s.get('interrupted'):
            for key in ('clip', 'inspecting', 'part'):
                if key in media:
                    s[key] = media[key]


def clip_reporter(state, notify):
    def detail(sample):
        prior = state.get('clip', {})
        state.update(clip=sample, inspecting=sample['id'])
        # Announce transitions immediately, even when the next clock tick
        # takes minutes. Coalesce position and thumbnail updates.
        notify(state, any(sample.get(k) != prior.get(k) for k in ('id', 'stage', 'part')))
    return detail


def warm(generation):
    """One derivative writer. Never publish review state or author judgments."""
    with file_lock(context._safe(HERE/'media-warm.lock')):
        s = load()
        if s.get('pipeline') != generation or s.get('status') != 'review':
            return
        start = time.time()
        sound_start = None
        last_counts = None
        def notify(state, force=True, status='running'):
            nonlocal sound_start, last_counts
            if state['rows'].get('sound',{}).get('status')=='running' and sound_start is None:
                sound_start = time.time()
            rows = {k:v for k,v in state['rows'].items() if k in ('preview','sound')}
            counts = tuple(row.get('done') for row in rows.values())
            if not force and counts == last_counts and time.time()-state.get('updated',0)<.5:
                return
            last_counts = counts
            state['updated'] = time.time()
            detail = {k:state[k] for k in ('clip', 'inspecting', 'part') if k in state and status == 'running'}
            context._write(context._safe(HERE/'media-warm.json'),
                           dict(generation=generation, started=start, updated=state['updated'], status=status, rows=rows,
                                **detail,
                                preview_s=max(0,(sound_start or state['updated'])-start),
                                sound_s=max(0,state['updated']-(sound_start or state['updated']))))
        notify(s)
        try:
            data = journal.load(vr.PHOTO_STATE)
            view = vr.mixed_view(data)
            photos, clips, targets, pairs, _ = plan(s,data,view)
            checkpoint(s)
            with vp.observe(clip_reporter(s, notify) if live_progress(s) else None):
                prepare_media(s, data, view, False, clips, targets, pairs, notify)
            notify(s, status='done')
        except Exception:
            notify(s, status='interrupted')


def launch_warm(s):
    generation = secrets.token_hex(12)
    s.update(pipeline=generation, status='review')
    publish(s)
    try:
        proc = subprocess.Popen([sys.executable,'-B','-X','utf8','-c',
                                 'import curation, sys; curation.warm(sys.argv[1])', generation],
                                cwd=HERE, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                stderr=subprocess.DEVNULL, **detached_options())
        deadline = time.monotonic()+10
        while proc.poll() is None and not media_status(s) and time.monotonic()<deadline:
            time.sleep(.05)
        if media_status(s):
            return True
    except OSError:
        pass
    s.pop('pipeline', None)
    s['status']='preparing'
    publish(s)
    with file_lock(context._safe(HERE/'media-warm.lock'), wait=True):
        return False


def join_media(s):
    # Always outside operation.lock. The decoder re-reads current choices under that lock.
    with file_lock(context._safe(HERE/'media-warm.lock'), wait=True):
        result = media_status(s)
        s.pop('pipeline', None)
        s['media_overlap'] = dict(status=result.get('status','interrupted'),
                                  preview_s=result.get('preview_s'), sound_s=result.get('sound_s'),
                                  seconds=max(0,result.get('updated',0)-result.get('started',0)))
        s['rows'].update(result.get('rows',{}))


def prepare(s, reveal=None):
    """Prepare local inputs once. The current assistant still authors the actual decisions."""
    root = workspace_root(HERE)
    standalone = vr.STATE.is_file() or (root.name=='独立视频' and not vr.PHOTO_STATE.exists())
    if standalone and vr.PHOTO_STATE.exists():
        raise ValueError('请核对独立视频目录与照片工作区。')
    def meter(name,n,total,failed=0,note=''):
        step(s,name,n,total,'running',note,failed)
        publish(s, n in (0,total))
    if not standalone:
        vr.guard_parent(root.parent)
        if vr.PHOTO_STATE.exists():
            old = journal.load(vr.PHOTO_STATE)
            if old.get('current_round') or old['status'] not in (*vr.EDITABLE,'scanning'):
                raise ValueError('请先完成上一轮整理或还原。')
        def posters(n,total,failed):
            checkpoint(s)
            scan = s['rows']['scan']
            scan['status']='ready'
            meter('poster',n,total,failed)
        workflow.scan_workspace(progress=lambda x:meter('scan',x['done'],x['total']),
                                poster_progress=posters, posters=event_mode(s))
        # A newly published inventory may have renumbered cells. Do not
        # acknowledge or reuse a superseded batch number.
        for key in ('claim', 'begun', 'sheet', 'claimed_at'):
            s.pop(key, None)
        checkpoint(s)
        data = journal.load(vr.PHOTO_STATE)
        if data.get('errors') or data['status'] not in vr.EDITABLE:
            raise ValueError('请核对扫描和整理记录。')
        if 'poster' in s['rows']:
            row = s['rows']['poster']
            row['status']='limited' if row['failed'] else 'ready'
        step(s,'scan',len(data['items']),len(data['items']),'ready')
        view = vr.mixed_view(data)
    else:
        s['scope']='videos'
        data = {}
        view = vr.read()
        if view.get('round'):
            raise ValueError('请先处理上轮视频归档。')
        step(s,'scan',1,1,'ready')
    photos,clips,targets,pairs,media = plan(s,data,view)
    if live_progress(s):
        timing_inventory(s, photos, clips)
    if clips or standalone:
        step(s,'preview',0,len(clips),'waiting')
    if photos:
        saved = sum(type(p.get('recommendation')) is bool or bool(p.get('analysis_unavailable')) for p in photos)
        step(s,'photos',saved,len(photos),'waiting','沿用已有建议' if saved else '')
    if targets or pairs:
        step(s,'sound',0,len(targets)+len(pairs),'waiting')
    if targets:
        step(s,'videos',0,len(targets),'waiting')
    if media and event_mode(s):
        step(s,'events',0,1,'waiting')
    publish(s)
    if photos:
        workflow.make_grids()
        if (targets or pairs) and os.environ.get('PC_BEGIN_FIRST') == '1':
            # Only pre-read. The preparation worker keeps the write lock and owns progress.
            wanted = [p['id'] for p in photos if not p.get('analysis_unavailable')
                      and (type(p.get('recommendation')) is not bool or not p.get('reason'))]
            if wanted:
                try:
                    page = control.next_batch(HERE, {'photos': wanted}, 'photos')
                    preview = {k: page[k] for k in ('artifact', 'cells', 'sheet_key')}
                    print('PHOTO_PREVIEW ' + json.dumps(dict(preview, run=s['run'],
                          instruction='Inspect now. Keep waiting. Only use after matching run and task.sheet_key at begin.')),
                          file=sys.stderr, flush=True)
                    diagnostics.append(HERE, s, phase='prepare', action='photo_preview')
                except (OSError, ValueError, TypeError, KeyError):
                    pass  # Optional pre-read. Claim validates the grid again after preparation.
    if not live_progress(s):
        if reveal:
            s['revealed'] = bool(reveal(direct_route(s)))
        if not standalone and any(
                i['kind'] in ('video','live_attachment','video_unverified') for i in data['items']):
            import video_previews
            video_previews.main(progress=posters)
            if 'poster' in s['rows']:
                row=s['rows']['poster']
                row['status']='limited' if row['failed'] else 'ready'
                publish(s)
    if (not standalone and (targets or pairs) and pending_photos(photos)
            and os.environ.get('PC_BEGIN_FIRST')=='1' and launch_warm(s)):
        return inspect(s)
    prepare_media(s, data, view, standalone, clips, targets, pairs, publish)
    return inspect(s)


def prepare_media(s, data, view, standalone, clips, targets, pairs, publish):
    def meter(name,n,total,failed=0,note=''):
        step(s,name,n,total,'running',note,failed)
        publish(s, n in (0,total))

    def inspecting(key):
        checkpoint(s)
        if live_progress(s):
            first = 'inspecting' not in s
            s['inspecting'] = key
            publish(s, first)

    if clips or standalone:
        note = f"含 {s['counts']['screen']} 条单列录屏" if s['counts']['screen'] else ''
        if (standalone or view.get('status')!='review' or any(
                not i.get('analysis') or i.get('preview_unavailable') for i in view['items'])):
            meter('preview',0,len(clips),note=note)
            view=vr.prepare(progress=lambda n,t,f:meter('preview',n,t,f,note), inspecting=inspecting)
            if standalone:
                photos,clips,targets,pairs,media = plan(s,data,view)
        usable = [i for i in view['items'] if i.get('analysis') and not i.get('preview_unavailable')]
        # A valid old analysis can coexist with an outdated playback file.
        # Prepare only missing display derivatives without replacing edit fingerprints.
        # Display repairs and audio may skip files. Keep the inventory ordinals
        # used by the original encode and the subsequent AI review.
        numbers = {item['id']: n for n,item in enumerate(view['items'], 1)}
        vr.prepare_display((i for i in usable if i['id'] in targets),
            lambda n,t:meter('preview',len(usable)-t+n,len(clips),note=note), inspecting=inspecting, numbers=numbers)
        s.pop('inspecting', None)
        s.pop('clip', None)
        failed=len(clips)-len(usable)
        step(s,'preview',len(usable),len(clips),'error' if failed else 'ready',note,failed)
        publish(s)
    total = len(targets)+len(pairs)
    if total:
        # Keep separate timing windows for recordings and paired Live Photos.
        def sound_meter(n):
            checkpoint(s)
            name = 'videos' if n <= len(targets) and targets else 'photos'
            current = n if name == 'videos' else n-len(targets)
            size = len(targets) if name == 'videos' else len(pairs)
            part = s.setdefault('part', {})
            if name != part.get('name'):
                part.clear()
                part.update(name=name, start=time.time(), base=current)
            seen = current-part['base']
            if seen >= 2 and time.time()-part['start'] >= 1:
                part['until'] = time.time()+(time.time()-part['start'])*(size-current)/seen
            if current >= size:
                part.pop('until', None)
            meter('sound',n,total)
        sound_meter(0)
        done=0
        for number, item in enumerate(view['items'], 1):
            if item['id'] not in targets or not item.get('analysis') or item.get('preview_unavailable'):
                continue
            vp.begin(item['id'],number,item['analysis'])
            inspecting(item['id'])
            prior = context._current(item) or {}
            # Evidence can be supplemented independently of saved picks and manual trims.
            if not prior or (s['audio'] and (not prior['audio'] or not context._can_reuse(prior, True))):
                vp.step('context')
                context.prepare(dict(id=item['id'],revision=view['revision'],
                                     mode=prior.get('requested','auto'),language=prior.get('language','auto'),
                                     audio=s['audio']),reuse=True)
            done+=1
            sound_meter(done)
        s.pop('inspecting', None)
        s.pop('clip', None)
        if pairs:
            # Close the last recording before any Live Photo work, including
            # time before the first callback. Speech uses the same reporter.
            if targets:
                s['part'] = dict(name='photos', start=time.time(), base=0)
                publish(s)
            with vp.observe(None):
                context.live_audio(progress=lambda n:sound_meter(done+n))


def summary(s,pending=None, *, busy=False, accepted=None):
    now=time.time()
    rows={}
    for name,row in s['rows'].items():
        out={k:row[k] for k in ('label','status','done','total','note','failed')}
        until = s.get('part',{}).get('until',0) if name=='sound' else row.get('until',0)
        if until>now and row['status']=='running' and s['status'] not in ('paused','blocked'):
            out['estimated_seconds_left']=max(1,round(until-now))
        rows[name]=out
    elapsed = now - s['started']
    timing = s.get('timing')
    if s['status'] == 'ready' and isinstance(timing, dict) and timing.get('active') == 'ready':
        totals = timing.get('totals')
        if isinstance(totals, dict) and all(isinstance(v, (int, float)) and 0 <= v < float('inf')
                                            for v in totals.values()):
            elapsed = sum(totals.values())
    report=dict(status=s['status'],counts=s['counts'],steps=rows,
                elapsed_seconds=max(0,int(elapsed)),audio_gaps=s.get('audio_gaps',{}))
    report.update(control.instruction(s, busy))
    if accepted:
        report['accepted_batch'] = accepted
    if report['completed']:
        report['verification'] = s['verification']
    if pending is not None:
        report['pending'] = dict(pending, finish=True) if 'finish' in pending else pending
    print(json.dumps(report,ensure_ascii=False),flush=True)


def review_report(keys, media, data, step, focus, criterion):
    # A working set is a batch, never a sequence of inferred pairwise comparisons.
    if all(media[k]['video'] for k in keys):
        if criterion or (step and step not in ('frames','moments','sound','takes','confirm')):
            raise ValueError('未知的视频复核步骤。')
        if focus and (len(focus)!=1 or focus[0] not in keys):
            raise ValueError('请从当前批次指定一条视频。')
        key = focus[0] if focus else keys[0]
        for n, item in enumerate(data.get('video_review', {}).get('items', []), 1):
            if item['id']==key and item.get('analysis'):
                a = item['analysis']
                return None, dict(id=key, number=n, stage='review', task=step,
                                  example=len(keys)>1 and not focus, duration=a['duration'],
                                  **vp.frame_slots(a['frames']))
        return None, None
    if any(media[k]['video'] for k in keys):
        if step or focus or criterion:
            raise ValueError('请仅在照片或视频单一批次中指定复核步骤。')
        return None, None
    if focus and (len(focus)>2 or len(set(focus))!=len(focus) or any(k not in keys for k in focus)):
        raise ValueError('请从当前批次指定一张照片或两张不同的照片。')
    if step and step not in ('inspect', 'compare', 'scene', 'confirm'):
        raise ValueError('未知的照片复核步骤。')
    if criterion and criterion not in ('sharpness', 'expression', 'framing', 'light', 'duplicate', 'action'):
        raise ValueError('未知的照片对照依据。')
    focus = focus or (keys if len(keys)<=2 else [])
    return dict(step=step or ('compare' if len(focus)==2 else 'inspect'),
                focus=focus, criterion=criterion), None


def review_url(s):
    if live_progress(s):
        route = direct_route(s) if s['status']=='ready' else '?curating='+s['run']
    else:
        route = direct_route(s)
    return service_address(HERE)+route


def announce_workbench(s):
    # Keep stdout machine-readable. The agent can relay the link before scanning finishes.
    if os.environ.get('PC_SHARE_WORKBENCH_URL') == '1':
        print('WORKBENCH_URL ' + review_url(s), file=sys.stderr, flush=True)
    if s.get('status') == 'preparing':
        print('REVIEW_PENDING ' + s['run'] + ' Keep this command attached. Share progress only. '
              'Wait for preparation and continue through verified completion.', file=sys.stderr, flush=True)


def show_review(s):
    webbrowser.open(review_url(s))


def resume_review(s, no_open):
    """Called under both locks. Only reuse a review whose inputs still match."""
    prior = load()
    issue = scan_issue.current(HERE, prior)
    last = issue or scan_issue.clean(prior.get('last_scan_issue'))
    if last:
        s['last_scan_issue'] = last
        prior['last_scan_issue'] = last
    if issue and prior.get('scan_after_ready'):
        # Only inspect() can publish a new verification after membership checks.
        prior['status'] = 'ready'
    if prior.get('status')=='preparing' and prior.get('remaining')=={'media':1}:
        prior['status']='review'
    if prior.get('independent_review') is True and prior.get('status')!='ready':
        s['independent_review'] = True
    same = (prior.get('desk','unified') in ('unified', 'events') and s['desk'] in ('unified', 'events')
            and prior.get('scope') == s['scope'] and prior.get('audio') == s['audio'])
    if prior.get('fresh_build') and prior['status'] != 'ready':
        if not same:
            raise ValueError('本轮声音范围已改变，请检查文件夹设置。')
        s['fresh_build'] = prior['fresh_build']
    if same:
        if 'usage_record' not in prior and prior.get('status') != 'ready':
            review_usage.begin(prior)
            review_usage.external(prior)
        run = prior['run']
        if not isinstance(run, str) or not run.isascii() or not run.isalnum():
            raise ValueError('进度编号异常。')
        if prior['status'] != 'ready':
            s['run'] = run
            # A re-preparation can renumber cells. Never recycle a batch number
            # within this run or accept a submission from the old sheet.
            # Re-preparation during the same run keeps measured history and closes
            # any explicit pause when the first new scan report is published.
            for key in ('claimed', 'submitted', 'timing', 'started', 'timing_inventory', 'timing_round',
                        'review_owner', 'review_contact', 'owner_epoch', 'superseded_owners',
                        'last_receipt', 'takeovers', 'usage_record'):
                if key in prior:
                    s[key] = prior[key]
    else:
        if prior.get('superseded_owners') and not s.get('superseded_owners'):
            s['superseded_owners'] = list(prior['superseded_owners'])
        if (prior.get('owner_epoch') or 0) > (s.get('owner_epoch') or 0):
            s['owner_epoch'] = prior['owner_epoch']
    if is_link(vr.PHOTO_STATE) or is_link(vr.STATE) or (vr.PHOTO_STATE.exists() and vr.STATE.exists()):
        raise ValueError('请先核对审核记录。')
    if not vr.PHOTO_STATE.is_file():
        if vr.STATE.is_file() and journal.load(vr.STATE).get('round'):
            raise ValueError('请先处理上轮视频归档。')
        return False
    data = journal.load(vr.PHOTO_STATE)
    if data.get('current_round'):
        if data['status'] not in ('organized','adjusting'):
            raise ValueError('请先完成上一轮整理或还原。')
        announce_workbench(dict(s, status='ready'))
        if not no_open:
            show_review(dict(s, status='ready'))
        print(json.dumps(dict(status='adjusting')))
        return True
    if data['status'] == 'scanning':
        return False
    if data['status'] not in vr.EDITABLE:
        raise ValueError('请先处理未完成的整理或扫描错误。')
    if data.get('errors'):
        if issue and scan_issue.legacy(data, workspace_root(HERE)):
            # The old partial inventory cannot certify membership. Retry through
            # the staged scanner, retaining choices for unchanged media.
            return False
        raise ValueError('请先处理未完成的整理或扫描错误。')
    # Retire the old claim and rebuild the full inventory under a fresh run ID.
    if prior.get('scope') == 'photos' and prior.get('desk','unified') in ('unified','events'):
        return False
    if not same and prior.get('status') in ('review','checking'):
        raise ValueError('另一个工作台仍在复核，请先完成或暂停该任务。')
    if prior.get('resume_preparation') or prior.get('status') == 'preparing' or (not same and not data.get('analysis_complete')):
        return False
    # Re-run fast inventory refresh if older scan records still have upgradeable playable clips
    if any(i.get('kind') == 'video_unverified' and not i.get('cleared')
           and i.get('video_metadata', {}).get('has_video_stream') for i in data.get('items', [])):
        return False
    candidate = prior if same else dict(s, rows={})
    if issue:
        candidate.pop('scan_issue', None)
        candidate.pop('scan_after_ready', None)
        step(candidate, 'scan', len(data['items']), len(data['items']), 'ready')
    if not candidate.get('wait_corrected'):
        diagnostics.recover_wait(candidate,diagnostics.history(HERE,candidate))
    if candidate.get('status')=='ready':
        candidate.pop('review_owner',None)
    if candidate.get('runtime_sha256')!=os.environ.get('PC_RUNTIME_SHA256'):
        candidate.pop('begun',None)
    if s.get('skill_revision'):
        candidate['skill_revision'] = s['skill_revision']
    try:
        pending = inspect(candidate, final=True)
    except scan_issue.Failure as exc:
        if exc.issue['code'] == scan_issue.CHANGED:
            return False  # Menu 1 can rebuild a readable, changed inventory.
        raise
    if candidate['status']=='blocked' or (pending and not same):
        return False
    if ('photos' in pending or 'finish' in pending) and (
            any(workflow.scan.needs_preview(i, HERE/'previews') for i in data['items'])
            or not workflow.grid_current(data)):
        return False
    if not pending:
        for key in ('working','photo','clip','inspecting'):
            candidate.pop(key,None)
    if candidate.get('status')=='review' and control.reviewer(candidate):
        candidate['review_owner'] = control.reviewer(candidate)
        if not candidate.get('owner_epoch'):
            candidate['owner_epoch'] = 1
    if not no_open:
        candidate['revealed'] = not live_progress(candidate)
    publish(candidate)
    announce_workbench(candidate)
    if not no_open:
        show_review(candidate)
    summary(candidate,pending)
    return True


def _begin_claimed(current, batch, review_step=None, focus=None, criterion=None):
    with operations.exclusive(HERE, wait=True):
        report = batches.begin(current, batch, inspect, review_report, review_step, focus, criterion)
    current.pop('unavailable_clips', None)
    if report.get('candidates'):
        # Keep the curation lock but release the desk writer during decoding.
        batches.clip_sheets(report, lambda: checkpoint(current))
        current['unavailable_clips'] = [c['candidate'] for c in report['candidates']
                                        if c.get('preview_unavailable')]
        checkpoint(current)
    elif report.get('requirement') in ('video', 'visual', 'selection') and report.get('video'):
        metrics = batches.prepare_video_evidence(report, lambda: checkpoint(current))
        try:
            video = report['video']
            evidence = video.get('evidence', {})
            clip = current.get('clip') or {}
            if clip.get('number') and not clip.get('example'):
                diagnostics.append(HERE, current, phase='videos', action='evidence',
                    clip=clip['number'], **(metrics or {}),
                    sheets=sum(bool(v) for k,v in evidence.items() if k.endswith('_image')),
                    evidence_frames=sum(len(v) for k,v in evidence.items() if k.endswith('_frames')),
                    evidence_bytes=len(json.dumps(evidence, ensure_ascii=False).encode()))
        except Exception:
            pass  # Optional metrics cannot block a claim.
        checkpoint(current)
    review_usage.offer(current, report, HERE)
    publish(current, contact=True)
    report.update(runtime_sha256=current.get('runtime_sha256'),checkpoint=control.checkpoint_info(current))
    return report


def _save_check_page(state, batch, checks, payload):
    """A measured turn may resolve only the groups and boundaries it saw."""
    if set(payload) - {'scene_coherence', 'scene_separations'}:
        raise ValueError('Group checks need interactive review.')
    for field, expected in (('scene_coherence', checks['groups']),
                            ('scene_separations', [e['numbers'] for e in checks['edges']])):
        actual = [row['numbers'] for row in payload.get(field, [])]
        if (any(not isinstance(ns, list) or any(type(n) is not int for n in ns) for ns in actual)
                or sorted(map(sorted, actual)) != sorted(expected)):
            raise ValueError('Check the requested groups and boundaries.')

    def guard():
        if batches.resolve(state, batch, inspect)[-1] != state['begun']:
            raise ValueError('Group checks changed.')
        # Under both writer locks, invalidate the paid batch before the merge.
        # Only the exact committed result can restore its receipt after a crash.
        data = journal.load(vr.PHOTO_STATE)
        index = workflow.review_index(data)
        workflow.merge_review.record_scene_coherence(data, index, payload.get('scene_coherence', []))
        workflow.merge_review.record_scene_separations(data, index, payload.get('scene_separations', []))
        write = dict(number=batch, digest=events.digest(payload), result=_check_result(data))
        saving = dict(state, usage_record=dict(state['usage_record'], saving_checks=write))
        saving.pop('claim')
        saving.pop('begun')
        context._write(STATE, saving)

    workflow.merge_review.merge(payload, guard=guard)
    with operations.exclusive(HERE, wait=True):
        remaining = workflow.review_checks(journal.load(vr.PHOTO_STATE))
        if remaining['groups'] or remaining['edges']:
            control.retire_claim(state)
            return True
    return False


def measured_submission(state, batch, paid, direct=False):
    """One explicit request in place of the host decision. The ordinary writer still validates it."""
    import codex_review_usage as reviewer
    record = state.get('usage_record')
    if not isinstance(record, dict) or record.get('run') != state['run'] or not state.get('begun'):
        raise ValueError('Begin this review batch with the current skill before measuring it.')
    stamp = state['begun']
    with operations.exclusive(HERE, wait=True):
        if batches.resolve(state, batch, inspect)[-1] != stamp:
            raise ValueError('Review evidence changed. Begin this batch again.')
    report = _begin_claimed(state, batch)
    finish = report['requirement'] == 'finish'
    if finish and not any(report['pending_checks'][k] for k in ('groups', 'edges')):
        return batches.submit(state, batch, None, inspect)
    try:
        inputs = reviewer.packet(report, HERE)
    except (OSError, KeyError, TypeError, ValueError, RuntimeError):
        raise ValueError('This batch needs interactive review. No review request sent.') from None
    if requested(state) or state['begun'] != stamp:
        raise ValueError('Review paused or evidence changed. No review request sent.')
    payload = reviewer.analyze(inputs, paid, record, lambda: publish(state), direct=direct)
    if requested(state):
        raise ValueError('Review paused. The request was counted and the batch remains open.')
    try:
        if finish:
            if _save_check_page(state, batch, report['pending_checks'], payload):
                return events.digest(payload)
            payload = None
        elif 'review_token' in report:
            payload['review_token'] = report['review_token']
        return batches.submit(state, batch, payload, inspect)
    except (KeyError, ValueError, TypeError, AttributeError, IndexError, RuntimeError):
        raise ValueError('Review was counted. Check the outstanding batch before retrying.') from None


def _restart_fresh_ai_state(prior):
    """Reset AI judgments for --take-over --restart-fresh while preserving manual keep/reject choices."""
    import review_help
    with operations.exclusive(HERE, wait=True):
        _, errors = workflow.scan.inventory_paths([workspace_root(HERE)])
        if errors:
            record_scan_failure(prior, errors[0])
            raise scan_issue.Failure(errors[0])
        if vr.PHOTO_STATE.is_file():
            data = journal.load(vr.PHOTO_STATE)
            if data.get('current_round') or data['status'] not in (*vr.EDITABLE, 'scanning'):
                raise ValueError('请先完成上一轮整理或还原。')
            if data['status'] in vr.EDITABLE and not data.get('errors'):
                for item in data.get('items', []):
                    if item.get('cleared') or item.get('kind') != 'photo':
                        continue
                    if not (item.get('user_modified') or item.get('user_hold')):
                        item['selection'] = True
                    for key in ('priority', 'analysis_unavailable', 'observations',
                                'first_live_review', 'live_sound_keep', 'live_sound_advice'):
                        item.pop(key, None)
                    item.update(recommendation=None, reason='尚未由 AI 查看画面')
                for key in ('visually_reviewed', 'manual_groups', 'scene_coherence',
                            'scene_separations', 'bursts', 'review_strength'):
                    data.pop(key, None)
                data.update(analysis_complete=False, groups=data.get('candidate_groups', []))
                review = data.get('video_review')
                if isinstance(review, dict):
                    review['reviewed'] = False
                    review.pop('excerpts', None)
                    review['revision'] = review.get('revision', 0) + 1
                    for item in review.get('items', []):
                        if review_help.protect(item):
                            continue
                        for key in ('visual_review', 'discovery', 'take_comparison'):
                            item.pop(key, None)
                        if item.get('segment_plan'):
                            item['segments'] = vr.video_segments.local_segments(item['segment_plan'])
                        for path in (context._index_note(item), context._voice_path(item)):
                            if context._safe(path).exists():
                                context._write(path, {})
                for path in (events.PLAN, events.PROGRESS, context._live_notes()):
                    if context._safe(path).exists():
                        context._write(path, {})
                context._write(vr.PHOTO_STATE, data)
    old_epoch = max(1, prior.get('owner_epoch') or 1) if prior else 1
    meta = dict(
        owner_epoch=old_epoch,
        superseded_owners=list(prior.get('superseded_owners', [])) if isinstance(prior.get('superseded_owners'), list) else [],
        takeovers=prior.get('takeovers', 0) if prior else 0,
    )
    if prior and prior.get('last_scan_issue'):
        meta['last_scan_issue'] = prior['last_scan_issue']
    return meta


def run(command, scope='all', audio=True, no_open=False, pause=False, desk='unified', working=None,
        review_step=None, focus=None, criterion=None, resume=False, expected=None, batch=None, decisions=None,
        begin=False, begin_next=False, codex=False, allow_api_cost=False, openai_api=False, restart_fresh=False):
    measured = codex or openai_api
    if (measured or allow_api_cost) and (codex == openai_api or (openai_api and not allow_api_cost)
                                       or command != 'curation-submit' or decisions is not None):
        raise ValueError('Choose one reviewer for this batch.')
    if (working and command!='curation-status') or ((review_step or focus or criterion) and not working and command!='curation-begin'):
        raise ValueError('请使用 curation-status --working 指定当前批次。')
    if (begin and command!='curation-step') or (begin_next and command!='curation-submit'):
        raise ValueError('参数与当前命令不匹配。')
    if restart_fresh and (command != 'curate' or os.environ.get('PC_TAKE_OVER') != '1'):
        raise ValueError('--restart-fresh requires curate with --take-over.')
    acquired = False
    accepted = None
    grant = os.environ.pop('PC_FRESH_START', None)
    try:
        writer = (fresh_review.locks(HERE, ('curation',), retry=True) if grant
                  else file_lock(context._safe(HERE/'curation.lock')))
        with writer:
            acquired = True
            if (HERE/'review-transition.json').exists():
                raise ValueError('上次重置中断，请在帮助中恢复。')
            prior = load()
            if grant:
                if command != 'curate' or resume or expected:
                    raise ValueError(fresh_review.CHANGED)
                return locked_run(command, scope, audio, no_open, pause, fresh=json.loads(grant))
            takeover = ((command == 'curation-step' and begin) or command == 'curate') and os.environ.get('PC_TAKE_OVER') == '1'
            if not takeover and control.is_superseded(prior):
                raise control.OwnerSuperseded(
                    '本轮复核已被另一会话接管，请立即停止当前会话的提交与状态修改。',
                    control.superseded_payload(prior),
                )
            if prior.get('clearing'):
                if command != 'curate' or not resume or (expected and expected != prior['run']):
                    raise ValueError('请先用选项 1 接续本轮从头分析。')
                if control.authorize(prior, takeover, runtime=HERE):
                    context._write(STATE, prior)
                fresh_review.begin(HERE, None, prior, publish)
            if expected and expected!=prior.get('run'):
                print(json.dumps(dict(status='changed', completed=False, may_finish=False,
                                      next_action=dict(type='check_workspace'))))
                return 0
            if command != 'curate':
                issue = scan_issue.current(HERE, prior)
                replay = (command == 'curation-submit' and batch and prior.get('status') == 'blocked'
                          and scan_issue.clean(prior.get('scan_issue'))
                          and batch == (prior.get('last_receipt') or {}).get('number'))
                if issue and not replay:
                    if command == 'refresh':
                        return 0
                    raise scan_issue.Failure(issue)
            if prior.get('scope') == 'photos' and command != 'curate':
                if command == 'refresh':
                    return 0
                raise ValueError('请用选项 1 继续智能筛选，保留已有选择并检查全部素材。')
            if command!='curate' and prior.get('runtime_sha256') not in (None, os.environ.get('PC_RUNTIME_SHA256')) and os.environ.get('PC_RUNTIME_SHA256'):
                raise ValueError('工作台版本已变更，请用选项 1 验证本轮进度。')
            if command in ('curate','curation-step','curation-begin','curation-submit','open-curated') or working:
                changed = control.authorize(
                    prior,
                    takeover,
                    runtime=HERE,
                    allow_ready=(command == 'curate'),
                )
                if changed and prior:
                    context._write(STATE, prior)
            if restart_fresh and command == 'curate':
                if prior.get('pipeline'):
                    join_media(prior)
                restart_meta = _restart_fresh_ai_state(prior)
                return locked_run(command, scope, audio, no_open, pause, desk, working, review_step, focus,
                                  criterion, resume=False, accepted=accepted, restart_meta=restart_meta)
            if prior.get('pipeline') and command=='curate' and not requested(prior):
                if (prior.get('status')=='review' and prior.get('scope')=='all' and prior.get('audio')==audio
                        and prior.get('runtime_sha256')==os.environ.get('PC_RUNTIME_SHA256')
                        and pending_photos([i for i in journal.load(vr.PHOTO_STATE)['items'] if i['kind']=='photo'])
                        and workflow.grid_current(journal.load(vr.PHOTO_STATE))):
                    announce_workbench(prior)
                    summary(prior)
                    return 0
                join_media(prior)
                publish(prior)
            if prior.get('pipeline') and (requested(prior) or pause):
                join_media(prior)
                publish(prior)
            if prior and requested(prior):
                acknowledge(prior)
                (HERE/'pause-request.json').unlink(missing_ok=True)
                if prior['status']=='paused':
                    summary(prior)
                    return 0
            if prior.get('status')=='paused' and command!='curate':
                if command!='refresh':
                    summary(prior)
                return 0
            if command in ('curation-step','curation-begin','curation-submit'):
                current=prior
                if not expected:
                    print(json.dumps(dict(status='changed', completed=False, may_finish=False,
                                          next_action=dict(type='check_workspace'))))
                    return 0
                if command=='curation-submit' and (current.get('last_receipt') or {}).get('number')==batch:
                    receipt = current['last_receipt']
                    if not (measured and receipt.get('measured')) and receipt['digest'] != events.digest(batches.read_submission(decisions)):
                        raise ValueError('此批已保存，提交内容不同。请先核对进度。')
                    report = control.instruction(current)
                    report.update(status=current['status'], repeated=True,
                                  accepted_batch={k:v for k,v in receipt.items() if k!='digest'})
                    if control.verified(current):
                        report['verification'] = current['verification']
                    print(json.dumps(report))
                    return 0
                if command!='curation-step':
                    if (current['status']!='review' or not batch or batch!=current.get('claimed')
                            or not current.get('claim')):
                        raise ValueError('当前任务已改变，请核对本轮与批次。')
                    if command=='curation-begin':
                        try:
                            report = _begin_claimed(current, batch, review_step, focus, criterion)
                        except PauseRequested:
                            acknowledge(current)
                            summary(current)
                            return 0
                        print(json.dumps(report,ensure_ascii=False))
                        return 0
                    requirement = current['claim']['requirement']
                    if measured:
                        digest = measured_submission(current, batch, allow_api_cost, openai_api)
                    else:
                        def observe(payload):
                            review_usage.judgment(current, payload)
                            publish(current)
                        digest = batches.submit(current, batch, decisions, inspect, observe=observe)
                    accepted = dict(run=current['run'], number=batch, requirement=requirement)
                    if measured:
                        accepted['measured'] = True
                    for field in ('working','photo','clip','begun'):
                        current.pop(field,None)
                if current['status'] in ('preparing','paused','blocked'):
                    report=control.instruction(current)
                    if current['status']=='preparing':
                        report['next_action']=dict(type='resume_interrupted_preparation')
                    print(json.dumps(dict(report,status=current['status'])))
                    return 0
                if current.get('pipeline') and not pending_photos(
                        [p for p in journal.load(vr.PHOTO_STATE)['items'] if p['kind']=='photo']):
                    # Persist acceptance before waiting. A lost handle can still rejoin the same run.
                    if accepted:
                        control.record_requirements(current, {'media':True}, False)
                        current['last_receipt'] = dict(accepted, digest=digest)
                        current['status']='preparing'
                        step(current,'preview',0,current['counts']['videos'],'running','等待本机处理完成')
                        publish(current, contact=True)
                    join_media(current)
                    if requested(current):
                        acknowledge(current)
                        summary(current, accepted=accepted)
                        return 0
                auto_begin = (command == 'curation-step' and begin) or (command == 'curation-submit' and begin_next)
                with operations.exclusive(HERE, wait=True):
                    pending=inspect(current,final=False)
                    if accepted and not current.get('claim'):
                        current['last_receipt'] = dict(accepted, digest=digest)
                    # Only acknowledge a write once the outstanding claim retired.
                    if current.get('claim'):
                        accepted = None
                    if pending and current['status']!='blocked':
                        report=control.claim(HERE,current,pending)
                        if accepted:
                            report['accepted_batch'] = accepted
                        publish(current, contact=True)
                        if not auto_begin:
                            print(json.dumps(dict(report,status=current['status'], remaining=current['remaining']), ensure_ascii=False))
                            return 0
                    elif command=='curation-submit':
                        publish(current, contact=True)
                    if current['status']=='blocked':
                        publish(current)
                        summary(current, pending, accepted=accepted)
                        return 0
                if pending and auto_begin:
                    try:
                        checkpoint(current)
                        report['begin'] = _begin_claimed(current, report['task']['number'])
                    except PauseRequested:
                        acknowledge(current)
                        summary(current, accepted=accepted)
                        return 0
                    except (ValueError, TypeError, AttributeError, RuntimeError, OSError, KeyError, subprocess.SubprocessError) as exc:
                        if command == 'curation-submit' and accepted:
                            print(json.dumps(dict(report, status=current['status'],
                                                  remaining=current['remaining'],
                                                  begin_error=str(exc)), ensure_ascii=False))
                            return 0
                        raise
                    report['checkpoint'] = control.checkpoint_info(current)
                    print(json.dumps(dict(report,status=current['status'], remaining=current['remaining']), ensure_ascii=False))
                    return 0
                # Use the normal final validator, including current-source checks
                # and the existing handoff to the editable view.
                command='open-curated'
            return locked_run(command,scope,audio,no_open,pause,desk,working,review_step,focus,criterion,resume,accepted)
    except BlockingIOError:
        if command=='curate' and resume and not acquired:
            current = load()
            if (current.get('status')!='preparing' or current.get('desk','unified') not in ('unified', 'events')
                    or current.get('scope')!=scope or current.get('audio')!=audio):
                raise ValueError('工作台正在处理另一项任务，请等待进度更新。')
            if live_progress(current) and journal.event_run(HERE) != current['run']:
                raise ValueError('请先核对工作台的整理状态。')
            announce_workbench(current)
            if not no_open and (live_progress(current) or current['rows']['scan']['status']=='ready'):
                show_review(current)
            summary(current, busy=True)
            return 0
        if command not in ('curation-status','refresh') or pause or working:
            raise
        if command=='curation-status':
            current=load()
            if not current:
                raise ValueError('进度正在初始化。')
            summary(current, busy=True)
        return 0


def locked_run(command,scope,audio,no_open,pause,desk='unified',working=None,review_step=None,focus=None,criterion=None,resume=False,accepted=None,fresh=None,restart_meta=None):
    before_scan = None
    if command=='curate':
        now=time.time()
        root = workspace_root(HERE)
        standalone = vr.STATE.is_file() or (root.name=='独立视频' and not vr.PHOTO_STATE.exists())
        if resume and standalone:
            raise ValueError('当前为独立视频工作台，请先核对原工作区。')
        desk = 'unified'
        s=dict(run=secrets.token_hex(12), scope='all', desk=desk, audio=audio, status='preparing',
               started=now, rows={}, counts={}, folder=root.name,
               skill_revision=os.environ.get('PC_SKILL_REVISION'))
        if restart_meta:
            s['owner_epoch'] = restart_meta['owner_epoch']
            if restart_meta.get('superseded_owners'):
                s['superseded_owners'] = restart_meta['superseded_owners']
            if restart_meta.get('takeovers'):
                s['takeovers'] = restart_meta['takeovers']
            if restart_meta.get('last_scan_issue'):
                s['last_scan_issue'] = restart_meta['last_scan_issue']
        review_usage.begin(s)
        step(s,'scan',0,0,'running')
        if fresh:
            s['review_owner'] = control.reviewer(s)
            s['owner_epoch'] = 1
            fresh_review.begin(HERE, fresh, s, publish)
        with operations.exclusive(HERE, wait=True):
            if resume:
                try:
                    if resume_review(s,no_open):
                        return 0
                    # A second listing during staged preparation can still fail
                    # after a successful membership check. Keep the old claim.
                    before_scan = load()
                    # Keep the outstanding sheet durable through an interrupted
                    # rescan. Preparing workers never accept submissions.
                    if before_scan.get('run') == s['run'] and before_scan.get('claim'):
                        for key in ('claim', 'begun', 'sheet', 'claimed_at'):
                            if key in before_scan:
                                s[key] = before_scan[key]
                except scan_issue.Failure as exc:
                    saved = record_scan_failure(load() or s, exc.issue)
                    announce_workbench(saved)
                    if not no_open:
                        show_review(saved)
                    raise
            elif event_mode(s) and vr.PHOTO_STATE.is_file():
                old = journal.load(vr.PHOTO_STATE)
                if old.get('current_round') or old.get('status') not in (*vr.EDITABLE, 'scanning'):
                    raise ValueError('请先完成上一轮整理或还原。')
            if control.reviewer(s):
                s['review_owner'] = control.reviewer(s)
                if not s.get('owner_epoch'):
                    s['owner_epoch'] = 1
            publish(s)
            announce_workbench(s)
            diagnostics.command(HERE,'curate',time.monotonic(),None,expected=s['run'])
    else:
        s=load()
        if command=='refresh' and (not s or s['status'] in ('ready','preparing')):
            return 0
        if not s:
            raise ValueError('请先启动本轮筛选。')
        if command=='curation-status' and s['status']=='ready':
            if working:
                raise ValueError('本轮已完成。')
            summary(s, {})
            return 0
        if working:
            if not live_progress(s) or s['status'] != 'review':
                raise ValueError('只有进行中的筛选复核可以标记当前批次。')
            data = journal.load(vr.PHOTO_STATE)
            media, _ = events.catalog(data)
            keys = list(dict.fromkeys(working))
            if len(keys)>64 or any(k not in media for k in keys):
                raise ValueError('请指定本轮正在复核的素材编号。')
            photo, clip = review_report(keys, media, data, review_step, focus, criterion)
            # Repeating the same report must not advance its recorded time.
            prior = {k:v for k,v in s.get('clip', {}).items() if k!='changed'}
            if s.get('working') != keys or s.get('photo') != photo or prior != (clip or {}):
                s.pop('clip', None)
                s.pop('photo', None)
                if photo:
                    s['photo'] = photo
                if clip:
                    s['clip'] = dict(clip, changed=time.time())
                s['working'] = keys
                publish(s, contact=True)
            print(json.dumps({'working':len(keys)}))
            return 0
        if pause:
            acknowledge(s)
            summary(s)
            return 0
        if command=='open-curated':
            s.pop('begun',None)
        if command in ('refresh','open-curated'):
            s.pop('working',None)
            s.pop('photo',None)
            s.pop('clip',None)
    url=service_address(HERE)
    try:
        if command=='curate':
            if not no_open and live_progress(s):
                webbrowser.open(url+'?curating='+s['run'])
            with vp.observe(clip_reporter(s, publish) if live_progress(s) else None):
                pending=prepare(s, None if no_open else lambda route:webbrowser.open(url+route))
            if (resume or fresh) and not pending:
                with operations.exclusive(HERE, wait=True):
                    pending=inspect(s,final=True)
        else:
            with operations.exclusive(HERE, wait=True):
                if command=='open-curated' and live_progress(s) and s['status']!='ready' and not s.get('pipeline'):
                    s['status']='checking'
                    publish(s)
                pending=inspect(s,final=command=='open-curated')
        if s['status'] in ('review','checking'):
            checkpoint(s)
        publish(s)
    except PauseRequested:
        acknowledge(s)
        summary(s)
        return 0
    except scan_issue.Failure as exc:
        if before_scan and s['rows']['scan']['status'] == 'running':
            s = before_scan
        record_scan_failure(s, exc.issue)
        if accepted:
            # The submitted decision is durable even when verification fails.
            report = control.instruction(s)
            print(json.dumps(dict(report, status=s['status'], accepted_batch=accepted), ensure_ascii=False))
            return 0
        raise
    except (Exception,KeyboardInterrupt):
        s.pop('clip', None)
        s.pop('inspecting', None)
        s.pop('working', None)
        s.pop('photo', None)
        s['status']='blocked'
        publish(s)
        raise
    if command!='refresh':
        summary(s,pending,accepted=accepted)
    if command=='open-curated':
        if pending:
            return 2
        if not no_open and not live_progress(s):
            # Don't switch away from a user's current comparison or open another tab.
            if not s.get('revealed'):
                s['revealed']=bool(webbrowser.open(url+direct_route(s)))
                publish(s)
        elif not no_open:
            from urllib.request import urlopen
            with urlopen(url+'curation-progress?peek='+s['run'],timeout=5) as response:
                listening=json.load(response)['listening']
            if not listening:
                webbrowser.open(url+direct_route(s))
    return 0


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('command',choices=('curate','refresh','curation-status','curation-step','curation-begin','curation-submit','open-curated'))
    parser.add_argument('--run')
    parser.add_argument('--batch',type=int)
    parser.add_argument('--decisions')
    parser.add_argument('--scope',choices=ROUTES,default='all')
    parser.add_argument('--desk',choices=('unified','events'),default='unified')
    parser.add_argument('--visual-only',action='store_true')
    parser.add_argument('--no-open',action='store_true')
    parser.add_argument('--begin',action='store_true')
    parser.add_argument('--begin-next',action='store_true')
    parser.add_argument('--codex', action='store_true')
    parser.add_argument('--openai-api', action='store_true')
    parser.add_argument('--allow-api-cost', action='store_true')
    parser.add_argument('--resume',action='store_true')
    parser.add_argument('--restart-fresh',action='store_true')
    parser.add_argument('--review-step')
    parser.add_argument('--focus',nargs='+')
    parser.add_argument('--criterion')
    mode=parser.add_mutually_exclusive_group()
    mode.add_argument('--pause',action='store_true')
    mode.add_argument('--working',nargs='+')
    args=parser.parse_args()
    try:
        sys.exit(run(args.command,args.scope,not args.visual_only,args.no_open,args.pause,args.desk,args.working,
                     args.review_step,args.focus,args.criterion,args.resume,args.run,args.batch,args.decisions,
                     args.begin,args.begin_next,args.codex,args.allow_api_cost,args.openai_api,args.restart_fresh))
    except control.OwnershipError as exc:
        print(json.dumps(exc.payload, ensure_ascii=False))
        print(str(exc), file=sys.stderr)
        sys.exit(1)
    except scan_issue.Failure as exc:
        print(json.dumps(control.follow(HERE), ensure_ascii=False))
        print(str(exc), file=sys.stderr)
        sys.exit(1)
    except (ValueError,TypeError,AttributeError,RuntimeError,OSError,KeyError,subprocess.SubprocessError) as exc:
        print(str(exc),file=sys.stderr)
        sys.exit(1)
