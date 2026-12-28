"""Unified event, duplicate, and GPS-aware curation model for Photo Curator v2.

No media writes here. Events use soft pacing (`seen` / `later` / `new`) and never gate
the live Curated Library or disk cleanup.
"""
import copy
import datetime as dt
import hashlib
import json
import math
import re
import sys
import uuid
from collections import defaultdict

import highlights
import journal
import operations
import scan
import video_review as vr
from platform_io import Path, is_link
from video_screen import capture_marker

HERE = Path(__file__).resolve().parent
PLAN = HERE / 'event-map.json'
PROGRESS = HERE / 'event-progress.json'
UNKNOWN = '时间待确认'
KEPT_SEPARATE = '已选择保持独立'
GPS_EVENT_SPLIT_KM = 1.0
GPS_CLUSTER_RADIUS_KM = 1.5


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False,
                                     separators=(',', ':')).encode()).hexdigest()


def local(path):
    if is_link(path) or is_link(path.with_name(path.name + '.tmp')):
        raise ValueError('事件记录路径异常。')
    return journal.load(path) if path.is_file() else {}


def haversine_km(a, b):
    """Great-circle distance in kilometers between two {lat, lon} dicts."""
    if not (isinstance(a, dict) and isinstance(b, dict)):
        return None
    try:
        lat1, lon1 = math.radians(float(a['lat'])), math.radians(float(a['lon']))
        lat2, lon2 = math.radians(float(b['lat'])), math.radians(float(b['lon']))
    except (KeyError, TypeError, ValueError):
        return None
    dlat = lat2 - lat1
    dlon = lon2 - lon1
    h = math.sin(dlat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlon / 2) ** 2
    return 6371.0088 * 2 * math.asin(min(1.0, math.sqrt(h)))


def gps_clusters(media):
    """Offline spatial cluster summary (silent v2.0 signal ready for v2.1 conditional Places lens)."""
    points = [(k, m['gps']) for k, m in media.items() if m.get('gps')]
    clusters = []
    for key, coord in points:
        matched = None
        for cluster in clusters:
            dist = haversine_km(coord, cluster['center'])
            if dist is not None and dist <= GPS_CLUSTER_RADIUS_KM:
                matched = cluster
                break
        if matched is None:
            clusters.append({'center': dict(coord), 'ids': [key]})
        else:
            matched['ids'].append(key)
            n = len(matched['ids'])
            matched['center']['lat'] = round((matched['center']['lat'] * (n - 1) + coord['lat']) / n, 6)
            matched['center']['lon'] = round((matched['center']['lon'] * (n - 1) + coord['lon']) / n, 6)
    return {
        'tagged_count': len(points),
        'cluster_count': len(clusters),
        'clusters': [
            {'id': f'loc-{i}', 'lat': c['center']['lat'], 'lon': c['center']['lon'], 'count': len(c['ids']), 'ids': c['ids']}
            for i, c in enumerate(clusters, 1)
        ],
    }


def is_screen_video(item):
    return capture_marker(Path(item.get('path') or '').name,
                          (item.get('video_metadata') or {}).get('tags') or {})


def catalog(data):
    media, extras = {}, defaultdict(list)
    for item in data.get('items', []):
        if item.get('cleared'):
            continue
        k, key = item['kind'], item.get('id')
        if k in ('video_unverified', 'screenshot'):
            extras[k].append(key)
            continue
        if k not in ('photo', 'video') or (k == 'video' and item.get('paired_id')):
            continue
        if k == 'video' and is_screen_video(item):
            extras['screen'].append(key)
            continue
        moment, label = highlights.recorded(item)
        reliable = moment and label != '文件修改时间'
        entry = dict(
            day=moment.date().isoformat() if reliable else UNKNOWN,
            time=moment.strftime('%H:%M:%S') if reliable else '',
            source=label, video=k == 'video', sha=item.get('sha256'),
            name=Path(item['path']).name,
        )
        if item.get('gps'):
            entry['gps'] = item['gps']
        media[key] = entry
    return media, dict(extras)


def order(media, key):
    m = media[key]
    return m['day'], m['time'], m['name'], key


def photo_sets(data, media):
    groups = {}
    for group in data.get('groups', []):
        active = [k for k in group if k in media and not media[k]['video']]
        if len(active) < 2:
            continue
        for key in active:
            groups[key] = active
    return groups


def default_events(data, media):
    """Provisional time blocks only. Similarity may organize a block, never define its boundaries."""
    nearby = photo_sets(data, media)
    days = defaultdict(list)
    for key in sorted(media, key=lambda k: order(media, k)):
        days[media[key]['day']].append(key)
    result = []
    for day, keys in days.items():
        blocks, block, last_gps, previous = [], [], None, None
        spatial = False
        for key in keys:
            here = media[key].get('gps')
            when = seconds(media[key])
            far = (haversine_km(last_gps, here) or 0) > GPS_EVENT_SPLIT_KM
            if block and (far or when - previous > 900):
                blocks.append(block)
                block, last_gps = [], None
                spatial |= far
            block.append(key)
            previous, last_gps = when, here or last_gps
        blocks.append(block)
        daily = []
        for block in blocks:
            remaining = set(block)
            scenes = []
            for key in block:
                if key in remaining:
                    ids = sorted(remaining.intersection(nearby.get(key, [key])), key=lambda k: order(media, k))
                    remaining.difference_update(ids)
                    scenes.append(dict(ids=ids, title='', advice=''))
            # Brief isolated bursts belong together until their activity is reviewed.
            if day == UNKNOWN or (not spatial and seconds(media[block[-1]]) - seconds(media[block[0]]) < 60):
                daily.extend(scenes)
            else:
                result.append(dict(title=media[block[0]]['time'][:5] + ' 拍摄记录', scenes=scenes, daily=False))
        if daily:
            result.append(dict(title=daily_title(day), scenes=daily, daily=True))
    return result


def daily_title(day):
    if day == UNKNOWN:
        return UNKNOWN + ' · 随拍'
    date = dt.date.fromisoformat(day)
    return f'{date.month} 月 {date.day} 日随拍'


def seconds(item):
    t = dt.time.fromisoformat(item['time'] or '00:00')
    return 3600*t.hour + 60*t.minute + t.second


def members(event):
    return [key for scene in event['scenes'] for key in scene['ids']]


def daily_ids(events):
    return {key for e in events if e.get('daily') for key in members(e)}


def correction_counts(plan):
    raw = plan.get('corrections')
    if not isinstance(raw, dict):
        return {}
    return {key: raw[key] for key in ('move', 'split', 'merge', 'daily')
            if type(raw.get(key)) is int and raw[key] > 0}


def boundary_flags(events, media, groups):
    """Surface counterexamples for review. None of these signals decides membership."""
    flags, days, owners, titles = defaultdict(set), defaultdict(list), {}, {}
    for n, event in enumerate(events, 1):
        ids = members(event)
        day = media[ids[0]]['day']
        days[day].append((n, len(ids), event.get('daily')))
        owners.update((key, n) for key in ids)
        if event.get('daily'):
            if len(ids) > 24 and day != UNKNOWN:
                flags['大量素材归入随拍'].add(n)
            continue
        times = sorted(seconds(media[k]) for k in ids)
        if any(b-a > 900 for a,b in zip(times, times[1:])):
            flags['同一活动跨多个时段'].add(n)
        title = day, ''.join(event['title'].casefold().split())
        if title in titles:
            flags['同日同名活动'].update((titles[title], n))
        titles[title] = n
        for scene in event['scenes']:
            if len(event['scenes']) > 1 and not scene.get('title', '').strip():
                flags['多个场景缺少导航标题'].add(n)
            times = sorted(seconds(media[k]) for k in scene['ids'])
            if len(times) > 24 or any(b-a > 900 for a,b in zip(times, times[1:])):
                flags['单个场景过长或跨时段'].add(n)
        if len(event['scenes']) == len(ids) and len(ids) > 24:
            flags['每项独立成场景'].add(n)
    for rows in days.values():
        if len(rows) > 1 and all(size == 1 and not daily for _, size, daily in rows):
            flags['同日每项独立成事件'].update(n for n, _, _ in rows)
    for group in groups:
        split = defaultdict(set)
        for key in group:
            if key in owners:
                split[media[key]['day']].add(owners[key])
        for indices in split.values():
            if len(indices) > 1:
                flags['同日相似组被拆分'].update(indices)
    return {kind: sorted(numbers) for kind, numbers in flags.items()}


def check_boundaries(plan, media, groups):
    events = plan['events']
    validate(events, media)
    flags = boundary_flags(events, media, groups)
    if not flags:
        return
    token = digest([plan['inventory'], events, flags])[:16]
    review = plan.get('boundary_review')
    if (isinstance(review, dict) and review.get('token') == token and
            isinstance(review.get('reason'), str) and 0 < len(review['reason'].strip()) <= 360
            and review['reason'].strip() != '说明实际依据'):
        return
    issues = '、'.join(f'{kind}（事件 {",".join(map(str, indices[:6]))}，共 {len(indices)} 组）'
                      for kind, indices in flags.items())
    raise ValueError(f'请复核活动边界：{issues}。按活动合并或按阶段细分场景后重交本批。'
                     '若有依据保留原分组，在同一提交顶层添加 '
                     f'boundary_review={{"token":"{token}","reason":"说明实际依据"}}。')


def validate(events, media):
    seen, days = set(), set()
    if not isinstance(events, list):
        raise ValueError('需要完整事件列表。')
    for entry in events:
        if not isinstance(entry, dict) or type(entry.get('daily', False)) is not bool:
            raise ValueError('无效事件。')
        scenes = entry.get('scenes')
        if not isinstance(scenes, list) or not scenes:
            raise ValueError('事件不能为空。')
        members = set()
        for scene in scenes:
            ids = scene.get('ids') if isinstance(scene, dict) else None
            if not isinstance(ids, list) or not ids or any(not isinstance(i, str) or i not in media for i in ids):
                raise ValueError('场景含无效素材。')
            if len(set(ids)) != len(ids) or seen.intersection(ids):
                raise ValueError('同一素材只能出现一次。')
            seen.update(ids)
            members.update(ids)
            for field in ('title', 'advice'):
                if not isinstance(scene.get(field, ''), str) or len(scene.get(field, '')) > 360:
                    raise ValueError('请缩短场景说明。')
        for field in ('title', 'summary', 'idea'):
            if not isinstance(entry.get(field, ''), str) or len(entry.get(field, '')) > 360:
                raise ValueError('请检查事件说明。')
        dates = {media[i]['day'] for i in members}
        if len(dates) != 1 or not entry.get('title', '').strip():
            raise ValueError('事件必须有标题且属于同一天。')
        day = dates.pop()
        if entry.get('daily'):
            if day in days:
                raise ValueError('每天只保留一组日常随拍。')
            days.add(day)
        if entry.get('cover') and entry['cover'] not in members:
            raise ValueError('封面必须来自当前事件。')
    if seen != set(media):
        raise ValueError('事件没有覆盖所有照片和独立视频。')


def scenes_reviewed(groups):
    return all(e.get('summary', '').strip() and (e.get('daily') or e.get('idea', '').strip())
               and all(sc.get('advice', '').strip() for sc in e['scenes']) for e in groups)


def candidates(data):
    found = {}
    for i in data.get('items', []):
        if i.get('cleared') or i['kind'] != 'video_unverified' or i.get('paired_id') or not i.get('sha256'):
            continue
        metadata = i.get('video_metadata') or {}
        tags = metadata.get('tags') or {}
        if not metadata.get('has_video_stream') or capture_marker(Path(i['path']).name, tags):
            continue
        when, source = highlights.recorded(i)
        reliable = when and source != '文件修改时间'
        found[i['id']] = dict(
            id=i['id'], name=Path(i['path']).name,
            day=when.date().isoformat() if reliable else UNKNOWN,
            time=when.strftime('%H:%M:%S') if reliable else '',
            duration=scan.playable_duration(metadata),
            sha=i['sha256'], source=source,
        )
    return found


def clip_groups(plan):
    groups = plan.get('clip_events', [])
    if not isinstance(groups, list):
        raise ValueError('短片事件列表无效。')
    for group in groups:
        if (not isinstance(group, dict) or set(group) != {'title', 'related'}
                or not isinstance(group['title'], str) or not 0 < len(group['title'].strip()) <= 100
                or not isinstance(group['related'], list) or not group['related']):
            raise ValueError('短片事件需要标题和至少一条关联短片。')
    return groups


def related(events, eligible, media, strict=False):
    used = set()
    for e in events:
        links = e.get('related', [])
        if not isinstance(links, list):
            raise ValueError('关联短片清单无效。')
        day = media[e['scenes'][0]['ids'][0]]['day'] if e.get('scenes') else None
        result = []
        for link in links:
            key = link.get('id') if isinstance(link, dict) else None
            clip = eligible.get(key) if isinstance(key, str) else None
            if clip and day is None:
                day = clip['day']
            if (not clip or day == UNKNOWN or clip['day'] != day or clip['id'] in used or link.get('sha') != clip['sha']
                    or not isinstance(link.get('title'), str) or not 0 < len(link['title'].strip()) <= 100):
                if strict:
                    raise ValueError('关联短片必须可播放、同一天、内容未变且不重复。')
                continue
            used.add(clip['id'])
            scene = dict(ids=[], short_id=clip['id'], time=clip['time'], title=link['title'], advice='')
            if link.get('manual') is True:
                scene['manual'] = True
            if 'advice' in link or 'pick' in link:
                reason, pick = link.get('advice'), link.get('pick')
                try:
                    duration = clip['duration']
                    valid = isinstance(reason, str) and 0 < len(reason.strip()) <= 360 and (
                        pick is None or (isinstance(pick, dict) and set(pick) == {'at', 'end'}
                                         and all(type(v) in (int, float) and math.isfinite(v) for v in pick.values())
                                         and math.isfinite(duration) and 0 <= pick['at'] < pick['end'] <= duration))
                except (KeyError, ValueError, OverflowError, TypeError):
                    valid = False
                if valid:
                    scene.update(advice=reason.strip(), pick=pick)
                elif strict:
                    raise ValueError('请检查关联短片的画面建议和时间范围。')
            result.append(scene)
        yield result


def review_clips(plan, eligible, media):
    linked = set()
    for scenes in related(plan['events'] + clip_groups(plan), eligible, media, strict=True):
        for scene in scenes:
            if not scene['advice']:
                raise ValueError('每条关联短片都需要说明画面依据。')
            linked.add(scene['short_id'])
    held = {}
    rows = plan.get('unmatched', [])
    if not isinstance(rows, list):
        raise ValueError('请逐条说明暂不关联的短片。')
    for row in rows:
        key = row.get('id') if isinstance(row, dict) else None
        reason = row.get('reason') if isinstance(row, dict) else None
        if (not isinstance(key, str) or key not in eligible or key in held or key in linked
                or row.get('sha') != eligible[key]['sha']
                or not isinstance(reason, str) or not 0 < len(reason.strip()) <= 360):
            raise ValueError('未关联短片需要当前编号、匹配的内容和具体原因，不能重复。')
        held[key] = reason.strip()
    missing = len(eligible) - len(held) - len(linked)
    if missing:
        raise ValueError(f'还有 {missing} 条短片待复核。请关联到同日事件或逐条说明暂不关联的原因。')
    return held


def verified_holds(plan, eligible, media):
    try:
        return review_clips(plan, eligible, media)
    except (TypeError, ValueError, KeyError):
        return None


def _normalize_soft_status(raw):
    if raw in ('seen', 'done'):
        return 'seen'
    if raw == 'later':
        return 'later'
    return 'new'


def duplicate_groups(data, view, events_list):
    """Build unified photo + video duplicate/similar groups for the 相似与重复 lens."""
    by_item_event = {}
    for ev in events_list:
        for sc in ev.get('scenes', []):
            for mid in sc.get('ids', []):
                by_item_event[mid] = {'key': ev['key'], 'title': ev['title'], 'day': ev['day']}

    active_photos = {i['id']: i for i in data.get('items', []) if i['kind'] == 'photo' and not i.get('cleared')}
    burst_ids = {b.get('id') for b in data.get('bursts', []) if b.get('id')}

    photo_groups = []
    grouped_photo_ids = set()
    for idx, grp in enumerate(data.get('groups', []), 1):
        ids = [i for i in grp if i in active_photos]
        if len(ids) < 2:
            continue
        grouped_photo_ids.update(ids)
        sim_tags = sorted({tag for i in ids for tag in active_photos[i].get('similarity', [])})
        ev_info = by_item_event.get(ids[0])
        # Match burst entry if any
        burst_match = next((b for b in data.get('bursts', []) if set(b.get('ids', [])) & set(ids)), None)
        photo_groups.append({
            'index': idx,
            'media': 'photo',
            'kind': 'burst' if 'burst_candidate' in sim_tags else ('exact' if 'exact' in sim_tags else 'near'),
            'ids': ids,
            'similarity': sim_tags,
            'event': ev_info,
            'time': active_photos[ids[0]].get('display_time', ''),
            'burst_id': burst_match.get('id') if burst_match and burst_match.get('id') in burst_ids else None,
        })

    active_videos = {v['id']: v for v in (view or {}).get('items', [])}
    video_groups = []
    grouped_video_ids = set()
    for idx, grp in enumerate((view or {}).get('groups', []), 1):
        if grp.get('kind') not in ('exact', 'similar'):
            continue
        ids = [i for i in grp.get('ids', []) if i in active_videos]
        if len(ids) < 2:
            continue
        grouped_video_ids.update(ids)
        video_groups.append({
            'index': idx,
            'media': 'video',
            'kind': grp.get('kind'),
            'label': grp.get('label') or ('完全重复视频' if grp.get('kind') == 'exact' else '相似视频片段'),
            'ids': ids,
            'event': by_item_event.get(ids[0]),
        })

    return {
        'photo_groups': photo_groups,
        'video_groups': video_groups,
        'total_groups': len(photo_groups) + len(video_groups),
        'grouped_photo_count': len(grouped_photo_ids),
        'unique_photo_count': max(0, len(active_photos) - len(grouped_photo_ids)),
        'grouped_video_count': len(grouped_video_ids),
        'unique_video_count': max(0, len(active_videos) - len(grouped_video_ids)),
    }


def build(data, view):
    media, extras = catalog(data)
    plan, progress = local(PLAN), local(PROGRESS)
    inventory = digest(media)
    curated = plan.get('inventory') == inventory
    events = plan['events'] if curated else default_events(data, media)
    validate(events, media)
    photos = {i['id']: i for i in data.get('items', []) if i['kind'] == 'photo' and not i.get('cleared')}
    videos = {i['id']: i for i in view.get('items', [])}
    results = []
    eligible = candidates(data)
    groups = events + (clip_groups(plan) if curated else [])
    for index, (e, linked) in enumerate(zip(groups, related(groups, eligible, media))):
        if not e.get('scenes'):
            if not linked:
                continue
            linked.sort(key=lambda s: s['time'])
            keys = [s['short_id'] for s in linked]
            identity = digest(['shorts', sorted((k, eligible[k]['sha']) for k in keys)])[:24]
            revision = digest([identity, linked])
            old = progress.get(identity, {})
            soft = _normalize_soft_status(old.get('status', 'new'))
            results.append(dict(
                plan_index=index, key=identity, revision=revision, day=eligible[keys[0]]['day'],
                status=soft, seen=soft == 'seen',
                start=linked[0]['time'], end=linked[-1]['time'], related_count=len(keys),
                title=e['title'], daily=False, summary='', idea='', cover=keys[0],
                scenes=linked, photos=0, videos=0, clips_only=True,
                kept_count=0, discard_count=0, hold_count=0,
            ))
            continue
        scenes = []
        for s in e['scenes']:
            ids = sorted(s['ids'], key=lambda k: order(media, k))
            scenes.append(dict(ids=ids, title=s.get('title', ''), advice=s.get('advice', ''),
                               time=media[ids[0]]['time']))
        scenes.sort(key=lambda s: s['time'])
        keys = [key for s in scenes for key in s['ids']]
        stills = [i for i in keys if i in photos]
        clips = [i for i in keys if i not in photos]
        cover = e.get('cover') or next((i for i in stills if photos[i].get('selection')), None) or (stills or keys)[0]
        identity = digest(sorted((k, media[k]['sha']) for k in keys))[:24]
        decisions = [{k: photos[i].get(k) for k in ('id', 'selection', 'user_hold', 'live_mode', 'paired_id', 'recommendation', 'analysis_unavailable')}
                     for i in stills]
        decisions += [{k: videos.get(i, {}).get(k) for k in
                       ('id', 'selection', 'recommendation', 'visual_review', 'save_excerpts', 'discovery', 'preview_unavailable')}
                      for i in clips]
        revision = digest([identity, scenes, decisions])
        scenes.extend(linked)
        scenes.sort(key=lambda s: s['time'])
        old = progress.get(identity, {})
        soft = _normalize_soft_status(old.get('status', 'new'))
        kept_n = sum(1 for i in stills if photos[i].get('selection', True) and not photos[i].get('user_hold'))
        discard_n = sum(1 for i in stills if photos[i].get('selection') is False and not photos[i].get('user_hold'))
        hold_n = sum(1 for i in stills if photos[i].get('user_hold'))
        for cid in clips:
            eff = vr.effective(videos[cid]) if cid in videos else 'review'
            if eff == 'keep':
                kept_n += 1
            elif eff == 'discard':
                discard_n += 1
            else:
                hold_n += 1
        results.append(dict(
            plan_index=index, key=identity, revision=revision, status=soft, seen=soft == 'seen',
            day=media[keys[0]]['day'],
            start=scenes[0]['time'], end=max([media[i]['time'] for i in keys] + [x['time'] for x in linked]),
            related_count=len(linked),
            title=daily_title(media[keys[0]]['day']) if e.get('daily') else e['title'],
            summary=e.get('summary', ''), idea=e.get('idea', ''),
            daily=bool(e.get('daily')), adjusted=bool(e.get('adjusted')), cover=cover, scenes=scenes,
            photos=len(stills), videos=len(clips),
            kept_count=kept_n, discard_count=discard_n, hold_count=hold_n,
        ))
    results.sort(key=lambda r: (r['day'], r['daily'], r['start']))
    holds = verified_holds(plan, eligible, media) if curated else None
    rechecked = holds is not None and plan.get('rechecked') is True
    linked_ids = {s['short_id'] for e in results for s in e['scenes'] if 'short_id' in s}
    independent = sum(e['videos'] for e in results)
    unresolved = set(extras.get('video_unverified', [])) - linked_ids
    # A photo cleanup can invalidate grouping without changing the clip.
    # Recover only this display choice by ID and content, never stale links
    # or permissions to edit the plan.
    saved = plan.get('unmatched') if plan.get('rechecked') is True else None
    separate = {
        row['id'] for row in (saved if isinstance(saved, list) else [])
        if isinstance(row, dict) and row.get('reason') == KEPT_SEPARATE
        and isinstance(row.get('id'), str) and row['id'] in eligible
        and row.get('sha') == eligible[row['id']]['sha']
    }
    reasons = {}
    playback_unknown = set()
    for item in data.get('items', []):
        key = item['id']
        if (item['kind'] == 'video_unverified' and not item.get('cleared')
                and scan.playable_duration(item.get('video_metadata') or {}) is None):
            playback_unknown.add(key)
        if key in unresolved:
            choice = KEPT_SEPARATE if key in separate else (holds or {}).get(key)
            fallback = '等待复核事件归属' if key in eligible else item.get('reason') or '需要确认文件类型'
            if key in playback_unknown:
                reasons[key] = (choice + ' · ' if choice else '') + '未能确认可播放，保留在原位'
            else:
                reasons[key] = choice or fallback
    grouped = independent + len(linked_ids)
    # Pending counts unlinked clips. A validated second pass can deliberately
    # leave a clip unlinked for any reviewed reason.
    awaiting = set() if rechecked else unresolved.intersection(eligible) - separate - playback_unknown
    coverage = dict(grouped=grouped, total=grouped + len(unresolved), pending=len(unresolved),
                    awaiting_confirmation=len(awaiting) if data.get('status') in vr.EDITABLE else 0,
                    playback_unknown=len(playback_unknown))
    dupes = duplicate_groups(data, view, results)
    gps_info = gps_clusters(media)
    editable = curated and holds is not None and data.get('status') in vr.EDITABLE
    if curated:
        origins = set(plan.get('daily_origins', []))
        for event in results:
            if not event['daily'] and not event.get('clips_only'):
                event['from_daily'] = [k for k in members(event) if k in origins]
    return dict(
        grouping=dict(editable=editable, curated=curated, undo=bool(editable and plan.get('undo')),
                      corrections=correction_counts(plan) if curated else {}),
        can_assign=rechecked,
        events=results, media=media, extras=extras, inventory=inventory, curated=curated,
        clip_holds=holds or {}, clip_reasons=reasons, coverage=coverage,
        duplicates=dupes, gps=gps_info,
        assignable={key: c['day'] for key, c in eligible.items() if c['day'] != UNKNOWN},
        token=digest([inventory, results, extras, eligible, reasons, plan.get('revision'), plan.get('rechecked'),
                      data.get('status'), view.get('revision'), view.get('status')]),
    )


def live_player(item, reviewed):
    sha = item.get('sha256') or ''
    if item.get('kind') != 'video' or item.get('paired_id') or item.get('cleared') or not re.fullmatch('[a-f0-9]{64}', sha):
        return None
    directory = vr.CACHE / sha
    meta = directory / 'analysis.json'
    journal.check_parents(meta)
    if is_link(directory) or is_link(meta):
        return None
    analysis = reviewed.get('analysis') if reviewed.get('sha256') == sha else None
    if not analysis:
        if not meta.is_file():
            return None
        analysis = journal.load(meta)
    if not vr.video_analysis.playback_current(directory, analysis):
        return None
    play = directory / 'play.mp4'
    if analysis.get('display_version') != vr.preview_media.VERSION:
        current = dict(sha256=sha, analysis=analysis)
        if vr.preview_media.pending_playback(current):
            return None
        target = vr.preview_media._target(sha, 'play.mp4')
        if target.is_file() and target.stat().st_size:
            play = target
    return play if vr.source_current(item) else None


def live_snapshot(previous, activity, assessed=None):
    def stamp(path):
        if is_link(path):
            raise ValueError('记录路径异常')
        if path.is_file():
            info = path.stat()
            return info.st_mtime_ns, info.st_size, info.st_ino
    version = digest([stamp(vr.PHOTO_STATE), stamp(PLAN), activity])
    if previous == version:
        return dict(version=version)
    data = local(vr.PHOTO_STATE)
    if data.get('status') not in (*vr.EDITABLE, 'scanning') or data.get('current_round'):
        return dict(version=version, groups=[])
    media, _ = catalog(data)
    plan = local(PLAN)
    curated = data['status'] != 'scanning' and plan.get('inventory') == digest(media)
    groups = plan['events'] if curated else default_events(data, media)
    validate(groups, media)
    items = {i['id']: i for i in data['items'] if i.get('id') in media}
    reviews = {i['id']: i for i in data.get('video_review', {}).get('items', [])}
    assessed_ids = set(assessed) if assessed is not None else None

    def tile(key):
        i = items[key]
        video = media[key]['video']
        reviewed = reviews.get(key, {})
        if not re.fullmatch('[a-f0-9]{20}', key):
            raise ValueError('无效素材标识')
        poster = HERE / 'previews' / (key + '.jpg')
        ready = False
        try:
            if video and data['status'] != 'scanning':
                ready = bool(live_player(i, reviewed))
        except (ValueError, OSError, KeyError, TypeError, RuntimeError):
            pass
        return dict(
            id=key, video=video, playable=ready, poster=poster.is_file() and not is_link(poster),
            failed=bool(i.get('error') or i.get('analysis_unavailable') or
                        (reviewed and not reviewed.get('analysis'))),
            reviewed=(key in assessed_ids if assessed_ids is not None else
                      bool(reviewed.get('visual_review'))) if video else
            type(i.get('recommendation')) is bool and bool(i.get('reason')),
        )

    cards = []
    for group in groups:
        keys = [key for scene in group['scenes'] for key in scene['ids']]
        first = media[keys[0]]
        cards.append(dict(day=first['day'], title=group['title'], items=[tile(k) for k in keys]))
    return dict(version=version, groups=cards, curated=curated)


def live_frame(key, index, clip):
    if not clip or clip.get('id') != key or index not in clip.get('frames', []):
        return None
    data = local(vr.PHOTO_STATE)
    if data.get('status') not in vr.EDITABLE or data.get('current_round'):
        return None
    item = next((i for i in data['items'] if i.get('id') == key), None)
    if not item or item.get('kind') != 'video' or key not in catalog({'items': [item]})[0]:
        return None
    sha = item.get('sha256') or ''
    if item.get('mtime_ns') is None:
        source = next((v for v in data.get('video_review', {}).get('items', [])
                       if v['id'] == key and v.get('sha256') == sha and v.get('path') == item['path']), {})
        if source.get('mtime_ns') is not None:
            item = source
        elif item.get('size', 0) > 4 * 1024**2:
            return None
    if not re.fullmatch('[0-9a-f]{64}', sha) or not vr.source_current(item):
        return None
    name = f'{index:02}.jpg'
    corrected = vr.preview_media._target(sha, name)
    path = corrected if corrected.is_file() else vr.CACHE / sha / name
    journal.check_parents(path)
    if is_link(path) or not path.is_file() or path.stat().st_size > 4 * 1024**2:
        return None
    raw = path.read_bytes()
    return raw if raw.startswith(b'\xff\xd8') and raw.endswith(b'\xff\xd9') else None


def live_clip(key):
    if not re.fullmatch('[a-f0-9]{20}', key):
        return None
    data = local(vr.PHOTO_STATE)
    if data.get('status') not in vr.EDITABLE or data.get('current_round'):
        return None
    item = next((i for i in data['items'] if i.get('id') == key), None)
    review = next((i for i in data.get('video_review', {}).get('items', []) if i['id'] == key), {})
    return live_player(item, review) if item else None


def initial_scan():
    from platform_io import file_lock
    lock = vr.HERE / 'event-inventory.lock'
    if is_link(lock) or not lock.is_file():
        return None
    try:
        with file_lock(lock):
            return None
    except BlockingIOError:
        data = local(vr.PHOTO_STATE)
        if data.get('current_round') or data.get('status') not in (None, 'scanning', 'awaiting_visual_review'):
            return None
        posters = data.get('status') == 'awaiting_visual_review'
        row = local(vr.HERE / 'video-preview-progress.json') if posters else data
        return dict(posters=posters, done=row.get('done', 0), total=row.get('total', 0))


def desk(data):
    import video_context
    if data['status'] not in (*vr.EDITABLE, 'organized'):
        return {'status': data['status']}
    view = vr.mixed_view(data)
    result = build(data, view)
    if view['status'] == 'review' and not view.get('archive_active'):
        result['display_pending'] = sum(vr.preview_media.pending_display(v) for v in view['items'])
    data.pop('video_review', None)
    data.pop('feedback_threads', None)
    data.pop('verified_signatures', None)
    video_context.attach_live(data)
    separate = {key for ids in result['extras'].values() for key in ids}
    highlights.add_dates({'items': [i for i in data['items'] if i['id'] in separate]}, {})
    result.update(
        status=data['status'], state=data,
        video=highlights.add_dates(video_context.desk(view), {i['id']: i for i in data['items']}),
    )
    return result


def preview(ident):
    import preview_media
    data = journal.load(vr.PHOTO_STATE)
    if data['status'] not in (*vr.EDITABLE, 'organized'):
        raise RuntimeError('正在整理文件')
    item = next((i for i in data['items'] if i.get('id') == ident), None)
    if not item or item.get('paired_id') or item.get('cleared') or not re.fullmatch(r'[0-9a-f]{20}', ident):
        return None
    metadata = item.get('video_metadata') or {}
    if not metadata.get('has_video_stream') or not (
            item['kind'] == 'video_unverified' or
            (item['kind'] == 'video' and capture_marker(Path(item['path']).name, metadata.get('tags') or {}))):
        return None
    source = Path(vr.archive_locations(data).get(item['path'], item['path']))
    sha = item.get('sha256') or ''
    if not re.fullmatch(r'[0-9a-f]{64}', sha) or not vr.source_current(dict(item, path=str(source))):
        raise RuntimeError('源文件有变化')
    old = HERE / 'event-players' / (sha + '-v1.mp4')
    if (not is_link(old.parent) and not is_link(old) and old.is_file() and old.stat().st_size
            and not preview_media.is_hlg(source)
            and preview_media.media.is_sdr(preview_media.media._tracks(old)[0])):
        return old
    return preview_media.cached(source, sha, 'play.mp4', lambda temp: preview_media.encode(source, temp))


def assign_clip(data, payload):
    if data.get('status') not in vr.EDITABLE:
        raise ValueError('当前不能调整事件。')
    view = build(data, vr.mixed_view(data))
    key = payload.get('id')
    if (not view['can_assign'] or view['token'] != payload.get('token')
            or not isinstance(key, str) or key not in view['clip_holds']):
        raise ValueError('短片或分组已变化，请刷新后再试。')
    item = next(i for i in data['items'] if i['id'] == key)
    if not vr.source_current(item) or journal.digest(Path(item['path'])) != item.get('sha256'):
        raise ValueError('短片已改变，请重新扫描。')
    plan = local(PLAN)
    hold = next(r for r in plan['unmatched'] if r['id'] == key)
    if payload.get('action') == 'keep':
        hold['reason'] = KEPT_SEPARATE
    else:
        day = view['assignable'].get(key)
        if not day:
            raise ValueError('需要可靠的拍摄日期才能关联。')
        if payload.get('action') == 'new':
            title = payload.get('title')
            if not isinstance(title, str) or not 0 < len(title.strip()) <= 100:
                raise ValueError('请填写 100 字以内的事件名。')
            group = dict(title=title.strip(), related=[])
            plan.setdefault('clip_events', []).append(group)
        elif payload.get('action') == 'link':
            event = next((e for e in view['events'] if e['key'] == payload.get('event') and e['day'] == day), None)
            if not event:
                raise ValueError('请选择同一天的事件。')
            group = (plan['events'] + clip_groups(plan))[event['plan_index']]
        else:
            raise ValueError('请选择短片归属。')
        group.setdefault('related', []).append(dict(id=key, sha=hold['sha'], title='手动关联的短片',
                                                    advice='由你指定所属事件', manual=True))
        plan['unmatched'].remove(hold)
    save_plan(data, view['media'], plan)
    return {'saved': True}


def mark(data, payload):
    """Soft pacing toggle (`seen` / `later` / `new`). Never blocks library or cleanup."""
    if data.get('status') not in vr.EDITABLE:
        raise ValueError('当前不能保存事件进度。')
    raw_status = payload.get('status')
    if raw_status is None and 'seen' in payload:
        raw_status = 'seen' if payload.get('seen') else 'new'
    if raw_status not in ('seen', 'done', 'later', 'new', 'active'):
        raise ValueError('无效的事件标记。')
    soft = _normalize_soft_status(raw_status)
    view = vr.mixed_view(data)
    plan = build(data, view)
    event = next((e for e in plan['events'] if e['key'] == payload.get('key')), None)
    if not event:
        raise ValueError('找不到对应事件，请刷新后再试。')
    progress = local(PROGRESS)
    progress[event['key']] = dict(revision=event['revision'], status=soft)
    journal.save(PROGRESS, progress)
    return {'saved': True, 'status': soft, 'seen': soft == 'seen', 'token': build(data, view)['token']}


def library(data, records):
    """Always live! Every kept photo and video highlight/clip appears immediately without a done gate."""
    result = build(data, vr.mixed_view(data))
    index = {r['id']: r['tiles'] for r in records}
    events = []
    for e in result['events']:
        tiles = [tile for s in e['scenes'] for i in s['ids'] for tile in index.get(i, ())]
        if not tiles:
            continue
        tiles.sort(key=lambda t: (t['_sort'], t['name'], t['at']))
        token = digest([e['key'], e['revision'], [(t['id'], t['_hash'], t['at'], t['end'], t['time']) for t in tiles]])
        events.append(dict(id=token, key=e['key'], title=e['title'], day=e['day'], tiles=tiles))
    return events


def regroup(groups, source, target, chosen, media):
    """Move primary IDs, preserving intact scenes and linked clips."""
    all_moved = set(members(source)) == chosen
    for scene in list(source['scenes']):
        take = [k for k in scene['ids'] if k in chosen]
        if not take:
            continue
        if len(take) == len(scene['ids']):
            source['scenes'].remove(scene)
            target['scenes'].append(scene)
        else:
            scene['ids'] = [k for k in scene['ids'] if k not in chosen]
            scene['advice'] = '已手动调整场景，请按当前画面选择。'
            target['scenes'].append(dict(ids=take, title=scene.get('title', ''), advice=scene['advice']))
    if all_moved:
        if source.get('related'):
            target.setdefault('related', []).extend(source['related'])
        groups.remove(source)
    elif source.get('cover') in chosen:
        source.pop('cover')
    for entry in (source, target):
        entry['scenes'].sort(key=lambda s: min(order(media, k) for k in s['ids']))
        entry.update(summary='已手动调整分组', idea='按当前场景查看素材', adjusted=True)


def edit_events(data, payload):
    """Called under the workbench writer lock. Keep the map and undo history atomic."""
    view = build(data, vr.mixed_view(data))
    if not view['grouping']['editable'] or payload.get('token') != view['token']:
        raise ValueError('分组已变化或尚未核验，请刷新后重试。')
    plan = local(PLAN)
    groups = plan['events']
    history = plan.get('undo', [])
    counts = correction_counts(plan)
    media = view['media']
    action = payload.get('action')
    if action == 'undo':
        if not history:
            raise ValueError('暂无可撤销的调整。')
        snapshot = history.pop()
        groups = plan['events'] = snapshot['events']
        counts = snapshot['corrections']
        origins = snapshot['daily_origins']
        focus = snapshot['focus']
    else:
        if action not in ('merge', 'move', 'split', 'daily'):
            raise ValueError('请选择调整方式。')
        index = {e['key']: groups[e['plan_index']] for e in view['events'] if not e.get('clips_only')}
        source = index.get(payload.get('source')) if isinstance(payload.get('source'), str) else None
        if not source:
            raise ValueError('请选择来源事件。')
        ids = members(source)
        day = media[ids[0]]['day']
        selected = ids if action == 'merge' else payload.get('ids')
        if (not isinstance(selected, list) or not selected or not all(isinstance(k, str) for k in selected)
                or len(set(selected)) != len(selected) or not set(selected).issubset(ids)):
            raise ValueError('请选择本事件内的素材。')
        focus = selected[0]
        origins = sorted(set(plan.get('daily_origins', [])) | daily_ids(groups))
        history = history[-4:] + [dict(events=copy.deepcopy(groups), corrections=dict(counts),
                                       daily_origins=origins, focus=focus)]
        if action == 'split':
            title = payload.get('title')
            if (not isinstance(title, str) or not 0 < len(title.strip()) <= 100
                    or (len(selected) == len(ids) and not source.get('daily'))):
                raise ValueError('请选择部分素材，填写 100 字以内的新事件名。')
            target = dict(title=title.strip(), scenes=[])
            groups.append(target)
        elif action == 'daily':
            target = next((g for g in groups if g.get('daily') and media[members(g)[0]]['day'] == day), None)
            if target is None:
                target = dict(title=daily_title(day), scenes=[], daily=True)
                groups.append(target)
        else:
            target = index.get(payload.get('target')) if isinstance(payload.get('target'), str) else None
        if target is None or source is target or (target['scenes'] and media[members(target)[0]]['day'] != day):
            raise ValueError('请选择同一天的另一事件。')
        if action == 'move' and len(selected) == len(ids):
            action = 'merge'
        regroup(groups, source, target, set(selected), media)
        counts[action] = counts.get(action, 0) + 1
    validate(groups, media)
    review_clips(plan, candidates(data), media)
    plan.update(undo=history, corrections=counts, daily_origins=origins, revision=uuid.uuid4().hex)
    journal.save(PLAN, plan)
    return dict(saved=True, focus=focus)


def save_plan(data, media, plan, *, rechecked=True):
    if data['status'] not in vr.EDITABLE or plan.get('inventory') != digest(media):
        raise ValueError('素材已改变或正在整理，请重新核对。')
    validate(plan.get('events'), media)
    review_clips(plan, candidates(data), media)
    old = local(PLAN)
    same = old.get('inventory') == plan['inventory']
    origins = set(old.get('daily_origins', [])) if same else set()
    if not same:
        origins = daily_ids(default_events(data, media))
    else:
        origins.update(daily_ids(old['events']))
    journal.save(PLAN, dict(inventory=plan['inventory'], events=plan['events'],
                            clip_events=clip_groups(plan), rechecked=rechecked,
                            daily_origins=sorted(origins | daily_ids(plan['events'])),
                            corrections=correction_counts(old),
                            revision=uuid.uuid4().hex,
                            undo=[],
                            unmatched=plan.get('unmatched', [])))


def main():
    with operations.exclusive(HERE):
        data = journal.load(vr.PHOTO_STATE)
        media, _ = catalog(data)
        if len(sys.argv) == 1:
            groups = {i: n for n, g in enumerate(data.get('groups', []), 1) for i in g}
            print(json.dumps(dict(
                inventory=digest(media),
                candidates=list(candidates(data).values()),
                gps=gps_clusters(media),
                items=[
                    dict(id=i, group=groups.get(i), **{k: v for k, v in media[i].items() if k != 'sha'})
                    for i in sorted(media, key=lambda k: order(media, k))
                ],
            ), ensure_ascii=False))
            return
        plan = journal.load(Path(sys.argv[1]))
        check_boundaries(plan, media, data.get('groups', []))
        save_plan(data, media, plan)
        print('已保存事件分组', len(plan['events']), '组，', len(media), '项。')


if __name__ == '__main__':
    main()
