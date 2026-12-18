"""Bind numbered judgments to one outstanding claim under the existing writer locks."""
import time

import curation_control as control
import event_desk as events
import journal
import merge_review
import operations
import video_context as context
import video_review as vr
import workflow


def selection_status(item, entry):
    old = item.get('discovery', {})
    protected = bool(old.get('owner_edited') or old.get('trims') or old.get('feedback_override')
                     or item.get('save_excerpts') or item.get('feedback_text'))
    saved = (old.get('key') == entry['plan'] and old.get('context_key') == entry['key']
             and bool(old.get('retention', {}).get('reason')))
    return saved, protected


def video_task(key, item, entry, audio):
    """Describe evidence and one submission. No paths to originals, notes or transcripts."""
    clip = dict(id=item['id'], duration=item['analysis']['duration'],
                audio_enabled=bool(audio and entry.get('audio')))
    if key == 'visual':
        clip.update(grid=['video-grids'], index='video-grids/index.json')
        shape = dict(decisions=[dict(recommendation='keep or review', event='title',
                     reason='time and visible evidence', highlight='object with frame evidence or null',
                     highlight_note='why this highlight or none')])
    elif key == 'selection':
        clip.update(grid=['video-grids','--retention'], index='video-retention/index.json',
                    detail=['video-context','detail',item['id'],'START','END'])
        if clip['audio_enabled']:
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


def resolve(state, number, inspect, *, describe=False):
    pending = inspect(state)
    key = control.instruction(state)['next_action'].get('requirement')
    claim = state.get('claim')
    if not key or not claim or number != state.get('claimed'):
        raise ValueError('本批已改变，请用 curation-step 核对当前任务。')
    task = control.next_batch(vr.HERE, pending, key)
    ids = task.get('ids', [])
    if claim != dict(requirement=key, ids=ids):
        raise ValueError('待核对的素材已改变，请重新领取任务。')
    numbers = [c['number'] for c in task.get('cells', [])] or list(range(1,len(ids)+1))
    fields = {}
    if key == 'events':
        data = journal.load(vr.PHOTO_STATE)
        media, _ = events.catalog(data)
        ids = sorted(media, key=lambda i: events.order(media,i))
        numbers = list(range(1,len(ids)+1))
        fields['inventory'] = events.digest(media)
        groups = {i:n for n,g in enumerate(data.get('groups',[]),1) for i in g}
        task['items'] = [dict(number=n, group=groups.get(i), **{k:v for k,v in media[i].items() if k!='sha'})
                         for n,i in zip(numbers,ids)]
    elif key in ('visual','selection','overview'):
        view = vr.read()
        item = next(i for i in view['items'] if i['id']==ids[0])
        if not vr.source_current(item):
            raise ValueError('视频已改变或不可用，请重新核对素材。')
        entry = context._context(item)
        if describe:
            task.update(video_task(key, item, entry, state['audio']))
        fields = dict(sha256=item['sha256'], key=entry['plan'], context_key=entry['key'],
                      revision=view['revision'])
    elif key == 'live_review':
        pairs = {p[0]['id']:p for p in context._pairs(journal.load(vr.PHOTO_STATE))}
        fields['keys'] = [context._cached_live(pairs[i])['key'] for i in ids]
    elif key == 'photos':
        photos = {i['id']:i for i in journal.load(vr.PHOTO_STATE)['items']}
        if any(not vr.source_current(photos[i]) for i in ids):
            raise ValueError('原片已改变或不可用，请重新核对素材。')
        fields['sources'] = [photos[i].get('sha256') for i in ids]
        # The numbered index can survive replacement of the image being inspected.
        fields['grid'] = journal.digest(task['artifact'])
    stamp = events.digest([state['run'], number, key, numbers, ids, fields])
    return task, dict(zip(numbers,ids)), fields, stamp


def begin(state, number, inspect, report, step, focus, criterion):
    task, mapping, _, stamp = resolve(state,number,inspect,describe=True)
    keys = task.get('ids', [])
    if focus:
        focus = [mapping[int(n)] for n in focus]
    photo = clip = None
    if keys and state.get('desk','events') == 'events':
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
    if state.get('independent_review') is True and task['requirement'] != 'finish':
        task['review_token'] = stamp[:16]
        if 'submission_shape' in task:
            task['submission_shape']['review_token'] = task['review_token']
        task['instruction'] += (' Reinspect this batch independently. Never reuse prior decision files. '
                                'Include review_token as a top-level JSON string in the new file.')
    return dict(run=state['run'], number=number, requirement=task['requirement'],
                numbers=list(mapping), may_finish=False,
                **{k:task[k] for k in ('artifact','items','guide','instruction','review_token','video','submission_shape') if k in task})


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


def submit(state, number, path, inspect):
    key = state.get('claim',{}).get('requirement')
    if not state.get('begun') or (key=='finish') != (path is None):
        raise ValueError('请先开始本批复核。仅 finish 无需提交文件。')
    payload = journal.load(path) if path else {}
    if not isinstance(payload,dict):
        raise ValueError('需要 JSON 对象。')

    # The command's run and batch flags alone cannot distinguish a prior decision file.
    if path and state.get('independent_review') is True:
        if payload.pop('review_token', None) != state['begun'][:16]:
            raise ValueError('请重新查看本批证据，独立判断，并在新 JSON 顶层填写本批 curation-begin 返回的 review_token。')

    # Each writer calls this after acquiring its normal operation lock, before any mutation.
    def guard():
        task, mapping, fields, stamp = resolve(state,number,inspect)
        if stamp != state.get('begun') or key != task['requirement']:
            raise ValueError('本批证据已改变，请重新查看。')
        if key == 'photos':
            check_photos(payload,mapping)
        elif key == 'events':
            supply(payload,inventory=fields['inventory'])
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
        workflow.finish(guard=guard)
    elif key == 'events':
        with operations.exclusive(vr.HERE):
            guard()
            data = journal.load(vr.PHOTO_STATE)
            events.save_plan(data,events.catalog(data)[0],payload)
    else:
        if key=='visual' and set(payload)!={'decisions'}:
            raise ValueError('仅提交本条视频的画面判断。')
        writer = {'photos':merge_review.merge,'visual':vr.apply_visual_review,
                  'live_review':context.review_live,'selection':context.apply,'overview':context.overview}[key]
        writer(payload,guard=guard)
