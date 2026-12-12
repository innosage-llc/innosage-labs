"""Review standalone videos or a photo workspace’s classified video subset."""
import hashlib
import json
import math
import os
import subprocess
import sys
import uuid

import journal
import operations
import reconcile
import scan
import video_analysis
import video_segments
from platform_io import ARCHIVE_FOLDERS, DISCARD_VIDEOS, STATE_FILENAME, Path, file_lock, is_link

HERE = Path(__file__).resolve().parent
STATE = HERE / 'video-review.json'
CACHE = HERE / 'video-preview'
PHOTO_STATE = HERE / STATE_FILENAME
EDITABLE = ('awaiting_visual_review', 'adjusting')


def guard_scope():
    root = HERE.parent
    if root.name != '独立视频':
        raise ValueError('请选择已分类的「独立视频」文件夹')
    guard_parent(root)


def guard_parent(root):
    for parent in (root, *root.parents):
        for dirname in ('.photo-curator', '.照片整理系统'):
            runtime = parent / dirname
            if any((runtime / name).exists() for name in ('scan-v4.json', 'scan-v3.json', 'scan.json')):
                raise ValueError('已有照片整理记录关联此目录。当前预览请使用独立测试副本。')


def mixed_sources(data):
    # A pre-existing archive keeps its old contract until restored.
    if data.get('current_round') and 'video_review' not in data and 'video_scope' not in data:
        return []
    return [item for item in data['items'] if item['kind'] == 'video' and not item.get('paired_id')]


def identities(items):
    return [(item['id'], item['path'], item.get('sha256')) for item in items]


def check_previews(view):
    """Hold stale choices in the view only. A rebuilt preview can recover the user's choice."""
    if view['status'] == 'review':
        for item in view['items']:
            if not item.get('analysis'):
                continue
            try:
                digest = item['sha256']
                directory = CACHE / digest
                stamp = video_segments.fingerprint_for(directory, item['analysis']['duration'], digest)
                plan = item.get('segment_plan')
                if (directory / 'play.mp4').is_file() and stamp[2] and (
                        not plan or video_segments.plan_key(plan, stamp) == plan.get('key')):
                    continue
            except (OSError, RuntimeError, KeyError, ValueError):
                pass
            item['preview_unavailable'] = True
    return view


def mixed_view(data, *, verify=True):
    sources = mixed_sources(data)
    review = data.get('video_review', {})
    stale = any(i.get('analysis') and not i.get('segment_plan') for i in review.get('items', []))
    if not sources or identities(sources) != identities(review.get('items', [])) or stale:
        return {'mixed': True, 'items': [], 'groups': [], 'revision': review.get('revision', 0),
                'status': 'unprepared' if sources and data['status'] in EDITABLE else 'unavailable'}
    view = dict(review, mixed=True, status='review' if data['status'] in EDITABLE else 'locked')
    if verify:
        view['items'] = [dict(item) for item in review['items']]
        check_previews(view)
    return view


def confirmation(data, *, view=None):
    """Bind the scope, choices and preview availability to what was shown."""
    sources = mixed_sources(data)
    if not sources:
        return None
    if view is None:
        view = mixed_view(data)
    choices = [effective(item) for item in view['items']]
    counts = {choice: choices.count(choice) for choice in ('keep', 'discard', 'review')}
    snapshot = json.dumps([{k: v for k, v in data.items() if k != 'feedback_threads'}, choices],
                          sort_keys=True).encode()
    return dict(counts, total=len(sources), ready=bool(view.get('reviewed')),
                can_archive='video_review' not in data, token=hashlib.sha256(snapshot).hexdigest())


def bind_choices(data, payload):
    view = mixed_view(data)
    summary = confirmation(data, view=view)
    scope = payload.get('scope')
    if not summary:
        if payload.get('mixed_token') or scope is not None:
            raise ValueError('视频范围已改变，请刷新后重新确认。')
        return
    if payload.get('mixed_token') != summary['token']:
        raise ValueError('素材或选择已变化，请刷新后重新确认。')
    sources = mixed_sources(data)
    if scope == 'photos':
        choices = ['review'] * len(sources)
    elif scope == 'archive' and summary['can_archive']:
        choices = ['keep'] * len(sources)
    elif scope == 'reviewed' and summary['ready']:
        choices = [effective(item) for item in view['items']]
    else:
        raise ValueError('请确认整理范围，或先完成视频复核。')
    data['video_scope'] = scope
    for source, choice in zip(sources, choices):
        source['video_choice'] = choice


def read(*, verify=True):
    if PHOTO_STATE.is_file():
        return mixed_view(journal.load(PHOTO_STATE), verify=verify)
    if not STATE.is_file():
        return {'status': 'unavailable', 'items': [], 'groups': [], 'revision': 0}
    state = journal.load(STATE)
    state.pop('feedback_threads', None)
    if state.get('round'):
        log = journal.load(round_file(state))
        state['locations'] = {op['source']: {
            'state': op['state'], 'current': op['destination'] if Path(op['destination']).is_file() else op['source'],
            'source_exists': Path(op['source']).is_file(), 'destination_exists': Path(op['destination']).is_file()
        } for op in log['operations']}
    return check_previews(state) if verify else state


def round_file(state):
    identifier = uuid.UUID(hex=state['round']).hex
    path = HERE / 'rounds' / (identifier + '.json')
    journal.check_parents(path)
    if is_link(path):
        raise ValueError('整理记录不能是链接')
    return path


def prepare():
    if PHOTO_STATE.is_file():
        return prepare_mixed()
    with operations.exclusive(HERE):
        guard_scope()
        previous = read()
        if previous.get('round'):
            raise ValueError('请先还原本轮视频整理，再重新分析')
        sources = []
        for path in sorted(HERE.parent.iterdir(), key=lambda entry: entry.name.casefold()):
            if path.suffix.lower() in scan.VIDEOS and not is_link(path) and path.is_file():
                identifier = hashlib.sha256(os.fsencode(str(path))).hexdigest()[:20]
                sources.append({'id': identifier, 'path': str(path)})
        state = analyze_sources(sources, previous)
        save_standalone(state)
        return state


def save_standalone(state):
    threads = journal.load(STATE).get('feedback_threads') if STATE.is_file() else None
    journal.save(STATE, dict(state, feedback_threads=threads) if threads else state)


def prepare_mixed():
    # Decode outside the photo lock. Re-read the latest choices before publishing.
    with file_lock(HERE / 'video-prepare.lock'):
        guard_parent(HERE.parent.parent)
        if STATE.exists():
            raise ValueError('目录已有单独的视频选片记录，请先核对工作区。')
        data = journal.load(PHOTO_STATE)
        sources = mixed_sources(data)
        if data['status'] not in EDITABLE or not sources:
            raise ValueError('当前没有可复核的独立视频。')
        previous = data.get('video_review', {'revision': 0})
        locations = {}
        if data.get('current_round'):
            log = Path(data['current_round'])
            if log.parent != HERE / 'rounds' or is_link(log):
                raise ValueError('整理记录路径异常')
            locations = {op['source']: op['destination'] for op in journal.load(log)['operations']
                         if op['state'] == 'moved'}
        state = analyze_sources(sources, previous, locations)
        with operations.exclusive(HERE):
            latest = journal.load(PHOTO_STATE)
            if (latest['status'] not in EDITABLE or latest.get('current_round') != data.get('current_round')
                    or identities(mixed_sources(latest)) != identities(sources)
                    or latest.get('video_review', {}).get('revision', 0) != previous['revision']):
                raise ValueError('选片记录已更改，请重新打开视频页。')
            if state['items'] == previous.get('items') and state['groups'] == previous.get('groups'):
                state['reviewed'] = previous.get('reviewed', False)
            latest['video_review'] = state
            journal.save(PHOTO_STATE, latest)
            return mixed_view(latest)


def analyze_sources(sources, previous, locations=None):
    old = {item['path']: item.get('pending_review', item) for item in previous.get('items', [])}
    items = []
    for source in sources:
        original = Path(source['path'])
        path = Path((locations or {}).get(str(original), str(original)))
        item = {'id': source['id'], 'name': original.name, 'path': str(original), 'recommendation': 'review',
                'reason': '建议先看胶片条和动态速览，再决定是否保留。'}
        if locations is not None:
            item['sha256'] = source.get('sha256')
        prior = old.get(str(original), {})
        try:
            journal.check_parents(path)
            if (not path.is_relative_to(HERE.parent) or '..' in path.parts or is_link(path) or not path.is_file()
                    or original.suffix.lower() not in scan.VIDEOS
                    or any(part.startswith('.') or part in ARCHIVE_FOLDERS
                           for part in original.relative_to(HERE.parent).parts)):
                raise ValueError('视频不在可复核目录内')
            info = path.stat()
            item['size'] = info.st_size
            if (prior.get('analysis') and prior.get('sha256') and
                    (prior.get('size'), prior.get('mtime_ns')) == (info.st_size, info.st_mtime_ns)):
                digest = prior['sha256']
            else:
                digest = journal.digest(path)
            if locations is not None and digest != source.get('sha256'):
                raise ValueError('视频与扫描记录不符，请重新扫描')
            item.update(sha256=digest, mtime_ns=info.st_mtime_ns)
            journal.check_parents(CACHE / digest / 'analysis.json')
            item['analysis'] = video_analysis.analyze(path, CACHE / digest)
            plan = video_segments.prepare(CACHE / digest, item['analysis']['duration'], digest)
            item['segment_plan'] = plan
            saved = prior.get('segments', {}) if prior.get('id') == item['id'] else {}
            item['segments'] = saved if saved.get('review_key') == plan['key'] else video_segments.local_segments(plan)
            poster(item)
            after = path.stat()
            if (info.st_size, info.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
                raise ValueError('扫描时源文件发生变化')
            if prior.get('id') == item['id'] and prior.get('sha256') == digest:
                for key in ('selection', 'visual_review', 'feedback_text'):
                    if key in prior:
                        if key == 'visual_review' and prior.get('segments', {}).get('review_key') not in (None, plan['key']):
                            continue
                        item[key] = prior[key]
            attach_review_frames(item)
        except (OSError, ValueError, KeyError, RuntimeError, subprocess.SubprocessError) as error:
            item['reason'] = f'视频待复核：{error.stderr.decode(errors="replace")[-200:] if isinstance(error, subprocess.CalledProcessError) else error}'
            for field in ('analysis', 'selection', 'visual_review', 'segments', 'segment_plan'):
                item.pop(field, None)
            # Never apply a choice while unreadable. Recheck the content digest before recovering it.
            if prior.get('id') == item['id'] and prior.get('sha256') and (
                    'selection' in prior or 'visual_review' in prior or prior.get('segments', {}).get('feedback_override')):
                item['pending_review'] = {k: prior[k] for k in ('id', 'sha256', 'selection', 'visual_review', 'segments', 'feedback_text')
                                          if k in prior}
        items.append(item)
        print(f'{len(items)} / {len(sources)}', flush=True)
    groups = video_analysis.comparison_groups(items)
    copies = {identifier for group in groups for identifier in group['ids'][1:]}
    for item in items:
        if item['id'] in copies and not item.get('feedback_text'):
            item.pop('visual_review', None)
            attach_review_frames(item)
    state = {'status': 'review', 'revision': previous['revision'] + 1, 'items': items, 'groups': groups,
             'folder': HERE.parent.name, 'parent': HERE.parent.parent.name,
             'event_candidates': video_analysis.event_candidates(items, groups)}
    attach_visual_groups(state, previous.get('visual_groups', []))
    return state


def poster(item):
    # Extract only the selected preview's cover. Leave comparison frames unchanged.
    segment = item['segments']['representative']
    center = (segment['at'] + segment['end']) / 2
    options = [f['at'] for f in item['segment_plan']['evidence'] if segment['at'] <= f['at'] < segment['end']]
    at = segment.get('poster_at', min(options, key=lambda v: abs(v - center)) if options else center)
    directory = CACHE / item['sha256']
    path = directory / f"cover-{item['segment_plan']['key'][:16]}-{segment['id']}.jpg"
    if is_link(path):
        return
    tmp = directory / f'{uuid.uuid4().hex}.partial.jpg'
    try:
        if not path.is_file() or not path.stat().st_size:
            video_analysis.extract_frame(directory / 'play.mp4', tmp, at)
            os.replace(tmp, path)
        segment['poster'] = path.name
    except (OSError, subprocess.SubprocessError):
        segment.pop('poster', None)
    finally:
        tmp.unlink(missing_ok=True)


def attach_review_frames(item):
    if not item.get('analysis'):
        return
    analysis = item['analysis']
    frames = [frame for frame in analysis['frames'] if not frame.get('label')]
    review = item.get('visual_review', {})
    frames.extend(review.get('keyframes', []))
    analysis['frames'] = sorted(frames, key=lambda frame: frame['at'])


def effective(item):
    if not item.get('analysis') or item.get('preview_unavailable'):
        return 'review'
    return item.get('selection', item.get('visual_review', {}).get('recommendation', item['recommendation']))


def asset(identifier, name):
    item = next((v for v in read(verify=False)['items'] if v['id'] == identifier and v.get('analysis')), None)
    if not item:
        return None
    names = {'skim.mp4', 'play.mp4', *(f['file'] for f in item['analysis']['frames'])}
    cover = item.get('segments', {}).get('representative', {}).get('poster')
    if cover and Path(cover).name == cover:
        names.add(cover)
    if name in names:
        path = CACHE / item['sha256'] / name
        journal.check_parents(path)
        if path.is_file() and not is_link(path):
            return path
    return None


def attach_visual_groups(state, entries):
    current = {item['id']: item.get('sha256') for item in state['items'] if item.get('analysis')}
    exact_ids = {identifier for group in state['groups'] if group['kind'] == 'exact' for identifier in group['ids']}
    assigned = set()
    accepted = []
    for entry in entries:
        expected = entry['members']
        label = entry['label'].strip()[:85]
        event_reason = entry.get('event_reason', '').strip()[:280]
        identifiers = list(expected)
        if (not label or not event_reason or len(identifiers) < 2 or set(identifiers) & (exact_ids | assigned)
                or any(current.get(identifier) != digest for identifier, digest in expected.items())):
            continue
        accepted.append({'members': expected, 'label': label, 'event_reason': event_reason})
        assigned.update(identifiers)
    state['groups'] = [{'kind': 'similar', 'ids': list(entry['members']), 'label': entry['label'],
                        'event_reason': entry['event_reason']} for entry in accepted] + [
        group for group in state['groups'] if group['kind'] == 'exact']
    state['visual_groups'] = accepted


def grids(extra_ids):
    import video_grids
    state = read()
    if state['status'] != 'review':
        raise ValueError('请先准备视频选片')
    folder = HERE / ('video-extra' if extra_ids else 'video-grids')
    with file_lock(HERE / 'video-grids.lock'):
        index = video_grids.build(state, CACHE, folder, extra_ids)
    print(json.dumps({'sheets': len(index['sheets']), 'failed': len(index['failed'])}))


def shown_evidence():
    shown = {}
    for directory in ('video-grids', 'video-extra'):
        index = HERE / directory / 'index.json'
        if index.is_file():
            journal.check_parents(index)
            if is_link(index):
                raise ValueError('画面索引不能是链接')
            for sheet in journal.load(index)['sheets']:
                grid = index.parent / sheet['file']
                if (grid.parent != index.parent or is_link(grid) or not grid.is_file()
                        or journal.digest(grid) != sheet['digest']):
                    continue
                for row in sheet['rows']:
                    key = (row['id'], row['sha256'], row['key'])
                    shown.setdefault(key, {}).update({f['id']: f['at'] for f in row['evidence']})
    return shown


def apply_visual_review(batch):
    with operations.exclusive(HERE):
        state = read()
        if state['status'] != 'review':
            raise ValueError('视频不在可复核状态')
        items = {item['id']: item for item in state['items']}
        shown = shown_evidence()
        for entry in batch['decisions']:
            item = items[entry['id']]
            decision, reason = entry['recommendation'], entry['reason'].strip()
            if not item.get('analysis') or item['sha256'] != entry['sha256'] or decision not in ('keep', 'review') or not reason:
                raise ValueError('视觉复核条目必须与当前视频匹配，并包含可核查理由')
            if any(group['kind'] == 'exact' and item['id'] in group['ids'][1:] for group in state['groups']):
                continue
            duration = item['analysis']['duration']
            if item.get('feedback_text') or item.get('segments', {}).get('feedback_override'):
                raise ValueError('请在反馈中复核已采纳的判断。')
            if 'key' in entry:
                plan = item['segment_plan']
                fingerprint = video_segments.fingerprint_for(CACHE / item['sha256'], duration, item['sha256'])
                if video_segments.plan_key(plan, fingerprint) != plan['key']:
                    raise ValueError('视频预览已改变，请重新取样')
                supplied = shown.get((item['id'], item['sha256'], entry['key']), {})
                proof = {f['id'] for f in plan['evidence'] if supplied.get(f['id']) == f['at']}
                if not proof:
                    raise ValueError('当前视频没有对应的复核画面')
                ranges = video_segments.reviewed_segments(plan, entry, duration, proof)
                item['segments'] = ranges
                poster(item)
                for copy in items.values():
                    if (copy.get('analysis') and copy['sha256'] == item['sha256']
                            and not copy.get('segments', {}).get('feedback_override')):
                        copy['segments'] = ranges
            moments = []
            for moment in entry.get('moments', [])[:3]:
                at, label = moment['at'], moment['label'].strip()
                if not isinstance(at, (int, float)) or not math.isfinite(at) or not 0 <= at < duration or not label:
                    raise ValueError('关键时刻必须有在视频范围内的时间和可见内容')
                verified = {'at': at, 'label': label[:70]}
                if 'end' in moment:
                    end = moment['end']
                    if not isinstance(end, (int, float)) or not math.isfinite(end) or not at < end <= duration:
                        raise ValueError('高光片段结束时间必须在视频范围内')
                    kind = moment.get('kind', 'highlight')
                    if kind not in ('highlight', 'representative'):
                        raise ValueError('片段类型必须是高光或代表片段')
                    verified.update(end=end, kind=kind)
                moments.append(verified)
            keyframes = []
            directory = CACHE / item['sha256']
            source = directory / 'play.mp4'
            for frame in entry.get('keyframes', [])[:6]:
                at, label = frame['at'], frame['label'].strip()
                if not isinstance(at, (int, float)) or not math.isfinite(at) or not 0 <= at < duration or not label:
                    raise ValueError('关键帧必须有在视频范围内的时间和可见内容')
                filename = f'review-{round(at * 1000):09d}.jpg'
                output = directory / filename
                staging = directory / (output.stem + '.partial.jpg')
                try:
                    video_analysis.extract_frame(source, staging, at)
                    os.replace(staging, output)
                finally:
                    staging.unlink(missing_ok=True)
                keyframes.append({'at': at, 'file': filename, 'label': label[:50]})
            item['visual_review'] = {
                'recommendation': decision, 'reason': reason[:280],
                'event': entry.get('event', '').strip()[:85],
                'moments': sorted(moments, key=lambda moment: moment['at']),
                'keyframes': keyframes,
            }
            attach_review_frames(item)
        attach_visual_groups(state, batch.get('groups', state.get('visual_groups', [])))
        save(state)


def save(state, reviewed=False):
    state.pop('locations', None)
    # Freeze the confirmed holds with a standalone journal until its restore.
    if not state.get('round'):
        for item in state['items']:
            item.pop('preview_unavailable', None)
    state['revision'] += 1
    if state.get('mixed'):
        data = journal.load(PHOTO_STATE)
        state['reviewed'] = reviewed
        data['video_review'] = state
        journal.save(PHOTO_STATE, data)
    else:
        save_standalone(state)


def check_standalone_round(state, log):
    # A sibling journal in rounds/ may belong to a photo workspace.
    if state.get('mixed') or HERE.parent.name != '独立视频' or type(state['revision']) is not int:
        raise ValueError('独立视频整理记录与当前工作区不符')
    expected = {i['path']: i['sha256'] for i in state['items'] if i.get('analysis') and effective(i) == 'discard'}
    records = journal.load(log)
    inventory = {i['path']: i['sha256'] for i in records['inventory']}
    moves = {op['source']: op['sha256'] for op in records['operations']}
    if (not expected or inventory != expected or moves != expected
            or len(records['operations']) != len(expected)
            or any(Path(op['source']).parent != HERE.parent
                   or Path(op['destination']).parent != HERE.parent / DISCARD_VIDEOS
                   for op in records['operations'])):
        raise ValueError('视频整理日志与本轮选择不符')


def organize(state, action):
    if action == 'confirm':
        guard_scope()
        rejected = [item for item in state['items'] if item.get('analysis') and effective(item) == 'discard']
        if not rejected:
            raise ValueError('当前没有待删除的视频')
        log_id = uuid.uuid4().hex
        state['round'] = log_id
        log = round_file(state)
        log.parent.mkdir(exist_ok=True)
        sources = {item['path']: item['sha256'] for item in rejected}
        journal.new_round(log, [HERE.parent], [(item['path'], DISCARD_VIDEOS) for item in rejected], expected=sources,
                          only_sources=sources)
        state['status'] = 'moving'
        save(state)
    else:
        log = round_file(state)
        check_standalone_round(state, log)
    try:
        if action in ('confirm', 'resume'):
            if action == 'resume':
                reconcile.recover_interrupted_steps(log)
            journal.apply(log)
            state['status'] = 'organized'
        else:
            errors = operations.restore_and_verify(log)
            if errors:
                raise RuntimeError('\n'.join(errors))
            state.pop('round')
            state['status'] = 'review'
        state.pop('error', None)
    except (RuntimeError, ValueError, OSError) as error:
        state['status'] = 'operation_failed'
        state['error'] = str(error)
    save(state)


def update(action, payload):
    if action == 'prepare':
        return prepare_mixed()
    with operations.exclusive(HERE):
        state = read()
        if state['revision'] != payload.get('revision'):
            raise ValueError('选片记录已有更新，请刷新后重试')
        if state.get('mixed') and action not in ('choose', 'reset', 'done'):
            raise ValueError('请在照片页统一确认整理或还原。')
        if state.get('mixed') and state['status'] == 'review' and action == 'done':
            save(state, reviewed=True)
        elif state['status'] == 'review' and action in ('choose', 'reset'):
            if action == 'choose':
                item = next((v for v in state['items'] if v['id'] == payload.get('id')), None)
                value = payload.get('selection')
                if (not item or not item.get('analysis') or item.get('preview_unavailable')
                        or value not in ('keep', 'discard', 'review')):
                    raise ValueError('该视频需要先完成预览')
                item['selection'] = value
            else:
                for item in state['items']:
                    item.pop('selection', None)
                    item.get('pending_review', {}).pop('selection', None)
            save(state)
        elif ((action == 'confirm' and state['status'] == 'review')
              or (action == 'restore' and state['status'] in ('organized', 'operation_failed', 'moving'))
              or (action == 'resume' and state['status'] in ('operation_failed', 'moving'))):
            if action == 'confirm' and payload.get('discard_ids') != [
                    item['id'] for item in state['items'] if effective(item) == 'discard']:
                raise ValueError('视频选择或预览已改变，请核对后重新确认。')
            organize(state, action)
        else:
            raise ValueError('当前状态下不可操作')
        return read()


if __name__ == '__main__':
    if len(sys.argv) == 1:
        prepare()
    elif sys.argv[1] == '--grids':
        grids(sys.argv[2:])
    elif len(sys.argv) == 2:
        apply_visual_review(journal.load(sys.argv[1]))
    else:
        sys.exit('video_review.py [review.json]')
