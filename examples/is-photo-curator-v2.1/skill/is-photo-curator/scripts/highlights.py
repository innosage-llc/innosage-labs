"""Always-live Curated Library index for Photo Curator v2.

Shows all currently kept photos and kept video highlights / whole clips immediately,
grouped by event (AI event titles with automatic time/GPS fallback). Never gated on
marking events done, and never moves originals.
"""
import datetime as dt
import hashlib
import json
import re
from collections import defaultdict

import journal
from platform_io import (
    CLEANUP_OUTBOX, DISCARD_PHOTOS, DISCARD_VIDEOS, LEGACY_V2_RUNTIME, STORAGE_ROOT,
    Path, is_link, workspace_root,
)
import video_review as vr
from video_screen import capture_marker

HERE = Path(__file__).resolve().parent
PHOTO_SECONDS = 2.5
STAMP = '%Y-%m-%d %H:%M:%S'


def parse(value, localize=False):
    if not isinstance(value, str):
        return
    try:
        value = value.strip().replace('Z', '+00:00')
        if value[4:5] == ':':
            value = value[:10].replace(':', '-') + value[10:]
        stamp = dt.datetime.fromisoformat(value)
        if stamp.year < 1905:
            return
        if localize and stamp.tzinfo:
            stamp = stamp.astimezone()
        return stamp.replace(tzinfo=None)
    except (OSError, OverflowError, ValueError):
        return


def recorded(item, source=None):
    """QuickTime's local date includes the shooting offset. Do not shift it twice."""
    raw = source or item
    tags = {k.lower(): v for k, v in raw.get('video_metadata', {}).get('tags', {}).items()}
    analysis = item.get('analysis') or {}
    for value, convert in ((tags.get('com.apple.quicktime.creationdate'), False),
                           (analysis.get('shooting_date'), False), (raw.get('captured'), False),
                           (tags.get('creation_time'), True), (analysis.get('capture_time'), True)):
        when = parse(value, convert)
        if when:
            return when, '拍摄时间'
    if '文件名' in raw.get('time_source', ''):
        when = parse(raw.get('display_time'))
        if when:
            return when, '文件名时间'
    match = re.search(r'((?:19|20)\d\d)[-_]?(\d\d)[-_]?(\d\d)[_ T-]?(\d\d)[-:]?(\d\d)[-:]?(\d\d)', Path(item['path']).stem)
    if match:
        try:
            return dt.datetime(*map(int, match.groups())), '文件名时间'
        except ValueError:
            pass
    try:
        return dt.datetime.fromtimestamp(raw['mtime_ns'] / 1e9), '文件修改时间'
    except (KeyError, TypeError, ValueError, OSError, OverflowError):
        return None, '拍摄时间未知'


def add_dates(view, sources):
    for item in view.get('items', []):
        when, label = recorded(item, sources.get(item['id']))
        item['recorded_at'] = when.strftime(STAMP) if when else ''
        item['recorded_source'] = label
    return view


def _available(item, moved):
    if item.get('cleared'):
        return None
    path = Path(moved.get(item['path'], item['path']))
    root = workspace_root(HERE)
    if (not path.is_relative_to(root) or '..' in path.parts or
            set(path.relative_to(root).parts) & {CLEANUP_OUTBOX, DISCARD_PHOTOS, DISCARD_VIDEOS, '待删除', HERE.name, STORAGE_ROOT, LEGACY_V2_RUNTIME}):
        return None
    try:
        journal.check_parents(path)
        if is_link(path) or not path.is_file():
            return None
        info = path.stat()
        if (item.get('size', info.st_size) != info.st_size or
                item.get('mtime_ns', info.st_mtime_ns) != info.st_mtime_ns):
            return None
        return path
    except (OSError, RuntimeError):
        return None


def _events(records):
    by_day = defaultdict(list)
    for rec in records:
        t = rec['start']
        if t and rec['source'] != '文件修改时间':
            by_day[t.date()].append(rec)
        else:
            by_day[rec['id']].append(rec)
    events = []
    for entries in by_day.values():
        groups, spans = {}, []
        for rec in sorted((r for r in entries if r['video']), key=lambda r: r['start'] or dt.datetime.max):
            start = rec['start'] or dt.datetime.min
            end = start + dt.timedelta(seconds=rec['length'])
            key = rec['group'] or rec['id']
            previous = groups.get(key)
            if not previous or (start - previous[0]).total_seconds() > 1800:
                group = [rec['label'], []]
                events.append(group)
            else:
                group = previous[1]
            groups[key] = (end, group)
            group[1].extend(rec['tiles'])
            spans.append((start, end, group))
        last = None
        for rec in sorted((r for r in entries if not r['video']), key=lambda r: r['start'] or dt.datetime.max):
            t = rec['start'] or dt.datetime.min
            distance, idx = min(((max((a - t).total_seconds(), (t - b).total_seconds(), 0), j)
                                 for j, (a, b, _) in enumerate(spans)), default=(999, None))
            if distance <= 90:
                group = spans[idx][2]
                last = None
            else:
                if not last or (t - last).total_seconds() > 600:
                    group = [rec['label'], []]
                    events.append(group)
                last = t
            group[1].extend(rec['tiles'])
    result = []
    for name, tiles in events:
        tiles.sort(key=lambda v: (v['_sort'], v['name'], v['at']))
        sign = [[v['id'], v['_hash'], v['at'], v['end'], v['time']] for v in tiles]
        token = hashlib.sha256(json.dumps(sign).encode()).hexdigest()
        result.append(dict(id=token, title=name, tiles=tiles))
    return sorted(result, key=lambda e: e['tiles'][0]['time'] or '9999')


def index(private=False, *, by_event=True):
    import video_context
    data = journal.load(vr.PHOTO_STATE) if vr.PHOTO_STATE.is_file() else {}
    if data and data.get('status') not in (*vr.EDITABLE, 'organized'):
        raise RuntimeError('请等扫描完成后再打开精选素材库。')
    if data and any(i.get('kind') == 'live_attachment' and not i.get('cleared') for i in data.get('items', [])):
        try:
            video_context.attach_live(data)
        except Exception:
            pass
    moved = vr.archive_locations(data)
    view = vr.mixed_view(data, verify=False) if data else vr.read(verify=False)
    if not data and view.get('status') in ('moving', 'operation_failed', 'restoring'):
        raise RuntimeError('请等文件操作完成后再试。')
    sources = {i['id']: i for i in data.get('items', []) if not i.get('cleared')}
    visual = {vid: (j, g['label']) for j, g in enumerate(view.get('groups', []), 1)
              if g.get('kind') == 'similar' and g.get('label') for vid in g['ids']}
    records, skipped = [], 0
    # In v2, any kept (non-held, non-error) photo is live in Curated Library immediately,
    # whether already AI-recommended or manually kept/kept by default.
    candidates = [
        i for i in sources.values()
        if i['kind'] == 'photo' and i.get('selection', True) is True
        and not i.get('user_hold') and not i.get('error')
        and not i.get('analysis_unavailable')
    ]
    for video, items in ((False, candidates), (True, view.get('items', []))):
        for item in items:
            ident = item['id']
            review = item.get('discovery') or {}
            if video:
                if ident not in sources and data:
                    continue
                if vr.effective(item) != 'keep':
                    continue
                if not review.get('picks') and (review.get('retention') or {}).get('mode') != 'whole':
                    continue
                if not review.get('key') or review['key'] != item.get('segment_plan', {}).get('key'):
                    skipped += 1
                    continue
            digest = item.get('sha256', '')
            path = _available(item, moved)
            if not path or not re.fullmatch('[a-f0-9]{20}', ident) or not re.fullmatch('[a-f0-9]{64}', digest):
                skipped += 1
                continue
            when, source = recorded(item, sources.get(ident))
            common = dict(id=ident, name=Path(item['path']).name, source=source,
                          _path=str(path), _hash=digest, video=video)
            if video:
                movie = vr.CACHE / digest / 'play.mp4'
                journal.check_parents(movie)
                if is_link(movie) or not movie.is_file():
                    skipped += 1
                    continue
                try:
                    stamp = vr.video_segments.fingerprint_for(movie.parent, item['analysis']['duration'], digest)
                    if (not vr.video_analysis.playback_current(movie.parent, item['analysis'])
                            or vr.video_segments.plan_key(item['segment_plan'], stamp) != review['key']):
                        skipped += 1
                        continue
                    vr.selected_intervals(item)
                    entry = video_context._current(item)
                    guide = video_context._guide(item, entry) if entry else None
                    moments = video_context._moments(item, guide)
                except (KeyError, ValueError, OSError, TypeError, RuntimeError):
                    skipped += 1
                    continue
                title = item.get('visual_review', {}).get('event') or path.stem
                group, label = visual.get(ident, (None, title))
                tiles = []
                for pick in vr._active_picks(review):
                    at, end = pick['at'], pick['end']
                    point = moments[pick['id']]
                    start = when + dt.timedelta(seconds=at) if when else None
                    tags = pick.get('tags') or []
                    caption = point['label'] or pick.get('label') or ' · '.join(tags[:2]) or title
                    evidence = pick.get('sources') or []
                    speech = 'speech' in evidence or pick.get('kind') == 'speech'
                    custom = bool(pick.get('manual') or pick.get('kind') == 'manual'
                                  or pick['id'] in review.get('trims', {}))
                    pure_visual = (evidence == ['visual'] and pick.get('kind') == 'visual')
                    spoken = any(c.get('kind') == 'speech' and c['at'] < end and c['end'] > at
                                 for c in (entry or {}).get('cues', ()))
                    tiles.append(dict(
                        common, at=at, end=end, label=caption, tags=tags,
                        has_audio=item['analysis'].get('has_audio'), speech=speech, ambient='ambient' in evidence,
                        custom=custom, compressible=pure_visual and not custom and not spoken,
                        moment=point['at'], title=title, reason=pick.get('reason', ''),
                        time=start.strftime(STAMP) if start else '', _sort=start or dt.datetime.max,
                        thumb='video-asset/' + ident + '/' + point['file'],
                        play='video-asset/' + ident + '/play.mp4',
                    ))
                length = item['analysis']['duration']
                if not tiles:
                    use = video_context.whole_use(item, entry, guide)
                    metadata = (sources.get(ident) or {}).get('video_metadata') or {}
                    if not use or capture_marker(item['name'], metadata.get('tags') or {}):
                        continue
                    frames = item['analysis']['frames']
                    cover = min(frames, key=lambda f: abs(f.get('at', length / 2) - length / 2))
                    cues = {c.get('kind') for c in entry.get('cues', ())}
                    tiles.append(dict(
                        common, at=0., end=length, whole=True, route=use == 'route',
                        label=title, title=title, tags=['整段可用'] + (['行程'] if use == 'route' else []),
                        reason=(guide or {}).get('summary') or review['retention'].get('reason', ''),
                        has_audio=item['analysis'].get('has_audio'), speech='speech' in cues,
                        ambient='ambient' in cues, custom=False, compressible=False, moment=length / 2,
                        time=when.strftime(STAMP) if when else '', _sort=when or dt.datetime.max,
                        thumb='video-asset/' + ident + '/' + cover['file'],
                        play='video-asset/' + ident + '/play.mp4',
                    ))
            else:
                image = HERE / 'previews' / (ident + '.jpg')
                journal.check_parents(image)
                if is_link(image) or not image.is_file():
                    skipped += 1
                    continue
                reason = item.get('reason') or ''
                caption = re.split('[，。；！]', reason)[0].strip()
                if not caption or '尚未' in caption or len(caption) > 16:
                    caption = Path(common['name']).stem
                group, length = None, 0
                label = (('凌晨', '早晨', '上午', '午后', '傍晚', '夜晚')[sum(when.hour >= h for h in (5, 9, 12, 17, 19))] + '的照片'
                         if when else '拍摄时间未知')
                cover_ver = item.get('live_cover_version')
                thumb_url = 'preview/' + ident + (f'?cover={cover_ver}' if cover_ver else '')
                if item.get('live_still'):
                    import live_covers
                    chosen = item['live_still']['digest']
                    frame = live_covers.frame_path(chosen)
                    if not frame.is_file():
                        raise ValueError('自选静图缺失，请重新选择或恢复原图。')
                    if private:
                        common['_original'] = (str(path), digest)
                    common.update(_path=str(frame), _hash=chosen, custom_still=True)
                    thumb_url = 'live-still/' + chosen
                tiles = [dict(
                    common, label=caption, reason=reason, at=0, end=PHOTO_SECONDS,
                    time=when.strftime(STAMP) if when else '', _sort=when or dt.datetime.max,
                    thumb=thumb_url,
                    live_cover_source='chosen' if item.get('live_still') else item.get('live_cover_source') or '',
                )]
            records.append(dict(id=ident, video=video, start=when, source=source,
                                tiles=tiles, group=group, label=label, length=length))
    if by_event and data:
        import event_desk
        events = event_desk.library(data, records)
    else:
        events = _events(records)
    for event in events:
        for tile in event['tiles']:
            identity = [event.get('key'), event['title'], tile['id'], tile['_hash'],
                        tile['at'], tile['end'], tile['time'], tile['source']]
            if not tile['video']:
                still = sources[tile['id']]
                pair = sources.get(still.get('paired_id'))
                if (still.get('live_mode') != 'static' and pair and
                        pair.get('kind') == 'live_attachment' and pair.get('paired_id') == still['id']):
                    identity.extend(['live', pair['sha256']])
                    tile['live'] = True
                    if still.get('live_sound_advice') or still.get('live_sound_keep'):
                        tile['live_sound'] = True
                        if still.get('live_sound_advice'):
                            tile['live_sound_advice'] = still['live_sound_advice']
                    if private:
                        attached = _available(pair, moved)
                        tile['_motion'] = (str(attached) if attached else '', pair['sha256'])
            if tile.get('whole'):
                identity.extend(['whole', tile['route']])
            tile['pick_key'] = hashlib.sha256(json.dumps(identity).encode()).hexdigest()
    if not private:
        for event in events:
            for tile in event['tiles']:
                tile.pop('_path')
                tile.pop('_hash')
                tile.pop('_sort')
    total_tiles = sum(len(e['tiles']) for e in events)
    return dict(
        events=events, skipped=skipped, total_tiles=total_tiles,
        videos=bool(view.get('items') or view.get('status') == 'unprepared'),
    )
