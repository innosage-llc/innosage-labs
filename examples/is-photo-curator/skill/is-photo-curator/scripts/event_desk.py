"""Calendar and event review over the shared inventory. No media writes here."""
import datetime as dt
import hashlib
import json
import math
import re
import sys
from collections import defaultdict

import highlights
import journal
import operations
import video_review as vr
from platform_io import Path, is_link
from video_screen import capture_marker

HERE = Path(__file__).resolve().parent
PLAN = HERE / 'event-map.json'
PROGRESS = HERE / 'event-progress.json'
UNKNOWN = '时间待确认'


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False,
                                     separators=(',', ':')).encode()).hexdigest()


def local(path):
    if is_link(path) or is_link(path.with_name(path.name+'.tmp')):
        raise ValueError('事件记录路径异常。')
    return journal.load(path) if path.is_file() else {}


def catalog(data):
    media, extras = {}, defaultdict(list)
    for item in data['items']:
        k, key = item['kind'], item.get('id')
        if k in ('video_unverified', 'screenshot'):
            extras[k].append(key)
            continue
        if k not in ('photo', 'video') or (k == 'video' and item.get('paired_id')):
            continue
        if k == 'video' and capture_marker(Path(item['path']).name,
                                           (item.get('video_metadata') or {}).get('tags') or {}):
            extras['screen'].append(key)
            continue
        moment, label = highlights.recorded(item)
        reliable = moment and label != '文件修改时间'
        media[key] = dict(day=moment.date().isoformat() if reliable else UNKNOWN,
                          time=moment.strftime('%H:%M:%S') if reliable else '',
                          source=label, video=k == 'video', sha=item.get('sha256'),
                          name=Path(item['path']).name)
    return media, dict(extras)


def order(media, key):
    m = media[key]
    return m['day'], m['time'], m['name'], key


def photo_sets(data, media):
    # A similar-photo group is a comparison unit, never a whole event.
    groups = {}
    for group in data.get('groups', []):
        for key in group:
            if key in media and not media[key]['video']:
                groups[key] = group
    return groups


def default_events(data, media):
    """Conservative candidates until a cross-media review is supplied."""
    nearby = photo_sets(data, media)
    days = defaultdict(list)
    for key in sorted(media, key=lambda k: order(media,k)):
        days[media[key]['day']].append(key)
    result = []
    for day, keys in days.items():
        scenes, taken = [], set()
        for key in keys:
            if key in taken:
                continue
            ids = [i for i in nearby.get(key, [key]) if i in media and
                   media[i]['day'] == day and i not in taken]
            taken.update(ids)
            scenes.append(dict(ids=ids, title='', advice=''))
        scenes.sort(key=lambda s:min(order(media,i) for i in s['ids']))
        daily, block, end = [], [], None

        def flush():
            count = sum(len(s['ids']) for s in block)
            if day != UNKNOWN and count >= 5 and len(block) > 1:
                clock = media[block[0]['ids'][0]]['time'][:5]
                result.append(dict(title=clock+' 拍摄记录', scenes=block, daily=False))
            else:
                daily.extend(block)
        for scene in scenes:
            times = [dt.time.fromisoformat(media[i]['time']) for i in scene['ids'] if media[i]['time']]
            seconds = [t.hour*3600+t.minute*60+t.second for t in times] or [0]
            if end is not None and min(seconds) - end > 900:
                flush()
                block = []
            block.append(scene)
            end = max(end or 0, max(seconds))
        flush()
        if daily:
            result.append(dict(title='日常随拍', scenes=daily, daily=True))
    return result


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
            if not isinstance(ids, list) or not ids or any(not isinstance(i,str) or i not in media for i in ids):
                raise ValueError('场景含无效素材。')
            if len(set(ids)) != len(ids) or seen.intersection(ids):
                raise ValueError('同一素材只能出现一次。')
            seen.update(ids)
            members.update(ids)
            for field in ('title','advice'):
                if not isinstance(scene.get(field,''), str) or len(scene.get(field,'')) > 360:
                    raise ValueError('请缩短场景说明。')
        for field in ('title','summary','idea'):
            if not isinstance(entry.get(field,''),str) or len(entry.get(field,''))>360:
                raise ValueError('请检查事件说明。')
        dates = {media[i]['day'] for i in members}
        if len(dates)!=1 or not entry.get('title','').strip():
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
    """A manually saved grouping can still need the guided review's editorial details."""
    return all(e.get('summary','').strip() and (e.get('daily') or e.get('idea','').strip())
               and all(sc.get('advice','').strip() for sc in e['scenes']) for e in groups)


def candidates(data):
    # Classification controls file movement. A visual scene match is an independent decision.
    found = {}
    for i in data['items']:
        if i['kind']!='video_unverified' or i.get('paired_id') or not i.get('sha256'):
            continue
        metadata = i.get('video_metadata') or {}
        tags = metadata.get('tags') or {}
        if (not metadata.get('has_video_stream') or tags.get('com.apple.quicktime.content.identifier')
                or capture_marker(Path(i['path']).name,tags)):
            continue
        when, source=highlights.recorded(i)
        reliable = when and source != '文件修改时间'
        try:
            duration = float(metadata.get('duration', 0))
        except (TypeError, ValueError):
            duration = 0
        found[i['id']] = dict(id=i['id'], name=Path(i['path']).name,
                              day=when.date().isoformat() if reliable else UNKNOWN,
                              time=when.strftime('%H:%M:%S') if reliable else '',
                              duration=duration if 0 < duration < math.inf else None,
                              sha=i['sha256'], source=source)
    return found


def clip_groups(plan):
    """Preview-only events stay out of the selectable scene partition."""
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
    used=set()
    for e in events:
        links=e.get('related',[])
        if not isinstance(links,list):
            raise ValueError('关联短片清单无效。')
        day = media[e['scenes'][0]['ids'][0]]['day'] if e.get('scenes') else None
        result=[]
        for link in links:
            key = link.get('id') if isinstance(link,dict) else None
            clip = eligible.get(key) if isinstance(key, str) else None
            if clip and day is None:
                day = clip['day']
            if (not clip or day == UNKNOWN or clip['day']!=day or clip['id'] in used or link.get('sha')!=clip['sha']
                    or not isinstance(link.get('title'),str) or not 0<len(link['title'].strip())<=100):
                if strict:
                    raise ValueError('关联短片必须可播放、同一天、内容未变且不重复。')
                continue
            used.add(clip['id'])
            scene=dict(ids=[],short_id=clip['id'],time=clip['time'],title=link['title'],advice='')
            if link.get('manual') is True:
                scene['manual'] = True
            # A reviewed suggestion can be played without moving or classifying the source.
            if 'advice' in link or 'pick' in link:
                reason, pick = link.get('advice'), link.get('pick')
                try:
                    duration = clip['duration']
                    valid = isinstance(reason,str) and 0<len(reason.strip())<=360 and (
                        pick is None or (isinstance(pick,dict) and set(pick)=={'at','end'}
                        and all(type(v) in (int,float) and math.isfinite(v) for v in pick.values())
                        and math.isfinite(duration) and 0<=pick['at']<pick['end']<=duration))
                except (KeyError,ValueError,OverflowError,TypeError):
                    valid = False
                if valid:
                    scene.update(advice=reason.strip(),pick=pick)
                elif strict:
                    raise ValueError('请检查关联短片的画面建议和时间范围。')
            result.append(scene)
        yield result


def review_clips(plan, eligible, media):
    """Every candidate needs one current, explicit decision. Never change filing eligibility."""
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
    # An empty dict is a fully covered plan without holds. None means incomplete.
    try:
        return review_clips(plan, eligible, media)
    except (TypeError, ValueError, KeyError):
        return None


def build(data, view):
    media, extras = catalog(data)
    plan, progress = local(PLAN), local(PROGRESS)
    inventory = digest(media)
    curated = plan.get('inventory') == inventory
    events = plan['events'] if curated else default_events(data, media)
    validate(events, media)
    photos = {i['id']: i for i in data['items'] if i['kind']=='photo'}
    videos = {i['id']: i for i in view.get('items', [])}
    results = []
    eligible = candidates(data)
    groups = events + (clip_groups(plan) if curated else [])
    for index, (e,linked) in enumerate(zip(groups, related(groups, eligible, media))):
        if not e.get('scenes'):
            if not linked:
                continue
            linked.sort(key=lambda s: s['time'])
            keys = [s['short_id'] for s in linked]
            identity = digest(['shorts', sorted((k, eligible[k]['sha']) for k in keys)])[:24]
            revision = digest([identity, linked])
            old = progress.get(identity, {})
            results.append(dict(plan_index=index, key=identity, revision=revision, day=eligible[keys[0]]['day'],
                                status=old.get('status','new') if old.get('revision') == revision else 'new',
                                start=linked[0]['time'], end=linked[-1]['time'], related_count=len(keys),
                                title=e['title'], daily=False, summary='', idea='', cover=keys[0],
                                scenes=linked, photos=0, videos=0, clips_only=True))
            continue
        scenes = []
        for s in e['scenes']:
            ids = sorted(s['ids'], key=lambda k: order(media,k))
            scenes.append(dict(ids=ids, title=s.get('title',''), advice=s.get('advice',''),
                               time=media[ids[0]]['time']))
        scenes.sort(key=lambda s: s['time'])
        keys = [key for s in scenes for key in s['ids']]
        stills = [i for i in keys if i in photos]
        clips = [i for i in keys if i not in photos]
        cover = e.get('cover') or next((i for i in stills if photos[i].get('selection')), None) or (stills or keys)[0]
        identity = digest(sorted((k,media[k]['sha']) for k in keys))[:24]
        # Exclude volatile preview data and all changes to unrelated groups.
        decisions = [{k:photos[i].get(k) for k in ('id','selection','user_hold','live_mode','paired_id','recommendation','analysis_unavailable')}
                     for i in stills]
        decisions += [{k:videos.get(i,{}).get(k) for k in
                       ('id','selection','recommendation','visual_review','save_excerpts','discovery','preview_unavailable')}
                      for i in clips]
        # Linked previews have no selection, archive action or completion requirement.
        revision = digest([identity,scenes,decisions])
        scenes.extend(linked)
        scenes.sort(key=lambda s:s['time'])
        old = progress.get(identity, {})
        status = old.get('status','new')
        if status == 'done' and old.get('revision') != revision:
            status = 'active'
        results.append(dict(plan_index=index,key=identity,revision=revision,status=status,day=media[keys[0]]['day'],
                            start=scenes[0]['time'],end=max([media[i]['time'] for i in keys]+[x['time'] for x in linked]),
                            related_count=len(linked),
                            title=e['title'],summary=e.get('summary',''),idea=e.get('idea',''),
                            daily=bool(e.get('daily')),cover=cover,scenes=scenes,
                            photos=len(stills),videos=len(clips)))
    results.sort(key=lambda r:(r['day'],r['daily'],r['start']))
    holds = verified_holds(plan, eligible, media) if curated else None
    linked_ids = {s['short_id'] for e in results for s in e['scenes'] if 'short_id' in s}
    independent = sum(e['videos'] for e in results)
    unresolved = set(extras.get('video_unverified', [])) - linked_ids
    reasons = {}
    for item in data['items']:
        key = item['id']
        if key in unresolved:
            reasons[key] = ((holds or {}).get(key) or
                            ('等待复核事件归属' if key in eligible else item.get('reason') or '需要确认文件类型'))
    # Include protected, unresolved files in the denominator so gaps remain visible.
    grouped = independent + len(linked_ids)
    coverage = dict(grouped=grouped, total=grouped + len(unresolved), pending=len(unresolved))
    return dict(can_assign=holds is not None and plan.get('rechecked') is True,
                events=results,media=media,extras=extras,inventory=inventory,curated=curated,
                clip_holds=holds or {}, clip_reasons=reasons, coverage=coverage,
                assignable={key:c['day'] for key,c in eligible.items() if c['day']!=UNKNOWN},
                token=digest([inventory,results,extras,eligible,reasons,plan.get('rechecked'),data.get('archive_kept_photos'),
                              data.get('status'),view.get('revision'),view.get('status')]))


def live_player(item, reviewed):
    """Only serve already published playback copies, even before a batch commits."""
    sha = item.get('sha256') or ''
    if item.get('kind') != 'video' or item.get('paired_id') or not re.fullmatch('[a-f0-9]{64}', sha):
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
    """Compact read-only projection. A repeated poll never rebuilds the inventory."""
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
        poster = HERE/'previews'/(key+'.jpg')
        ready = False
        try:
            if video and data['status'] != 'scanning':
                ready = bool(live_player(i, reviewed))
        except (ValueError, OSError, KeyError, TypeError, RuntimeError):
            pass
        return dict(id=key, video=video, playable=ready, poster=poster.is_file() and not is_link(poster),
                    failed=bool(i.get('error') or i.get('analysis_unavailable') or
                                (reviewed and not reviewed.get('analysis'))),
                    reviewed=(key in assessed_ids if assessed_ids is not None else
                              bool(reviewed.get('visual_review'))) if video else
                    type(i.get('recommendation')) is bool and bool(i.get('reason')))

    cards = []
    for group in groups:
        keys = [key for scene in group['scenes'] for key in scene['ids']]
        first = media[keys[0]]
        cards.append(dict(day=first['day'], title=group['title'], items=[tile(k) for k in keys]))
    return dict(version=version, groups=cards, curated=curated)


def live_frame(key, index, clip):
    # Only finished, numbered samples of this active event video. A browser
    # cannot request an arbitrary cache file or cause a decode.
    if not clip or clip.get('id') != key or index not in clip.get('frames', []):
        return None
    data = local(vr.PHOTO_STATE)
    if data.get('status') not in vr.EDITABLE or data.get('current_round'):
        return None
    item = next((i for i in data['items'] if i.get('id') == key), None)
    if not item or item.get('kind') != 'video' or key not in catalog({'items':[item]})[0]:
        return None
    sha = item.get('sha256') or ''
    # Older inventories can lack a stat stamp. Avoid hashing a large original
    # for every frame request. Use the matching review's stamp or omit the strip.
    if item.get('mtime_ns') is None:
        source = next((v for v in data.get('video_review', {}).get('items', [])
                       if v['id']==key and v.get('sha256')==sha and v.get('path')==item['path']), {})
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
    """Expose only counts during a first calendar inventory, including helper startup."""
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
        return {'status':data['status']}
    view = vr.mixed_view(data)
    result = build(data, view)
    # A GET only checks files. The calendar explicitly schedules missing display
    # copies once, before building any video cards, without starting analysis.
    if view['status']=='review' and not view.get('archive_active'):
        result['display_pending'] = sum(vr.preview_media.pending_display(v) for v in view['items'])
    data.pop('video_review', None)
    data.pop('feedback_threads', None)
    data.pop('verified_signatures', None)
    video_context.attach_live(data)
    separate = {key for ids in result['extras'].values() for key in ids}
    highlights.add_dates({'items':[i for i in data['items'] if i['id'] in separate]}, {})
    result.update(status=data['status'], state=data,
                  video=highlights.add_dates(video_context.desk(view), {i['id']:i for i in data['items']}))
    return result


def preview(ident):
    """Read-only player for unpaired clips and screen recordings in the extras tray."""
    import preview_media

    data = journal.load(vr.PHOTO_STATE)
    if data['status'] not in (*vr.EDITABLE, 'organized'):
        raise RuntimeError('正在整理文件')
    item = next((i for i in data['items'] if i.get('id') == ident), None)
    if not item or item.get('paired_id') or not re.fullmatch(r'[0-9a-f]{20}', ident):
        return None
    metadata = item.get('video_metadata') or {}
    if not metadata.get('has_video_stream') or not (
            item['kind']=='video_unverified' or
            (item['kind']=='video' and capture_marker(Path(item['path']).name, metadata.get('tags') or {}))):
        return None
    source = Path(vr.archive_locations(data).get(item['path'], item['path']))
    sha = item.get('sha256') or ''
    if not re.fullmatch(r'[0-9a-f]{64}',sha) or not vr.source_current(dict(item,path=str(source))):
        raise RuntimeError('源文件有变化')
    old = HERE/'event-players'/(sha+'-v1.mp4')
    if (not is_link(old.parent) and not is_link(old) and old.is_file() and old.stat().st_size
            and not preview_media.is_hlg(source)
            and preview_media.media.is_sdr(preview_media.media._tracks(old)[0])):
        return old
    return preview_media.cached(source,sha,'play.mp4',lambda temp:preview_media.encode(source,temp))


def assign_clip(data, payload):
    """Change association only, under the desk writer lock. Never change file type or selection."""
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
        hold['reason'] = '已选择保持独立'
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
    if data.get('status') not in vr.EDITABLE or payload.get('status') not in ('done','later','active'):
        raise ValueError('当前不能保存事件进度。')
    view = vr.mixed_view(data)
    plan = build(data,view)
    event = next((e for e in plan['events'] if e['key']==payload.get('key')), None)
    if not event or event['revision'] != payload.get('revision') or plan['token'] != payload.get('token'):
        raise ValueError('选择已有变化，请刷新后再试。')
    progress = local(PROGRESS)
    if not (event['status']=='done' and payload['status']=='active'):
        progress[event['key']] = dict(revision=event['revision'],status=payload['status'])
        journal.save(PROGRESS,progress)
    return {'saved':True,'token':build(data,view)['token']}


def confirm(data,payload):
    """Invoked solely by the final all-files confirmation under the operation lock."""
    view = vr.mixed_view(data)
    result = build(data,view)
    if payload.get('event_token')!=result['token'] or any(e['status']!='done' for e in result['events']):
        raise ValueError('还有未完成或已更改的事件，请刷新后检查。')
    if data.get('errors') or not (result['events'] or result['extras'].get('screenshot') or result['extras'].get('screen')):
        raise ValueError('请检查素材清单和读取错误。')
    screens = set(result['extras'].get('screen',[]))
    by_id = {i['id']:i for i in view.get('items',[])}
    if view.get('status')=='unprepared' and any(m['video'] for m in result['media'].values()):
        raise ValueError('请先准备视频预览。')
    if payload.get('excerpt_ids'):
        raise ValueError('请在精选素材库单独导出。')
    for item in vr.mixed_sources(data):
        i = item['id']
        item['screen_archive'] = i in screens
        movie = by_id.get(i)
        if i in screens:
            if movie and movie.get('selection') in ('discard','review'):
                raise ValueError('录屏已有单独选择，请在原版视频页核对后再整理。')
            item['video_choice']='keep'
        else:
            item['video_choice']=vr.effective(movie) if movie else 'review'
    data['video_scope']='reviewed'


def library(data, records):
    """Use the full event membership before filtering to available selected tiles."""
    result=build(data, vr.mixed_view(data))
    index={r['id']:r['tiles'] for r in records}
    events=[]
    for e in result['events']:
        if e['status']!='done':
            continue
        tiles=[tile for s in e['scenes'] for i in s['ids'] for tile in index.get(i,())]
        if not tiles:
            continue
        tiles.sort(key=lambda t:(t['_sort'],t['name'],t['at']))
        token=digest([e['key'],e['revision'],[(t['id'],t['_hash'],t['at'],t['end'],t['time']) for t in tiles]])
        events.append(dict(id=token, key=e['key'],title=e['title'],day=e['day'],tiles=tiles))
    return events


def save_plan(data, media, plan, *, rechecked=True):
    if data['status'] not in vr.EDITABLE or plan.get('inventory')!=digest(media):
        raise ValueError('素材已改变或正在整理，请重新核对。')
    validate(plan.get('events'),media)
    review_clips(plan, candidates(data), media)
    local(PLAN)
    journal.save(PLAN,dict(inventory=plan['inventory'],events=plan['events'],
                           clip_events=clip_groups(plan), rechecked=rechecked,
                           unmatched=plan.get('unmatched', [])))


def main():
    with operations.exclusive(HERE):
        data=journal.load(vr.PHOTO_STATE)
        media, _ = catalog(data)
        if len(sys.argv)==1:
            groups={i:n for n,g in enumerate(data.get('groups',[]),1) for i in g}
            print(json.dumps(dict(inventory=digest(media),candidates=list(candidates(data).values()),items=[
                dict(id=i,group=groups.get(i),**{k:v for k,v in media[i].items() if k!='sha'})
                for i in sorted(media,key=lambda k:order(media,k))]),ensure_ascii=False))
            return
        plan=journal.load(Path(sys.argv[1]))
        save_plan(data,media,plan)
        print('已保存事件分组',len(plan['events']),'组，',len(media),'项。')


if __name__=='__main__':
    main()
