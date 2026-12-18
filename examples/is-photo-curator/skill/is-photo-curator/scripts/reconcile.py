"""Incremental, journalled adjustments against the original round snapshot."""
import os
import uuid
import journal
from platform_io import DISCARD_PHOTOS, DISCARD_VIDEOS, KEEP_PHOTOS, is_link, move_verified, Path

CATEGORIES = {'screenshot':'截图', 'video':'独立视频', 'live_attachment':'Live动态附件'}


def archive_folder(category):
    return {KEEP_PHOTOS:'保留', CATEGORIES['video']:'保留',
            DISCARD_PHOTOS:'待删除', DISCARD_VIDEOS:'待删除',
            CATEGORIES['live_attachment']:'待删除'}.get(category, category)


def photo_category(photo, archive_kept):
    if photo.get('analysis_unavailable') or photo.get('user_hold'):
        return None
    if photo.get('selection') is False:
        return DISCARD_PHOTOS
    if archive_kept and photo.get('selection') is True and not photo.get('analysis_unavailable'):
        return KEEP_PHOTOS
    return None


def live_category(photo, still_category):
    if still_category == DISCARD_PHOTOS:
        return DISCARD_PHOTOS
    return CATEGORIES['live_attachment'] if photo.get('live_mode') == 'static' else still_category

def verify(log, progress=lambda *args: None, signatures=None):
    data = journal.load(log)
    ops = {o['source']: o for o in data['operations']}
    inventory = data['inventory']
    for i, item in enumerate(inventory, 1):
        source = Path(item['path'])
        op = ops.get(str(source))
        if op and op['state'] not in ('planned', 'restored', 'moved'):
            raise RuntimeError('上次操作中断，请先一键还原：' + str(source))
        target = Path(op['destination']) if op and op['state'] == 'moved' else source
        journal.check_parents(target)
        if op and op['state'] == 'moved' and (source.exists() or source.is_symlink()):
            raise RuntimeError('原路径被占用，不能覆盖：' + str(source))
        typ = item.get('type', 'file')
        if typ == 'symlink':
            if not is_link(target) or os.readlink(target) != item['target']:
                raise RuntimeError('符号链接缺失或改变：' + str(target))
        elif typ == 'special':
            if not target.exists(): raise RuntimeError('文件缺失：' + str(target))
        else:
            if target.is_symlink() or not target.is_file(): raise RuntimeError('文件缺失或内容已改变：' + str(target))
            before = target.stat()
            if not journal.matches_inventory_file(target, item):
                raise RuntimeError('文件缺失或内容已改变：' + str(target))
            after = target.stat()
            if (before.st_ino,before.st_size,before.st_mtime_ns) != (after.st_ino,after.st_size,after.st_mtime_ns):
                raise RuntimeError('核验期间文件发生改变：' + str(target))
        if signatures is not None:
            info=target.lstat()
            signatures[str(target)] = [info.st_ino,info.st_size,info.st_mtime_ns]
        progress('核对文件完整性', i, len(inventory))
    return data

def plan(state, log, progress=lambda *args: None):
    data = verify(log, progress)
    existing = {o['source']:o for o in data['operations']}
    inventory = {x['path']:x for x in data['inventory']}
    byid = {x['id']:x for x in state['items'] if 'id' in x}
    pairs = {}
    motion_by_photo = {}
    for photo in state['items']:
        if photo['kind'] != 'photo' or not photo.get('paired_id'): continue
        video = byid.get(photo['paired_id'])
        if video and video.get('kind') == 'live_attachment' and video.get('paired_id') == photo.get('id'):
            pairs[video['path']] = photo
            motion_by_photo[photo['path']] = video['path']
    data['live_pairs'] = motion_by_photo
    created_dirs = set(data.get('created_dirs', []))
    created_dirs.update(str(Path(o['destination']).parent) for o in data['operations'] if o.get('created_dir'))
    data['created_dirs'] = sorted(created_dirs)
    tasks = []
    destinations = {}
    reserved = {}

    def free_for(candidate, source):
        key = str(candidate).casefold()
        if key in reserved and reserved[key] != source:
            return False
        recorded = existing.get(source)
        if recorded and recorded['state'] == 'moved' and Path(recorded['destination']) == candidate:
            return True
        return not (candidate.exists() or candidate.is_symlink())

    ordered = sorted(state['items'], key=lambda x: x['kind']=='live_attachment')
    archive_kept = state.get('archive_layout') == 'unified-v1' or state.get('archive_kept_photos', False)
    for item in ordered:
        kind = item['kind']
        if kind == 'live_attachment':
            photo = pairs.get(item['path'])
            if not photo or photo.get('user_hold') or photo.get('analysis_unavailable'): continue
            if photo.get('live_mode','complete') not in ('complete','static'):
                raise RuntimeError('实况保留方式无效：' + photo['path'])
            category = live_category(photo, photo_category(photo, archive_kept))
        elif kind == 'video':
            # Mixed decisions are frozen only by the shared confirmation.
            # Never move a held clip, including one already archived.
            if item.get('paired_id') or item.get('video_choice', 'keep') not in ('keep', 'discard'):
                continue
            category = DISCARD_VIDEOS if item.get('video_choice') == 'discard' else ('录屏' if item.get('screen_archive') else CATEGORIES['video'])
        elif kind == 'photo':
            if item.get('user_hold') or item.get('analysis_unavailable'): continue
            category = photo_category(item, archive_kept)
        else:
            category = CATEGORIES.get(kind)
        if kind not in ('photo', *CATEGORIES):
            continue
        source = item['path']
        op = existing.get(source)
        want_moved = category is not None
        dst = None
        if want_moved:
            src = Path(source)
            # Keep old interrupted rounds on their confirmed filing policy.
            directory = src.parent / category
            if state.get('archive_layout') == 'unified-v1':
                roots = [Path(r) for r in state['roots'] if Path(r) in src.parents]
                if len(roots) != 1 or '..' in src.parts:
                    raise RuntimeError('原件不在所选文件夹内。')
                directory = roots[0] / archive_folder(category)
            preferred_stem = src.stem
            paired_archive = category in (KEEP_PHOTOS, DISCARD_PHOTOS)
            if kind == 'live_attachment' and paired_archive:
                photo = pairs[source]
                photo_dest = destinations.get(photo['path'])
                if photo_dest:
                    directory = Path(photo_dest).parent
                    preferred_stem = Path(photo_dest).stem
            journal.check_parents(directory / src.name)
            if is_link(directory) or (directory.exists() and not directory.is_dir()): raise RuntimeError('归档位置被占用或是链接：' + str(directory))
            paired_video = motion_by_photo.get(source) if paired_archive and live_category(item, category) == category else None

            def available(candidate):
                if not free_for(candidate, source):
                    return False
                if paired_video:
                    motion = candidate.with_suffix(Path(paired_video).suffix)
                    return free_for(motion, paired_video)
                return True

            if op and Path(op['destination']).parent == directory:
                candidate = Path(op['destination'])
                if candidate.stem == preferred_stem and available(candidate):
                    dst = candidate
                elif kind != 'live_attachment' and available(candidate):
                    dst = candidate
            if dst is None:
                dst = directory / (preferred_stem + src.suffix)
                if kind == 'live_attachment' and paired_archive and not available(dst):
                    raise RuntimeError('实况归档路径已被占用：' + str(dst))
                while not available(dst):
                    dst = directory / (preferred_stem + '-' + uuid.uuid4().hex + src.suffix)
            reserved[str(dst).casefold()] = source
            if paired_video:
                reserved[str(dst.with_suffix(Path(paired_video).suffix)).casefold()] = paired_video
            destinations[source] = str(dst)
        if not op and want_moved:
            original = inventory.get(source)
            if not original or original.get('type', 'file') != 'file':
                raise RuntimeError('原始清单缺少文件：' + source)
            op = {'source':source, 'destination':str(dst), 'sha256':original['sha256'], 'state':'planned'}
            data['operations'].append(op)
            existing[source] = op
        if not op: continue
        currently_moved = op['state'] == 'moved'
        if currently_moved and (not want_moved or str(dst) != op['destination']):
            if Path(source).exists() or Path(source).is_symlink():
                raise RuntimeError('原路径被占用，不能覆盖：' + source)
            tasks.append((source, False, None))
        if want_moved and (not currently_moved or str(dst) != op['destination']):
            tasks.append((source, True, str(dst)))
    journal.save(log, data)
    return tasks

def move(log, source, want_moved, target=None):
    data = journal.load(log)
    op = next(x for x in data['operations'] if x['source'] == source)
    if want_moved and target and target != op['destination']:
        if op['state'] not in ('planned','restored'):
            raise RuntimeError('必须先安全恢复原位才能更换归档位置：' + source)
        op.setdefault('events',[]).append({'action':'redirect','from':op['destination'],'to':target,'time':journal.stamp()})
        op['destination'] = target
        op['created_dir'] = False
        journal.save(log,data)
    src, dst = Path(op['source']), Path(op['destination'])
    journal.check_parents(src); journal.check_parents(dst)
    if src.is_symlink() or dst.is_symlink(): raise RuntimeError('路径是符号链接')
    if want_moved:
        if not src.is_file() or journal.digest(src) != op['sha256']:
            raise RuntimeError('源文件缺失或改变：' + str(src))
        if dst.exists(): raise RuntimeError('归档路径已被占用：' + str(dst))
        if not dst.parent.exists():
            op['created_dir'] = True; journal.save(log, data)
            dst.parent.mkdir(); journal.sync_directory(dst.parent.parent)
            dirs=set(data.get('created_dirs',[])); dirs.add(str(dst.parent)); data['created_dirs']=sorted(dirs); journal.save(log,data)
        op['state'] = 'moving'; op.setdefault('events',[]).append({'action':'archive','status':'started','time':journal.stamp()}); journal.save(log, data)
        move_verified(src, dst, op['sha256'], journal.digest)
        op['state'] = 'moved'; op.setdefault('events',[]).append({'action':'archive','status':'complete','time':journal.stamp()}); journal.save(log, data)
    else:
        if not dst.is_file() or journal.digest(dst) != op['sha256']:
            raise RuntimeError('归档文件缺失或改变：' + str(dst))
        if src.exists(): raise RuntimeError('原路径已被占用：' + str(src))
        op['state'] = 'restoring'; op.setdefault('events',[]).append({'action':'restore','status':'started','time':journal.stamp()}); journal.save(log, data)
        move_verified(dst, src, op['sha256'], journal.digest)
        op['state'] = 'restored'; op.setdefault('events',[]).append({'action':'restore','status':'complete','time':journal.stamp()}); journal.save(log, data)

def recover_interrupted_steps(log):
    """Locate audited originals before resuming a user-confirmed plan."""
    data = journal.load(log)
    recovery = []
    for op in data['operations']:
        if op['state'] not in ('moving', 'restoring'):
            continue
        source, destination = Path(op['source']), Path(op['destination'])
        for path in (source, destination):
            journal.check_parents(path)
            if is_link(path) or (path.exists() and (not path.is_file() or journal.digest(path) != op['sha256'])):
                raise RuntimeError('中断恢复遇到冲突或内容变更：' + str(path))
        has_source, has_destination = source.is_file(), destination.is_file()
        if not (has_source or has_destination):
            raise RuntimeError('中断记录对应的原始与归档文件均缺失：' + str(source))
        finish_linked_move = has_source and has_destination
        if finish_linked_move and not journal.same_inode(source, destination):
            raise RuntimeError('原路径与归档位置各有独立文件，无法安全继续：' + str(source))
        if op['state'] == 'moving':
            result = 'moved' if has_destination else 'planned'
            direction = (source, destination)
        else:
            result = 'restored' if has_source else 'moved'
            direction = (destination, source)
        recovery.append((op, result, direction, finish_linked_move))
    for op, result, direction, finish_linked_move in recovery:
        if finish_linked_move:
            move_verified(*direction, op['sha256'], journal.digest)
        op['state'] = result
        op.setdefault('events', []).append({'action': 'resume', 'status': result, 'time': journal.stamp()})
        journal.save(log, data)


def execute(state, log, progress=lambda *args: None, signatures=None):
    tasks = plan(state, log, progress)
    for i, (source, want_moved, target) in enumerate(tasks, 1):
        progress('移动步骤', i-1, len(tasks))
        move(log, source, want_moved, target)
        progress('移动步骤', i, len(tasks))
    journal.sync_asset_manifest(log)
    data=journal.load(log)
    directories={Path(p) for p in data.get('created_dirs',[])} | {Path(op['destination']).parent for op in data['operations'] if op.get('created_dir')}
    for directory in directories:
        try:
            directory.rmdir()
            journal.sync_directory(directory.parent)
        except OSError:
            pass  # Only empty folders created by this round may be removed.
    verify(log, lambda stage, n, total: progress('最终核对', n, total), signatures)
    return len({source for source, _, _ in tasks})

def summary(state, log):
    data = journal.load(log)
    moved = {o['source']:o for o in data['operations'] if o['state'] == 'moved'}
    items = state['items']; photos = [x for x in items if x['kind']=='photo']
    categories = {source: Path(op['destination']).parent.name for source, op in moved.items()}
    # Normalize both earlier archives and shared folders for legacy counters.
    for i in items:
        source = i['path']
        if categories.get(source) == '保留':
            categories[source] = CATEGORIES['video'] if i['kind']=='video' else KEEP_PHOTOS
        elif categories.get(source) == '待删除':
            categories[source] = DISCARD_VIDEOS if i['kind']=='video' else DISCARD_PHOTOS
    screens = sum(c=='录屏' for c in categories.values())
    counts = {k:sum(x['path'] in moved for x in items if x['kind']==k) for k in ('screenshot','video')}
    archive_kept = state.get('archive_layout') == 'unified-v1' or state.get('archive_kept_photos', False)
    kept_originals = sum(photo['path'] not in moved for photo in photos)
    kept_archived = sum(categories.get(photo['path']) == KEEP_PHOTOS for photo in photos)
    discarded = [photo for photo in photos if categories.get(photo['path']) == DISCARD_PHOTOS]
    kept_pending = sum(
        (categories.get(photo['path']) == KEEP_PHOTOS) != (photo_category(photo, archive_kept) == KEEP_PHOTOS)
        for photo in photos if not photo.get('user_hold')
    )
    byid={x['id']:x for x in items if 'id' in x}
    live_total=live_complete=live_static=live_discarded=live_mismatch=live_pending=0
    confirmed_videos=set()
    for photo in photos:
        video=byid.get(photo.get('paired_id'))
        if not video or video.get('kind')!='live_attachment' or video.get('paired_id')!=photo.get('id'): continue
        confirmed_videos.add(video['id'])
        live_total += 1
        still_folder, motion_folder = categories.get(photo['path']), categories.get(video['path'])
        if still_folder == KEEP_PHOTOS and motion_folder == DISCARD_PHOTOS:
            motion_folder = CATEGORIES['live_attachment']
        same_location = not still_folder and not motion_folder
        if still_folder and still_folder == motion_folder:
            still_path = Path(moved[photo['path']]['destination'])
            motion_path = Path(moved[video['path']]['destination'])
            same_location = still_path.parent == motion_path.parent and still_path.stem == motion_path.stem
        if same_location and still_folder in (None, KEEP_PHOTOS): live_complete += 1
        elif same_location and still_folder == DISCARD_PHOTOS: live_discarded += 1
        elif still_folder in (None, KEEP_PHOTOS) and motion_folder == CATEGORIES['live_attachment']: live_static += 1
        else: live_mismatch += 1
        desired_still = photo_category(photo, archive_kept)
        desired_motion = live_category(photo, desired_still)
        motion_matches = desired_motion != desired_still or same_location
        if not photo.get('user_hold') and ((still_folder, motion_folder) != (desired_still, desired_motion) or not motion_matches):
            live_pending += 1
    pending = sum(photo['size'] for photo in discarded)
    pending += sum(x['size'] for x in items if x['kind']=='live_attachment' and categories.get(x['path']) == DISCARD_PHOTOS)
    unknown=sum(x['kind']=='video_unverified' or (x['kind']=='live_attachment' and x.get('id') not in confirmed_videos) for x in items)
    videos = [x for x in items if x['kind'] == 'video']
    videos_held = sum(x.get('video_choice') == 'review' for x in videos)
    videos_pending = sum(x['path'] not in moved and x.get('video_choice') != 'review' for x in videos)
    discarded_videos = [x for x in videos if categories.get(x['path']) == DISCARD_VIDEOS]
    pending += sum(x['size'] for x in discarded_videos)
    return {'before_photos':len(photos),'kept_photos':kept_originals,'held_photos':sum(bool(x.get('user_hold')) for x in photos),'archived_photos':len(discarded),'kept_archived_photos':kept_archived,'kept_photos_pending':kept_pending,'screenshots':counts['screenshot'],'recordings':screens,'videos':counts['video']-len(discarded_videos)-screens,'videos_discarded':len(discarded_videos),'videos_held':videos_held,'videos_pending':videos_pending,'live':live_static,'live_total':live_total,'live_complete':live_complete,'live_discarded':live_discarded,'live_mismatch':live_mismatch,'live_pending':live_pending,'unknown_videos':unknown,'pending_bytes':pending}
