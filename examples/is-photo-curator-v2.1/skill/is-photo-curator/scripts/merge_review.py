"""Merge only observed decisions into live state without overriding user edits."""
import hashlib
import json
import sys
import journal
import operations
from burst_gif import record_bursts
from platform_io import STATE_FILENAME, Path
from scan import capture_seconds

HERE = Path(__file__).resolve().parent
PHOTOS_PER_GRID = 16  # Match the 4 × 4 layout in grids.swift.
QUALITY = {'blur', 'exposure', 'composition', 'expression', 'occlusion', 'framing'}


def scene_boundaries(state, index):
    """List every boundary between reviewable photos in capture order."""
    items = {item['id']: item for item in state['items'] if item['kind'] == 'photo'}
    frames = [entry for entry in index if entry['id'] in items
              and not items[entry['id']].get('analysis_unavailable')]
    numbers = {entry['id']: entry['number'] for entry in frames}
    groups = {}
    for group in state['groups']:
        members = tuple(sorted(photo_id for photo_id in group if photo_id in numbers))
        for photo_id in members:
            groups[photo_id] = members

    def shot_time(entry):
        item = items[entry['id']]
        if item.get('time_source') == '文件名时间（备用）':
            return capture_seconds(item.get('display_time'))
        return capture_seconds(item.get('captured'))

    boundaries = []
    for left, right in zip(frames, frames[1:]):
        left_id, right_id = left['id'], right['id']
        left_group = groups.get(left_id, (left_id,))
        right_group = groups.get(right_id, (right_id,))
        if left_group == right_group:
            continue
        a, b = shot_time(left), shot_time(right)
        sheets = [(entry['number'] - 1) // PHOTOS_PER_GRID + 1 for entry in (left, right)]
        gap = int(abs(b - a)) if a is not None and b is not None else None
        revisions = [(i, items[i]['source_revision']) for i in (*left_group, *right_group)
                     if items[i].get('source_revision')]
        context = (left_id, right_id, left_group, right_group, revisions) if revisions else (left_id, right_id, left_group, right_group)
        boundaries.append({
            'numbers': [left['number'], right['number']],
            'sheets': sheets,
            'seconds_apart': gap,
            'scene_members': [sorted(numbers[i] for i in group) for group in (left_group, right_group)],
            'key': hashlib.sha256(json.dumps(context).encode()).hexdigest(),
        })
    return boundaries


def pending_scene_boundaries(state, index):
    recorded = state.get('scene_separations', {})
    return [{k: v for k, v in edge.items() if k != 'key'}
            for edge in scene_boundaries(state, index) if edge['key'] not in recorded]


def record_scene_separations(state, index, entries):
    boundaries = {tuple(edge['numbers']): edge['key'] for edge in scene_boundaries(state, index)}
    previous = state.get('scene_separations', {})
    records = {key: previous[key] for key in boundaries.values() if key in previous}
    for entry in entries:
        key = boundaries.get(tuple(entry['numbers']))
        reason = entry.get('reason')
        if not key or not isinstance(reason, str) or not reason.strip():
            raise ValueError('每条场景分界必须是当前相邻边界，并说明画面中可见的分组依据。')
        records[key] = reason.strip()
    state['scene_separations'] = records


def scene_memberships(state, index):
    numbers = {entry['id']: entry['number'] for entry in index}
    reviewable = {item['id']: item.get('sha256') for item in state['items'] if item['kind'] == 'photo'
                  and not item.get('analysis_unavailable') and item['id'] in numbers}
    groups = [sorted(reviewable.keys() & group) for group in state['groups']]
    return {tuple(sorted(numbers[i] for i in ids)): hashlib.sha256(
            json.dumps([(i, reviewable[i]) for i in ids]).encode()).hexdigest()
            for ids in groups if len(ids) > 1}


def pending_scene_groups(state, index):
    recorded = state.get('scene_coherence', {})
    return [list(numbers) for numbers, key in scene_memberships(state, index).items() if key not in recorded]


def record_scene_coherence(state, index, entries):
    groups = scene_memberships(state, index)
    previous = state.get('scene_coherence', {})
    records = {key: previous[key] for key in groups.values() if key in previous}
    for entry in entries:
        key = groups.get(tuple(sorted(entry['numbers'])))
        subject, continuity = entry.get('subject'), entry.get('continuity')
        if not key or not all(isinstance(value, str) and value.strip() for value in (subject, continuity)):
            raise ValueError('整组复核须列出当前所有成员，并说明主要对象及画面可见的延续依据。')
        records[key] = {'subject': subject.strip(), 'continuity': continuity.strip()}
    state['scene_coherence'] = records


def replace_scene_groups(manual, scenes, lookup, items, reviewed):
    """Place only explicitly confirmed members together, leaving other members separate."""
    assigned = set()
    replacements = []
    for numbers in scenes:
        ids = [lookup[n] for n in numbers]
        if (not ids or len(set(ids)) != len(ids) or assigned.intersection(ids)
                or any(items[i]['kind'] != 'photo' or items[i].get('analysis_unavailable') for i in ids)):
            raise ValueError('场景分组须使用互不重叠、已查看画面的照片编号。')
        assigned.update(ids)
        if len(ids) > 1:
            replacements.append(ids)
    reviewed.update(assigned)
    remaining = [[i for i in group if i not in assigned] for group in manual]
    return [group for group in remaining if len(group) > 1] + replacements


def merge(batch, *, guard=None):
    with operations.exclusive(HERE, wait=guard is not None):
        if guard:
            guard()
        state = journal.load(HERE / STATE_FILENAME)
        if state['status'] not in ('awaiting_visual_review', 'adjusting'):
            raise RuntimeError('只能在审核状态发布视觉判断。')
        index = journal.load(HERE / 'grids' / 'index.json')
        lookup = {v['number']: v['id'] for v in index}
        items = {x['id']: x for x in state['items']}
        reviewed = set(state.get('visually_reviewed', []))
        for entry in batch.get('decisions', []):
            for number in entry['numbers']:
                item = items[lookup[number]]
                if item['kind'] != 'photo' or (entry['keep'] is not None and type(entry['keep']) is not bool) or not entry['reason'].strip():
                    raise ValueError('视觉判断须对应照片，包含布尔选择或 null，以及具体理由。')
                previous = item.get('recommendation')
                if (previous is None and item.get('paired_id') and item['id'] not in reviewed
                        and item.get('selection') is True and not state.get('current_round')):
                    item['first_live_review'] = True
                new = entry['keep']
                protected = item.get('feedback_fields', ())
                if (('recommendation' in protected and previous != new)
                        or ('reason' in protected and item['reason'] != entry['reason'])):
                    raise ValueError(f'照片 {number} 已有采纳的反馈，请移出本批或在反馈箱中复核。')
                if new is not None and not item.get('user_modified') and not item.get('user_hold') and (previous is not None or item.get('selection') is True):
                    item['selection'] = new
                elif new is None and not item.get('user_modified') and not item.get('user_hold'):
                    item['selection'] = True
                item['recommendation'] = new
                item['reason'] = entry['reason']
                item['priority'] = entry.get('priority', False)
                if 'observations' in entry:
                    observations = entry['observations']
                    if (not isinstance(observations, list) or any(not isinstance(tag, str) or tag not in QUALITY for tag in observations)
                            or (new is None and observations)):
                        raise ValueError('画面观察必须来自已查看的照片，并使用审核协议中的标签。')
                    deduped = list(dict.fromkeys(observations))
                    if deduped:
                        item['observations'] = deduped
                    else:
                        item.pop('observations', None)
                else:
                    item.pop('observations', None)
                item['analysis_unavailable'] = new is None
                reviewed.add(item['id'])
        for entry in batch.get('unavailable', []):
            item = items[entry['id']]
            if item.get('feedback_fields'):
                raise ValueError('已采纳反馈的照片不能在批量复核时重置。')
            if item['kind'] != 'photo' or not entry['reason'].strip():
                raise ValueError('必须为无法分析的照片说明原因。')
            item.update(recommendation=None, reason=entry['reason'], analysis_unavailable=True)
            item.pop('observations', None)
            if not item.get('user_modified') and not item.get('user_hold'):
                item['selection'] = True
            reviewed.add(item['id'])
        screenshot_ids = [lookup[number] for number in batch.get('screenshots', [])]
        screenshot_ids.extend(batch.get('verified_screenshot_ids', []))
        for screenshot_id in screenshot_ids:
            item = items[screenshot_id]
            if item.get('feedback_fields'):
                raise ValueError('已采纳反馈的照片不能在批量复核时改为截图。')
            if item['kind'] not in ('photo', 'screenshot'):
                raise ValueError('截图确认仅可用于图像文件。')
            if item.get('paired_id'):
                raise ValueError('不能将已确认配对的实况静态照片标为截图。')
            item['kind'] = 'screenshot'
            item['reason'] = '画面为屏幕信息记录'
            reviewed.add(item['id'])
        manual = [[i for i in group if items[i]['kind'] == 'photo'] for group in state.get('manual_groups', [])]
        manual = [group for group in manual if len(group) > 1]
        for nums in batch.get('groups', []):
            ids = [lookup[n] for n in nums if items[lookup[n]]['kind'] == 'photo']
            if len(ids) > 1:
                merged = set(ids)
                overlaps = [g for g in manual if merged.intersection(g)]
                while overlaps:
                    for g in overlaps:
                        merged.update(g)
                        manual.remove(g)
                    overlaps = [g for g in manual if merged.intersection(g)]
                manual.append(list(merged))
        if batch.get('scene_groups'):
            manual = replace_scene_groups(manual, batch['scene_groups'], lookup, items, reviewed)
        state['visually_reviewed'] = sorted(reviewed)
        state['manual_groups'] = manual
        # A visually reviewed photo is placed only in its visually verified group.
        candidate_groups = state.setdefault('candidate_groups', state['groups'])
        groups = [[i for i in g if i not in reviewed] for g in candidate_groups]
        groups = [g for g in groups if len(g) > 1] + manual
        def key(i):
            x = items[i]
            return (x.get('display_time') or '9999', x['path'])
        state['groups'] = sorted([sorted(g, key=key) for g in groups], key=lambda g:key(g[0]))
        if batch.get('scene_separations') or 'scene_separations' in state:
            record_scene_separations(state, index, batch.get('scene_separations', []))
        if batch.get('scene_coherence') or 'scene_coherence' in state:
            record_scene_coherence(state, index, batch.get('scene_coherence', []))
        if batch.get('bursts') or 'bursts' in state:
            record_bursts(state, index, batch.get('bursts', []))
        if (batch.get('decisions') or batch.get('unavailable') or screenshot_ids
                or batch.get('groups') or batch.get('scene_groups')):
            state['analysis_complete'] = False
        journal.save(HERE / STATE_FILENAME, state)

if __name__ == '__main__':
    with open(sys.argv[1], encoding='utf-8') as f:
        merge(json.load(f))
