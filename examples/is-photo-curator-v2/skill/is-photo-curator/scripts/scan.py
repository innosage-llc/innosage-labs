"""Read-only inventory, local GPS extraction, and candidate grouping for Photo Curator v2."""
import datetime
import hashlib
import json
import math
import os
import re
import shutil
import subprocess

from journal import save
from platform_io import ARCHIVE_FOLDERS, EXPORT_MARKER, is_exported_excerpt, STATE_FILENAME, WINDOWS, is_link, Path, walk, run_media_process, staged_file
import portable_images
from burst_gif import usable_bursts

HERE = Path(__file__).resolve().parent
IMAGES = {'.jpg', '.jpeg', '.heic', '.heif', '.png', '.webp', '.tif', '.tiff'}
VIDEOS = {'.mp4', '.mov', '.m4v', '.avi', '.mkv', '.webm'}
LAUNCHERS = {
    '选片台.command', '选片台.cmd',
    '照片审核台.command', '一键还原.command', '照片审核台.cmd', '一键还原.cmd',
}

ISO6709_RE = re.compile(r'([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)(?:[+-]\d+(?:\.\d+)?)?/?$')


def parse_iso6709(value):
    """Parse QuickTime/MP4 ISO 6709 GPS coordinate string (e.g. '+24.7821+110.4962+150.0/')."""
    if not isinstance(value, str):
        return None
    match = ISO6709_RE.match(value.strip())
    if not match:
        return None
    try:
        lat = float(match.group(1))
        lon = float(match.group(2))
    except ValueError:
        return None
    if not (math.isfinite(lat) and math.isfinite(lon)):
        return None
    if not (-90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0) or (lat == 0.0 and lon == 0.0):
        return None
    return {'lat': round(lat, 6), 'lon': round(lon, 6)}


def video_gps(metadata):
    """Extract local GPS coordinates from QuickTime / MP4 format tags when present."""
    tags = {k.lower(): v for k, v in (metadata or {}).get('tags', {}).items()}
    for key in ('com.apple.quicktime.location.iso6709', 'location', 'location-eng', 'xyz'):
        coords = parse_iso6709(tags.get(key))
        if coords:
            return coords
    return None


def fingerprint(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for block in iter(lambda: f.read(1024 * 1024), b''):
            h.update(block)
    return h.hexdigest()


def header_excludes_motion_pair(path):
    """Inspect QuickTime track keys ffprobe may omit, without reading the video payload."""
    try:
        with path.open('rb') as source:
            size = os.fstat(source.fileno()).st_size
            for _ in range(128):
                offset = source.tell()
                header = source.read(8)
                if len(header) != 8:
                    break
                length = int.from_bytes(header[:4], 'big')
                if length == 1:
                    length = int.from_bytes(source.read(8), 'big')
                remaining = offset + length - source.tell()
                if remaining < 0 or offset + length > size:
                    break
                if header[4:] == b'moov':
                    if not 0 < remaining <= 8 * 1024**2:
                        break
                    keys = source.read(remaining).lower()
                    return (len(keys) == remaining and b'still-image-time' not in keys
                            and b'com.apple.quicktime.content.identifier' not in keys)
                source.seek(offset + length)
    except OSError:
        pass
    return False


def video_metadata(path):
    result = run_media_process(
        ['ffprobe', '-v', 'error', '-show_entries',
         'format=duration:format_tags:stream=codec_type,codec_tag_string:stream_disposition=attached_pic',
         '-of', 'json', os.fspath(path)],
        check=True, capture_output=True, text=True, timeout=60,
    )
    data = json.loads(result.stdout)
    streams = data.get('streams', [])
    audio = {s.get('codec_tag_string') for s in streams if s.get('codec_type') == 'audio'}
    dual = {'mp4a', 'apac'} <= audio
    return dict(data.get('format', {}),
                dual_camera_audio=dual,
                motion_keys_clear=dual and header_excludes_motion_pair(Path(path)),
                has_audio_stream=any(s.get('codec_type') == 'audio' for s in streams),
                has_timed_metadata=any(s.get('codec_type') == 'data' for s in streams),
                has_video_stream=any(
        stream.get('codec_type') == 'video' and not stream.get('disposition', {}).get('attached_pic')
        for stream in streams
    ))


def capture_seconds(value):
    try:
        captured = datetime.datetime.strptime(value, '%Y:%m:%d %H:%M:%S')
        return (captured - datetime.datetime(1970, 1, 1)).total_seconds()
    except (ValueError, TypeError):
        return None


def candidates(items):
    photos = [x for x in items if x['kind'] == 'photo' and not x.get('cleared')]
    parents = list(range(len(photos)))
    flags = [set() for _ in photos]

    def root(i):
        while parents[i] != i:
            parents[i] = parents[parents[i]]
            i = parents[i]
        return i
    exact, timed = {}, []
    for i, photo in enumerate(photos):
        digest = photo.get('sha256')
        if digest:
            first = exact.setdefault(digest, i)
            if first != i:
                flags[i].add('exact'); flags[first].add('exact')
                parents[root(i)] = root(first)
        timestamp = capture_seconds(photo.get('display_time') or photo.get('captured'))
        if timestamp is not None and photo.get('dhash') and photo.get('luma_range', 1) > 0:
            reliable_time = bool(photo.get('captured') or photo.get('time_source') == '文件名时间（备用）')
            timed.append((timestamp, i, int(photo['dhash'], 16), reliable_time))
    timed.sort()
    start = 0
    for index, (timestamp, i, dhash, reliable) in enumerate(timed):
        while timestamp - timed[start][0] > 90:
            start += 1
        for earlier, j, other_hash, other_reliable in timed[start:index]:
            if photos[i].get('sha256') and photos[i]['sha256'] == photos[j].get('sha256'):
                continue
            if bin(dhash ^ other_hash).count('1') <= 6:
                flags[i].add('near'); flags[j].add('near')
                if reliable and other_reliable and timestamp - earlier <= 2:
                    flags[i].add('burst_candidate'); flags[j].add('burst_candidate')
                parents[root(i)] = root(j)
    grouped = {}
    for i, item in enumerate(photos):
        item['similarity'] = sorted(flags[i])
        grouped.setdefault(root(i), []).append(item['id'])
    byid = {p['id']: p for p in photos}
    def sortkey(pid):
        p = byid[pid]
        return (p.get('display_time') or '9999', p['path'])
    groups = [sorted(ids, key=sortkey) for ids in grouped.values() if len(ids) > 1]
    return sorted(groups, key=lambda ids: sortkey(ids[0]))


def _has_live_video_marker(tags):
    if tags.get('com.apple.quicktime.content.identifier'):
        return True
    return any('still-image-time' in k.lower() or 'live-photo' in k.lower() for k in tags)


def _pair_live(video, still, reason):
    video['kind'] = 'live_attachment'
    video['paired_id'] = still['id']
    still['paired_id'] = video['id']
    video['reason'] = reason


def identify_videos(items, recovered=None):
    """Pair Live Photo motion clips with matching stills, then classify remaining playable videos."""
    stills = {}
    stem_stills = {}
    for item in items:
        if item['kind'] != 'photo' or item.get('cleared') or item.get('paired_id'):
            continue
        if item.get('asset_id'):
            stills.setdefault(item['asset_id'].lower(), []).append(item)
        else:
            p = Path(item['path'])
            stem_stills.setdefault((p.parent, p.stem.casefold()), []).append(item)

    videos = {}
    for item in items:
        if item['kind'] != 'video_unverified' or item.get('cleared') or item.get('paired_id') or item.get('manual_independent_video'):
            continue
        tags = item.get('video_metadata', {}).get('tags', {})
        asset = tags.get('com.apple.quicktime.content.identifier', '').lower()
        if asset:
            videos.setdefault(asset, []).append(item)

    # Pass 1: Exact asset_id pairing (tie-breaking duplicate still copies by same directory & stem)
    for asset, matches in videos.items():
        if len(matches) != 1:
            continue
        video = matches[0]
        photo_matches = [p for p in stills.get(asset, []) if not p.get('paired_id')]
        still = None
        reason = '静态照片与视频的实况标识一致'
        if len(photo_matches) == 1:
            still = photo_matches[0]
        elif len(photo_matches) > 1:
            vpath = Path(video['path'])
            local = [p for p in photo_matches
                     if Path(p['path']).parent == vpath.parent and Path(p['path']).stem.casefold() == vpath.stem.casefold()]
            if len(local) == 1:
                still = local[0]
                reason = '同目录同名照片与视频的实况标识一致'
        if not still:
            continue
        if recovered is not None and still['id'] not in recovered:
            continue
        _pair_live(video, still, reason)

    # Pass 2: Same-directory, same-stem fallback when JPEG export stripped MakerNote asset_id
    for item in items:
        if item['kind'] != 'video_unverified' or item.get('cleared') or item.get('paired_id') or item.get('manual_independent_video'):
            continue
        metadata = item.get('video_metadata', {})
        tags = metadata.get('tags', {})
        try:
            duration = float(metadata.get('duration', 0))
        except (TypeError, ValueError):
            duration = 0
        if not (0 < duration <= 4.5 and _has_live_video_marker(tags)):
            continue
        vpath = Path(item['path'])
        candidates = [p for p in stem_stills.get((vpath.parent, vpath.stem.casefold()), []) if not p.get('paired_id')]
        if len(candidates) != 1:
            continue
        still = candidates[0]
        if recovered is not None and still['id'] not in recovered:
            continue
        _pair_live(item, still, '同目录同名照片与实况短片配对')

    classify_unverified_videos(items)


def camera_recording(metadata, tags):
    """Require corroborating capture signals. An extension or timestamp alone is insufficient."""
    if (not metadata.get('has_audio_stream')
            or any('still-image-time' in k.lower() or 'live-photo' in k.lower() for k in tags)):
        return False
    apple_device = (tags.get('com.apple.quicktime.make') == 'Apple'
                    and tags.get('com.apple.quicktime.model', '').startswith(('iPhone', 'iPad')))
    intent = tags.get('com.apple.quicktime.full-frame-rate-playback-intent')
    if metadata.get('dual_camera_audio') and not metadata.get('motion_keys_clear'):
        return False
    dual = (apple_device and metadata.get('dual_camera_audio') is True
            and intent in ('0', '0.000000', '1', '1.000000')
            and 4 < float(metadata['duration']) <= 15)
    if metadata.get('has_timed_metadata') is not False and not dual:
        return False
    apple = apple_device and (dual or intent in ('1', '1.000000'))
    try:
        android = (bool(tags.get('com.android.version'))
                   and 0 < float(tags.get('com.android.capture.fps', 0)) < math.inf)
        recorded = (tags.get('com.apple.quicktime.creationdate') if apple else tags.get('creation_time'))
        return bool((apple or android) and recorded and
                    datetime.datetime.fromisoformat(recorded.replace('Z', '+00:00')).tzinfo)
    except (ValueError, TypeError, AttributeError):
        return False


def classify_unverified_videos(items):
    from video_screen import capture_marker
    still_paths = [Path(x['path']) for x in items if x['kind'] == 'photo' and not x.get('cleared')]
    stems = {path.stem.casefold() for path in still_paths}
    local_stems = {(path.parent, path.stem.casefold()) for path in still_paths}
    for item in items:
        if item['kind'] != 'video_unverified' or item.get('cleared'):
            continue
        metadata = item.get('video_metadata', {})
        tags = metadata.get('tags', {})
        try:
            duration = float(metadata.get('duration', 0))
        except (TypeError, ValueError):
            duration = 0
        playable = bool(metadata.get('has_video_stream') and math.isfinite(duration) and duration > 0)
        if not playable:
            item['reason'] = '未能确认可读的视频轨，保留原位'
            continue

        asset = tags.get('com.apple.quicktime.content.identifier')
        path = Path(item['path'])
        same_local_stem = (path.parent, path.stem.casefold()) in local_stems
        recorded_by_meta = (
            tags.get('composer', '').casefold() == 'meta ai'
            and tags.get('copyright', '').casefold() == 'meta ai'
            and 'app=Meta AI' in tags.get('comment', '').split('&')
        )
        # In non-destructive v2, every remaining playable unpaired video is a first-class video
        # grouped by Event, Time, and Similarity rather than quarantined into 其他.
        item['kind'] = 'video'
        if item.get('manual_independent_video'):
            item['reason'] = '由你标为独立视频'
        elif recorded_by_meta and not asset and not same_local_stem:
            item['reason'] = 'Meta AI 录像标记和视频轨完整，且无实况标识或同目录同名照片'
        elif not asset and path.stem.casefold() not in stems and capture_marker(path.name, tags):
            item['reason'] = '识别到录屏标记与视频轨，没有实况标识或同名照片'
        elif asset:
            item['reason'] = '独立短片（无匹配实况照片，按普通视频归组与筛选）'
        elif 0 < duration <= 15 and path.stem.casefold() not in stems and not item.get('paired_id') and camera_recording(metadata, tags):
            item['reason'] = '相机录像标记、拍摄时间及音视频轨完整'
        elif duration > 15:
            item['reason'] = '时长超过 15 秒的独立视频'
        else:
            item['reason'] = '可播放的独立短视频（按普通视频归组与筛选）'


def refresh_unverified_videos(items):
    """Recheck older video records without rescanning photos or touching archives."""
    targets = [item for item in items if item['kind'] == 'video_unverified' and not item.get('cleared')]
    before = [item.copy() for item in targets]
    for item in targets:
        if 'has_video_stream' in item.get('video_metadata', {}):
            if 'gps' not in item:
                coords = video_gps(item.get('video_metadata'))
                if coords:
                    item['gps'] = coords
            continue
        path = Path(item['path'])
        try:
            if item.get('sha256') and path.is_file() and not is_link(path) and item['sha256'] == fingerprint(path):
                metadata = video_metadata(path)
                item['video_metadata'] = metadata
                coords = video_gps(metadata)
                if coords:
                    item['gps'] = coords
        except (OSError, subprocess.SubprocessError, ValueError):
            continue
    identify_videos(items)
    return before != targets


def display_time(item, path, mtime=None):
    if capture_seconds(item.get('captured')) is not None:
        item['display_time'], item['time_source'] = item['captured'], '原始拍摄时间'
        return
    match = re.search(r'(20\d{2})(\d{2})(\d{2})[_-]?(\d{2})(\d{2})(\d{2})', path.name)
    if match:
        s = match.groups()
        candidate = '%s:%s:%s %s:%s:%s' % s
        if capture_seconds(candidate) is not None:
            item['display_time'], item['time_source'] = candidate, '文件名时间（备用）'
            return
    item['display_time'] = datetime.datetime.fromtimestamp(path.stat().st_mtime if mtime is None else mtime).strftime('%Y:%m:%d %H:%M:%S')
    item['time_source'] = '文件修改时间（备用，可能不是拍摄时间）'


def inventory_paths(roots):
    """Use identical exclusions for discovery and a saved review's membership check."""
    paths = []
    errors = []
    def onerror(e): errors.append(str(e))
    for root in roots:
        for parent, dirs, names in walk(root, followlinks=False, onerror=onerror):
            dirs[:] = sorted(d for d in dirs if not d.startswith('.') and d not in ARCHIVE_FOLDERS and not is_link(Path(parent, d)))
            for name in sorted(names):
                p = Path(parent, name)
                if is_exported_excerpt(root, p):
                    continue
                if name.startswith('.'):
                    continue
                if p.parent == root and name in LAUNCHERS:
                    continue
                if p.is_symlink() or not p.is_file():
                    continue
                paths.append((root, p))
    return paths, errors


PREVIEW_FAILURE = '图像预览生成失败。请尝试打开原图，无法查看时保留原位。'


def has_preview(item, previews):
    uid = item.get('id')
    if not isinstance(uid, str) or not re.fullmatch('[0-9a-f]{20}', uid) or is_link(previews):
        return False
    path = previews / (uid + '.jpg')
    return (item.get('preview') == str(path) and not is_link(path)
            and path.is_file() and path.stat().st_size > 0)


def needs_preview(item, previews):
    return (item['kind'] in ('photo', 'screenshot') and not item.get('cleared')
            and (item.get('preview') or not item.get('analysis_unavailable'))
            and not has_preview(item, previews))


def prepare_image(item, path, previews, stat):
    if not re.fullmatch('[0-9a-f]{20}', item['id']) or is_link(previews):
        raise ValueError('照片预览位置异常。')
    out = previews / (item['id'] + '.jpg')
    try:
        digest = fingerprint(path)
        if item.get('sha256') and digest != item['sha256']:
            raise RuntimeError('原始照片已变化，请重新扫描。')
        item['sha256'] = digest
        with staged_file(out) as staged:
            if WINDOWS:
                import preview_media
                metadata = portable_images.preview(path, staged)
                metadata['display_version'] = preview_media.PHOTO_VERSION
            else:
                run = subprocess.run([str(HERE / 'preview'), str(path), str(staged)],
                                     check=True, capture_output=True, text=True, timeout=60)
                metadata = json.loads(run.stdout)
            if not staged.stat().st_size:
                raise ValueError('预览为空。')
        item.update(metadata)
        display_time(item, path, stat.st_mtime)
        item['preview'] = str(out)
        item.pop('error', None)
        if item.get('reason') == PREVIEW_FAILURE:
            item['reason'] = ('按文件名中的截图标记识别' if item['kind'] == 'screenshot'
                              else '尚未由 AI 查看画面')
    except (OSError, subprocess.SubprocessError, ValueError) as error:
        out.unlink(missing_ok=True)
        item.pop('preview', None)
        item['error'] = str(error)
        if item.get('recommendation') is None and not item.get('analysis_unavailable'):
            item['reason'] = PREVIEW_FAILURE


def scan(roots, output, previews, progress=None, previous=None):
    roots = [Path(x).resolve(strict=True) for x in roots]
    for i, root in enumerate(roots):
        if not root.is_dir() or any(root == x or root in x.parents or x in root.parents for x in roots[:i]):
            raise ValueError('文件夹重复或互相包含')
    previews = Path(previews)
    previews.mkdir(parents=True, exist_ok=True)
    paths, errors = inventory_paths(roots)
    if any(p.suffix.lower() in VIDEOS for _, p in paths):
        missing = [name for name in ('ffprobe', 'ffmpeg') if not shutil.which(name)]
        if missing:
            raise RuntimeError('目录中有视频，核对配对需要本机工具：' + ', '.join(missing))
    state = {'version': 2, 'roots': list(map(str, roots)), 'status': 'scanning', 'total': len(paths), 'done': 0, 'items': [], 'groups': [], 'errors': errors, 'analysis_complete': False}
    if previous and 'feedback_threads' in previous:
        state['feedback_threads'] = previous['feedback_threads']
    previous_items = {item['path']: item for item in (previous or {}).get('items', []) if not item.get('cleared')}
    unchanged = set()
    recovered = set()
    save(output, state)
    for root, p in paths:
        try:
            stat = p.stat()
        except OSError as error:
            errors.append(str(error))
            state['done'] += 1
            continue
        old = previous_items.get(str(p))
        if old and old['size'] == stat.st_size:
            same = stat.st_mtime_ns == old.get('mtime_ns')
            if not same and old.get('sha256'):
                try:
                    same = fingerprint(p) == old['sha256']
                except OSError:
                    pass
            if 'mtime_ns' not in old and old['kind'] == 'other':
                same = True
            if same:
                item = dict(old, mtime_ns=stat.st_mtime_ns)
                item.pop('cleared', None)
                if needs_preview(item, previews):
                    prepare_image(item, p, previews, stat)
                    if item.get('preview') and item['kind'] == 'photo':
                        recovered.add(item['id'])
                if item.get('video_metadata') and 'gps' not in item:
                    coords = video_gps(item.get('video_metadata'))
                    if coords:
                        item['gps'] = coords
                unchanged.add(item['id'])
                state['items'].append(item)
                state['done'] += 1
                if progress:
                    progress(state)
                continue
        item = {'id': hashlib.sha256(os.fsencode(str(p))).hexdigest()[:20], 'path': str(p), 'root': str(root), 'size': stat.st_size, 'mtime_ns': stat.st_mtime_ns, 'kind': 'other', 'recommendation': None, 'selection': True, 'reason': '尚未由 AI 查看画面'}
        ext = p.suffix.lower()
        if ext in IMAGES:
            item['kind'] = 'screenshot' if re.search(r'(screenshot|screen.?shot|截屏|截图)', p.name, re.I) else 'photo'
            if item['kind'] == 'screenshot':
                item['reason'] = '按文件名中的截图标记识别'
            prepare_image(item, p, previews, stat)
        elif ext in VIDEOS:
            item['kind'] = 'video_unverified'
            (previews / (item['id'] + '.jpg')).unlink(missing_ok=True)
            try:
                meta = video_metadata(p)
                item['video_metadata'] = meta
                coords = video_gps(meta)
                if coords:
                    item['gps'] = coords
                item['sha256'] = fingerprint(p)
            except (OSError, subprocess.SubprocessError, ValueError) as e:
                item['error'] = str(e)
        if 'display_time' not in item:
            display_time(item, p, stat.st_mtime)
        if old and item.get('sha256') and item['sha256'] != old.get('sha256'):
            item['source_revision'] = item['sha256']
        state['items'].append(item)
        state['done'] += 1
        if progress:
            progress(state)
        if state['done'] == 1 or state['done'] % 5 == 0:
            save(output, state)
    state['status'] = 'awaiting_visual_review'
    def media_ids(rows):
        return {x['id'] for x in rows if Path(x['path']).suffix.lower() in IMAGES | VIDEOS}
    old_media = media_ids(previous_items.values())
    if previous and not errors and old_media == media_ids(state['items']) and old_media <= unchanged:
        state = dict(previous, items=state['items'], total=len(paths), done=len(paths), errors=errors)
        refresh_unverified_videos(state['items'])
        if recovered:
            identify_videos(state['items'], recovered)
        if recovered or any(item['kind'] == 'photo' and 'similarity' not in item for item in state['items']):
            state['candidate_groups'] = candidates(state['items'])
    else:
        by_id = {i['id']: i for i in state['items']}
        for item in state['items']:
            if Path(item['path']).suffix.lower() in VIDEOS:
                item['kind'] = 'video_unverified'
            item.pop('paired_id', None)
        identify_videos(state['items'])
        if previous:
            refresh_unverified_videos(state['items'])
        candidate_groups = candidates(state['items'])
        state['candidate_groups'] = candidate_groups
        if previous:
            if 'video_review' in previous:
                state['video_review'] = previous['video_review']
            state['desired_strength'] = previous.get('desired_strength', 'smart')
            retained = {i for i in unchanged if by_id[i]['kind'] == 'photo'}
            for key in ('scene_coherence', 'scene_separations', 'last_reconciliation'):
                if key in previous:
                    state[key] = previous[key]
            old_groups = previous.get('manual_groups', previous.get('groups', []))
            manual = [[i for i in group if i in retained] for group in old_groups]
            state['manual_groups'] = [group for group in manual if len(group) > 1]
            reviewed = set(previous.get('visually_reviewed', [])) & retained
            state['visually_reviewed'] = sorted(reviewed)
            assigned = reviewed.union(*(set(group) for group in state['manual_groups']))
            groups = [[i for i in group if i not in assigned] for group in candidate_groups]
            state['groups'] = state['manual_groups'] + [group for group in groups if len(group) > 1]
            state['bursts'] = list(usable_bursts(state, previous.get('bursts', [])))
        else:
            state['groups'] = candidate_groups
    save(output, state)
    return state


if __name__ == '__main__':
    import workflow
    workflow.scan_workspace(posters=False)
