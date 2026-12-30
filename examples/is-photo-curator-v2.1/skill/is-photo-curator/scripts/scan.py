"""Read-only inventory, local GPS extraction, and candidate grouping for Photo Curator v2."""
import datetime
import errno
import hashlib
import json
import math
import os
import re
import secrets
import shutil
import stat as file_mode
import subprocess
import tempfile

import scan_issue

from journal import save
from platform_io import (
    ARCHIVE_FOLDERS, EXPORT_MARKER, is_exported_excerpt, STATE_FILENAME, WINDOWS,
    extended_path, is_link, Path, replace_file, run_media_process, staged_file,
)
import portable_images
from burst_gif import usable_bursts

HERE = Path(__file__).resolve().parent
IMAGES = {'.jpg', '.jpeg', '.heic', '.heif', '.png', '.webp', '.tif', '.tiff'}
VIDEOS = {'.mp4', '.mov', '.m4v', '.avi', '.mkv', '.webm'}
SIDECARS = {'.aae'}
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
         'format=duration:format_tags:stream=codec_type,codec_tag_string:stream_disposition=attached_pic:stream_tags',
         '-of', 'json', os.fspath(path)],
        check=True, capture_output=True, text=True, timeout=60,
    )
    data = json.loads(result.stdout)
    streams = data.get('streams', [])
    audio = {s.get('codec_tag_string') for s in streams if s.get('codec_type') == 'audio'}
    dual = {'mp4a', 'apac'} <= audio
    fmt = dict(data.get('format', {}))
    merged_tags = {}
    for stream in streams:
        for k, v in (stream.get('tags') or {}).items():
            if v not in (None, '') and k not in merged_tags:
                merged_tags[k] = v
    for k, v in (fmt.get('tags') or {}).items():
        if v not in (None, ''):
            merged_tags[k] = v
    if merged_tags:
        fmt['tags'] = merged_tags
    return dict(fmt,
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


def _lower_tags(tags):
    return {str(k).lower(): v for k, v in (tags or {}).items() if v not in (None, '')}


def _video_asset_id(tags):
    raw = _lower_tags(tags).get('com.apple.quicktime.content.identifier') or ''
    return str(raw).strip().lower()


def _has_live_video_marker(tags):
    lower = _lower_tags(tags)
    if lower.get('com.apple.quicktime.content.identifier'):
        return True
    return any('still-image-time' in k or 'live-photo' in k for k in lower)


def _parse_iso_dt(value, localize=False):
    if not isinstance(value, str):
        return None
    try:
        text = value.strip().replace('Z', '+00:00')
        if len(text) >= 10 and text[4:5] == ':':
            text = text[:10].replace(':', '-') + text[10:]
        stamp = datetime.datetime.fromisoformat(text)
        if stamp.year < 1905:
            return None
        if localize and stamp.tzinfo:
            stamp = stamp.astimezone()
        return stamp.replace(tzinfo=None)
    except (OSError, OverflowError, ValueError):
        return None


def _filename_dt(path_str):
    match = re.search(
        r'((?:19|20)\d\d)[-_]?(\d\d)[-_]?(\d\d)[_ T-]?(\d\d)[-:]?(\d\d)[-:]?(\d\d)',
        Path(path_str).stem,
    )
    if not match:
        return None
    try:
        return datetime.datetime(*map(int, match.groups()))
    except ValueError:
        return None


def _reliable_capture_dt(item):
    """Return a naive local capture datetime from metadata or filename only (never file mtime)."""
    if item.get('kind') == 'photo':
        dt_val = _parse_iso_dt(item.get('captured'), localize=False)
        if dt_val:
            return dt_val
        if item.get('time_source') == '文件名时间（备用）':
            dt_val = _parse_iso_dt(item.get('display_time'), localize=False)
            if dt_val:
                return dt_val
        return _filename_dt(item.get('path', ''))
    tags = _lower_tags((item.get('video_metadata') or {}).get('tags'))
    for value, localize in (
        (tags.get('com.apple.quicktime.creationdate'), False),
        (tags.get('creation_time'), True),
    ):
        dt_val = _parse_iso_dt(value, localize=localize)
        if dt_val:
            return dt_val
    return _filename_dt(item.get('path', ''))


def _pair_live(video, still, reason):
    video['kind'] = 'live_attachment'
    video['paired_id'] = still['id']
    still['paired_id'] = video['id']
    video['reason'] = reason


def bind_sidecars(items):
    """Bind iOS .AAE adjustment sidecars to their unique same-directory, same-stem primary media."""
    photos_by_stem = {}
    videos_by_stem = {}
    for item in items:
        if item.get('cleared'):
            continue
        item.pop('sidecar_for', None)
        item.pop('sidecar_ids', None)
        p = Path(item['path'])
        key = (p.parent, p.stem.casefold())
        if item['kind'] == 'photo':
            photos_by_stem.setdefault(key, []).append(item)
        elif item['kind'] == 'video' and not item.get('paired_id'):
            videos_by_stem.setdefault(key, []).append(item)
    for item in items:
        if item.get('cleared') or item['kind'] != 'sidecar':
            continue
        p = Path(item['path'])
        key = (p.parent, p.stem.casefold())
        photo_owners = photos_by_stem.get(key, [])
        owner = None
        if len(photo_owners) == 1:
            owner = photo_owners[0]
        elif not photo_owners:
            video_owners = videos_by_stem.get(key, [])
            if len(video_owners) == 1:
                owner = video_owners[0]
        if owner:
            item['sidecar_for'] = owner['id']
            owner.setdefault('sidecar_ids', []).append(item['id'])


def _assets_compatible(video_asset, still):
    still_asset = (still.get('asset_id') or '').strip().lower()
    if video_asset and still_asset and video_asset != still_asset:
        return False
    return True


def identify_videos(items, recovered=None):
    """Pair Live Photo motion clips with matching stills (3-pass), classify remaining videos, and bind .AAE sidecars."""
    from video_screen import capture_marker

    stills_by_asset = {}
    stills_by_stem = {}
    for item in items:
        if item['kind'] != 'photo' or item.get('cleared') or item.get('paired_id'):
            continue
        asset_id = (item.get('asset_id') or '').strip().lower()
        if asset_id:
            stills_by_asset.setdefault(asset_id, []).append(item)
        p = Path(item['path'])
        stills_by_stem.setdefault((p.parent, p.stem.casefold()), []).append(item)

    videos_by_asset = {}
    videos_by_stem = {}
    for item in items:
        if item['kind'] != 'video_unverified' or item.get('cleared') or item.get('paired_id') or item.get('manual_independent_video'):
            continue
        tags = (item.get('video_metadata') or {}).get('tags') or {}
        asset = _video_asset_id(tags)
        if asset:
            videos_by_asset.setdefault(asset, []).append(item)
        p = Path(item['path'])
        videos_by_stem.setdefault((p.parent, p.stem.casefold()), []).append(item)

    # Pass 1: Exact asset_id pairing.
    # Step 1a pairs same-directory, same-stem matches first so edited iPhone pairs sharing
    # one ContentIdentifier UUID (e.g. IMG_1234.* + IMG_E1234.*) each pair cleanly.
    # Step 1b pairs any remaining unique 1:1 UUID match (including renamed files).
    for asset, matches in videos_by_asset.items():
        photo_matches = [p for p in stills_by_asset.get(asset, []) if not p.get('paired_id')]
        if not photo_matches:
            continue
        stem_counts = {}
        for v in matches:
            vp = Path(v['path'])
            k = (vp.parent, vp.stem.casefold())
            stem_counts[k] = stem_counts.get(k, 0) + 1
        for video in matches:
            if video.get('paired_id'):
                continue
            vp = Path(video['path'])
            key = (vp.parent, vp.stem.casefold())
            if stem_counts.get(key) != 1:
                continue
            local = [p for p in photo_matches
                     if not p.get('paired_id') and (Path(p['path']).parent, Path(p['path']).stem.casefold()) == key]
            if len(local) == 1:
                still = local[0]
                if recovered is not None and still['id'] not in recovered:
                    continue
                _pair_live(video, still, '同目录同名照片与视频的实况标识一致')
        rem_videos = [v for v in matches if not v.get('paired_id')]
        rem_photos = [p for p in photo_matches if not p.get('paired_id')]
        if len(rem_videos) == 1 and len(rem_photos) == 1:
            still = rem_photos[0]
            if recovered is None or still['id'] in recovered:
                _pair_live(rem_videos[0], still, '静态照片与视频的实况标识一致')

    # Pass 2: Same-directory, same-stem fallback when still export stripped MakerNote asset_id
    # while the short motion clip still carries Live markers.
    for item in items:
        if item['kind'] != 'video_unverified' or item.get('cleared') or item.get('paired_id') or item.get('manual_independent_video'):
            continue
        metadata = item.get('video_metadata') or {}
        tags = metadata.get('tags') or {}
        try:
            duration = float(metadata.get('duration', 0))
        except (TypeError, ValueError):
            duration = 0
        if not (0 < duration <= 4.5 and _has_live_video_marker(tags)):
            continue
        vpath = Path(item['path'])
        key = (vpath.parent, vpath.stem.casefold())
        unpaired_videos = [v for v in videos_by_stem.get(key, []) if v['kind'] == 'video_unverified' and not v.get('paired_id')]
        if len(unpaired_videos) != 1:
            continue
        video_asset = _video_asset_id(tags)
        candidates = [p for p in stills_by_stem.get(key, [])
                      if not p.get('paired_id') and _assets_compatible(video_asset, p)]
        if len(candidates) != 1:
            continue
        still = candidates[0]
        if recovered is not None and still['id'] not in recovered:
            continue
        _pair_live(item, still, '同目录同名照片与实况短片配对')

    # Pass 3: Conservative double-stripped fallback (e.g. Google Photos Takeout / WeChat JPG + MP4)
    # Require same directory, exact same stem, unique still & video, 0.5–4.5s duration, no conflicting
    # capture/recording markers, and reliable capture timestamps within 2.5 seconds.
    for item in items:
        if item['kind'] != 'video_unverified' or item.get('cleared') or item.get('paired_id') or item.get('manual_independent_video'):
            continue
        metadata = item.get('video_metadata') or {}
        tags = metadata.get('tags') or {}
        lower_tags = _lower_tags(tags)
        try:
            duration = float(metadata.get('duration', 0))
        except (TypeError, ValueError):
            duration = 0
        if not (metadata.get('has_video_stream') and 0.5 <= duration <= 4.5):
            continue
        if _has_live_video_marker(tags):
            continue
        vpath = Path(item['path'])
        if capture_marker(vpath.name, tags) or camera_recording(metadata, tags):
            continue
        if (lower_tags.get('composer', '').casefold() == 'meta ai'
                and lower_tags.get('copyright', '').casefold() == 'meta ai'):
            continue
        key = (vpath.parent, vpath.stem.casefold())
        unpaired_videos = [v for v in videos_by_stem.get(key, []) if v['kind'] == 'video_unverified' and not v.get('paired_id')]
        if len(unpaired_videos) != 1:
            continue
        candidates = [p for p in stills_by_stem.get(key, [])
                      if not p.get('paired_id') and not (p.get('asset_id') or '').strip()]
        if len(candidates) != 1:
            continue
        still = candidates[0]
        if recovered is not None and still['id'] not in recovered:
            continue
        still_dt = _reliable_capture_dt(still)
        video_dt = _reliable_capture_dt(item)
        if not still_dt or not video_dt:
            continue
        if abs((still_dt - video_dt).total_seconds()) <= 2.5:
            _pair_live(item, still, '同目录同名且拍摄时间一致的实况短片配对')

    classify_unverified_videos(items)
    bind_sidecars(items)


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


def playable_duration(metadata):
    """A video track alone does not establish that the clip can be played."""
    try:
        duration = float(metadata.get('duration', 0))
    except (TypeError, ValueError, OverflowError):
        return None
    return duration if metadata.get('has_video_stream') and 0 < duration < math.inf else None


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
        duration = playable_duration(metadata)
        if duration is None:
            item['reason'] = '未能确认可读的视频轨，保留原位'
            continue

        lower = _lower_tags(tags)
        asset = _video_asset_id(tags)
        path = Path(item['path'])
        same_local_stem = (path.parent, path.stem.casefold()) in local_stems
        recorded_by_meta = (
            str(lower.get('composer', '')).casefold() == 'meta ai'
            and str(lower.get('copyright', '')).casefold() == 'meta ai'
            and 'app=Meta AI' in str(lower.get('comment', '')).split('&')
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


def inventory_paths(roots, *, standalone=False):
    """Fail closed even on iteration and classification errors suppressed by os.walk."""
    paths = []
    for root in roots:
        root = Path(root)
        pending = [root]
        while pending:
            parent = pending.pop()
            operation, scope = 'list_directory', 'root' if parent == root else 'subfolder'
            try:
                with os.scandir(extended_path(str(parent)) if WINDOWS else parent) as listing:
                    operation = 'iterate_directory'
                    entries = sorted(listing, key=lambda entry: entry.name)
                children = []
                for entry in entries:
                    path = parent / entry.name
                    if standalone:
                        # The dedicated video desk considers only top-level video files.
                        if path.suffix.lower() not in VIDEOS:
                            continue
                    elif entry.name.startswith('.'):
                        continue
                    operation, scope = 'stat', 'entry'
                    mode = entry.stat(follow_symlinks=False).st_mode
                    if file_mode.S_ISLNK(mode) or (WINDOWS and is_link(path)):
                        continue
                    # A cached directory type must agree with the entry stat.
                    # os.walk silently treats is_dir failures as ordinary files.
                    operation = 'classify_entry'
                    directory = entry.is_dir(follow_symlinks=False)
                    if directory != file_mode.S_ISDIR(mode):
                        return [], [scan_issue.problem(operation, scope)]
                    if directory:
                        if not standalone and entry.name not in ARCHIVE_FOLDERS:
                            children.append(path)
                    elif file_mode.S_ISREG(mode):
                        if not standalone and ((parent == root and entry.name in LAUNCHERS)
                                               or is_exported_excerpt(root, path)):
                            continue
                        paths.append((root, path))
                pending.extend(reversed(children))
            except OSError as exc:
                return [], [scan_issue.problem(operation, scope, exc.errno)]
    return paths, []


def source_digest(path):
    try:
        return fingerprint(path)
    except OSError as exc:
        raise scan_issue.Failure(scan_issue.problem('read', 'entry', exc.errno)) from None


def source_matches(item, path, info):
    """A same-size replacement can retain the old modification time."""
    if item.get('size', info.st_size) != info.st_size:
        return False
    same_time = item.get('mtime_ns') == info.st_mtime_ns
    if item.get('sha256'):
        # POSIX change time catches in-place writes with a restored mtime.
        # Windows ctime is creation time. Verify bytes there and for older scans.
        if not WINDOWS and same_time and item.get('ctime_ns') == info.st_ctime_ns:
            return True
        return source_digest(path) == item['sha256']
    return same_time or ('mtime_ns' not in item and item.get('kind') == 'other')


def inventory_current(root, items, *, standalone=False):
    paths, errors = inventory_paths([root], standalone=standalone)
    if errors:
        raise scan_issue.Failure(errors[0])
    # Cleanup history retains rows for moved media outside the active tree.
    active = [item for item in items if not item.get('cleared')]
    saved = {item['path']: item for item in active}
    if len(paths) != len(active) or len(saved) != len(active):
        return False
    for _, path in paths:
        item = saved.get(str(path))
        if not item:
            return False
        try:
            info = path.stat()
        except OSError as exc:
            raise scan_issue.Failure(scan_issue.problem('stat', 'entry', exc.errno)) from None
        if item.get('mtime_ns', info.st_mtime_ns) != info.st_mtime_ns or not source_matches(item, path, info):
            return False
    return True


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


def prepare_image(item, path, previews, stat, *, preview_stage=None):
    if not re.fullmatch('[0-9a-f]{20}', item['id']) or is_link(previews):
        raise ValueError('照片预览位置异常。')
    name = item['id'] + '.jpg'
    out = previews / name
    write_out = (preview_stage['dir'] / name) if preview_stage is not None else out
    try:
        digest = source_digest(path)
        if item.get('sha256') and digest != item['sha256']:
            raise RuntimeError('原始照片已变化，请重新扫描。')
        item['sha256'] = digest
        with staged_file(write_out) as staged:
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
            # Optional provenance for measured review. A later file at the same
            # cache path must never be sent as if it were this generated image.
            item['review_preview_sha256'] = fingerprint(staged)
        if preview_stage is not None:
            preview_stage['writes'].add(name)
        item.update(metadata)
        display_time(item, path, stat.st_mtime)
        item['preview'] = str(out)
        item.pop('error', None)
        if item.get('reason') == PREVIEW_FAILURE:
            item['reason'] = ('按文件名中的截图标记识别' if item['kind'] == 'screenshot'
                              else '尚未由 AI 查看画面')
    except OSError as error:
        raise scan_issue.Failure(scan_issue.problem('preview', 'workspace', error.errno)) from None
    except (subprocess.SubprocessError, ValueError) as error:
        if preview_stage is not None:
            preview_stage['writes'].discard(name)
        item.pop('preview', None)
        item['error'] = str(error)
        if item.get('recommendation') is None and not item.get('analysis_unavailable'):
            item['reason'] = PREVIEW_FAILURE


def publish_rescan(previous, state, previews, stage, output):
    def has_media(items):
        return any(Path(i['path']).suffix.lower() in IMAGES | VIDEOS
                   for i in items if not i.get('cleared'))

    if has_media(previous['items']) and not has_media(state['items']):
        raise scan_issue.Failure(dict(code=scan_issue.EMPTY))
    # A crash here can leave an unreferenced version. All files referenced
    # by the previous inventory remain valid until the atomic inventory swap.
    for name in sorted(stage['writes']):
        target = previews / name
        if is_link(target) or (target.exists() and target.stat().st_size):
            raise ValueError('照片预览位置异常。')
        replace_file(stage['dir'] / name, target)
    replace_file(stage['dir'] / 'scan.pending.json', output)


def scan(roots, output, previews, progress=None, previous=None):
    roots = [Path(x).resolve(strict=True) for x in roots]
    for i, root in enumerate(roots):
        if not root.is_dir() or any(root == x or root in x.parents or x in root.parents for x in roots[:i]):
            raise ValueError('文件夹重复或互相包含')
    previews = Path(previews)
    previews.mkdir(parents=True, exist_ok=True)
    paths, errors = inventory_paths(roots)
    if errors:
        # Never publish a partial scan or touch previews based on partial membership.
        raise scan_issue.Failure(errors[0])
    if any(p.suffix.lower() in VIDEOS for _, p in paths):
        missing = [name for name in ('ffprobe', 'ffmpeg') if not shutil.which(name)]
        if missing:
            raise RuntimeError('目录中有视频，核对配对需要本机工具：' + ', '.join(missing))
    preview_stage = None
    destination = output
    if previous:
        folder = Path(tempfile.mkdtemp(prefix='.previews.pending-', dir=previews.parent))
        preview_stage = dict(dir=folder, writes=set())
        output = folder / 'scan.pending.json'
    try:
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
                raise scan_issue.Failure(scan_issue.problem('stat', 'entry', error.errno)) from None
            old = previous_items.get(str(p))
            if old and source_matches(old, p, stat):
                item = dict(old, mtime_ns=stat.st_mtime_ns, ctime_ns=stat.st_ctime_ns)
                item.pop('cleared', None)
                if needs_preview(item, previews):
                    prepare_image(item, p, previews, stat, preview_stage=preview_stage)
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
            # Preview, poster and review keys share this ID. Never reuse an old
            # key for replacement bytes, even if the previous file was removed.
            uid = hashlib.sha256(os.fsencode(str(p))).hexdigest()[:20]
            if old or (previews / (uid + '.jpg')).exists():
                uid = secrets.token_hex(10)
            item = dict(id=uid, path=str(p), root=str(root), size=stat.st_size,
                        mtime_ns=stat.st_mtime_ns, ctime_ns=stat.st_ctime_ns, kind='other',
                        recommendation=None, selection=True, reason='尚未由 AI 查看画面')
            ext = p.suffix.lower()
            if ext in IMAGES:
                item['kind'] = 'screenshot' if re.search(r'(screenshot|screen.?shot|截屏|截图)', p.name, re.I) else 'photo'
                if item['kind'] == 'screenshot':
                    item['reason'] = '按文件名中的截图标记识别'
                prepare_image(item, p, previews, stat, preview_stage=preview_stage)
            elif ext in VIDEOS:
                item['kind'] = 'video_unverified'
                try:
                    item['sha256'] = source_digest(p)
                    meta = video_metadata(p)
                    item['video_metadata'] = meta
                    coords = video_gps(meta)
                    if coords:
                        item['gps'] = coords
                except OSError as e:
                    if e.errno in (errno.EPERM, errno.EACCES):
                        raise scan_issue.Failure(scan_issue.problem('read', 'entry', e.errno)) from None
                    item['error'] = str(e)
                except (subprocess.SubprocessError, ValueError) as e:
                    item['error'] = str(e)
            elif ext in SIDECARS:
                item['kind'] = 'sidecar'
                item['reason'] = 'iOS 照片编辑附属文件（.AAE）'
                item['sha256'] = source_digest(p)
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
            return {x['id'] for x in rows if Path(x['path']).suffix.lower() in IMAGES | VIDEOS | SIDECARS}
        old_media = media_ids(previous_items.values())
        if previous and not errors and old_media == media_ids(state['items']) and old_media <= unchanged:
            state = dict(previous, items=state['items'], total=len(paths), done=len(paths), errors=errors)
            refresh_unverified_videos(state['items'])
            if recovered:
                identify_videos(state['items'], recovered)
            bind_sidecars(state['items'])
            if recovered or any(item['kind'] == 'photo' and 'similarity' not in item for item in state['items']):
                state['candidate_groups'] = candidates(state['items'])
        else:
            by_id = {i['id']: i for i in state['items']}
            for item in state['items']:
                ext = Path(item['path']).suffix.lower()
                if ext in VIDEOS:
                    item['kind'] = 'video_unverified'
                elif ext in SIDECARS:
                    item['kind'] = 'sidecar'
                item.pop('paired_id', None)
                item.pop('sidecar_for', None)
                item.pop('sidecar_ids', None)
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
        if preview_stage is not None:
            try:
                publish_rescan(previous, state, previews, preview_stage, destination)
            except OSError as exc:
                raise scan_issue.Failure(scan_issue.problem('publish', 'workspace', exc.errno)) from None
        return state
    finally:
        if preview_stage is not None:
            shutil.rmtree(preview_stage['dir'], ignore_errors=True)


if __name__ == '__main__':
    import workflow
    workflow.scan_workspace(posters=False)
