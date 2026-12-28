"""Bind numbered judgments to one outstanding claim under the existing writer locks."""
import json
import subprocess
import sys
import time

from platform_io import Path, file_lock, is_link

import curation_control as control
import event_desk as events
import journal
import merge_review
import operations
import video_context as context
import video_review as vr
import workflow


def selection_protected(item):
    old = item.get('discovery', {})
    return bool(old.get('owner_edited') or old.get('trims') or old.get('feedback_override')
                or item.get('save_excerpts') or item.get('feedback_text'))


def selection_status(item, entry):
    old = item.get('discovery', {})
    saved = (old.get('key') == entry['plan'] and old.get('context_key') == entry['key']
             and bool(old.get('retention', {}).get('reason')))
    return saved, selection_protected(item)


def inline_cues(row, cues, budget):
    # One bounded item per context. Never truncate text or silently omit a cue.
    size = len(json.dumps(cues,ensure_ascii=False).encode())
    if len(cues)<=64 and size<=budget:
        row['cues'] = cues
        row.pop('context',None)
        return budget-size
    return budget


def video_task(key, item, entry, audio):
    """Describe evidence and one submission. Only authorized, bounded cues."""
    audio_enabled = bool(audio and entry.get('audio'))
    raw_cues = entry.get('cues') or []
    visible_cues = list(raw_cues) if audio_enabled else [
        c for c in raw_cues if isinstance(c, dict) and c.get('kind') == 'screen']
    clip = dict(id=item['id'], duration=item['analysis']['duration'],
                audio_enabled=audio_enabled,
                has_cues=bool(visible_cues),
                cue_count=len(visible_cues))
    if entry.get('mode'):
        clip['mode'] = entry['mode']
    if isinstance(entry.get('speech'), dict) and entry['speech'].get('status'):
        clip['speech_status'] = entry['speech']['status']
    if isinstance(entry.get('ambient'), dict) and entry['ambient'].get('status'):
        clip['ambient_status'] = entry['ambient']['status']
    if entry.get('ocr_status'):
        clip['ocr_status'] = entry['ocr_status']
    if key == 'video':
        clip.update(grid=['video-grids'],
                    detail=['video-context', 'detail', item['id'], 'START', 'END'])
        if visible_cues:
            clip['context'] = ['video-context', 'show', item['id']] + ([] if audio_enabled else ['--visual-only'])
        pick = dict(
            at='start seconds (number)',
            end='end seconds (number, <= duration, >= at + 0.2)',
            kind='visual|speech|ambient|screen|narrative|emotion|memory',
            sources=['visual|speech|ambient|screen'],
            detail='detail_id (required when sources has visual/screen; from video.evidence.detail_id or video-context detail)',
            frames=['F1 (or >=3 ordered frame IDs inside [at,end) if motion is true or kind is narrative/emotion/screen)'],
            cues=['S1/A1/U1 (required for each non-visual source; omit if visual-only)'],
            motion='optional boolean (true for action/change; needs >=3 ordered frames)',
            reason='why worth keeping (<=180 chars)',
            use='purpose (<=80 chars)',
            tags=['optional short searchable tags'],
        )
        shape = dict(
            decision=dict(
                recommendation='keep or review',
                event='short event title',
                reason='time and visible evidence',
                highlight=dict(
                    id='H1 (from video.evidence.events)',
                    frames=['A-', 'A', 'A+'],
                    phases=['before', 'change', 'outcome'],
                    kind='expression|interaction|memory|scenery|action',
                    reason='visible evidence',
                ),
                highlight_note='why this highlight or none (highlight may be null)',
            ),
            selection=dict(
                retention=dict(mode='whole, excerpts or review', reason='why (<=180 chars)'),
                picks=[pick],
            ),
            overview=dict(
                summary='whole clip summary (<=120 chars)',
                moments=[dict(
                    pick='D1 (1-based pick ID matching selection.picks; use [] when picks is empty)',
                    at='seconds inside pick (at < end)',
                    label='up to 16 chars',
                )],
                sections=[dict(at='start seconds', end='end seconds',
                               speed='normal, review or fast', label='up to 22 chars')],
            ),
        )
    elif key == 'visual':
        clip.update(grid=['video-grids'], index='video-grids/index.json')
        shape = dict(decisions=[dict(recommendation='keep or review', event='title',
                     reason='time and visible evidence', highlight='object with frame evidence or null',
                     highlight_note='why this highlight or none')])
    elif key == 'selection':
        clip.update(grid=['video-grids','--retention'], index='video-retention/index.json',
                    detail=['video-context','detail',item['id'],'START','END'])
        if audio_enabled:
            clip['context'] = ['video-context','show',item['id']]
        pick = dict(at='start seconds', end='end seconds', kind='type per guide',
                    sources=['evidence source'], reason='why', use='purpose')
        shape = dict(context_reviews=[dict(retention=dict(mode='whole, excerpts or review', reason='why'),
                                           picks=[pick])])
    else:
        saved, protected = selection_status(item, entry)
        old = item.get('discovery') or {'picks': []}
        clip.update(selection_saved=saved, protected=protected,
                    picks=[dict(id=p['id'], at=p['at'], end=p['end']) for p in vr._active_picks(old)])
        shape = dict(items=[dict(summary='whole clip summary',
                     moments=[dict(pick='current pick ID', at='seconds inside pick', label='up to 16 chars')]
                     if clip['picks'] else [],
                     sections=[dict(at='start seconds', end='end seconds', speed='normal, review or fast',
                                    label='up to 22 chars')])])
    return dict(video=clip, submission_shape=shape)


def prepare_video_evidence(report, checkpoint):
    """Pre-build anonymous contact sheets and short-clip detail evidence outside the desk write lock."""
    import video_grids
    key = report.get('requirement')
    video = report.get('video')
    if key not in ('video', 'visual', 'selection') or not isinstance(video, dict):
        return
    view = vr.read()
    item = next((i for i in view['items'] if i['id'] == video['id']), None)
    if not item or not vr.source_current(item):
        raise ValueError('视频已改变或不可用，请重新核对素材。')
    entry = context._context(item)
    evidence = {}
    if key in ('video', 'visual'):
        with file_lock(vr.HERE / 'video-grids.lock'):
            checkpoint()
            grid_index = video_grids.build(view, vr.CACHE, vr.HERE / 'video-grids', (), False, only_id=item['id'])
            for sheet in grid_index.get('sheets', []):
                row = next((r for r in sheet.get('rows', []) if r['id'] == item['id']), None)
                if row:
                    evidence.update(
                        grid_image=str(vr.HERE / 'video-grids' / sheet['file']),
                        grid_frames=row['evidence'],
                        events=row['events'],
                        representatives=row['representatives'],
                    )
                    break
            plan_events = (item.get('segment_plan') or {}).get('events') or []
            if plan_events:
                checkpoint()
                extra_specs = [f"{item['id']}:{e['id']}" for e in plan_events[:2]]
                extra_index = video_grids.build(view, vr.CACHE, vr.HERE / 'video-extra', extra_specs, False, only_id=item['id'])
                extra_frames = []
                extra_image = None
                for sheet in extra_index.get('sheets', []):
                    matched = [r for r in sheet.get('rows', []) if r['id'] == item['id']]
                    if matched:
                        extra_image = extra_image or str(vr.HERE / 'video-extra' / sheet['file'])
                        for row in matched:
                            extra_frames.extend(row['evidence'])
                if extra_image:
                    evidence.update(extra_image=extra_image, extra_frames=extra_frames)
    if key in ('video', 'selection'):
        checkpoint()
        duration = entry['duration']
        detail_data = None
        if 0 < duration <= 12.0:
            try:
                detail_data = context.detail_cached(item, 0, duration)
            except (OSError, ValueError, RuntimeError, subprocess.SubprocessError):
                detail_data = None
        if detail_data:
            evidence.update(
                detail_image=str(vr.HERE / 'video-context' / 'details' / detail_data['file']),
                detail_id=detail_data['detail'],
                detail_range=[detail_data['at'], detail_data['end']],
                detail_frames=detail_data['frames'],
                detail_windows=detail_data['windows'],
            )
        else:
            checkpoint()
            with file_lock(vr.HERE / 'video-grids.lock'):
                ret_index = video_grids.build_retention(view, vr.CACHE, vr.HERE / 'video-retention', (), only_id=item['id'])
            for sheet in ret_index.get('sheets', []):
                row = next((r for r in sheet.get('rows', []) if r['id'] == item['id']), None)
                if row:
                    evidence.update(
                        retention_image=str(vr.HERE / 'video-retention' / sheet['file']),
                        retention_frames=row['evidence'],
                        retention_windows=row['windows'],
                    )
                    break
    video['evidence'] = evidence
    analysis = item.get('analysis') or {}
    return dict(source_ms=round(analysis['duration']*1000) if analysis.get('duration') else None,
        size_bytes=item.get('size'), sampled_frames=len(analysis.get('frames') or []),
        **{k:analysis.get(k) for k in ('codec','width','height')})


def clip_sheets(report, checkpoint):
    """Five ordered views per candidate, sampled from the current original, never a new player."""
    import video_grids
    items = {i['id']: i for i in journal.load(vr.PHOTO_STATE)['items']}
    folder = vr.HERE / 'short-clip-grids'
    if is_link(folder):
        raise ValueError('短片预览目录不能是链接。')
    folder.mkdir(exist_ok=True)
    points = (.10, .35, .55, .70, .90) if report.get('recheck_token') else (.05, .25, .5, .75, .95)
    for clip in report['candidates']:
        checkpoint()
        item = items.get(clip.pop('id'))
        sha = clip.pop('sha')
        if not item or item.get('sha256') != sha or not vr.source_current(item):
            raise ValueError('短片已变化，请重新扫描。')
        duration = clip['duration']
        times = [round(duration * p, 4) for p in points] if duration else [0.]
        path = folder / (events.digest([item['id'], sha, times]) + '.jpg')
        if is_link(path):
            raise ValueError('短片预览不能是链接。')
        try:
            frames = video_grids.tiles(Path(item['path']), times, 288, 216)
            cells = [(at, frame) for at, frame in zip(times, frames) if frame]
            if cells:
                video_grids.render(path, [frame for _, frame in cells], len(cells), 1, 288, 216)
                clip.update(artifact=str(path), times=[at for at, _ in cells])
                continue
        except (OSError, RuntimeError, subprocess.SubprocessError):
            pass
        clip['preview_unavailable'] = True


def nearest(clip, media, ids):
    if not clip['time']:
        return []
    def seconds(clock):
        h, m, s = map(int, clock.split(':'))
        return 3600*h + 60*m + s
    when = seconds(clip['time'])
    nearby = [(seconds(media[i]['time'])-when, n) for n,i in enumerate(ids,1)
              if media[i]['day'] == clip['day'] and media[i]['time']]
    neighbors = []
    for delta, n in sorted(nearby, key=lambda x: abs(x[0]))[:3]:
        key = ids[n-1]
        row = dict(number=n, offset_seconds=delta)
        if not media[key]['video']:
            preview = vr.HERE / 'previews' / (key + '.jpg')
            if (preview.parent == vr.HERE / 'previews' and not is_link(preview.parent)
                    and not is_link(preview) and preview.is_file()):
                row['preview'] = str(preview)
        neighbors.append(row)
    return neighbors


def bind_clips(payload, fields, unavailable):
    candidates = fields['candidates']
    second = 'recheck' in fields
    if second and (payload.get('reuse_events') is not True or
                   payload.pop('recheck_token', None) != fields['recheck']):
        raise ValueError('请用新批次的 recheck_token 和 reuse_events 再次核对未归组短片。')
    new_groups = events.clip_groups(payload)
    reuse = 'reuse_events' in payload
    if reuse:
        # A previously verified folder can have a full event map but no short-clip decisions.
        if ('existing' not in fields or 'events' in payload or payload.pop('reuse_events') is not True):
            raise ValueError('本轮不能复用旧的事件分组。')
        payload['events'] = fields['existing']
        if not second:
            for e in payload['events']:
                e['related'] = []
    def bind(row):
        if not isinstance(row, dict):
            raise ValueError('短片判断必须为对象。')
        n = row.pop('candidate', None)
        if type(n) is not int or not 1 <= n <= len(candidates):
            raise ValueError('请使用本批候选短片编号。')
        clip = candidates[n-1]
        supply(row, id=clip['id'], sha=clip['sha'])

    for row in payload.get('unmatched', []):
        bind(row)

    def bind_link(row):
        if isinstance(row, dict) and 'manual' in row:
            raise ValueError('请提交本批实际观察到的短片证据。')
        if isinstance(row, dict) and row.get('candidate') in unavailable:
            raise ValueError('短片未能生成可复核画面，请检查后重新领取或说明暂不关联的原因。')
        bind(row)

    for event in new_groups:
        for row in event['related']:
            bind_link(row)
    if reuse:
        prior = fields.get('prior_groups', [])
        targets = payload['events'] + prior
        for row in payload.pop('links', []):
            bind_link(row)
            target = row.pop('event', None)
            if type(target) is not int or not 1 <= target <= len(targets):
                raise ValueError('请按现有事件序号关联短片。')
            targets[target-1].setdefault('related', []).append(row)
        payload['clip_events'] = prior + new_groups
        return
    for event in payload['events']:
        for row in event.get('related', []):
            bind_link(row)


def event_hints(data, ids, audio):
    """Bound optional context to one short example of each kind per item."""
    if not audio or not control.audio_enabled(vr.HERE):
        return {}
    pairs = {pair[0]['id']: pair for pair in context._pairs(data)}
    videos = {v['id']: v for v in vr.mixed_view(data).get('items', [])}
    hints, budget = {}, 8192
    for key in ids:
        if key in pairs:
            entry = context._cached_live(pairs[key])
        elif key in videos:
            entry = context._current(videos[key])
        else:
            continue
        sample = {}
        for cue in (entry or {}).get('cues', []):
            kind = cue['kind']
            if kind not in ('speech', 'ambient') or kind in sample:
                continue
            if kind == 'ambient' and (cue.get('score') or 0) < .60:
                continue
            if len(cue['text']) > 80:
                continue
            point = dict(at=cue['at'], text=cue['text'])
            budget -= len(json.dumps(point, ensure_ascii=False).encode()) + 24
            if budget < 0:
                return hints
            sample[kind] = point
        if sample:
            hints[key] = sample
    return hints


def resolve(state, number, inspect, *, describe=False):
    pending = inspect(state)
    key = control.instruction(state)['next_action'].get('requirement')
    claim = state.get('claim')
    if not key or not claim or number != state.get('claimed'):
        raise ValueError('本批已改变，请用 curation-step 核对当前任务。')
    task = control.next_batch(vr.HERE, pending, key)
    ids = task.get('ids', [])
    if claim != control.batch_identity(key, ids, pending):
        raise ValueError('待核对的素材已改变，请重新领取任务。')
    numbers = [c['number'] for c in task.get('cells', [])] or list(range(1,len(ids)+1))
    fields = {}
    if key == 'events':
        data = journal.load(vr.PHOTO_STATE)
        media, _ = events.catalog(data)
        ids = sorted(media, key=lambda i: events.order(media,i))
        numbers = list(range(1,len(ids)+1))
        fields['inventory'] = events.digest(media)
        hints = event_hints(data, ids, state.get('audio')) if not claim.get('recheck') else {}
        if hints:
            fields['sound_sample'] = events.digest(hints)
        prior_counts = events.correction_counts(events.local(events.PLAN))
        if describe and prior_counts:
            task['instruction'] += ' Prior local edits (weak hints only, never quotas): ' + json.dumps(prior_counts)
        clips = events.candidates(data)
        fields['candidates'] = sorted(clips.values(), key=lambda c: (c['day'],c['time'],c['id']))
        if clips:
            if any(not vr.source_current(i) for i in data['items'] if i['id'] in clips):
                raise ValueError('短片已变化，请重新扫描。')
            existing = events.local(events.PLAN)
            second = claim.get('recheck')
            if second:
                # Keep accepted links and membership frozen. Bind the retry to this exact saved plan.
                fields['recheck'] = events.digest([existing, state['run'], number])[:16]
                fields['prior_groups'] = events.clip_groups(existing)
                fields['existing'] = existing['events']
                held = {r['id']:r['reason'] for r in existing['unmatched']}
                fields['candidates'] = [c for c in fields['candidates'] if c['id'] in held]
            elif (existing.get('inventory') == fields['inventory'] and not state.get('independent_review')
                    and events.scenes_reviewed(existing['events'])):
                fields['existing'] = existing['events']
            if describe:
                task['candidates'] = [dict(c, candidate=n, nearby=nearest(c, media, ids))
                                      for n,c in enumerate(fields['candidates'],1)]
                task['instruction'] += (' Open nearby[].preview when present. Match by local day, nearby activity and observed frames. '
                    'Use related:[{candidate,title,advice}] on the event or unmatched:[{candidate,reason}] at top level. '
                    'Candidate numbers are separate from scene numbers. Do not infer a match from time alone.')
                task['instruction'] += (' Compare nearby people, actions and setting. For a distinct same-day scene '
                    'use clip_events:[{title,related:[{candidate,title,advice}]}] at top level, even without photos.')
                if second:
                    task['recheck_token'] = fields['recheck']
                    task['instruction'] += (' Second pass, only the remaining candidates, newly numbered. '
                        'Required: reuse_events:true and recheck_token. Reopen the alternate samples, compare nearby '
                        'media and other clips. Explain any remaining conflict per clip. Existing links are preserved.')
                    for c in task['candidates']:
                        c['previous_reason'] = held[c['id']]
                if 'existing' in fields:
                    task['instruction'] += (' To keep existing_events intact, submit reuse_events:true and links:'
                        '[{event,candidate,title,advice}] instead of events. Include unmatched as needed.')
                    lookup = {i:n for n,i in zip(numbers,ids)}
                    task['existing_events'] = [dict(event=n, title=e['title'],
                        numbers=[lookup[i] for sc in e.get('scenes',[]) for i in sc['ids']],
                        clips=[dict(title=r['title'], time=clips[r['id']]['time'], day=clips[r['id']]['day'])
                               for r in e.get('related', [])] if second else [])
                        for n,e in enumerate(existing['events'] + fields.get('prior_groups', []), 1)]
        groups = {i:n for n,g in enumerate(data.get('groups',[]),1) for i in g}
        task['items'] = [dict(number=n, group=groups.get(i), **{k:v for k,v in media[i].items() if k!='sha'})
                         for n,i in zip(numbers,ids)]
        if describe:
            videos = {v['id']: v for v in vr.mixed_view(data).get('items', [])}
            for row, key_id in zip(task['items'], ids):
                if row['video']:
                    label = (videos.get(key_id, {}).get('visual_review') or {}).get('event')
                    if isinstance(label, str) and label.strip():
                        row['visual_activity'] = label[:80]
                else:
                    preview = vr.HERE / 'previews' / (key_id + '.jpg')
                    if (preview.parent == vr.HERE / 'previews' and not is_link(preview.parent)
                            and not is_link(preview) and preview.is_file()):
                        row['preview'] = 'previews/' + preview.name
                if key_id in hints:
                    row['sound_sample'] = hints[key_id]
    elif key in ('video','visual','selection','overview'):
        view = vr.read()
        item = next(i for i in view['items'] if i['id']==ids[0])
        if not vr.source_current(item):
            raise ValueError('视频已改变或不可用，请重新核对素材。')
        entry = context._context(item)
        if describe:
            allowed = state['audio'] and control.audio_enabled(vr.HERE)
            task.update(video_task(key, item, entry, allowed))
            clip = task['video']
            if clip.get('context'):
                cues = [c for c in entry.get('cues',[]) if clip['audio_enabled'] or c.get('kind')=='screen']
                inline_cues(clip,cues,12288)
        fields = dict(sha256=item['sha256'], key=entry['plan'], context_key=entry['key'],
                      revision=view['revision'])
    elif key == 'live_review':
        pairs = {p[0]['id']:p for p in context._pairs(journal.load(vr.PHOTO_STATE))}
        entries = [context._cached_live(pairs[i]) for i in ids]
        fields['keys'] = [entry['key'] for entry in entries]
        if describe:
            task['items'] = [dict(number=n, id=i, cue_count=len(entry['cues']),
                                  context=['video-context', 'live', '--item', i, '--show'])
                             for n, i, entry in zip(numbers, ids, entries)]
            if state.get('audio') and control.audio_enabled(vr.HERE):
                budget = 16384
                for row,entry in zip(task['items'],entries):
                    row['still'] = str(vr.HERE/'previews'/(row['id']+'.jpg'))
                    budget = inline_cues(row,entry['cues'],budget)
            task['instruction'] += (' Inspect each still and its cues. Only run items[].context when present '
                                    'and folder audio is enabled. Never guess a cue or quote.')
    elif key == 'photos':
        photos = {i['id']:i for i in journal.load(vr.PHOTO_STATE)['items']}
        if any(not vr.source_current(photos[i]) for i in ids):
            raise ValueError('原片已改变或不可用，请重新核对素材。')
        fields['sources'] = [photos[i].get('sha256') for i in ids]
        # The numbered index can survive replacement of the image being inspected.
        fields['grid'] = journal.digest(task['artifact'])
    elif key == 'finish':
        if not isinstance(pending[key], dict):
            raise ValueError('请先核对本轮照片网格。')
        fields['checks'] = pending[key]
        if describe:
            task['checks'] = state.get('photo_checks', {})
            task['pending_checks'] = fields['checks']
    stamp = events.digest([state['run'], number, key, numbers, ids, fields])
    return task, dict(zip(numbers,ids)), fields, stamp


def begin(state, number, inspect, report, step, focus, criterion):
    task, mapping, _, stamp = resolve(state,number,inspect,describe=True)
    keys = task.get('ids', [])
    if focus:
        focus = [mapping[int(n)] for n in focus]
    photo = clip = None
    if keys and state.get('desk', 'unified') in ('unified', 'events'):
        data = journal.load(vr.PHOTO_STATE)
        media, _ = events.catalog(data)
        if all(i in media for i in keys):
            photo, clip = report(keys,media,data,step,focus,criterion)
    if clip:
        prior = state.get('clip',{})
        unchanged = clip == {k:v for k,v in prior.items() if k!='changed'}
        clip['changed'] = prior.get('changed',time.time()) if unchanged else time.time()
    for field in ('clip','photo','working'):
        state.pop(field,None)
    state['begun'] = stamp
    if keys:
        state['working'] = keys
    if photo:
        state['photo'] = photo
    if clip:
        state['clip'] = clip
    examples = {
        'photos': dict(decisions=[dict(
            numbers=list(mapping)[:1], keep=True, reason='visible evidence',
            observations=[],
        )]),
        'live_review': dict(items=[dict(number=1, cue=None)]),
        'events': dict(events=[dict(title='event title', summary='event summary', idea='theme', scenes=[
            dict(title='scene title', numbers=list(mapping)[:1], advice='visible reason to group these items')])]),
    }
    if task['requirement'] in examples and 'existing_events' not in task:
        task['submission_shape'] = examples[task['requirement']]
        task['instruction'] += ' Shape only. Account for every current number exactly once. Use actual evidence.'
    if task['requirement'] == 'photos':
        quality_tags = '|'.join(sorted(merge_review.QUALITY))
        task['instruction'] += (
            f' Optional observations tags per decision must come from QUALITY ({quality_tags}); '
            'omit or use [] for clean keeps or keep:null. '
            'Follow references/review.md and references/editorial-rubric.md.'
        )
        pool = {i['id']:i for i in journal.load(vr.PHOTO_STATE)['items']}
        live = [n for n,i in mapping.items() if pool[i].get('paired_id') in pool
                and pool[pool[i]['paired_id']]['kind']=='live_attachment']
        if live:
            task['instruction'] += (' Live Photo numbers '+str(live)+
                ': for missed expressions, blur or action, inspect live-moments NUMBER before deciding. '
                'Only suggest visibly better frames per references/review.md.')
    if state.get('independent_review') is True and task['requirement'] != 'finish':
        task['review_token'] = stamp[:16]
        if 'submission_shape' in task:
            task['submission_shape']['review_token'] = task['review_token']
        task['instruction'] += (' Reinspect this batch independently. Never reuse prior decision files. '
                                'Include review_token as a top-level JSON string in the new file.')
    return dict(run=state['run'], number=number, requirement=task['requirement'],
                numbers=list(mapping), may_finish=False,
                **{k:task[k] for k in ('pending_checks','checks','artifact','items','candidates','existing_events','recheck_token','guide','instruction','review_token','video','submission_shape') if k in task})


def check_photos(payload, mapping):
    allowed = {'decisions','screenshots','groups','scene_groups','scene_coherence','scene_separations'}
    if set(payload)-allowed:
        raise ValueError('请仅提交本页编号。跨页调整在分组检查时单独提交。')
    seen = set()
    def check(numbers, unique=False):
        if not isinstance(numbers,list) or not numbers:
            raise ValueError('缺少照片编号。')
        for n in numbers:
            if type(n) is not int or n not in mapping or (unique and n in seen):
                raise ValueError('照片编号重复、已处理或不在本批。')
            if unique:
                seen.add(n)
    for row in payload.get('decisions',[]):
        check(row['numbers'], True)
        if 'observations' in row:
            obs = row['observations']
            if (not isinstance(obs, list)
                    or any(not isinstance(tag, str) or tag not in merge_review.QUALITY for tag in obs)
                    or (row.get('keep') is None and obs)):
                raise ValueError('画面观察 observations 必须为受控 QUALITY 标签列表，且不可用于 keep:null。')
    if 'screenshots' in payload:
        for n in payload['screenshots']:
            check([n], True)
    if seen != set(mapping):
        raise ValueError('请逐项覆盖本批未判定的照片。')
    for name in ('groups','scene_groups'):
        for numbers in payload.get(name,[]):
            check(numbers)
    for name in ('scene_coherence','scene_separations'):
        for entry in payload.get(name,[]):
            check(entry['numbers'])


def supply(row, **fields):
    for key,value in fields.items():
        if key in row and row[key] != value:
            raise ValueError('提交内容与本批证据不匹配。')
        row[key] = value


def read_submission(path):
    if isinstance(path, dict):  # Validated through the same guard as file/stdin submissions.
        return path
    if path == '-':
        raw = sys.stdin.read(2 * 1024 * 1024 + 1)
        if len(raw) > 2 * 1024 * 1024:
            raise ValueError('提交内容过大。')
        try:
            payload = json.loads(raw)
        except ValueError as exc:
            raise ValueError('需要有效的 JSON 对象。') from exc
    else:
        payload = journal.load(path) if path else {}
    if not isinstance(payload,dict):
        raise ValueError('需要 JSON 对象。')

    return payload


def submit(state, number, path, inspect, *, observe=None):
    key = state.get('claim',{}).get('requirement')
    if not state.get('begun') or (key=='finish') != (path is None):
        raise ValueError('请先开始本批复核。仅 finish 无需提交文件。')
    payload = read_submission(path)
    if observe and key != 'finish':
        observe(payload)
    digest = events.digest(payload)

    # The command's run and batch flags alone cannot distinguish a prior decision file.
    if path and state.get('independent_review') is True:
        if payload.pop('review_token', None) != state['begun'][:16]:
            raise ValueError('请重新查看本批证据，独立判断，并在新 JSON 顶层填写本批 curation-begin 返回的 review_token。')

    reuse_plan = payload.get('reuse_events') is True

    # Each writer calls this after acquiring its normal operation lock, before any mutation.
    def guard():
        task, mapping, fields, stamp = resolve(state,number,inspect)
        if stamp != state.get('begun') or key != task['requirement']:
            raise ValueError('本批证据已改变，请重新查看。')
        if key == 'photos':
            check_photos(payload,mapping)
        elif key == 'events':
            supply(payload,inventory=fields['inventory'])
            reuse = payload.get('reuse_events')
            bind_clips(payload, fields, state.get('unavailable_clips', []))
            if reuse:
                return
            for event in payload['events']:
                if not event.get('summary','').strip() or not (event.get('daily') or event.get('idea','').strip()):
                    raise ValueError('请补充事件摘要与主题。')
                if 'cover_number' in event:
                    supply(event,cover=mapping[event.pop('cover_number')])
                for scene in event['scenes']:
                    if not scene.get('advice','').strip():
                        raise ValueError('请补充场景建议。')
                    numbers = scene.pop('numbers')
                    if not all(type(n) is int for n in numbers):
                        raise ValueError('请使用本次事件清单中的编号。')
                    supply(scene,ids=[mapping[n] for n in numbers])
        elif key == 'live_review':
            seen = set()
            for row in payload['items']:
                n = row.pop('number')
                if type(n) is not int or n in seen or n not in mapping:
                    raise ValueError('请按本批实况序号提交。')
                seen.add(n)
                supply(row,id=mapping[n],key=fields['keys'][n-1])
            if seen != set(mapping):
                raise ValueError('请核对所有实况素材。')
        elif key == 'video':
            if set(payload) != {'decision', 'selection', 'overview'} or not all(
                    isinstance(payload[k], dict) for k in ('decision', 'selection', 'overview')):
                raise ValueError('综合复核须包含 decision、selection 与 overview 对象。')
            supply(payload['decision'], id=mapping[1], sha256=fields['sha256'], key=fields['key'])
            supply(payload['selection'], id=mapping[1], sha256=fields['sha256'], key=fields['key'],
                   context_key=fields['context_key'])
            supply(payload['overview'], id=mapping[1], context=fields['context_key'])
        elif key in ('visual','selection','overview'):
            field = {'visual':'decisions','selection':'context_reviews','overview':'items'}[key]
            row, = payload[field]
            supply(row,id=mapping[1])
            if key=='overview':
                supply(payload,revision=fields['revision'])
                supply(row,context=fields['context_key'])
            else:
                supply(row,sha256=fields['sha256'],key=fields['key'])
                if key=='selection':
                    supply(row,context_key=fields['context_key'])

    if key == 'finish':
        # An interactive reviewer saves one or more pages via apply-review, then
        # uses the original batch number to run local validation. This path never
        # sends evidence. Measured requests still require the exact page in resolve.
        def local_finish():
            pending = inspect(state)
            checks = pending.get('finish')
            if (state.get('claimed') != number or not isinstance(checks, dict)
                    or control.instruction(state)['next_action'].get('requirement') != 'finish'
                    or checks['groups'] or checks['edges']):
                raise ValueError('请先核对本轮照片及所有相似组。')
        workflow.finish(guard=local_finish)
    elif key == 'events':
        with operations.exclusive(vr.HERE):
            guard()
            data = journal.load(vr.PHOTO_STATE)
            media, _ = events.catalog(data)
            if not reuse_plan:
                events.check_boundaries(payload, media, data.get('groups', []))
            events.save_plan(data,media,payload,
                             rechecked=bool(state['claim'].get('recheck')))
    else:
        if key=='visual' and set(payload)!={'decisions'}:
            raise ValueError('仅提交本条视频的画面判断。')
        writer = {'photos':merge_review.merge,'video':context.apply_unified,'visual':vr.apply_visual_review,
                  'live_review':context.review_live,'selection':context.apply,'overview':context.overview}[key]
        writer(payload,guard=guard)
    return digest
