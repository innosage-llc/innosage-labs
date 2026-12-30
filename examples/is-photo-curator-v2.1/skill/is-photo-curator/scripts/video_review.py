"""Review standalone videos or a photo workspace’s classified video subset."""
import hashlib
import json
import math
import os
import re
import subprocess
import sys
import uuid

import journal
import operations
import scan
import scan_issue
import video_analysis
import preview_media
import video_segments
import video_progress as vp
from platform_io import (
    ARCHIVE_FOLDERS, DISCARD_VIDEOS, EXCERPT_FOLDER, LEGACY_V2_RUNTIME, RUNTIME,
    STATE_FILENAME, STORAGE_ROOT, V1_RUNTIME,
    Path, excerpt_receipt, file_lock, is_link, sync_directory, workspace_root,
)

HERE = Path(__file__).resolve().parent
STATE = HERE / 'video-review.json'
CACHE = HERE / 'video-preview'
PHOTO_STATE = HERE / STATE_FILENAME
EDITABLE = ('awaiting_visual_review', 'adjusting')


def guard_scope():
    root = workspace_root(HERE)
    if root.name != '独立视频':
        raise ValueError('请选择已分类的「独立视频」文件夹')
    guard_parent(root)


def guard_parent(root):
    markers = (STATE_FILENAME, 'scan-v4.json', 'scan-v3.json', 'scan.json')
    for parent in (root, *root.parents):
        candidates = [parent / dirname for dirname in (RUNTIME, LEGACY_V2_RUNTIME, V1_RUNTIME, '.照片整理系统')]
        sroot = parent / STORAGE_ROOT
        if sroot.is_dir() and not is_link(sroot):
            try:
                for child in sroot.iterdir():
                    if child.is_dir() and not is_link(child):
                        candidates.append(child)
            except OSError:
                pass
        for runtime in candidates:
            if any((runtime / name).exists() for name in markers):
                raise ValueError('已有照片整理记录关联此目录。当前预览请使用独立测试副本。')


def mixed_sources(data):
    if data.get('current_round') and 'video_review' not in data and 'video_scope' not in data:
        return []
    return [item for item in data['items']
            if item['kind'] == 'video' and not item.get('paired_id') and not item.get('cleared')]


def identities(items):
    return [(item['id'], item['path'], item.get('sha256')) for item in items]


def source_current(item):
    path = Path(item['path'])
    if not path.is_relative_to(workspace_root(HERE)) or '..' in path.parts:
        return False
    journal.check_parents(path)
    if is_link(path) or not path.is_file():
        return False
    if item.get('size') is None or item.get('mtime_ns') is None:
        # Earlier standalone reviews only stored the content digest.
        return journal.digest(path) == item.get('sha256')
    info = path.stat()
    return (item['size'], item.get('mtime_ns')) == (info.st_size, info.st_mtime_ns)


def archive_locations(data):
    log = data.get('current_round')
    if not log:
        return {}
    path = Path(log)
    if path.parent != HERE / 'rounds' or is_link(path):
        raise ValueError('整理记录不可用')
    journal.check_parents(path)
    return {op['source']: op['destination'] for op in journal.load(path)['operations']
            if op['state'] == 'moved'}


def check_previews(view, moved=None):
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
                current = dict(item, path=(moved or {}).get(item['path'], item['path']))
                if source_current(current) and video_analysis.playback_current(directory, item['analysis']) and (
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
    if data.get('current_round'):
        view['archive_active'] = True
    if verify and view['status'] == 'review':
        view['items'] = [dict(item) for item in review['items']]
        check_previews(view, archive_locations(data))
    return view


def excerpt_ids(state):
    return [item['id'] for item in state['items'] if item.get('save_excerpts')]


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
    return dict(counts, total=len(sources), ready=bool(view.get('reviewed')), excerpt_ids=[],
                unprepared=view['status'] == 'unprepared',
                can_archive='video_review' not in data, token=hashlib.sha256(snapshot).hexdigest())


def bind_choices(data, payload):
    view = mixed_view(data)
    summary = confirmation(data, view=view)
    scope = payload.get('scope')
    if not summary:
        if payload.get('mixed_token') or scope is not None or payload.get('excerpt_ids'):
            raise ValueError('视频范围已改变，请刷新后重新确认。')
        return
    if (payload.get('mixed_token') != summary['token']
            or payload.get('excerpt_ids', []) != summary['excerpt_ids']):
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
    from video_screen import capture_marker
    for source, choice in zip(sources, choices):
        source['screen_archive'] = bool(capture_marker(Path(source['path']).name,
            (source.get('video_metadata') or {}).get('tags') or {}))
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


def prepare(progress=None, *, inspecting=None):
    if PHOTO_STATE.is_file():
        return prepare_mixed(progress, inspecting=inspecting)
    with operations.exclusive(HERE):
        guard_scope()
        previous = read()
        if previous.get('round'):
            raise ValueError('请先还原本轮视频整理，再重新分析')
        sources = []
        paths, errors = scan.inventory_paths([workspace_root(HERE)], standalone=True)
        if errors:
            raise scan_issue.Failure(errors[0])
        for _, path in sorted(paths, key=lambda pair: pair[1].name.casefold()):
            identifier = hashlib.sha256(os.fsencode(str(path))).hexdigest()[:20]
            sources.append({'id': identifier, 'path': str(path)})
        state = analyze_sources(sources, previous, progress=progress)
        save_standalone(state)
        return state


def save_standalone(state):
    threads = journal.load(STATE).get('feedback_threads') if STATE.is_file() else None
    journal.save(STATE, dict(state, feedback_threads=threads) if threads else state)


# One HTTP server per workspace. Publish counts only, never partial choices.
_progress = dict(active=False, done=0, total=0, failed=0)


def preparation_progress():
    return _progress


def _report_progress(done, total, failed):
    global _progress
    _progress = dict(active=done < total, done=done, total=total, failed=failed)


def prepare_mixed(progress=None, *, inspecting=None):
    # Decode outside the photo lock. Re-read the latest choices before publishing.
    with file_lock(HERE / 'video-prepare.lock'):
        guard_parent(workspace_root(HERE).parent)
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
        _report_progress(0, len(sources), 0)
        try:
            if progress:
                progress(0, len(sources), 0)
            state = analyze_sources(sources, previous, locations, progress=progress or _report_progress, inspecting=inspecting)
        finally:
            if _progress['active']:
                _report_progress(0, 0, 0)
        with operations.exclusive(HERE, wait=True):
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


def analyze_sources(sources, previous, locations=None, *, progress=None, inspecting=None):
    failed = 0
    old = {item['path']: item.get('pending_review', item) for item in previous.get('items', [])}
    items = []
    for source in sources:
        vp.begin(source['id'], len(items)+1)
        if inspecting:
            inspecting(source['id'])
        original = Path(source['path'])
        path = Path((locations or {}).get(str(original), str(original)))
        item = {'id': source['id'], 'name': original.name, 'path': str(original), 'recommendation': 'review',
                'reason': '建议先看胶片条和动态速览，再决定是否保留。'}
        if locations is not None:
            item['sha256'] = source.get('sha256')
        prior = old.get(str(original), {})
        try:
            journal.check_parents(path)
            root = workspace_root(HERE)
            if (not path.is_relative_to(root) or '..' in path.parts or is_link(path) or not path.is_file()
                    or original.suffix.lower() not in scan.VIDEOS
                    or any(part.startswith('.') or part in ARCHIVE_FOLDERS
                           for part in original.relative_to(root).parts)):
                raise ValueError('视频不在可复核目录内')
            info = path.stat()
            item['size'] = info.st_size
            if (prior.get('analysis') and prior.get('sha256') and prior.get('id') == item['id']
                    and scan.source_matches(prior, path, info)):
                digest = prior['sha256']
            else:
                digest = journal.digest(path)
            if locations is not None and digest != source.get('sha256'):
                raise ValueError('视频与扫描记录不符，请重新扫描')
            item.update(sha256=digest, mtime_ns=info.st_mtime_ns, ctime_ns=info.st_ctime_ns)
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
                if prior.get('discovery', {}).get('key') == plan['key']:
                    item['discovery'] = prior['discovery']
                    if prior.get('save_excerpts') and prior['discovery'].get('picks'):
                        item['save_excerpts'] = True
                for key in ('selection', 'visual_review', 'feedback_text', 'take_comparison'):
                    if key in prior:
                        if key == 'visual_review' and prior.get('segments', {}).get('review_key') not in (None, plan['key']):
                            continue
                        item[key] = prior[key]
            attach_review_frames(item)
            vp.step('checked')
        except (OSError, ValueError, KeyError, RuntimeError, subprocess.SubprocessError) as error:
            vp.step('failed')
            if isinstance(error, subprocess.CalledProcessError):
                # Preview encodes intentionally discard stderr. Keep the clip
                # recoverable even when FFmpeg provides no diagnostic output.
                detail = (error.stderr or b'').decode(errors='replace').strip()[-200:]
                item['reason'] = '视频待复核：' + (detail or '视频处理失败，请检查原片后重试。')
            elif isinstance(error, subprocess.TimeoutExpired):
                item['reason'] = '视频待复核：视频处理超时，请稍后重试。'
            else:
                item['reason'] = f'视频待复核：{error}'
            for field in ('analysis', 'selection', 'visual_review', 'segments', 'segment_plan', 'discovery', 'save_excerpts'):
                item.pop(field, None)
            # Never apply a choice while unreadable. Recheck the content digest before recovering it.
            if prior.get('id') == item['id'] and prior.get('sha256') and (
                    'selection' in prior or 'visual_review' in prior or 'discovery' in prior or prior.get('segments', {}).get('feedback_override')):
                item['pending_review'] = {k: prior[k] for k in ('id', 'sha256', 'selection', 'visual_review', 'segments', 'feedback_text', 'discovery', 'save_excerpts')
                                          if k in prior}
                if prior.get('save_excerpts') and item.get('sha256') == prior['sha256']:
                    # Keep a failed request visible so it can be retried or explicitly cleared.
                    item['save_excerpts'] = True
        items.append(item)
        if progress:
            failed += int('analysis' not in item)
            progress(len(items), len(sources), failed)
        print(f'{len(items)} / {len(sources)}', flush=True)
    groups = video_analysis.comparison_groups(items)
    copies = {identifier for group in groups for identifier in group['ids'][1:]}
    for item in items:
        if item['id'] in copies and not item.get('feedback_text'):
            item.pop('visual_review', None)
            attach_review_frames(item)
    root = workspace_root(HERE)
    state = {'status': 'review', 'revision': previous['revision'] + 1, 'items': items, 'groups': groups,
             'folder': root.name, 'parent': root.parent.name,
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


def prepare_display(items, progress, *, inspecting=None, numbers=None):
    # Same path for curation and an existing event desk after an upgrade.
    # The caller owns curation.lock. Never scan, review or save decisions here.
    queue = [item for item in items if preview_media.pending_display(item)]
    if not queue:
        return
    progress(0,len(queue))
    for done, item in enumerate(queue,1):
        vp.begin(item['id'], numbers[item['id']] if numbers else done, item['analysis'])
        if inspecting:
            inspecting(item['id'])
        if not source_current(item):
            raise ValueError('原片已改变，请核对后再生成预览。')
        preview_media.prepare_display(Path(item['path']), item, CACHE/item['sha256'])
        progress(done,len(queue))


def asset(identifier, name):
    item = next((v for v in read(verify=False)['items'] if v['id'] == identifier and v.get('analysis')), None)
    if not item:
        return None
    if re.fullmatch(r'moment-[0-9]{1,14}\.jpg', name):
        import video_context
        return video_context.moment_asset(item, name)
    names = {'skim.mp4', 'play.mp4', *(f['file'] for f in item['analysis']['frames'])}
    cover = item.get('segments', {}).get('representative', {}).get('poster')
    if cover and Path(cover).name == cover:
        names.add(cover)
    if name in names:
        path = CACHE / item['sha256'] / name
        journal.check_parents(path)
        if path.is_file() and not is_link(path):
            if item['analysis'].get('display_version') != preview_media.VERSION:
                source=Path(item['path'])
                if PHOTO_STATE.is_file():
                    source=Path(archive_locations(journal.load(PHOTO_STATE)).get(str(source),str(source)))
                if source_current(dict(item,path=str(source))):
                    return preview_media.legacy_video(source,item,name,path)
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


def grids(extra_ids, discover=False, retention=False):
    import video_grids
    state = read()
    if state['status'] != 'review':
        raise ValueError('请先准备视频选片')
    folder = HERE / ('video-extra' if extra_ids else 'video-grids')
    with file_lock(HERE / 'video-grids.lock'):
        if retention:
            index = video_grids.build_retention(state, CACHE, HERE / 'video-retention', extra_ids)
        else:
            index = video_grids.build(state, CACHE, folder, extra_ids, discover)
    print(json.dumps({'sheets': len(index['sheets']), 'failed': len(index['failed'])}))


def shown_evidence(retention=False):
    shown = {}
    directories = ('video-retention',) if retention else ('video-grids', 'video-extra')
    for directory in directories:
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
                    if retention:
                        shown[key] = (sheet['digest'], row)
                    else:
                        shown.setdefault(key, {}).update({f['id']: f['at'] for f in row['evidence']})
    return shown


def discovery_updates(state, entries, retention=False):
    if (state['status'] != 'review' or state.get('round') or not isinstance(entries, list) or not entries
            or (state.get('mixed') and journal.load(PHOTO_STATE).get('current_round'))):
        raise ValueError('请在可复核的视频工作台提交发现')
    items = {item['id']: item for item in state['items']}
    shown = shown_evidence(retention)
    fields = {'id', 'key', 'sha256', 'picks', 'note'}
    if retention:
        fields.update(('retention', 'sheet'))
    updates = {}
    for entry in entries:
        if (not isinstance(entry, dict) or not isinstance(entry.get('id'), str)
                or set(entry) - fields):
            raise ValueError('请只提供视频标识、候选和发现说明')
        item = items.get(entry['id'])
        if (not item or item.get('preview_unavailable') or not item.get('analysis')
                or item['sha256'] != entry.get('sha256') or item['sha256'] in updates
                or entry.get('key') != item['segment_plan']['key']):
            raise ValueError('发现与当前选片记录不符或有重复，请核对')
        if item.get('save_excerpts'):
            raise ValueError('请先取消另存精选勾选，再更新这条视频的推荐。')
        if item.get('discovery', {}).get('owner_edited'):
            raise ValueError('这条视频有手动增删的精选，已保留你的编辑。')
        if item.get('discovery', {}).get('feedback_override') or item.get('discovery', {}).get('trims'):
            raise ValueError('请先复核已采纳的发现或手动调整的精选区间')
        plan, digest = item['segment_plan'], item['sha256']
        duration = item['analysis']['duration']
        stamp = video_segments.fingerprint_for(CACHE / digest, duration, digest)
        if video_segments.plan_key(plan, stamp) != plan['key']:
            raise ValueError('预览已改变，需重新取样')
        supplied = shown.get((item['id'], digest, plan['key']), {})
        if retention:
            if not supplied or entry.get('sheet') != supplied[0]:
                raise ValueError('请先核对这段视频最新的连续取样')
            updates[digest] = video_segments.retention_review(entry, duration, supplied[1])
        else:
            if item.get('discovery', {}).get('retention'):
                raise ValueError('已有保留建议，请用连续取样更新')
            proof = {f['id'] for f in plan['evidence'] if supplied.get(f['id']) == f['at']}
            updates[digest] = video_segments.discoveries(plan, entry, duration, proof)
    return updates


def apply_discoveries(batch):
    # This optional pass never changes keep choices, highlights or review completion.
    if set(batch) - {'discoveries', 'listen'} or type(batch.get('listen', False)) is not bool:
        raise ValueError('请单独提交发现，勿混入选片决定')
    entries = batch['discoveries']
    retention = isinstance(entries, list) and any(isinstance(e, dict) and 'retention' in e for e in entries)
    if batch.get('listen'):
        raise ValueError('声音分析已升级，请使用 video-context，音量不再作为精选依据。')
    with operations.exclusive(HERE):
        state = read()
        updates = discovery_updates(state, entries, retention)
        for item in state['items']:
            digest = item.get('sha256')
            discovery = updates.get(digest)
            if not discovery or not item.get('analysis') or item.get('preview_unavailable'):
                continue
            if item['segment_plan']['key'] != discovery['key']:
                raise ValueError('同一视频的取样记录不一致')
            if (item.get('save_excerpts') or item.get('discovery', {}).get('owner_edited')
                    or item.get('discovery', {}).get('feedback_override') or item.get('discovery', {}).get('trims')):
                continue
            if not retention and item.get('discovery', {}).get('retention'):
                continue
            if not source_current(item):
                raise ValueError('原视频已改变，请重新核对')
            item['discovery'] = discovery
        # Update only the discovery field and revision on the stored record.
        # The view includes transient mixed/availability flags that must not leak into it.
        path = PHOTO_STATE if state.get('mixed') else STATE
        data = journal.load(path)
        stored = data['video_review'] if state.get('mixed') else data
        for original, current in zip(stored['items'], state['items']):
            if 'discovery' in current:
                original['discovery'] = current['discovery']
        stored['revision'] += 1
        journal.save(path, data)


def validate_visual_entry(state, item, entry, shown):
    decision, reason = entry['recommendation'], entry['reason'].strip()
    if not item.get('analysis') or item['sha256'] != entry['sha256'] or decision not in ('keep', 'review') or not reason:
        raise ValueError('视觉复核条目必须与当前视频匹配，并包含可核查理由')
    if any(group['kind'] == 'exact' and item['id'] in group['ids'][1:] for group in state['groups']):
        return None
    duration = item['analysis']['duration']
    if item.get('feedback_text') or item.get('segments', {}).get('feedback_override'):
        raise ValueError('请在反馈中复核已采纳的判断。')
    ranges = None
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
    keyframe_specs = []
    for frame in entry.get('keyframes', [])[:6]:
        at, label = frame['at'], frame['label'].strip()
        if not isinstance(at, (int, float)) or not math.isfinite(at) or not 0 <= at < duration or not label:
            raise ValueError('关键帧必须有在视频范围内的时间和可见内容')
        keyframe_specs.append((at, label[:50]))
    visual_review = {
        'recommendation': decision, 'reason': reason[:280],
        'event': entry.get('event', '').strip()[:85],
        'moments': sorted(moments, key=lambda moment: moment['at']),
        'keyframes': [],
    }
    return ranges, visual_review, keyframe_specs


def commit_visual_entry(items, item, ranges, visual_review, keyframe_specs):
    if ranges is not None:
        item['segments'] = ranges
        poster(item)
        for copy in items.values():
            if (copy.get('analysis') and copy['sha256'] == item['sha256']
                    and not copy.get('segments', {}).get('feedback_override')):
                copy['segments'] = ranges
    keyframes = []
    directory = CACHE / item['sha256']
    source = directory / 'play.mp4'
    for at, label in keyframe_specs:
        filename = f'review-{round(at * 1000):09d}.jpg'
        output = directory / filename
        staging = directory / (output.stem + '.partial.jpg')
        try:
            video_analysis.extract_frame(source, staging, at)
            os.replace(staging, output)
        finally:
            staging.unlink(missing_ok=True)
        keyframes.append({'at': at, 'file': filename, 'label': label})
    visual_review['keyframes'] = keyframes
    item['visual_review'] = visual_review
    attach_review_frames(item)


def apply_visual_review(batch, *, guard=None):
    if 'comparisons' in batch:
        import video_context
        return video_context.compare_takes(batch)
    if 'discoveries' in batch:
        return apply_discoveries(batch)
    with operations.exclusive(HERE):
        if guard:
            guard()
        state = read()
        if state['status'] != 'review':
            raise ValueError('视频不在可复核状态')
        items = {item['id']: item for item in state['items']}
        shown = shown_evidence()
        pending = []
        for entry in batch['decisions']:
            item = items[entry['id']]
            validated = validate_visual_entry(state, item, entry, shown)
            if validated is not None:
                pending.append((item, *validated))
        for item, ranges, visual_review, keyframe_specs in pending:
            commit_visual_entry(items, item, ranges, visual_review, keyframe_specs)
        attach_visual_groups(state, batch.get('groups', state.get('visual_groups', [])))
        save(state)


def save(state, reviewed=False):
    state.pop('locations', None)
    state.pop('archive_active', None)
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
    root = workspace_root(HERE)
    if state.get('mixed') or root.name != '独立视频' or type(state['revision']) is not int:
        raise ValueError('独立视频整理记录与当前工作区不符')
    expected = {i['path']: i['sha256'] for i in state['items'] if i.get('analysis') and effective(i) == 'discard'}
    records = journal.load(log)
    inventory = {i['path']: i['sha256'] for i in records['inventory']}
    moves = {op['source']: op['sha256'] for op in records['operations']}
    if (not expected or inventory != expected or moves != expected
            or len(records['operations']) != len(expected)
            or any(Path(op['source']).parent != root
                   or Path(op['destination']).parent != root / DISCARD_VIDEOS
                   for op in records['operations'])):
        raise ValueError('视频整理日志与本轮选择不符')


def organize(state, action):
    if action == 'confirm':
        guard_scope()
        rejected = [item for item in state['items'] if item.get('analysis') and effective(item) == 'discard']
        if not rejected and not excerpt_ids(state):
            raise ValueError('当前没有待删除的视频或待保存的精选')
        state['excerpts'] = export_queued(state)
        if not rejected:
            # With no file moves, there is no archive round to restore.
            save(state)
            return
        log_id = uuid.uuid4().hex
        state['round'] = log_id
        log = round_file(state)
        log.parent.mkdir(exist_ok=True)
        sources = {item['path']: item['sha256'] for item in rejected}
        journal.new_round(log, [workspace_root(HERE)], [(item['path'], DISCARD_VIDEOS) for item in rejected], expected=sources,
                          only_sources=sources)
        state['status'] = 'moving'
        save(state)
    else:
        log = round_file(state)
        check_standalone_round(state, log)
    try:
        if action in ('confirm', 'resume'):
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


def excerpt_source(state, payload, *, allow_empty=False):
    if (state['status'] != 'review' or state.get('round') or state.get('archive_active') or
            type(payload.get('revision')) is not int or payload['revision'] != state['revision']):
        raise ValueError('选片记录已改变或正在整理，请刷新后再试。')
    item = next((v for v in state['items'] if v['id'] == payload.get('id')), None)
    if (not item or item.get('preview_unavailable') or not item.get('analysis')
            or not payload.get('key') or payload['key'] != item.get('segment_plan', {}).get('key')
            or (not allow_empty and not item.get('discovery', {}).get('picks'))
            or ('discovery' in item and payload['key'] != item['discovery'].get('key'))
            or payload.get('sha256') != item['sha256'] or not source_current(item)):
        raise ValueError('精选或原片已改变，请刷新后核对。')
    return item


def _valid_span(at, end, duration, minimum=.2):
    return (all(type(n) in (int, float) and 0 <= n <= duration for n in (at, end))
            and at < end and end - at + 1e-8 >= min(minimum, duration))


def _active_picks(review):
    trims = review.get('trims', {})
    return [dict(pick, **trims.get(pick['id'], {})) for pick in review['picks']]


def selected_intervals(item):
    # A trimmed-away area is available for a new pick. Check the visible
    # ranges, including on a later trim reset, in playback order.
    review = item['discovery']
    duration = item['analysis']['duration']
    spans = []
    for original, pick in zip(review['picks'], _active_picks(review)):
        if not _valid_span(pick['at'], pick['end'], duration, min(.2, original['end'] - original['at'])):
            raise ValueError('请在原片内调整，保留至少 0.2 秒。')
        spans.append((pick['at'], pick['end']))
    spans.sort()
    if any(end > start for (_, end), (start, _) in zip(spans, spans[1:])):
        raise ValueError('这段时间已被其他精选占用，请先调整相邻区间。')
    return spans


def _save_edits(state, item):
    # Read the actual record so ephemeral UI flags, local transcripts and
    # preview warnings can never be written to the shared review journal.
    path = PHOTO_STATE if state.get('mixed') else STATE
    journal.check_parents(path)
    if is_link(path) or is_link(path.with_name(path.name + '.tmp')):
        raise ValueError('精选记录不可使用链接。')
    data = journal.load(path)
    stored = data.get('video_review', data)
    target = next((v for v in stored['items'] if v['id'] == item['id']), None)
    if (stored['revision'] != state['revision'] or not target or target.get('sha256') != item.get('sha256')
            or not source_current(item)):
        raise ValueError('选片记录或原片已改变，请刷新后重试。')
    for key in ('discovery', 'save_excerpts'):
        if key in item:
            target[key] = item[key]
        else:
            target.pop(key, None)
    stored.pop('excerpts', None)
    stored['revision'] += 1
    journal.save(path, data)
    return read()


def trim_excerpt(state, payload):
    item = excerpt_source(state, payload)
    review = item['discovery']
    pick = next((p for p in review['picks'] if p['id'] == payload.get('pick')), None)
    if not pick:
        raise ValueError('没有找到这段精选。')
    trims = review.setdefault('trims', {})
    if payload.get('reset') is True:
        trims.pop(pick['id'], None)
    else:
        trims[pick['id']] = dict(at=payload.get('at'), end=payload.get('end'))
        if all(type(trims[pick['id']][k]) in (int, float) and trims[pick['id']][k] == pick[k] for k in ('at', 'end')):
            del trims[pick['id']]
    if not trims:
        review.pop('trims', None)
    selected_intervals(item)
    review.pop('undo', None)
    return _save_edits(state, item)


def _manual_pick(item, payload):
    duration = item['analysis']['duration']
    at, end = payload.get('at'), payload.get('end')
    pick = dict(id='M' + uuid.uuid4().hex[:16], kind='manual', manual=True,
                reason='手动添加的片段', use='手动添加', sources=[], times=[], tags=[])
    if 'cue' in payload or 'context_key' in payload:
        import video_context
        context = video_context._context(item)
        cue = next((c for c in context['cues'] if c['id'] == payload.get('cue')), None)
        if not cue or cue['kind'] not in ('speech', 'ambient') or context['key'] != payload.get('context_key'):
            raise ValueError('原声线索已改变，请刷新后重新选取。')
        if not {'at', 'end'}.intersection(payload):
            at, end = cue['at'], cue['end']
            if end - at < .2:
                at = max(0, min(at, duration - .2))
                end = min(duration, at + .2)
        if not _valid_span(at, end, duration) or at > cue['at'] or end < cue['end']:
            raise ValueError('请完整保留选中的原声线索，或改为手动选取时间范围。')
        label = ('环境声' if cue['kind'] == 'ambient' else
                 '字幕' if context['speech']['engine'] in video_context.SUBTITLES else '对白')
        # Store an evidence reference only. Leave sensitive text in its local cache.
        pick.update(cue=cue['id'], context_key=context['key'], sources=[cue['kind']],
                    reason='手动添加 · ' + label)
    if not _valid_span(at, end, duration):
        raise ValueError('请在原片范围内选择至少 0.2 秒的片段。')
    return dict(pick, at=at, end=end)


def edit_excerpt(state, payload):
    """Persist a single owner edit. Undo is bounded to the last add or removal."""
    item = excerpt_source(state, payload, allow_empty=True)
    op = payload.get('op')
    fields = {'id', 'key', 'sha256', 'revision', 'op'}
    if op == 'add':
        fields.update(('at', 'end', 'cue', 'context_key'))
    elif op == 'remove':
        fields.add('pick')
    if op not in ('add', 'remove', 'restore') or set(payload) - fields:
        raise ValueError('请核对精选编辑操作。')
    old = item.get('discovery')
    if op == 'restore':
        undo = (old or {}).get('undo')
        if not undo:
            raise ValueError('暂无可撤销的精选编辑。')
        prior = undo['prior']
        if prior is None:
            item.pop('discovery')
        else:
            if prior.get('owner_edited') and 'owner_original' in old:
                prior['owner_original'] = old['owner_original']
            item['discovery'] = prior
            selected_intervals(item)
        if undo.get('queue_cleared'):
            item['save_excerpts'] = True
        if not (prior or {}).get('picks'):
            item.pop('save_excerpts', None)
        return _save_edits(state, item)

    review = dict(old or {'key': payload['key'], 'picks': []})
    # Keep a pristine copy of the pre-edit evidence and any owner trims, even
    # after the single undo slot has advanced. Never nest successive undos.
    prior = None if old is None else {k: v for k, v in old.items() if k not in ('undo', 'owner_original')}
    if old and not old.get('owner_edited'):
        review['owner_original'] = prior
    review.update(owner_edited=True, undo=dict(op=op, prior=prior))
    visible = _active_picks(review)
    if op == 'add':
        new = _manual_pick(item, payload)
        at, end = new['at'], new['end']
        collisions = [p for p in visible if at < p['end'] and end > p['at']]
        if any(p['at'] <= at and end <= p['end'] for p in collisions):
            raise ValueError('这段时间已在精选中。')
        if collisions:
            new['at'] = min(at, *(p['at'] for p in collisions))
            new['end'] = max(end, *(p['end'] for p in collisions))
            new['reason'] += '（已合并重叠片段）'
            new['tags'] = list(dict.fromkeys(t for p in collisions for t in p.get('tags', ())))
        removed = {p['id'] for p in collisions}
    else:
        removed = {p['id'] for p in visible if p['id'] == payload.get('pick')}
        if not removed:
            raise ValueError('未找到要移除的精选，请刷新后重试。')
        # Store only excluded times. Undo restores the prior list by value.
        ranges = list(review.get('excluded_ranges', []))
        ranges.extend([p['at'], p['end']] for p in visible if p['id'] in removed)
        merged = []
        for a, b in sorted(ranges):
            if merged and a <= merged[-1][1]:
                merged[-1][1] = max(b, merged[-1][1])
            else:
                merged.append([a,b])
        review['excluded_ranges'] = merged
    review['picks'] = [p for p in review['picks'] if p['id'] not in removed]
    trims = {k: v for k, v in review.get('trims', {}).items() if k not in removed}
    if trims:
        review['trims'] = trims
    else:
        review.pop('trims', None)
    if op == 'add':
        review['picks'].append(new)
    review['picks'].sort(key=lambda p: trims.get(p['id'], p)['at'])
    item['discovery'] = review
    spans = selected_intervals(item)
    review.pop('note', None)
    if spans:
        review['retention'] = dict(mode='excerpts', reason='精选已按你的选择更新，原片去向由保留勾选决定。')
    else:
        review['retention'] = dict(mode='review', reason='你已移除全部精选，原片选择不变。')
        if item.pop('save_excerpts', False):
            review['undo']['queue_cleared'] = True
    return _save_edits(state, item)


def queue_excerpts(state, payload):
    """Persist only the copy checkboxes, never the choices about the originals."""
    ids, checked = payload.get('ids'), payload.get('checked')
    if (state['status'] != 'review' or state.get('round') or state.get('archive_active')
            or type(payload.get('revision')) is not int or payload['revision'] != state['revision']
            or type(checked) is not bool or not isinstance(ids, list) or not ids
            or not all(isinstance(i, str) for i in ids) or len(ids) != len(set(ids))):
        raise ValueError('选片状态或另存范围已改变，请刷新后重试。')
    requested = set(ids)
    targets = [item for item in state['items'] if item['id'] in requested]
    if len(targets) != len(ids):
        raise ValueError('没有找到要另存的视频。')
    for item in targets:
        # Undo must never silently change a copy selection made later.
        for version in (item, item.get('pending_review', {})):
            if bool(version.get('save_excerpts')) != checked or not checked:
                version.get('discovery', {}).pop('undo', None)
        if checked:
            _check_copy(item)
            item['save_excerpts'] = True
        else:
            item.pop('save_excerpts', None)
            item.get('pending_review', {}).pop('save_excerpts', None)
    state.pop('excerpts', None)
    save(state, reviewed=state.get('reviewed', False))
    return read()


def _check_copy(item):
    discovery = item.get('discovery', {})
    if (item.get('preview_unavailable') or not item.get('analysis') or not discovery.get('picks')
            or not discovery.get('key') or discovery['key'] != item.get('segment_plan', {}).get('key')
            or not source_current(item)):
        raise ValueError('精选或原片已改变，请核对该视频或取消另存。')
    return selected_intervals(item)


def _copy_key(item, intervals):
    import video_export
    parts = [item['id'], item['sha256'], intervals]
    profile = video_export.copy_profile(Path(item['path']))
    if profile:
        parts.append(profile)
    return hashlib.sha256(json.dumps(parts).encode()).hexdigest()


def _receipts():
    directory = HERE / 'video-exports'
    journal.check_parents(directory / 'index')
    directory.mkdir(mode=0o700, exist_ok=True)
    return directory


def _saved_copies():
    """Only identical source, selected intervals and verified output bytes qualify for reuse."""
    saved = {}
    directory = _receipts()
    for record in directory.glob('*.json'):
        if is_link(record) or not record.is_file():
            continue
        try:
            data = journal.load(record)
            name = data['name']
            if (not isinstance(name, str) or name != Path(name).name or not name.endswith('.mp4')
                    or record != excerpt_receipt(directory, name)):
                continue
            saved.setdefault(data['key'], []).append((workspace_root(HERE) / EXCERPT_FOLDER / name, data['sha256']))
        except (ValueError, TypeError, OSError, KeyError):
            continue
    return saved


def publish_excerpts(temp, item):
    root = workspace_root(HERE)
    directory = root / EXCERPT_FOLDER
    journal.check_parents(directory / 'output')
    directory.mkdir(mode=0o700, exist_ok=True)
    receipts = _receipts()
    name = item.get('visual_review', {}).get('event') or Path(item['name']).stem
    name = re.sub(r'[\\/:*?"<>|\x00-\x1f]', '_', name)[:48].strip(' .') or '视频'
    info = temp.stat()
    receipt = dict(key=_copy_key(item, selected_intervals(item)), sha256=journal.digest(temp),
                   size=info.st_size, mtime_ns=info.st_mtime_ns)
    for n in range(1, 10000):
        suffix = '' if n == 1 else f' ({n})'
        dest = directory / f'{name}_精选{suffix}.mp4'
        journal.check_parents(dest)
        if dest.exists() or is_link(dest):
            continue
        record = excerpt_receipt(receipts, dest.name)
        if is_link(record) or is_link(record.with_name(record.name + '.tmp')):
            raise ValueError('精选记录不能是链接。')
        # Record the bytes before publication, so a crash immediately after it is retry-safe.
        journal.save(record, dict(receipt, name=dest.name))
        try:
            if os.name == 'nt':
                os.rename(temp, dest)
            else:
                os.link(temp, dest, follow_symlinks=False)
        except FileExistsError:
            continue
        sync_directory(directory)
        return {'path': dest.relative_to(root).as_posix()}
    raise ValueError('同名文件过多，请先整理精选目录。')


def export_queued(snapshot, report=None):
    """Caller holds the operation lock. Finish all copies before the first source move."""
    mixed = 'video_review' in snapshot
    state = mixed_view(snapshot) if mixed else snapshot
    selected = [item for item in state['items'] if item.get('save_excerpts')]
    if not selected:
        return []
    if state['status'] != 'review' or state.get('round') or state.get('archive_active'):
        # New marks are disabled during incremental archive adjustments. The earlier copies stand.
        if mixed and state.get('archive_active'):
            return (snapshot.get('last_result') or {}).get('excerpts', [])
        raise ValueError('请先还原本轮整理，再另存精选。')
    paths = []
    try:
        import video_export
        with file_lock(HERE / 'video-export.lock'):
            saved = _saved_copies()
            for item in selected:
                if report:
                    report('另存精选片段', len(paths), len(selected))
                intervals = _check_copy(item)
                source = Path(item['path'])
                if journal.digest(source) != item['sha256']:
                    raise ValueError('原片内容发生变化，请重新核对。')
                existing = saved.get(_copy_key(item, intervals), [])
                reused = None
                for path, expected in existing:
                    journal.check_parents(path)
                    if not is_link(path) and path.is_file() and journal.digest(path) == expected:
                        reused = path.relative_to(workspace_root(HERE)).as_posix()
                        break
                if reused:
                    paths.append(reused)
                    continue
                temp = HERE / ('export-' + uuid.uuid4().hex + '.mp4')
                try:
                    video_export.render(source, temp, intervals)
                    if not source_current(item) or journal.digest(source) != item['sha256']:
                        raise ValueError('导出期间原片发生变化，请重新核对。')
                    paths.append(publish_excerpts(temp, item)['path'])
                finally:
                    temp.unlink(missing_ok=True)
            if report:
                report('另存精选片段', len(paths), len(selected))
        return paths
    except (ImportError, SyntaxError, ValueError, RuntimeError, OSError) as error:
        raise RuntimeError(f'已保存 {len(paths)}/{len(selected)} 份精选，本次未移动原片。'
                           f'可重试，已保存且未更改的副本会被复用。{error}') from error


def export_excerpts(payload):
    try:
        import video_export
    except (ImportError, SyntaxError) as error:
        raise RuntimeError('本机精选导出工具不可用，原片未改变。') from error
    with file_lock(HERE / 'video-export.lock'):
        with operations.exclusive(HERE):
            item = excerpt_source(read(), payload)
            intervals = selected_intervals(item)
            if payload.get('intervals') != [list(pair) for pair in intervals]:
                raise ValueError('播放区间已改变，请刷新后再保存。')
        source = Path(item['path'])
        temp = HERE / ('export-' + uuid.uuid4().hex + '.mp4')
        try:
            if journal.digest(source) != item['sha256']:
                raise ValueError('原片已改变，请重新核对。')
            video_export.render(source, temp, intervals)
            with operations.exclusive(HERE):
                current = excerpt_source(read(), payload)
                if (current['path'] != item['path'] or selected_intervals(current) != intervals
                        or journal.digest(source) != current['sha256']):
                    raise ValueError('导出时原片或精选已改变，未保存。')
                return publish_excerpts(temp, current)
        finally:
            temp.unlink(missing_ok=True)


def desk_state(view=None):
    import video_context
    import highlights
    view = video_context.desk(read() if view is None else view)
    sources = {i['id']:i for i in mixed_sources(journal.load(PHOTO_STATE))} if view.get('mixed') else {}
    return highlights.add_dates(view, sources)


def update(action, payload):
    if action == 'subtitles':
        import video_context
        video_context.import_subtitles(payload)
        return read()
    if action in ('context', 'transcribe'):
        import video_context
        if action == 'transcribe':
            if set(payload) != {'id', 'revision'}:
                raise ValueError('请核对视频与选片记录。')
            item = video_context._item(read(), payload['id'], payload['revision'])
            old = video_context._current(item) or {}
            if not item['analysis'].get('has_audio'):
                raise ValueError('没有音轨或已选择仅分析画面。')
            video_context.prepare(dict(payload, mode=old.get('requested', 'auto'),
                                       language='auto', audio=True), reuse=True)
        else:
            video_context.prepare(payload)
        return read()
    if action == 'prepare':
        return prepare_mixed()
    if action == 'export':
        return export_excerpts(payload)
    with operations.exclusive(HERE):
        state = read()
        if action == 'edit':
            return edit_excerpt(state, payload)
        if action == 'trim':
            return trim_excerpt(state, payload)
        if action == 'queue':
            return queue_excerpts(state, payload)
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
            if action == 'confirm' and payload.get('excerpt_ids', []) != excerpt_ids(state):
                raise ValueError('另存精选的选择已改变，请刷新后重新确认。')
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
    elif sys.argv[1] in ('--grids', '--discover', '--retention'):
        grids(sys.argv[2:], discover=sys.argv[1] == '--discover', retention=sys.argv[1] == '--retention')
    elif len(sys.argv) == 2:
        apply_visual_review(journal.load(sys.argv[1]))
    else:
        sys.exit('video_review.py [review.json]')
