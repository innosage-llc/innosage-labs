"""Prepare previews and publish Codex review batches into the workspace state."""
import argparse
from collections import Counter
import json
import shutil
import subprocess
import sys
import tempfile

import journal
import live_covers
import merge_review
import operations
import scan
import scan_issue
import portable_images
from platform_io import STATE_FILENAME, WINDOWS, is_link, replace_file, workspace_root, Path

HERE = Path(__file__).resolve().parent
STATE = HERE / STATE_FILENAME


def build_helper(name, source):
    binary = HERE / name
    source = HERE / source
    if is_link(binary) or is_link(source):
        raise RuntimeError('本机预览工具位置异常。')
    if binary.is_file() and binary.stat().st_mtime_ns >= source.stat().st_mtime_ns:
        return binary
    # Reuse the compiler's SDK module cache across folders. Only the helper
    # source goes to swiftc. Its executable and all media stay in this workspace.
    with tempfile.TemporaryDirectory(prefix='build-', dir=HERE) as folder:
        output = Path(folder) / name
        subprocess.run(['swiftc', str(source), '-o', str(output)],
                       check=True, timeout=120)
        replace_file(output, binary)
    return binary


def scan_workspace(progress=None, poster_progress=None, posters=True):
    with operations.exclusive(HERE):
        video_state = HERE / 'video-review.json'
        if video_state.exists() or is_link(video_state):
            raise RuntimeError('此文件夹已有独立视频选片记录，请从视频选片台继续，或使用一键还原。')
        previous = journal.load(STATE) if STATE.exists() else None
        if previous and (previous.get('current_round') or previous['status'] not in ('scanning', 'awaiting_visual_review', 'adjusting')):
            if previous['status'] in ('awaiting_visual_review', 'adjusting', 'organized'):
                live_covers.repair(previous, STATE)
            print('已载入本轮存档。活动整理记录结束或安全还原后才能更新素材清单。')
            return
        commands = () if WINDOWS else ('swiftc',)
        missing = [name for name in commands if not shutil.which(name)]
        if missing:
            raise RuntimeError('缺少本机工具：' + ', '.join(missing))
        if WINDOWS:
            portable_images.image_tools()
        else:
            build_helper('preview', 'preview.swift')
        if previous and previous['status'] == 'scanning':
            previous = None
        output = HERE / 'scan.pending.json' if previous else STATE
        if is_link(HERE / 'grids'):
            raise RuntimeError('照片网格目录不能是链接。')
        rebuild = previous and any(scan.needs_preview(i, HERE / 'previews') for i in previous['items'])
        stage_dir = None
        preview_stage = None
        if previous:
            stage_dir = Path(tempfile.mkdtemp(prefix='.previews.pending-', dir=HERE))
            preview_stage = dict(dir=stage_dir, writes=set(), unlinks=set())
        try:
            state = scan.scan([workspace_root(HERE)], output, HERE / 'previews',
                              previous=previous, progress=progress, preview_stage=preview_stage)
            if previous:
                # Keep saved choices through a temporarily empty mount. The caller
                # will check the complete folder again on the next explicit retry.
                def has_media(items):
                    return any(Path(i['path']).suffix.lower() in scan.IMAGES | scan.VIDEOS
                               for i in items if not i.get('cleared'))
                if has_media(previous['items']) and not has_media(state['items']):
                    raise scan_issue.Failure(dict(code=scan_issue.EMPTY))
                before = {(item['id'], item.get('sha256'), item.get('kind')) for item in previous['items']}
                after = {(item['id'], item.get('sha256'), item.get('kind')) for item in state['items']}
                scan.commit_preview_stage(HERE / 'previews', preview_stage)
                if rebuild or before != after:
                    (HERE / 'grids' / 'index.json').unlink(missing_ok=True)
                replace_file(output, STATE)
                print('已更新素材清单，沿用未变化照片的已保存选择。')
        finally:
            if stage_dir is not None:
                shutil.rmtree(stage_dir, ignore_errors=True)
            if previous:
                output.unlink(missing_ok=True)
        live_covers.repair(state, STATE)
        if posters and any(item['kind'] in ('video', 'video_unverified', 'live_attachment') for item in state['items']):
            import video_previews
            video_previews.main(progress=poster_progress)


def grid_generation(runtime, entries):
    # Detect replacement of any page or source preview without hashing full originals.
    stamps = []
    for n, entry in enumerate(entries):
        paths = [runtime/'previews'/(entry['id']+'.jpg')]
        if n%16==0:
            paths.append(runtime/'grids'/f'grid-{n//16+1:02d}.jpg')
        for path in paths:
            if is_link(path) or not path.is_file():
                raise ValueError('网格或预览缺失。')
            stat = path.stat()
            stamps.append([stat.st_size,stat.st_mtime_ns])
    return dict(index=journal.digest(runtime/'grids'/'index.json'),stamps=stamps)


def grid_issue(state, runtime=HERE):
    """Keep reviewed screenshot cells as stable anchors for later pages."""
    folder = runtime / 'grids'
    index = folder / 'index.json'
    if is_link(folder) or is_link(index) or not index.is_file():
        return 'index_missing'
    try:
        entries = journal.load(index)
        if not isinstance(entries, list):
            return 'index_invalid'
        required = {i['id'] for i in state['items'] if i['kind'] == 'photo' and i.get('preview')}
        reviewed = set(state.get('visually_reviewed', []))
        allowed = {i['id']:i['path'] for i in state['items'] if i['id'] in required or
                   (i['kind']=='screenshot' and i['id'] in reviewed and i.get('preview'))}
        for n, entry in enumerate(entries, 1):
            if not isinstance(entry, dict) or type(entry.get('number')) is not int or entry['number'] != n:
                return 'number_invalid'
            key = entry.get('id')
            if key not in allowed or entry.get('path') != allowed.pop(key):
                return 'cell_changed'
            required.discard(key)
            if (n-1) % 16 == 0:
                page = folder / f'grid-{(n-1)//16+1:02d}.jpg'
                if is_link(page) or not page.is_file() or not page.stat().st_size:
                    return 'page_missing'
        if required:
            return 'photo_missing'
        marker = folder/'generation.json'
        if is_link(marker):
            return 'generation_invalid'
        if marker.exists() and journal.load(marker)!=grid_generation(runtime,entries):
            return 'generation_changed'
        return None
    except (OSError, ValueError, TypeError, KeyError):
        return 'index_invalid'


def grid_current(state, runtime=HERE):
    return grid_issue(state, runtime) is None


def make_grids():
    with operations.exclusive(HERE):
        state = journal.load(STATE)
        if state['status'] not in ('awaiting_visual_review', 'adjusting'):
            raise RuntimeError('请先完成扫描，或从结果页进入继续调整。')
        folder = HERE / 'grids'
        if is_link(folder):
            raise RuntimeError('照片网格目录不能是链接。')
        photos = [i for i in state['items'] if i['kind'] == 'photo']
        if any(i.get('preview') and not scan.has_preview(i, HERE / 'previews') for i in photos):
            raise RuntimeError('照片预览文件缺失，请用选项 1重新运行 curate 修复预览。')
        if not grid_current(state):
            (folder / 'generation.json').unlink(missing_ok=True)
            (folder / 'index.json').unlink(missing_ok=True)
            if WINDOWS:
                portable_images.grids(state, HERE / 'grids')
            else:
                binary = build_helper('grids-tool', 'grids.swift')
                subprocess.run([str(binary), STATE_FILENAME], cwd=HERE, check=True)
            if not grid_current(state):
                raise RuntimeError('照片网格生成不完整，请检查空间和写入权限。')
        missing = sum(not i.get('preview') and not i.get('analysis_unavailable') for i in photos)
        if missing:
            raise RuntimeError(f'{missing} 张照片缺少预览。请用选项 1运行 curate 重试。若仍失败，'
                               '请检查原图和预览工具，仅对确认无法解码的照片按 review.md 记录 unavailable。')
        if not (folder/'generation.json').exists():
            journal.save(folder/'generation.json',grid_generation(HERE,journal.load(folder/'index.json')))
        print(folder)


def review_checks(state):
    index = review_index(state)
    groups = merge_review.pending_scene_groups(state, index)
    edges = merge_review.pending_scene_boundaries(state, index)
    return dict(groups=groups[:10], edges=edges[:max(0,10-len(groups))],
                remaining_groups=len(groups), remaining_edges=len(edges))


def show_checks():
    print(json.dumps(review_checks(journal.load(STATE)), ensure_ascii=False))


def scene_check():
    state = journal.load(STATE)
    print(json.dumps(pending_scene_boundaries(state), ensure_ascii=False))


def group_check():
    state = journal.load(STATE)
    print(json.dumps(merge_review.pending_scene_groups(state, review_index(state)), ensure_ascii=False))


def review_index(state):
    reviewable = sum(item['kind'] == 'photo' and not item.get('analysis_unavailable')
                     for item in state['items'])
    if reviewable < 2:
        return []
    path = HERE / 'grids' / 'index.json'
    if not path.is_file():
        raise RuntimeError('请先运行 grids 生成照片网格，再运行 scene-check 复核场景分界。')
    index = journal.load(path)
    indexed = {entry['id'] for entry in index}
    if any(item['kind'] == 'photo' and not item.get('analysis_unavailable')
           and item['id'] not in indexed for item in state['items']):
        raise RuntimeError('照片网格缺少可审核的照片，请重新生成网格后再复核场景分界。')
    return index


def pending_scene_boundaries(state):
    return merge_review.pending_scene_boundaries(state, review_index(state))


def combine_first_live_review(state):
    # Saved decisions and later sound passes are advice-only. Never persist cue text.
    initial = [i for i in state['items'] if i.pop('first_live_review', False)]
    if not initial or state.get('current_round'):
        return
    import video_context
    transient = dict(state, items=[i.copy() for i in state['items']])
    video_context.attach_live(transient)
    supported = {i['id'] for i in transient['items'] if i.get('live_sound_keep')}
    for photo in initial:
        if (photo['kind']=='photo' and photo['id'] in supported
                and photo.get('recommendation') is False and not photo.get('user_hold')
                and not photo.get('user_modified') and not photo.get('feedback_fields')
                and not photo.get('analysis_unavailable') and photo.get('live_mode','complete')=='complete'):
            photo['selection'] = True


def finish(*, guard=None):
    with operations.exclusive(HERE):
        if guard:
            guard()
        state = journal.load(STATE)
        if state['status'] not in ('awaiting_visual_review', 'adjusting'):
            raise RuntimeError('当前不能发布分析结果。')
        if state['errors']:
            raise RuntimeError(f'扫描发现无法访问的文件夹。请检查 {STATE_FILENAME} 中的 errors。')
        pending = [
            item for item in state['items']
            if item['kind'] == 'photo' and item.get('recommendation') is None
            and not item.get('analysis_unavailable')
        ]
        if pending:
            raise RuntimeError(f'仍有 {len(pending)} 张照片未发布视觉判断或无法分析原因。')
        index = review_index(state)
        groups = merge_review.pending_scene_groups(state, index)
        if groups:
            raise RuntimeError(f'仍有 {len(groups)} 组需核对主体和互动。运行 group-check，按 review.md 用 apply-review 保存 scene_coherence，再检查两份清单。')
        boundaries = merge_review.pending_scene_boundaries(state, index)
        if boundaries:
            raise RuntimeError(f'仍有 {len(boundaries)} 处场景分界未复核。运行 scene-check，按 review.md 用 apply-review 保存 scene_separations，再检查两份清单。')
        combine_first_live_review(state)
        state['analysis_complete'] = True
        state['review_strength'] = state.get('desired_strength', 'smart')
        journal.save(STATE, state)


def status(runtime=HERE):
    path = runtime / STATE_FILENAME
    if is_link(path):
        raise ValueError('审核记录位置不能是链接。')
    run = journal.event_run(runtime)
    import curation_control
    issue = scan_issue.current(runtime, curation_control.snapshot(runtime))
    if issue:
        print(json.dumps(dict(status='blocked', analysis_complete=False, event_run=run,
                              scan_issue=scan_issue.describe(issue)), ensure_ascii=False))
        return
    if not path.exists():
        if run:
            print(json.dumps(dict(status='scanning', has_current_round=False, event_run=run)))
        elif any((runtime / name).exists() for name in ('scan-v3.json','scan.json','video-review.json')) or (
                workspace_root(runtime) / '.照片整理系统' / 'scan.json').exists():
            raise RuntimeError('请先核对旧版或独立视频工作台的整理记录。')
        else:
            print(json.dumps(dict(status='not_started', has_current_round=False, event_run=None)))
        return
    state = journal.load(path)
    photos = [item for item in state['items'] if item['kind'] == 'photo']
    print(json.dumps({
        'status': state['status'],
        'has_current_round': bool(state.get('current_round')),
        'event_run': run,
        'last_cleanup': state.get('last_cleanup'),
        'last_action': state.get('last_action'),
        'analysis_complete': state.get('analysis_complete', False),
        'review_strength': state.get('review_strength'),
        'desired_strength': state.get('desired_strength', 'smart'),
        'counts': dict(Counter(item['kind'] for item in state['items'] if not item.get('cleared'))),
        'cleared_count': sum(1 for item in state['items'] if item.get('cleared')),
        'reviewed_photos': sum(item.get('recommendation') is not None for item in photos if not item.get('cleared')),
        'unavailable_photos': sum(bool(item.get('analysis_unavailable')) for item in photos if not item.get('cleared')),
        'pending_photos': sum(item.get('recommendation') is None and not item.get('analysis_unavailable') for item in photos if not item.get('cleared')),
        'errors': state.get('errors', []),
        'last_error': state.get('last_error'),
    }, ensure_ascii=False))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest='command', required=True)
    actions = {'scan': scan_workspace, 'grids': make_grids, 'review-checks': show_checks, 'scene-check': scene_check, 'group-check': group_check,
               'finish': finish, 'status': status}
    for action in actions:
        sub.add_parser(action)
    frames = sub.add_parser('live-moments')
    frames.add_argument('number', type=int)
    frames.add_argument('--suggest', nargs=3)
    batch = sub.add_parser('apply-review')
    batch.add_argument('file', type=Path)
    args = parser.parse_args()
    try:
        if args.command == 'live-moments':
            with operations.exclusive(HERE):
                data = journal.load(STATE)
                if data.get('status') not in ('awaiting_visual_review','adjusting'):
                    raise ValueError('请在选片阶段核对实况。')
                result = live_covers.agent_samples(data, args.number, args.suggest)
                if args.suggest:
                    journal.save(STATE, data)
                print(json.dumps(result))
        elif args.command == 'apply-review':
            merge_review.merge(journal.load(args.file))
            show_checks()
        else:
            actions[args.command]()
    except scan_issue.Failure as error:
        import curation
        curation.record_scan_failure(curation.load(), error.issue)
        print(str(error), file=sys.stderr)
        return 1
    except (OSError, ValueError, KeyError, RuntimeError, subprocess.CalledProcessError) as error:
        print(str(error), file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
