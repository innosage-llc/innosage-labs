"""Owner annotations and narrowly scoped, reviewable assistant proposals."""
import argparse
import hashlib
import json
import math
import re
import subprocess
import uuid

import journal
import operations
import reconcile
from platform_io import Path, is_link, STATE_FILENAME

HERE = Path(__file__).resolve().parent
TAGS = ('accurate', 'love', 'incorrect', 'missed', 'prefer', 'timing', 'other')
LABELS = {'keep': '建议保留', 'discard': '建议淘汰', 'review': '待确认'}
CATEGORIES = dict(expression='表情', interaction='互动', memory='纪念', scenery='光影与风景', action='动作')
DISCOVERY_KINDS = dict(visual='视觉', emotion='情感', memory='记忆', narrative='叙事', speech='对白', ambient='环境声', screen='录屏', manual='手动添加')
STALE = '素材或判断已更改，请重新定位后批注。'


def fingerprint(data):
    return hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()


def check(condition, message='反馈参数无效'):
    if not condition:
        raise ValueError(message)


def text(value, limit=280, required=True):
    check(isinstance(value, str) and len(value) <= limit and (value.strip() or not required),
          f'请使用 {limit} 字以内的有效说明')
    return value.strip()


def anchor_for(value, duration):
    check(isinstance(value, dict) and set(value) <= {'at', 'end', 'x', 'y'})
    check(all(type(n) in (int, float) and math.isfinite(n) for n in value.values()))
    if 'x' in value or 'y' in value:
        check(all(0 <= value.get(k, -1) <= 1 for k in ('x', 'y')), '画面坐标无效')
        check(not duration or 'at' in value, '视频标记需要时间点')
    if 'at' in value or 'end' in value:
        check(duration and 0 <= value.get('at', -1) < value.get('end', duration) <= duration,
              '时间点或区间不在视频内')
    return value


def describe(segment):
    if not segment:
        return '未标高光'
    label = ' · '.join(filter(None, [CATEGORIES.get(segment.get('kind')),
                                     segment.get('label'), segment.get('reason')]))
    return f"{segment['at']:.2f}–{segment['end']:.2f} 秒 · {label}"


def discovery_picks(item):
    review = item.get('discovery', {})
    if not review or review.get('key') != item.get('segment_plan', {}).get('key'):
        return {}
    return {'discovery:' + p['id']: p for p in review['picks']}


def describe_pick(pick):
    return (f"{pick['at']:.3f}–{pick['end']:.3f} 秒 · {DISCOVERY_KINDS[pick['kind']]} · "
            f"{pick['reason']} · 用途：{pick['use']}")


def values(item):
    if 'analysis' not in item:
        return {'reason': item.get('reason', ''),
                'recommendation': {True: '建议保留', False: '建议淘汰', None: '尚未分析'}[item.get('recommendation')]}
    review = item.get('visual_review', {})
    return {'reason': review.get('reason', item.get('reason', '')),
            'recommendation': LABELS[review.get('recommendation', item['recommendation'])],
            'representative': describe(item['segments']['representative']),
            'highlight': describe(item['segments']['highlight']),
            **{field: describe_pick(p) for field, p in discovery_picks(item).items()}}


def source(item, verify=False):
    path = Path(item['path'])
    check(path.is_relative_to(HERE.parent) and '..' not in path.parts and not is_link(path), STALE)
    journal.check_parents(path)
    stat = path.stat()
    check(path.is_file() and stat.st_size == item['size'] and
          stat.st_mtime_ns == item.get('mtime_ns', stat.st_mtime_ns), STALE)
    if verify:
        check(journal.digest(path) == item['sha256'], STALE)


def still_available(item):
    # Live Photo fallback covers describe the motion clip, not the still.
    preview = HERE / 'previews' / (item['id'] + '.jpg')
    return (bool(item.get('preview')) and item.get('live_cover_source') != 'video'
            and not is_link(preview) and preview.is_file())


def identity(item):
    return fingerprint([str(HERE), item['id'], item['sha256'], item.get('source_revision'),
                        item.get('segment_plan', {}).get('key')])


def field_keys(item):
    records = {**item.get('segments', {}), **discovery_picks(item)}
    return {field: fingerprint(records.get(field, label))
            for field, label in values(item).items()}


def load():
    # The thread and any accepted correction share one atomic state-file replace.
    mixed = (HERE / STATE_FILENAME).exists()
    path = HERE / (STATE_FILENAME if mixed else 'video-review.json')
    journal.check_parents(path)
    check(not is_link(path) and not is_link(path.with_name(path.name + '.tmp')))
    state = journal.load(path) if path.is_file() else {}
    items = {}
    if mixed and state.get('status') in ('awaiting_visual_review', 'adjusting') and not state.get('current_round'):
        items = {i['id']: i for i in state['items'] if i['kind'] == 'photo' and i.get('sha256')}
        # Use the actual writable records. The installed CLI has a different CACHE root.
        videos = {}
        if 'video_review' in state:
            import video_review
            videos = video_review.mixed_view(state, verify=False)
    else:
        videos = {} if mixed or state.get('round') else state
    if videos.get('status') == 'review':
        items.update((i['id'], i) for i in videos['items'] if i.get('analysis') and i.get('segment_plan'))
    targets = {}
    for uid, item in items.items():
        if not re.fullmatch('[a-f0-9]{20}', uid) or not re.fullmatch('[a-f0-9]{64}', item['sha256']):
            continue
        try:
            source(item)
            if 'analysis' in item:
                import video_segments
                folder = HERE / 'video-preview' / item['sha256']
                stamp = video_segments.fingerprint_for(folder, item['analysis']['duration'], item['sha256'])
                plan = item['segment_plan']
                check(video_segments.plan_key(plan, stamp) == plan['key'], STALE)
        except (ValueError, OSError, RuntimeError):
            continue
        is_video = 'analysis' in item
        fields = values(item)
        targets[uid] = dict(id=uid, name=Path(item['path']).name, kind='video' if is_video else 'photo',
                            duration=item['analysis']['duration'] if is_video else 0,
                            playable=is_video or still_available(item), fields=fields,
                            identity=identity(item), keys=field_keys(item),
                            token=fingerprint([identity(item), field_keys(item)]))
    return path, state, items, targets


def current(thread, targets):
    if any(targets.get(uid, {}).get('identity') != key for uid, key in thread['binding'].items()):
        return False
    # Another thread may legitimately change a different field on the same file.
    field = thread.get('proposed_field', thread['field'])
    keys = targets[thread['media_id']]['keys']
    return field == 'media' or (field in keys and keys[field] == thread['basis'].get(field))


def locked(state):
    return bool(state.get('current_round') or state.get('round'))


def photo_effect(item, state, keep):
    """Describe filing outcomes without changing any choices or starting a move."""
    def outcome(selected):
        if item.get('user_hold'):
            return '待复核，原位保留'
        photo = dict(item, selection=selected)
        unified = state.get('archive_layout') == 'unified-v1'
        folder = reconcile.archive_folder if unified else lambda category: category
        category = reconcile.photo_category(photo, unified or state.get('archive_kept_photos', False))
        result = '移入「' + folder(category) + '」' if category else '原位保留'
        if item.get('paired_id'):
            motion = folder(reconcile.live_category(photo, category)) if category else None
            result += '，实况附件' + ('移入「' + motion + '」' if motion else '原位保留')
        return result

    selected = item.get('selection', True)
    protected = bool(item.get('user_modified') or item.get('user_hold'))
    basis = [identity(item), selected, protected, item.get('user_hold'), item.get('live_mode'),
             item.get('paired_id'), state.get('archive_layout'), state.get('archive_kept_photos'), keep]
    return dict(token=fingerprint(basis), current=outcome(selected), protected=protected,
                alternative=outcome(keep) if selected != keep and not protected else None)


def public(thread, targets, state, items):
    result = {k: v for k, v in thread.items() if k not in ('binding', 'basis', 'change')}
    result['locked'] = locked(state)
    result['stale'] = not result['locked'] and not current(thread, targets)
    if (result['locked'] or result['stale']) and result['status'] != 'resolved':
        result['status'] = 'blocked'
    if (result['status'] == 'needs_review' and thread['kind'] == 'photo'
            and thread.get('proposed_field') == 'recommendation'):
        result['effect'] = photo_effect(items[thread['media_id']], state, thread['change']['value'] == 'keep')
    return result


def inbox():
    _, state, items, targets = load()
    return dict(locked=locked(state), targets=[{k: v for k, v in t.items() if k not in ('identity', 'keys')} for t in targets.values()],
                items=[public(t, targets, state, items) for t in reversed(state.get('feedback_threads', []))])


def require_current(thread, targets, items):
    check(current(thread, targets), STALE)
    for uid in thread['binding']:
        source(items[uid], verify=True)


def record(thread, action, status):
    thread['status'] = status
    thread['version'] += 1
    entry = {k: thread[k] for k in ('reply', 'before', 'after', 'proposed_anchor', 'outcome') if thread.get(k)}
    thread['history'].append(dict(entry, action=action, at=journal.stamp()))


def create(payload, targets):
    t = targets.get(payload['media_id'])
    check(t and payload['token'] == t['token'], STALE)
    tag, field = payload['tag'], payload['field']
    check(tag in TAGS and (field == 'media' or field in t['fields']))
    note = text(payload.get('note', ''), 1200, tag == 'other')
    anchor = anchor_for(payload.get('anchor', {}), t['duration'])
    binding = {t['id']: t['identity']}
    peer_id = payload.get('peer_id')
    if tag == 'prefer':
        peer = targets.get(peer_id)
        check(peer and peer_id != t['id'] and peer['kind'] == t['kind']
              and payload.get('peer_token') == peer['token'], '请选择另一份同类型素材进行对比')
        binding[peer_id] = peer['identity']
    else:
        check(not peer_id)
    return dict(id=uuid.uuid4().hex, version=0, created_at=journal.stamp(), history=[],
                kind=t['kind'], media_id=t['id'], name=t['name'], tag=tag, field=field,
                peer_id=peer_id, binding=binding, basis=t['keys'], anchor=anchor, note=note,
                before=t['fields'].get(field, t['fields']['reason']), after='', reply='')


def thread_for(state, identifier):
    thread = next((t for t in state.get('feedback_threads', []) if t['id'] == identifier), None)
    check(thread, '找不到这条批注')
    return thread


def mutate(payload, *, agent=False):
    """CLI can stage or block. Only the workbench can dispose of proposals."""
    action = payload['action']
    check(action in (('apply', 'block') if agent else ('create', 'accept', 'reject', 'reopen')))
    with operations.exclusive(HERE):
        path, state, items, targets = load()
        check(not locked(state), '本轮整理期间批注暂时只读，还原文件后可继续处理')
        if action == 'create':
            thread = create(payload, targets)
            require_current(thread, targets, items)
            state.setdefault('feedback_threads', []).append(thread)
            record(thread, action, 'open')
        else:
            thread = thread_for(state, payload['id'])
            check(type(payload.get('version')) is int and payload['version'] == thread['version'],
                  '反馈已有更新，请刷新后再试。')
            require_current(thread, targets, items)
            item = items[thread['media_id']]
            if agent:
                check(thread['status'] == 'open', '只处理待处理的反馈')
                thread['reply'] = text(payload['reply'], 600)
                if action == 'block':
                    check('change' not in payload)
                    record(thread, action, 'blocked')
                else:
                    stage(thread, item, payload.get('change'))
                    record(thread, action, 'needs_review')
            elif action == 'accept':
                check(thread['status'] == 'needs_review')
                if thread.get('change'):
                    accept(thread, item, state, payload)
                    thread['basis'] = field_keys(item)
                record(thread, action, 'resolved')
            else:
                check(thread['status'] in (('blocked', 'resolved') if action == 'reopen' else ('needs_review',)))
                record(thread, action, 'open')
                for key in ('change', 'proposed_anchor', 'proposed_field', 'outcome'):
                    thread.pop(key, None)
                thread.update(reply='', after='', before=values(item).get(thread['field'], values(item)['reason']))
        journal.save(path, state)
        return {k: thread[k] for k in ('id', 'version', 'status')}


def media_proof(thread, item, *, peer=False, focus=None, cached_only=False):
    import feedback_evidence
    import video_segments
    """Only the referenced preview is eligible. A sheet never changes the normal plan."""
    uid = item['id']
    check(uid in thread['binding'] and re.fullmatch('[a-f0-9]{20}', uid))
    if 'analysis' not in item:
        preview = HERE / 'previews' / (uid + '.jpg')
        journal.check_parents(preview)
        check(still_available(item) and not item.get('analysis_unavailable'), '原照片不可评，不能用替代封面判断')
        return {'image': str(preview)}
    duration = item['analysis']['duration']
    video = HERE / 'video-preview' / item['sha256'] / 'play.mp4'
    plan = item['segment_plan']
    key = video_segments.plan_key(plan, video_segments.fingerprint_for(video.parent, duration, item['sha256']))
    check(key == plan['key'], STALE)
    marked = {} if peer else thread['anchor']
    if focus is None:
        if 'at' in marked:
            focus = marked
        else:
            fields = item['segments']
            region = None if peer else discovery_picks(item).get(thread['field'])
            if not region:
                region = (fields.get('highlight') if thread['field'] == 'highlight' else None) or fields['representative']
            focus = {k: region[k] for k in ('at', 'end')}
    anchor_for(focus, duration)
    check('at' in focus, '请选择复核时间')
    if 'at' in marked:
        check(marked['at'] <= focus['at'] and focus.get('end', focus['at']) <= marked.get('end', marked['at']),
              '复核范围应在批注区间内')
    folder = HERE / 'feedback-evidence'
    check(not is_link(folder))
    folder.mkdir(exist_ok=True, mode=0o700)
    cache = fingerprint([thread['id'], uid, key, focus])
    sheet, index = folder / (cache + '.jpg'), folder / (cache + '.json')
    check(not any(is_link(p) for p in (sheet, index, index.with_suffix('.json.tmp'))))
    if sheet.is_file() and index.is_file():
        info = journal.load(index)
        if info['cache'] == cache and journal.digest(sheet) == info['digest']:
            return dict(info, image=str(sheet))
    check(not cached_only, '请先提取并核对本条批注的复核图')
    proof = feedback_evidence.build(video, duration, focus, sheet)
    info = dict(proof, digest=journal.digest(sheet), cache=cache, focus=focus)
    journal.save(index, info)
    return dict(info, image=str(sheet))


TIMING_KEYS = {'at', 'end', 'frames', 'focus', 'evidence'}


def proof_times(thread, item, value, *, highlight=False):
    import feedback_evidence
    proof = media_proof(thread, item, focus=value.get('focus'), cached_only=True)
    check(value.get('evidence') == fingerprint({k: v for k, v in proof.items() if k != 'image'}),
          '复核图已变化，请重新确认画面')
    at, end = value['at'], value['end']
    times = feedback_evidence.validate(proof, at, end, value['frames'], highlight=highlight)
    check(end <= item['analysis']['duration'])
    if 'at' in thread['anchor']:
        a = thread['anchor']
        overlaps = at < a['end'] and end > a['at'] if 'end' in a else at <= a['at'] < end
        check(overlaps, '候选必须覆盖批注位置')
    return times


def segment(thread, item, field, value):
    import video_segments
    check(isinstance(value, dict))
    highlight = field == 'highlight'
    allowed = TIMING_KEYS | ({'kind', 'reason', 'phases'} if highlight else {'label'})
    check(set(value) <= allowed)
    times = proof_times(thread, item, value, highlight=highlight)
    result = dict(at=value['at'], end=value['end'], source='visual', frames=value['frames'],
                  id='F' + fingerprint([thread['id'], value])[:16])
    if highlight:
        phases = value['phases']
        check(value['kind'] in video_segments.KINDS and isinstance(phases, list) and len(phases) == 3)
        result.update(kind=value['kind'], reason=text(value['reason'], 70), label=text(phases[1], 40),
                      phases=[dict(at=t, label=text(label, 40)) for t, label in zip(times, phases)])
    else:
        result.update(label=text(value['label'], 85), poster_at=times[0])
    return result


def revise_pick(thread, item, field, value):
    check(isinstance(value, dict) and value and set(value) <= TIMING_KEYS | {'kind', 'reason', 'use'})
    picks = discovery_picks(item)
    revised = dict(picks[field])
    if 'kind' in value:
        check(value['kind'] in DISCOVERY_KINDS and value['kind'] != 'manual' and not revised.get('manual')
              and (value['kind'] not in ('speech','ambient','screen') or value['kind'] in revised.get('sources', [])))
        revised['kind'] = value['kind']
    for key, limit in [('reason', 100), ('use', 50)]:
        if key in value:
            revised[key] = text(value[key], limit)
    motion = revised['kind'] in ('narrative', 'emotion')
    if TIMING_KEYS.intersection(value):
        check(not item['discovery'].get('trims'), '这条视频有手动调整的区间，请先在播放器中恢复推荐，再修改建议时间。')
        # New comparisons reuse the three-frame chronological evidence check.
        times = proof_times(thread, item, value, highlight=motion)
        at, end = value['at'], value['end']
        check(all(end <= p['at'] or at >= p['end'] for k, p in picks.items() if k != field),
              '建议区间不能与其他值得留下的片段重叠')
        revised.update(at=at, end=end, frames=value['frames'], times=times)
    if motion:
        check(len(set(revised['times'])) >= 3, '动作与表情变化需要三帧前后对照')
    return revised


def stage(thread, item, change):
    # Acknowledging positive feedback needs no mutation of a media decision.
    if change is None:
        thread['after'] = '保留原判断'
        return
    check(isinstance(change, dict) and set(change) == {'field', 'value'})
    field, value = change['field'], change['value']
    fields = values(item)
    check(field in fields and thread['field'] in ('media', field), '只能修改这条批注指向的判断')
    check(field_keys(item)[field] == thread['basis'].get(field), STALE)
    thread['before'] = fields[field]
    if 'analysis' not in item:
        check(still_available(item) and not item.get('analysis_unavailable'), '原照片尚不可评，请说明需补充的证据')
    if field == 'reason':
        after = text(value)
    elif field == 'recommendation':
        check(value in (('keep', 'review') if 'analysis' in item else ('keep', 'discard')))
        after = LABELS[value]
    elif field.startswith('discovery:'):
        revised = revise_pick(thread, item, field, value)
        after = describe_pick(revised)
        if 'at' in value:
            thread['proposed_anchor'] = {'at': revised['at'], 'end': revised['end']}
    elif field == 'highlight' and value is None:
        check(item['segments']['highlight'], '没有可以移除的高光')
        after = describe(None)
    else:
        s = segment(thread, item, field, value)
        after = describe(s)
        thread['proposed_anchor'] = {'at': s['at'], 'end': s['end']}
    check(thread['before'] != after, '没有变化，请直接回复或提出不同的建议')
    thread.update(after=after, change=change, proposed_field=field)


def accept(thread, item, state, payload):
    field, value = thread['change']['field'], thread['change']['value']
    if 'analysis' not in item:
        check(still_available(item) and not item.get('analysis_unavailable'), '原照片预览已不可用')
        if field == 'recommendation':
            keep = value == 'keep'
            effect = photo_effect(item, state, keep)
            check(payload.get('decision_token') == effect['token'], '勾选状态或整理设置已变化，请重新打开此条反馈')
            choice = payload.get('choice')
            if effect['alternative']:
                check(choice in ('sync', 'preserve'), '请确认是否同步调整照片勾选')
                item.update(selection=keep if choice == 'sync' else item['selection'], user_modified=True)
            else:
                check(choice is None, '请保留已有的勾选和待复核状态')
            item[field] = keep
            thread['outcome'] = effect['alternative'] if choice == 'sync' else effect['current']
        else:
            item[field] = text(value)
        item['feedback_fields'] = sorted(set(item.get('feedback_fields', [])) | {field})
        return
    # Do not replay an older pick snapshot over an accepted correction.
    item.get('discovery', {}).pop('undo', None)
    # Keep an independent per-file decision even for a duplicate of this clip.
    if field.startswith('discovery:'):
        pick = discovery_picks(item)[field]
        pick.update(revise_pick(thread, item, field, value))
        item['discovery']['feedback_override'] = True
        if 'retention' in item['discovery']:
            item['discovery']['retention'] = dict(mode='review', reason='片段已按批注调整，请重新核对整段和精选。')
    elif field in ('reason', 'recommendation'):
        review = item.setdefault('visual_review', {})
        review[field] = value if field == 'recommendation' else text(value)
        item['feedback_text'] = True
    else:
        s = segment(thread, item, field, value) if value is not None else None
        ranges = item['segments']
        ranges.update({field: s}, review_key=item['segment_plan']['key'], feedback_override=True)
        if field == 'representative':
            import video_review
            video_review.poster(item)
        else:
            import video_segments
            ranges['assessment'] = dict(rubric=video_segments.RUBRIC, outcome='confirmed' if s else 'not_selected',
                                        available=[], times=[p['at'] for p in s['phases']] if s else [],
                                        note=thread['reply'], complete=[s['id']] if s else [])
    videos = state.get('video_review', state)
    videos['revision'] += 1
    if videos is not state and not field.startswith('discovery:'):
        videos['reviewed'] = False


def query(args):
    _, state, items, targets = load()
    if args.operation == 'list':
        rows = [public(t, targets, state, items) for t in state.get('feedback_threads', [])]
        return [{k: r.get(k) for k in ('id', 'version', 'status', 'kind', 'field', 'tag', 'anchor', 'note', 'stale', 'locked')}
                for r in rows if args.status == 'all' or r['status'] == args.status]
    thread = thread_for(state, args.id)
    details = public(thread, targets, state, items)
    if args.operation == 'inspect':
        details.pop('name', None)
        if not details['stale'] and not details['locked']:
            details['judgments'] = {uid: targets[uid]['fields'] for uid in thread['binding']}
        return details
    check(not details['locked'], '本轮整理期间批注暂时只读，还原文件后可继续处理')
    require_current(thread, targets, items)
    check(thread['status'] == 'open', '只为待处理批注补看画面')
    uid = thread['peer_id'] if args.peer else thread['media_id']
    check(uid in thread['binding'])
    focus = {k: v for k, v in {'at': args.at, 'end': args.end}.items() if v is not None}
    proof = media_proof(thread, items[uid], peer=args.peer, focus=focus or None)
    return dict(proof, evidence=fingerprint({k: v for k, v in proof.items() if k != 'image'}))


def main(runtime=HERE, argv=None):
    global HERE
    HERE = runtime
    parser = argparse.ArgumentParser(description=__doc__)
    subs = parser.add_subparsers(dest='operation', required=True)
    subs.add_parser('list').add_argument('--status', default='open',
                                         choices=['all', 'open', 'needs_review', 'blocked', 'resolved'])
    subs.add_parser('inspect').add_argument('id')
    proof = subs.add_parser('evidence')
    proof.add_argument('id')
    proof.add_argument('--at', type=float)
    proof.add_argument('--end', type=float)
    proof.add_argument('--peer', action='store_true')
    for action in ('apply', 'block'):
        subs.add_parser(action).add_argument('file', type=Path)
    args = parser.parse_args(argv)
    try:
        if args.operation in ('apply', 'block'):
            payload = journal.load(args.file)
            check(isinstance(payload, dict) and set(payload) <= {'id', 'version', 'reply', 'change'})
            result = mutate(dict(payload, action=args.operation), agent=True)
        else:
            result = query(args)
        print(json.dumps(result, ensure_ascii=False))
    except (ValueError, RuntimeError, KeyError, OSError, TypeError, OverflowError, subprocess.SubprocessError) as exc:
        parser.exit(1, json.dumps({'error': str(exc) if isinstance(exc, ValueError) else
                                   '核对批注、素材与参数后再试。'}, ensure_ascii=False) + '\n')


if __name__ == '__main__':
    main()
