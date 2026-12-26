"""Independent local candidates, targeted original frames and evidence-backed AI picks."""
import argparse
import hashlib
import html
import json
import math
import re
import subprocess
import sys
import shutil
import time

import journal
import curation_control as control
import operations
from platform_io import Path, file_lock, is_link, workspace_root
import video_review as vr
import video_screen

HOME = vr.HERE / 'video-context'
MODES = ('auto', 'life', 'screen')
LANGUAGES = ('auto', 'zh', 'yue', 'en')
SUBTITLES = ('SRT', 'VTT')
VERSION = 1


def _hash(data):
    return hashlib.sha256(json.dumps(data, sort_keys=True, allow_nan=False).encode()).hexdigest()


def _safe(path):
    journal.check_parents(path)
    if is_link(path):
        raise ValueError('分析文件不可使用链接。')
    return path


def _write(path, data):
    _safe(path)
    _safe(path.with_name(path.name + '.tmp'))
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    journal.save(path, data)


def _index(item):
    if not re.fullmatch('[0-9a-f]{20}', item['id']):
        raise ValueError('视频标识无效。')
    return _safe(HOME / (item['id'] + '.json'))


def _current(item):
    """Ignore stale or damaged disposable evidence, never the owner's saved decisions."""
    try:
        path = _index(item)
        if item.get('preview_unavailable') or not path.is_file():
            return
        data = journal.load(path)
        key = data.pop('key')
        if (data['version'] == VERSION and data['id'] == item['id'] and data['sha256'] == item['sha256']
                and data['plan'] == item['segment_plan']['key'] and key == _hash(data)):
            return dict(data, key=key)
    except (OSError, RuntimeError, ValueError, KeyError, TypeError, AttributeError):
        pass


def _voice_path(item):
    return _index(item).with_suffix('.speech.json')


def _voice_review(item, context):
    """Read time-coded reasons only while they still match the transcript."""
    try:
        path = _safe(_voice_path(item))
        if not path.is_file() or path.stat().st_size > 128*1024:
            return
        review = journal.load(path)
        digest = review.pop('digest')
        if (review['context_key'] == context['key'] and digest == _hash(review)
                and review['id'] == item['id']):
            return review['moments']
    except (ValueError, OSError, KeyError, TypeError, AttributeError, RuntimeError):
        return


def _speech_ready():
    try:
        import video_speech
        return bool(video_speech._runtime())
    except (ValueError, ImportError, RuntimeError, OSError):
        return False


def capabilities():
    import video_ambience
    import video_speech
    import qwen_local
    import audio_setup
    home = video_speech._home()
    speech_phase = audio_setup.phase(home, 'speech')
    ambient_phase = audio_setup.phase(home, 'ambient')
    active = ('installing', 'verifying')
    speech = speech_phase not in active and _speech_ready()
    engine = video_speech._runtime() if speech else None
    if speech:
        speech_phase = 'ready'
    elif not speech_phase:
        # Partial files from a legacy installer have no verified outcome.
        partial = (qwen_local.location(home).exists() or video_speech._cli() or
                   (home / video_speech._MODEL).exists())
        speech_phase = 'unverified' if partial else 'unavailable'
    if ambient_phase not in active:
        try:
            if video_ambience._WEIGHTS.is_file():
                video_ambience._session()
                ambient_phase = 'ready'
        except Exception:
            ambient_phase = 'failed'
    missing = [tool for tool in ('ffmpeg', 'ffprobe') if not shutil.which(tool)]
    return dict(engine=engine[0] if engine else '', preferred='Qwen3-ASR' if qwen_local.APPLE else 'Whisper',
                device='Mac' if sys.platform == 'darwin' else 'Windows' if sys.platform == 'win32' else '本机',
                speech_status=speech_phase, speech_ready=speech, ambient_ready=ambient_phase == 'ready',
                ambient_status=ambient_phase or 'unavailable', missing_media=', '.join(missing),
                media_ready=not missing, ready=not missing and speech and ambient_phase == 'ready')


def needs_audio(entry, caps):
    return caps['media_ready'] and any(
        caps[channel + '_ready'] and (entry.get(channel) or {}).get('status', 'not_run')
        in ('unavailable', 'failed', 'not_run', 'skipped')
        and (entry.get(channel) or {}).get('engine') not in SUBTITLES
        for channel in ('speech', 'ambient'))


def sound_summary(item, entry, note=None):
    """A compact owner-facing index. Never copy Live Photo transcripts into the full desk."""
    speech = entry.get('speech') or {}
    ambient = entry.get('ambient') or {}
    lines = [c for c in entry.get('cues', []) if c['kind'] in ('ambient', 'speech')]
    words = sum(c['kind'] == 'speech' for c in lines)
    key = entry.get('key')
    current = bool(key and (item.get('discovery') or {}).get('context_key') == key)
    voice = entry.get('voice_review')
    live = note if isinstance(note, dict) and key and note.get('key') == key else {}
    cited = {m['cue'] for m in voice or []}
    if current:
        for pick in item['discovery'].get('picks', []):
            if not pick.get('manual'):
                cited.update(pick.get('cues', []))
    cited.add(live.get('cue'))
    used = any(c.get('id') and c['id'] in cited for c in lines)
    # A matching selection alone may come from a visual-only review.
    reviewed = used or voice is not None or live.get('verdict') == 'none'
    status = 'cited' if used else 'reviewed' if reviewed else 'pending' if lines else 'none'
    absent = (item.get('analysis') or {}).get('has_audio') is False
    return dict(speech=words, ambient=len(lines)-words, any=bool(lines),
                failed=any(e.get('status') == 'failed' for e in (speech, ambient)),
                speech_status='no_audio' if absent else speech.get('status','not_run'),
                ambient_status='no_audio' if absent else ambient.get('status','not_run'),
                imported=speech.get('engine') in SUBTITLES, review=status,
                cited=used, pending=status == 'pending', cue=live.get('cue'))


def live_notes():
    try:
        path = _live_notes()
        if path.is_file() and path.stat().st_size <= 8000000:
            notes = journal.load(path)
            return notes if isinstance(notes, dict) else {}
    except (OSError, RuntimeError, ValueError):
        pass
    return {}


def live_lines(identifier):
    pair = next(p for p in _pairs(journal.load(vr.PHOTO_STATE)) if p[0]['id'] == identifier)
    entry = _cached_live(pair)
    if not entry:
        raise ValueError('实况原声已变化。')
    return dict(cues=entry['cues'], key=entry['key'])


def coverage(items, live=False, caps=None, annotate=False):
    # Aggregate only current evidence. A missing model is different from a quiet recording.
    result = dict(total=0, pending=0, subtitles=0, speech={}, ambient={}, cues=0,
                  assets=0, words=0, sounds=0, failed=0, awaiting=0, reviewed=0, cited=0)
    notes = live_notes() if live and annotate else {}
    for item in items:
        result['total'] += 1
        entry = _cached_live(item) if live else item.get('context')
        entry = entry or {}
        if caps and (live or (item.get('analysis') or {}).get('has_audio') is not False):
            result['pending'] += int(needs_audio(entry, caps))
        target = (item[0] if live else item) if annotate else {}
        summary = sound_summary(target, entry, notes.get(target.get('id')))
        if annotate:
            target['sound'] = summary
            if live and summary['any']:
                summary['key'] = entry['key']
        result['cues'] += summary['speech'] + summary['ambient']
        result['words'] += summary['speech']
        result['sounds'] += summary['ambient']
        result['assets'] += summary['any']
        result['failed'] += summary['failed']
        result['awaiting'] += summary['pending']
        result['reviewed'] += summary['any'] and not summary['pending']
        result['cited'] += summary['cited']
        for channel in ('speech', 'ambient'):
            evidence = entry.get(channel) or {}
            status = evidence.get('status', 'not_run')
            if channel == 'speech' and evidence.get('engine') in SUBTITLES:
                result['subtitles'] += 1
                status = 'imported'
            elif not live and (item.get('analysis') or {}).get('has_audio') is False:
                status = 'no_audio'
            counts = result[channel]
            counts[status] = counts.get(status, 0) + 1
    return result


def _can_reuse(old, audio):
    if not audio:
        return True
    if any(old[k]['status'] in ('skipped', 'not_run') for k in ('speech', 'ambient')):
        return False
    if any(old[k]['status'] == 'failed' for k in ('speech', 'ambient')):
        return False
    if any(old[k]['status'] == 'unavailable' for k in ('speech', 'ambient')):
        return not needs_audio(old, capabilities())
    return True


def _index_note(item):
    return _safe(_index(item).with_suffix('.overview.json'))


def _guide(item, context):
    # Bind descriptions to the original evidence. A trim never changes a source annotation.
    try:
        path = _index_note(item)
        if not path.is_file() or path.stat().st_size > 256*1024:
            return
        note = journal.load(path)
        digest = note.pop('digest')
        if (digest == _hash(note) and note['context'] == context['key']
                and note['id'] == item['id'] and not item.get('discovery', {}).get('feedback_override')):
            return note
    except (OSError, ValueError, KeyError, TypeError, AttributeError, RuntimeError):
        return


def whole_use(item, entry, guide):
    """Classify reviewed, retained sources. A missing/removed cut is never approval."""
    review = item.get('discovery') or {}
    if (not entry or entry.get('mode') != 'life' or review.get('picks') != []
            or (review.get('retention') or {}).get('mode') != 'whole'
            or review.get('context_key') != entry.get('key') or not review.get('context_key')
            or not review.get('key') or review['key'] != (item.get('segment_plan') or {}).get('key')
            or any(review.get(k) for k in ('owner_edited', 'trims', 'feedback_override'))
            or item.get('take_comparison') or item.get('comparison') or item.get('feedback_text')
            or video_screen.capture_marker(item.get('name', ''), {}) or vr.effective(item) != 'keep'):
        return None
    analysis = item['analysis']
    if not analysis.get('frames') or not 0 < analysis.get('duration', 0) < float('inf'):
        return None
    # Require a source-bound editorial decision, never infer speed from the skim or a filename.
    if ((guide or {}).get('use') == 'route' and not analysis.get('flags')
            and not entry.get('cues') and (analysis.get('has_audio') is False
            or (entry.get('speech') or {}).get('status') == 'no_speech')):
        return 'route'
    return 'whole'


def validate_overview_entry(item, entry, row):
    if row['context'] != entry['key']:
        raise ValueError('画面或原声线索已更新，请重新核对。')
    duration = item['analysis']['duration']
    choices = {p['id']: p for p in vr._active_picks(item.get('discovery') or {'picks': []})}
    labels, sections = {}, []
    for mark in row.get('moments', []):
        p = choices[mark['pick']]
        t = mark['at']
        if not p['at'] <= t < p['end'] or p['id'] in labels:
            raise ValueError('代表画面须落在当前精选内。')
        labels[p['id']] = dict(at=t, label=_brief(mark['label'], 16),
                               original=_hash([p.get('times'), p.get('reason')]))
    for seg in row.get('sections', []):
        a, b, speed = seg['at'], seg['end'], seg['speed']
        if (not 0 <= a < b <= duration or (sections and a < sections[-1]['end'])
                or speed not in ('normal', 'review', 'fast') or len(sections) >= 512):
            raise ValueError('速览区间须按顺序排列且不可重叠。')
        sections.append(dict(at=a, end=b, speed=speed, label=_brief(seg['label'], 22)))
    note = dict(id=item['id'], context=entry['key'], summary=_brief(row['summary'], 120),
                moments=labels, sections=sections)
    if 'use' in row:
        if row['use'] != 'route' or whole_use(item, entry, row) != 'route':
            raise ValueError('仅将已核对、无对白或重要原声的完整行程标为可加速。')
        note['use'] = 'route'
    return _index_note(item), dict(note, digest=_hash(note))


def overview(batch, *, guard=None):
    with file_lock(_safe(vr.HERE / 'video-context.lock')), operations.exclusive(vr.HERE, wait=True):
        if guard:
            guard()
        view = vr.read()
        pending = {}
        for row in batch['items']:
            item = _item(view, row['id'], batch['revision'])
            entry = _context(item)
            if row['id'] in pending:
                raise ValueError('画面或原声线索已更新，请重新核对。')
            pending[item['id']] = validate_overview_entry(item, entry, row)
        for path, note in pending.values():
            _write(path, note)
        return dict(updated=len(pending))


def _moments(item, note):
    result = {}
    review = item.get('discovery') or {}
    if not review.get('picks') or review.get('key') != item.get('segment_plan', {}).get('key'):
        return result
    for p in vr._active_picks(review):
        a, b = p['at'], p['end']
        mark = (note or {}).get('moments', {}).get(p['id'])
        if (mark and a <= mark['at'] < b and
                mark['original'] == _hash([p.get('times'), p.get('reason')])):
            t, title = mark['at'], mark['label']
        else:
            mid = (a+b)/2
            stamps = [v for v in p.get('times', []) if a <= v < b]
            t, title = min(stamps, key=lambda v: abs(v-mid), default=mid), ''
        result[p['id']] = dict(label=title, at=t, file='moment-'+str(int(t*1000))+'.jpg')
    return result


def moment_asset(item, name):
    # Never accept arbitrary timestamps or paths from the browser.
    import os
    import tempfile
    context = _current(item)
    note = _guide(item, context) if context else None
    moment = next((m for m in _moments(item, note).values() if m['file'] == name), None)
    if not moment or item.get('preview_unavailable'):
        return
    # A poster request should not trigger a full transcode of an older long recording.
    import preview_media
    if item['analysis'].get('display_version')!=preview_media.VERSION:
        original=Path(item['path'])
        if vr.PHOTO_STATE.is_file():
            original=Path(vr.archive_locations(journal.load(vr.PHOTO_STATE)).get(str(original),str(original)))
        if vr.source_current(dict(item,path=str(original))) and preview_media.conversion(original):
            return preview_media.cached(original,item['sha256'],name,
                lambda out:preview_media.still(original,out,moment['at']))
    source = vr.asset(item['id'],'play.mp4')
    if not source:
        return
    st = source.stat()
    key = _hash([item['sha256'], st.st_size, st.st_mtime_ns, name])
    folder = HOME / 'moments'
    target = _safe(folder / (key+'.jpg'))
    if target.is_file() and target.stat().st_size:
        return target
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=folder) as tmp:
        frame = Path(tmp) / 'moment.jpg'
        try:
            vr.video_analysis.extract_frame(source, frame, moment['at'])
            if frame.is_file() and frame.stat().st_size:
                os.replace(frame, target)
                return target
        except subprocess.SubprocessError:
            pass


def _comparison_key(item, context):
    # Re-check if the evidence changes. Owner choices have their own precedence.
    return _hash([item.get('sha256'), item.get('visual_review'), item.get('discovery'),
                  context.get('key') if context else None])


def _eligible_take(item, reference, context, other):
    if not item or not reference or not context or not other:
        return False
    if (not item.get('sha256') or item['sha256']==reference.get('sha256')
            or vr.effective(reference)!='keep' or item.get('feedback_text')
            or item.get('save_excerpts') or item.get('segments',{}).get('highlight')):
        return False
    for x,c in ((item,context),(reference,other)):
        d=x.get('discovery',{})
        if (not x.get('analysis') or x.get('preview_unavailable') or not x.get('visual_review')
                or c.get('mode')=='screen' or x.get('recommendation')=='discard'
                or not c.get('key') or d.get('context_key')!=c['key']
                or not d.get('key') or d['key']!=x.get('segment_plan',{}).get('key')):
            return False
    d=item['discovery']
    return not (d.get('picks') or d.get('trims') or d.get('feedback_override')
                or item.get('segments',{}).get('feedback_override'))


def compare_takes(batch):
    """Review distinct takes after the audiovisual pass. Never assign a file action."""
    with operations.exclusive(vr.HERE, wait=True):
        state=vr.read()
        if (state.get('status')!='review' or state.get('round') or state.get('archive_active')
                or batch.get('revision')!=state['revision']):
            raise ValueError('视频选择已变化，请重新核对同场景素材。')
        rows=batch['comparisons']
        if not isinstance(rows,list) or not rows or any(not isinstance(r,dict) for r in rows):
            raise ValueError('请列出需要比较的镜头。')
        items={x['id']:x for x in state['items']}
        exact={i for g in state['groups'] if g['kind']=='exact' for i in g['ids']}
        seen=set()
        # The same review operation can replace all previous comparisons for a keeper.
        keepers={r['keeper'] for r in rows}
        for item in items.values():
            if item.get('take_comparison',{}).get('keeper') in keepers:
                item.pop('take_comparison',None)
        for row in rows:
            k,peer=row['id'],row['keeper']
            if (k not in items or peer not in items or k in seen or k in exact or peer in exact
                    or row['sha256']!=items[k].get('sha256') or row['keeper_sha256']!=items[peer].get('sha256')):
                raise ValueError('请核对镜头、保留参照和文件指纹。')
            x,y=items[k],items[peer]
            ctx,other=_current(x),_current(y)
            if not _eligible_take(x,y,ctx,other):
                raise ValueError('缺少有效的保留参照，或该片段有独立价值、手动编辑或待另存内容。')
            reason=_brief(row['reason'],280)
            x['take_comparison']=dict(keeper=peer,reason=reason,rubric=vr.video_segments.RUBRIC,
                basis=_comparison_key(x,ctx),reference=_comparison_key(y,other))
            seen.add(k)
        if any(x.get('take_comparison',{}).get('keeper') in seen or (x['id'] in keepers and x.get('take_comparison')) for x in items.values()):
            raise ValueError('同一条视频不能同时作为保留参照和建议删的镜头。')
        vr.save(state,reviewed=state.get('reviewed',False))


def attach_comparisons(items):
    by_id={x['id']:x for x in items}
    for x in items:
        a=x.pop('take_comparison',None)
        if not a:
            continue
        y=by_id.get(a.get('keeper'))
        ctx=x.get('context')
        other=y and y.get('context')
        if (_eligible_take(x,y,ctx,other) and a.get('basis')==_comparison_key(x,ctx)
                and a.get('reference')==_comparison_key(y,other)):
            x['comparison']=dict(recommendation='discard',keeper=y['id'],name=y['name'],reason=a['reason'])


def desk(view):
    # Attach only to HTTP responses, never to the archive, scan or feedback journal.
    enabled = control.audio_enabled(vr.HERE)
    if view.get('status') == 'unprepared':
        return dict(view, audio_enabled=enabled, speech_ready=enabled and _speech_ready())
    if view.get('status') != 'review' or view.get('archive_active') or view.get('round'):
        return view
    items = []
    for item in view['items']:
        entry = _current(item)
        if entry:
            reviewed = item.get('discovery', {}).get('context_key') == entry['key']
            item = dict(item, context=dict(entry, reviewed=reviewed, voice_review=_voice_review(item, entry)))
        note = _guide(item, entry) if entry else None
        items.append(dict(item, overview=note, moments=_moments(item, note),
                          check_playback=vr.preview_media.pending_playback(item),
                          library_use=whole_use(item, entry, note)))
    attach_comparisons(items)
    return dict(view, items=items, audio_enabled=enabled, speech_ready=enabled and _speech_ready())


def _item(view, identifier, revision):
    if (view.get('status') != 'review' or view.get('archive_active') or view.get('round')
            or type(revision) is not int or revision != view['revision']):
        raise ValueError('分析需要可编辑的最新视频选片页，请刷新后再试。')
    item = next((i for i in view['items'] if i['id'] == identifier), None)
    if (not item or not item.get('analysis') or not item.get('segment_plan')
            or item.get('preview_unavailable') or not vr.source_current(item)):
        raise ValueError('请核对原片并完成可播放预览。')
    return item


def _read_subtitles(name, duration):
    path = Path(name)
    if not path.is_absolute() or path.drive.startswith('\\\\') or '..' in path.parts:
        raise ValueError('请指定本机字幕的绝对路径。')
    engine = path.suffix[1:].upper()
    if engine not in SUBTITLES or not _safe(path).is_file() or path.stat().st_size > 4 * 1024**2:
        raise ValueError('请提供不超过 4 MB 的 UTF-8 SRT 或 VTT 字幕。')
    return _parse_subtitles(path.read_text(encoding='utf-8-sig'), engine, duration)


def _parse_subtitles(content, engine, duration):
    if not isinstance(content, str) or engine not in SUBTITLES or len(content.encode('utf-8')) > 4 * 1024**2:
        raise ValueError('请选择 4 MB 以内的 UTF-8 SRT 或 VTT 字幕。')
    content = content.lstrip('\ufeff').replace('\r\n', '\n').replace('\r', '\n')
    def seconds(value):
        parts = value.replace(',', '.').split(':')
        return sum(float(v) * 60**i for i, v in enumerate(reversed(parts)))
    time = r'((?:\d+:)?[0-5]\d:[0-5]\d[.,]\d{1,3})'
    segments = []
    for section in re.split(r'\n[ \t]*\n', content.strip()):
        lines = section.splitlines()
        for i, line in enumerate(lines[:2]):
            match = re.fullmatch(time + r'\s+-->\s+' + time + r'(?:\s+.*)?', line.strip())
            if not match:
                continue
            at, end = map(seconds, match.groups())
            text = html.unescape(re.sub('<[^>]+>', '', ' '.join(lines[i+1:]))).strip()
            if text:
                if not 0 <= at < end <= duration + .25 or at >= duration:
                    raise ValueError('字幕时间超出原片范围，请核对视频和字幕。')
                segments.append(dict(at=at, end=min(end, duration), text=text))
            break
    if not segments:
        raise ValueError('未读取到有效的带时间字幕。')
    return dict(status='ready', engine=engine, reason='使用指定字幕，未验证实际发音。', segments=segments)


def _reuse_channel(old, channel):
    evidence = (old or {}).get(channel, {})
    if evidence.get('status') not in ('ready', 'silent', 'no_speech', 'no_audio'):
        return None
    lines = [c for c in old['cues'] if c['kind'] == channel]
    if channel == 'speech':
        return dict(evidence, segments=lines)
    return dict(evidence, events=[dict(c, label=c['tags'][0] if c.get('tags') else c['text']) for c in lines])


def _sound(item, old, audio, language, subtitles, reuse):
    path, duration = Path(item['path']), item['analysis']['duration']
    missing = not item['analysis'].get('has_audio')
    disabled = dict(status='no_audio' if missing else 'skipped', engine='',
                    reason='没有音轨。' if missing else '已跳过声音分析。')
    cached = old if reuse or not audio else None
    saved_speech = _reuse_channel(cached, 'speech')
    saved_ambient = _reuse_channel(cached, 'ambient')
    if isinstance(subtitles, tuple):
        speech = _parse_subtitles(*subtitles, duration)
    elif subtitles:
        speech = _read_subtitles(subtitles, duration)
    elif old and old['speech']['engine'] in SUBTITLES:
        speech = dict(old['speech'], segments=[c for c in old['cues'] if c['kind'] == 'speech'])
    elif saved_speech:
        speech = saved_speech
    elif audio and not missing:
        import video_speech
        speech = video_speech.analyze(path, duration, language=language)
    else:
        speech = dict(disabled)
    if saved_ambient:
        ambient = saved_ambient
    elif audio and not missing:
        import video_ambience
        ambient = video_ambience.analyze(path, duration)
    else:
        ambient = disabled
    return speech, ambient


def _collect(item, old, mode, language, audio, subtitles, reuse=False):
    analysis = item['analysis']
    duration = analysis['duration']
    screen = video_screen.analyze(Path(item['path']), duration, name=item['name'], mode=mode,
                                  metadata=analysis, proxy=vr.CACHE / item['sha256'] / 'play.mp4')
    speech, ambient = _sound(item, old, audio, language, subtitles, reuse)
    cues = []
    for kind, prefix, entries in [('speech', 'S', speech.pop('segments', [])),
                                  ('ambient', 'A', ambient.pop('events', [])),
                                  ('screen', 'U', screen.pop('events'))]:
        for index, entry in enumerate(entries, 1):
            at, end = max(0, entry['at']), min(duration, entry['end'])
            if not 0 <= at < end <= duration:
                continue
            meta = {k: entry[k] for k in ('before', 'center', 'after', 'repeat_of', 'region', 'score') if k in entry}
            if kind == 'speech':
                text, tags = entry['text'], ['字幕' if speech['engine'] in SUBTITLES else '对白']
            elif kind == 'ambient':
                text, tags = '疑似' + entry['label'], [entry['label']]
            else:
                text, tags = entry['label'], entry['tags']
            cues.append(dict(id=prefix+str(index), at=at, end=end, kind=kind, text=text, tags=tags, **meta))
    cues.sort(key=lambda c: (c['at'], c['end']))
    data = dict(screen, version=VERSION, id=item['id'], sha256=item['sha256'], plan=item['segment_plan']['key'],
                duration=duration, requested=mode, language=language, audio=audio, speech=speech,
                ambient=ambient, cues=cues)
    data['key'] = _hash(data)
    return data


def _measure_audio(kind, collect, *args):
    import curation_diagnostics
    started = time.monotonic()
    entry = None
    try:
        entry = collect(*args)
        return entry
    finally:
        curation_diagnostics.record_audio(vr.HERE, kind, started, entry)


def prepare(payload, *, subtitles=None, reuse=False, expected=None):
    mode, language, audio = payload.get('mode', 'auto'), payload.get('language', 'auto'), payload.get('audio', True)
    if (set(payload) - {'id', 'revision', 'mode', 'language', 'audio'} or mode not in MODES
            or language not in LANGUAGES or type(audio) is not bool):
        raise ValueError('请核对视频类型、语言和声音选项。')
    identifier, revision = payload.get('id'), payload.get('revision')
    with file_lock(_safe(vr.HERE / 'video-context.lock')):
        if audio and not control.audio_enabled(vr.HERE):
            if subtitles:
                audio = False
            else:
                raise ValueError('请先在「声音能力」开启本文件夹声音分析。')
        item = _item(vr.read(), identifier, revision)
        old = _current(item)
        if expected and (item['sha256'], (old or {}).get('key')) != expected:
            raise ValueError('分析记录已更新，请刷新再导入。')
        if (reuse and old and not subtitles and (mode, language, audio) ==
                (old['requested'], old['language'], old['audio']) and
                _can_reuse(old, audio)):
            return old
        if journal.digest(item['path']) != item['sha256']:
            raise ValueError('视频已改变，请重新扫描。')
        if audio or subtitles:
            data = _measure_audio('video', _collect, item, old, mode, language, audio, subtitles, reuse and (old or {}).get('language') == language)
        else:
            data = _collect(item, old, mode, language, audio, subtitles)
        if journal.digest(item['path']) != item['sha256']:
            raise ValueError('分析时原片发生变化，未写入。')
        with operations.exclusive(vr.HERE, wait=True):
            current = _item(vr.read(), identifier, revision)
            if (current['sha256'], current['segment_plan']['key']) != (data['sha256'], data['plan']):
                raise ValueError('视频已更新，请刷新。')
            _write(_index(item), data)
        return data


def import_subtitles(payload):
    # A browser sends the owner's selected text only. Never accept a filesystem path over HTTP.
    if set(payload) != {'id','revision','sha256','engine','content','previous'}:
        raise ValueError('请核对字幕文件和当前视频。')
    view = vr.read()
    item = _item(view, payload['id'], payload['revision'])
    old = _current(item) or {}
    if payload['previous'] != old.get('key') or item['sha256'] != payload['sha256']:
        raise ValueError('对白或原片已更新，请刷新再导入。')
    if not payload['content'] or payload['engine'] not in SUBTITLES:
        raise ValueError('字幕为空或格式不支持。')
    return prepare(dict(id=item['id'], revision=view['revision'], mode=old.get('requested', 'auto'),
                        audio=old.get('audio', True), language='auto'),
                   subtitles=(payload['content'],payload['engine']),
                   expected=(item['sha256'],old.get('key')))


def _context(item):
    data = _current(item)
    if not data:
        raise ValueError('请先在本机分析这段视频。')
    return data


def _detail_index(item, key, digest):
    if not isinstance(digest, str) or not re.fullmatch('[a-f0-9]{64}', digest):
        raise ValueError('高清画面编号无效。')
    return _safe(HOME / 'details' / _hash([item['id'], key, digest]))


def detail(item, at, end, crop=None):
    import video_detail
    context = _context(item)
    target = _safe(HOME / 'details')
    target.mkdir(mode=0o700, exist_ok=True)
    data = video_detail.build(Path(item['path']), context['duration'], at, end, target, crop=crop)
    if not vr.source_current(item):
        raise ValueError('提取期间原片发生变化。')
    # Identical stills from different intervals can have the same JPEG digest.
    ref = _hash(data)
    _write(_detail_index(item, context['key'], ref), data)
    return dict(data, detail=ref, context_key=context['key'])


def detail_cached(item, at, end, crop=None):
    context = _context(item)
    pointer = _safe(HOME / 'details' / (_hash([item['id'], context['key'], 'range', at, end, crop]) + '.ref'))
    if pointer.is_file():
        try:
            ref = journal.load(pointer).get('detail')
            path = _detail_index(item, context['key'], ref)
            if path.is_file():
                data = journal.load(path)
                if _hash(data) == ref and re.fullmatch(r'detail-[a-f0-9]{24}\.jpg', data['file']):
                    image = _safe(path.parent / data['file'])
                    if image.is_file() and journal.digest(image) == data['digest'] and vr.source_current(item):
                        return dict(data, detail=ref, context_key=context['key'])
        except (OSError, RuntimeError, ValueError, KeyError, TypeError, AttributeError):
            pass
    result = detail(item, at, end, crop=crop)
    _write(pointer, dict(detail=result['detail']))
    return result


def _frames(item, context, pick, motion):
    import video_detail
    path = _detail_index(item, context['key'], pick.get('detail'))
    if not path.is_file():
        raise ValueError('未找到该视频的高清证据。')
    data = journal.load(path)
    if _hash(data) != pick['detail'] or not re.fullmatch(r'detail-[a-f0-9]{24}\.jpg', data['file']):
        raise ValueError('高清画面记录已改变。')
    image = _safe(path.parent / data['file'])
    if not image.is_file() or journal.digest(image) != data['digest']:
        raise ValueError('高清画面已改变，请重新核对。')
    times = video_detail.validate(data, pick.get('frames'), motion=motion)
    if not all(pick['at'] <= t < pick['end'] for t in times):
        raise ValueError('所引用的画面必须位于精选范围内。')
    return times


def _brief(text, size=180):
    if not isinstance(text, str) or not 0 < len(text.strip()) <= size:
        raise ValueError('请简要说明内容、取舍和用途。')
    return text.strip()


def _strings(items, limit):
    if (not isinstance(items, list) or len(items) > limit or not all(isinstance(x, str) for x in items)
            or len(items) != len(set(items))):
        raise ValueError('请核对来源、线索标识或标签。')
    return items


def _pick(item, context, pick, index, last):
    if not isinstance(pick, dict) or set(pick) - {
            'at','end','kind','sources','reason','use','tags','cues','detail','frames','motion'}:
        raise ValueError('精选字段无效。')
    at, end, kind = pick.get('at'), pick.get('end'), pick.get('kind')
    if (not all(type(v) in (int, float) and math.isfinite(v) for v in (at, end)) or
            not last <= at < end <= context['duration'] or end-at < .199999):
        raise ValueError('精选须按时间顺序排列，至少 0.2 秒，不得越界或重叠。')
    sources = _strings(pick.get('sources'), 4)
    if (not sources or set(sources)-{'visual','speech','ambient','screen'} or
            kind not in ('visual','speech','ambient','screen','narrative','emotion','memory') or
            (kind in ('visual','speech','ambient','screen') and kind not in sources)):
        raise ValueError('精选类型与证据来源不符。')
    cue_ids = _strings(pick.get('cues', []), 100)
    cues = {c['id']: c for c in context['cues']}
    if (any(cid not in cues for cid in cue_ids) or
            {cues[cid]['kind'] for cid in cue_ids} != set(sources)-{'visual'}):
        raise ValueError('请引用每项来源对应的本机线索。')
    for cid in cue_ids:
        c = cues[cid]
        if not (at < c['end'] and end > c['at']):
            raise ValueError('引用线索与精选范围无交集。')
        if c['kind'] == 'speech' and (at > c['at'] or end < c['end']):
            raise ValueError('对白需保留完整的一句话。')
        if c['kind'] == 'screen' and not at <= c['center'] < end:
            raise ValueError('录屏精选未覆盖操作。')
    visual = 'visual' in sources or 'screen' in sources
    if type(pick.get('motion', False)) is not bool or (not visual and set(pick) & {'detail','frames','motion'}):
        raise ValueError('请核对画面证据类型。')
    motion = pick.get('motion', False) or kind in ('narrative','emotion') or 'screen' in sources
    times = _frames(item, context, pick, motion) if visual else []
    tags = [_brief(x, 32) for x in _strings(pick.get('tags', []), 10)]
    return dict(pick, id='D'+str(index), times=times, tags=tags, cues=cue_ids,
                reason=_brief(pick.get('reason')), use=_brief(pick.get('use'), 80))


def validate_selection_entry(view, item, entry):
    if not isinstance(entry, dict) or set(entry)-{
            'id','sha256','key','context_key','retention','picks','replace'}:
        raise ValueError('综合复核字段无效。')
    context = _context(item)
    if (entry.get('key') != context['plan'] or entry.get('sha256') != context['sha256']
            or entry.get('context_key') != context['key'] or journal.digest(item['path']) != item['sha256']):
        raise ValueError('复核与最新素材或线索不同步，或视频重复。')
    old = item.get('discovery')
    if item.get('save_excerpts') or (old and (old.get('owner_edited') or old.get('trims') or old.get('feedback_override')
                                             or entry.get('replace') != _hash(old))):
        raise ValueError('已保护原有精选、导出勾选、人工调整或反馈。')
    advice, picks = entry.get('retention'), entry.get('picks')
    if (not isinstance(advice, dict) or set(advice) != {'mode','reason'} or
            advice.get('mode') not in ('whole','excerpts','review') or
            not isinstance(picks, list) or len(picks) > 24):
        raise ValueError('请提供取舍建议和有效的精选列表。')
    result = []
    for n, pick in enumerate(picks, 1):
        result.append(_pick(item, context, pick, n, result[-1]['end'] if result else 0))
    if advice['mode'] == 'excerpts' and (not result or
            sum(p['end']-p['at'] for p in result) >= context['duration']-.001):
        raise ValueError('精选需要比原片短。')
    return dict(key=context['plan'], context_key=context['key'], picks=result,
                rubric=vr.video_segments.RUBRIC,
                retention=dict(mode=advice['mode'], reason=_brief(advice.get('reason'))))


def apply(batch, *, guard=None):
    """Validate the entire batch first. Never set a keep flag, trim or export mark."""
    entries = batch.get('context_reviews') if isinstance(batch, dict) else None
    if (not isinstance(entries, list) or not entries or set(batch) != {'context_reviews'}):
        raise ValueError('请单独提交综合复核结果。')
    with operations.exclusive(vr.HERE):
        if guard:
            guard()
        view = vr.read()
        updates = {}
        for entry in entries:
            if not isinstance(entry, dict):
                raise ValueError('综合复核字段无效。')
            item = _item(view, entry.get('id'), view['revision'])
            if item['id'] in updates:
                raise ValueError('复核与最新素材或线索不同步，或视频重复。')
            updates[item['id']] = validate_selection_entry(view, item, entry)
        path = vr.PHOTO_STATE if view.get('mixed') else vr.STATE
        data = journal.load(path)
        state = data.get('video_review', data)
        for original in state['items']:
            if original['id'] in updates:
                original['discovery'] = updates[original['id']]
        state['revision'] += 1
        journal.save(path, data)
    return {'reviewed': len(updates), 'picks': sum(len(r['picks']) for r in updates.values())}


def apply_unified(payload, *, guard=None):
    """Validate visual decision, selection, and overview together before mutating disk."""
    if not isinstance(payload, dict) or set(payload) != {'decision', 'selection', 'overview'}:
        raise ValueError('综合复核须包含 decision、selection 与 overview。')
    decision, selection, summary_row = payload['decision'], payload['selection'], payload['overview']
    if not all(isinstance(part, dict) for part in (decision, selection, summary_row)):
        raise ValueError('综合复核各字段须为对象。')
    with file_lock(_safe(vr.HERE / 'video-context.lock')), operations.exclusive(vr.HERE):
        if guard:
            guard()
        view = vr.read()
        if view['status'] != 'review':
            raise ValueError('视频不在可复核状态')
        items = {i['id']: i for i in view['items']}
        item = _item(view, selection.get('id'), view['revision'])
        if decision.get('id') != item['id'] or summary_row.get('id') != item['id']:
            raise ValueError('提交内容与本批证据不匹配。')
        entry = _context(item)
        try:
            visual = vr.validate_visual_entry(view, item, decision, vr.shown_evidence())
        except (ValueError, KeyError, TypeError, AttributeError) as exc:
            raise ValueError(f'[decision] {exc}') from exc
        if visual is None:
            raise ValueError('[decision] 重复副本无需单独复核。')
        try:
            new_discovery = validate_selection_entry(view, item, selection)
        except (ValueError, KeyError, TypeError, AttributeError) as exc:
            raise ValueError(f'[selection] {exc}') from exc
        preview_item = dict(item, visual_review=visual[1], discovery=new_discovery)
        if visual[0] is not None:
            preview_item['segments'] = visual[0]
        try:
            note_path, note = validate_overview_entry(preview_item, entry, summary_row)
        except (ValueError, KeyError, TypeError, AttributeError) as exc:
            raise ValueError(f'[overview] {exc}') from exc
        vr.commit_visual_entry(items, item, *visual)
        item['discovery'] = new_discovery
        vr.save(view)
        _write(note_path, note)
    return {'reviewed': 1, 'picks': len(new_discovery['picks'])}


def _join_voice(item, context, moments, cues):
    """Add new time ranges only, leaving edit identities and copy choices intact."""
    old = item.get('discovery') or dict(key=context['plan'], picks=[])
    if old.get('key') != context['plan']:
        raise ValueError('精选已更新，请重新核对。')
    review = dict(old, picks=list(old['picks']))
    duration = context['duration']
    # Owner exclusions win even after undo history rolls over. Do not put
    # a removed sentence back in the sequence when a review is repeated.
    excluded = list(old.get('excluded_ranges', []))
    for original, current in zip(old['picks'], vr._active_picks(old)):
        if original['at'] < current['at']:
            excluded.append([original['at'], min(current['at'], original['end'])])
        if original['end'] > current['end']:
            excluded.append([max(current['end'], original['at']), original['end']])
    count = covered = held = 0
    for moment in moments:
        cue = cues[moment['cue']]
        at, end = cue['at'], cue['end']
        spans = sorted((p['at'], p['end']) for p in vr._active_picks(review))
        gaps = []
        left = 0
        for a, b in spans + [(duration, duration)]:
            if max(left, at) < min(a, end):
                gaps.append((left, a))
            left = b
        if not gaps:
            covered += 1
            continue
        # Only verified timed speech is eligible. A suggestion cannot silently
        # change a queued export, undo slot or a feedback override.
        if (item.get('save_excerpts') or old.get('undo') or old.get('feedback_override')
                or item.get('selection') in ('discard','review') or
                len(review['picks']) + len(gaps) > 24 or
                any(at < b and end > a for a, b in excluded)):
            held += 1
            continue
        # Keep natural handles without duplicating footage at either join.
        # Never extend the handles into a section the owner excluded.
        extra = []
        for left, right in gaps:
            lo, hi = max(left, round(max(0, at-.2), 4)), min(right, round(end+.3, 4))
            for a, b in excluded:
                if b <= at:
                    lo = max(lo, b)
                if a >= end:
                    hi = min(hi, a)
            if not vr._valid_span(lo, hi, duration):
                break
            identity = _hash([context['key'], cue['id'], lo, hi])[:16]
            extra.append(dict(id='S'+identity, at=lo, end=hi, kind='speech', sources=['speech'],
                              context_key=context['key'], cues=[cue['id']], times=[], tags=[],
                              reason='精选原声和同期画面', use='原声'))
        if len(extra) != len(gaps):
            held += 1
            continue
        review['picks'].extend(extra)
        count += len(extra)
    if count:
        trims = review.get('trims', {})
        review['picks'].sort(key=lambda p: trims.get(p['id'], p)['at'])
        spans = vr.selected_intervals(dict(item, discovery=review))
        if not review.get('retention') or review['retention']['mode']=='review':
            mode = 'excerpts' if sum(b-a for a,b in spans) < duration-.001 else 'whole'
            review['retention'] = dict(mode=mode, reason='按拍摄顺序保留精选片段，可在放大播放时调整。')
        review.pop('note', None)
    return review if count else None, count, covered, held


def review_speech(batch, *, include=True, sound_only=False):
    """Link ranked suggestions to current evidence and include eligible ranges once.

    Pass include=False when asked for advice alone. Raw transcript text is
    never copied to the edit journal. Opening or transcribing never calls this.
    """
    entries = batch.get('speech_reviews') if isinstance(batch, dict) else None
    if not isinstance(entries, list) or not entries or set(batch) != {'speech_reviews'}:
        raise ValueError('请单独提交对白建议。')
    with operations.exclusive(vr.HERE):
        view = vr.read()
        if sound_only:
            _require_sound_review()
        updates, revisions = {}, {}
        added = covered = held = 0
        for row in entries:
            if not isinstance(row, dict) or set(row) != {'id','context_key','moments'}:
                raise ValueError('请核对对白建议字段。')
            item = _item(view, row['id'], view['revision'])
            context = _context(item)
            if (item['id'] in updates or context['key'] != row['context_key']
                    or journal.digest(item['path']) != context['sha256']):
                raise ValueError('转写或原片已经更新，请重新核对。')
            if sound_only:
                context['voice_review'] = _voice_review(item, context)
                if include or not sound_summary(item, context)['pending']:
                    raise ValueError('声音已复核，请重新读取待复核项。')
            cues = {c['id']: c for c in context['cues'] if c['kind'] == 'speech' or
                    (sound_only and c['kind'] == 'ambient' and (c.get('score') or 0) >= .60)}
            if ((not sound_only and (not cues or context['speech']['status'] != 'ready')) or
                    not isinstance(row['moments'], list) or len(row['moments']) > 24):
                raise ValueError('请先核对已识别的对白，每条视频最多推荐 24 处。')
            moments = []
            for moment in row['moments']:
                if (not isinstance(moment, dict) or set(moment) != {'cue','reason'} or
                        not isinstance(moment['cue'], str) or moment['cue'] not in cues or
                        any(m['cue'] == moment['cue'] for m in moments)):
                    raise ValueError('请引用本条素材的有效声音线索，不能重复。')
                moments.append(dict(cue=moment['cue'], reason=_brief(moment['reason'], 100)))
            record = dict(id=item['id'], context_key=context['key'], moments=moments)
            updates[item['id']] = (_voice_path(item), dict(record, digest=_hash(record)))
            if include and moments:
                review, new, seen, pending = _join_voice(item, context, moments, cues)
                added += new
                covered += seen
                held += pending
                if review is not None:
                    revisions[item['id']] = review
        if revisions:
            path = vr.PHOTO_STATE if view.get('mixed') else vr.STATE
            _safe(path)
            _safe(path.with_name(path.name + '.tmp'))
            data = journal.load(path)
            state = data.get('video_review', data)
            if state['revision'] != view['revision']:
                raise ValueError('精选已改变，请刷新后重试。')
            for item in state['items']:
                if item['id'] in revisions:
                    item['discovery'] = revisions[item['id']]
            state.pop('excerpts', None)
            state['revision'] += 1
        for evidence, record in updates.values():
            _write(evidence, record)
        if revisions:
            journal.save(path, data)
    return dict(reviewed=len(updates), suggestions=sum(len(r['moments']) for _, r in updates.values()),
                added=added, covered=covered, held=held)


def _pairs(state):
    if state.get('current_round') or state.get('status') not in vr.EDITABLE:
        return
    by_id = {i['id']: i for i in state['items']}
    for photo in state['items']:
        motion = by_id.get(photo.get('paired_id'))
        if (photo['kind'] == 'photo' and motion and motion['kind'] == 'live_attachment'
                and not photo.get('cleared') and not motion.get('cleared')
                and motion.get('paired_id') == photo['id'] and photo.get('sha256') and motion.get('sha256')
                and all(Path(x['path']).is_relative_to(workspace_root(vr.HERE)) and '..' not in Path(x['path']).parts
                        for x in (photo, motion))):
            yield photo, motion


def _pair_key(pair):
    return _hash([[x['id'], x['sha256'], x['size'], x['mtime_ns']] for x in pair])


def _check_pair(pair, verify=False):
    for item in pair:
        path = _safe(Path(item['path']))
        st = path.stat()
        if (not path.is_file() or st.st_size != item['size'] or st.st_mtime_ns != item['mtime_ns']
                or (verify and journal.digest(path) != item['sha256'])):
            raise ValueError('实况文件有变，请重新扫描。')


def _sound_file(pair):
    return _safe(HOME / 'live' / (_pair_key(pair) + '.json'))


def _cached_live(pair):
    try:
        _check_pair(pair)
        path = _sound_file(pair)
        if path.is_file() and path.stat().st_size < 256*1024:
            data = journal.load(path)
            digest = data.pop('key')
            if data['pair'] == _pair_key(pair) and data['version'] == 1 and digest == _hash(data):
                return dict(data, key=digest)
    except (RuntimeError, ValueError, OSError, TypeError, KeyError, AttributeError):
        pass


def _live_data(pair, refresh=False):
    data = _cached_live(pair)
    if data and not refresh and _can_reuse(data, True):
        return data
    return _measure_audio('live', _collect_live, pair, None if refresh else data)


def _collect_live(pair, old=None):
    import video_speech
    import video_ambience
    _check_pair(pair, True)
    source = Path(pair[1]['path'])
    info = vr.video_analysis.probe(source)
    duration = info['duration']
    if duration > 30:
        raise ValueError('配对片段时长异常，请手动确认。')
    speech = ambient = dict(status='no_audio')
    if info['has_audio']:
        speech = _reuse_channel(old, 'speech') or video_speech.analyze(source, duration)
        ambient = _reuse_channel(old, 'ambient') or video_ambience.analyze(source, duration)
    cues = []
    for kind, lines, field in [('speech', speech.get('segments', []), 'text'),
                               ('ambient', ambient.get('events', []), 'label')]:
        for line in lines:
            if 0 <= line['at'] < line['end'] <= duration and line[field].strip():
                cues.append(dict(id='L'+str(len(cues)+1), kind=kind, text=line[field][:350],
                                 at=line['at'], end=line['end'], score=line.get('score')))
    data = dict(version=1, id=pair[0]['id'], pair=_pair_key(pair), duration=duration, cues=cues,
                speech={'status': speech['status']}, ambient={'status': ambient['status']})
    _check_pair(pair, True)
    data['key'] = _hash(data)
    _write(_sound_file(pair), data)
    return data


def live_audio(identifier=None, show=False, refresh=False, progress=None):
    # Keep transcripts out of scans, selections, archive logs and bulk Live Photo responses.
    results = []
    with file_lock(_safe(vr.HERE / 'video-context.lock')):
        if not control.audio_enabled(vr.HERE):
            raise ValueError('请先在「声音能力」开启本文件夹声音分析。')
        for pair in _pairs(journal.load(vr.PHOTO_STATE)):
            photo = pair[0]['id']
            if identifier and photo != identifier:
                continue
            try:
                data = _cached_live(pair) if show else _live_data(pair, refresh)
                if not data:
                    raise ValueError('请先分析实况原声。')
                results.append(data if show else dict(id=photo, speech=data['speech']['status'],
                               ambient=data['ambient']['status'], cues=len(data['cues'])))
            except (OSError, RuntimeError, ValueError, KeyError, subprocess.SubprocessError) as exc:
                results.append(dict(id=photo, error=type(exc).__name__))
            if progress:
                progress(len(results))
    if identifier and not results:
        raise ValueError('没有可复核的实况配对。')
    return results


def _live_notes():
    return _safe(HOME / 'live-notes.json')


def review_live(batch, *, guard=None, sound_only=False):
    with file_lock(_safe(vr.HERE / 'video-context.lock')), operations.exclusive(vr.HERE):
        if guard:
            guard()
        pairs = {p[0]['id']: p for p in _pairs(journal.load(vr.PHOTO_STATE))}
        notes = journal.load(_live_notes()) if _live_notes().is_file() else {}
        changed = set()
        for entry in batch['items']:
            identifier = entry['id']
            pair = pairs.get(identifier)
            data = _cached_live(pair) if pair else None
            if not data or data['key'] != entry['key'] or identifier in changed:
                raise ValueError('实况配对或原声证据有变。')
            _check_pair(pair, True)
            if sound_only and not sound_summary(pair[0], data, notes.get(identifier))['pending']:
                raise ValueError('请重新读取待复核的实况声音。')
            changed.add(identifier)
            cue = entry.get('cue')
            if cue is None and not entry.get('reason'):
                notes[identifier] = dict(key=data["key"], cue=None, reason="", verdict="none")
                continue
            line = next((c for c in data['cues'] if c['id'] == cue), None)
            reason = entry.get('reason')
            if (not line or not isinstance(reason, str) or not 4 <= len(reason.strip()) <= 90
                    or (line['kind'] == 'ambient' and (line.get('score') or 0) < .60)):
                raise ValueError('请核对实况声音线索并简述值得保留完整实况的原因。')
            verdict = entry.get('verdict', 'listen')
            if verdict not in ('complete', 'listen'):
                raise ValueError('请区分完整保留和待回听。')
            notes[identifier] = dict(key=data['key'], reason=' '.join(reason.split()), cue=cue, verdict=verdict)
        _write(_live_notes(), notes)
        return dict(reviewed=len(changed), suggested=sum(bool(notes[k].get("cue")) for k in changed.intersection(notes)),
                    complete=sum(notes[k]['verdict'] == 'complete' for k in changed.intersection(notes)))


def attach_live(data):
    # This is advice. Neither an existing still-only choice nor a rejection is rewritten.
    try:
        path = _live_notes()
        if not path.is_file() or path.stat().st_size > 8000000:
            return
        notes = journal.load(path)
        for pair in _pairs(data):
            note = notes.get(pair[0]['id'])
            if not note:
                continue
            evidence = _cached_live(pair)
            if (evidence and note['key'] == evidence['key'] and isinstance(note['reason'], str)
                    and any(c['id'] == note['cue'] for c in evidence['cues'])):
                pair[0]['live_sound_advice'] = note['reason'][:90]
                pair[0]['live_sound_keep'] = note.get('verdict') == 'complete' and not (
                    pair[0].get('feedback_fields') or pair[0].get('analysis_unavailable'))
    except (OSError, RuntimeError, KeyError, TypeError, AttributeError, ValueError):
        pass


def _require_sound_review():
    if not control.audio_enabled(vr.HERE) or journal.event_run(vr.HERE):
        raise ValueError('请开启本文件夹声音分析，并等待当前选片结束。')


def sound_next():
    """Do not review a partially updated set of cues during a local fill."""
    with file_lock(_safe(vr.HERE / 'curation.lock')):
        return _sound_next()


def _sound_next():
    """Advice only. Read one media type at a time and skip already reviewed evidence."""
    _require_sound_review()
    view = vr.read(verify=False)
    rows = []
    if view.get('status') == 'review' and not view.get('round') and not view.get('archive_active'):
        for item in view['items']:
            entry = _current(item)
            if not entry:
                continue
            entry['voice_review'] = _voice_review(item, entry)
            if sound_summary(item, entry)['pending']:
                lines = [c for c in entry['cues'] if c['kind'] in ('speech','ambient')]
                if rows and len(lines) + sum(len(r['cues']) for r in rows) > 60:
                    break
                rows.append(dict(id=item['id'], context_key=entry['key'], cues=lines[:60],
                                 cue_count=len(lines),
                                 ranges=vr.selected_intervals(item) if item.get('discovery') else [],
                                 duration=entry['duration']))
                if len(rows) == 4 or len(lines) >= 60:
                    break
    if rows:
        return dict(kind='video', items=rows)
    if not vr.PHOTO_STATE.is_file():
        return dict(kind='done', items=[])
    notes = live_notes()
    for pair in _pairs(journal.load(vr.PHOTO_STATE)):
        entry = _cached_live(pair)
        photo = pair[0]
        if entry and sound_summary(photo, entry, notes.get(photo['id']))['pending']:
            rows.append(dict(id=photo['id'], key=entry['key'], cues=entry['cues'],
                             mode=photo.get('live_mode','complete'), duration=entry['duration']))
            if len(rows) == 12:
                break
    return dict(kind='live' if rows else 'done', items=rows)


def sound_submit(batch):
    with file_lock(_safe(vr.HERE / 'curation.lock')):
        return _sound_submit(batch)


def _sound_submit(batch):
    if not isinstance(batch, dict):
        raise ValueError('请提交声音复核结果。')
    if set(batch) == {'speech_reviews'}:
        return review_speech(batch, include=False, sound_only=True)
    if set(batch) == {'items'} and batch['items']:
        return review_live(batch, guard=_require_sound_review, sound_only=True)
    raise ValueError('请单独提交视频或实况建议。')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='action', required=True)
    analyze = commands.add_parser('analyze')
    analyze.add_argument('--mode', choices=MODES)
    analyze.add_argument('--language', choices=LANGUAGES)
    analyze.add_argument('--item')
    analyze.add_argument('--refresh', action='store_true')
    analyze.add_argument('--subtitles')
    sound = analyze.add_mutually_exclusive_group()
    sound.add_argument('--no-audio', dest='audio', action='store_false', default=None)
    sound.add_argument('--audio', action='store_true', default=None)
    show = commands.add_parser('show')
    show.add_argument('id')
    show.add_argument('--from', dest='start', type=float, default=0)
    show.add_argument('--to', type=float, default=float('inf'))
    show.add_argument('--visual-only', action='store_true')
    frames = commands.add_parser('detail')
    frames.add_argument('id')
    frames.add_argument('at', type=float)
    frames.add_argument('end', type=float)
    frames.add_argument('--crop', nargs=4, type=float)
    commands.add_parser('apply').add_argument('batch')
    speech = commands.add_parser('review-speech')
    speech.add_argument('batch')
    speech.add_argument('--advice-only', action='store_true')
    live = commands.add_parser('live')
    live.add_argument('--item')
    mode = live.add_mutually_exclusive_group()
    mode.add_argument('--show', action='store_true')
    mode.add_argument('--refresh', action='store_true')
    commands.add_parser('overview').add_argument('batch')
    commands.add_parser('review-live').add_argument('batch')
    commands.add_parser('sound-next')
    commands.add_parser('sound-submit').add_argument('batch')
    models = commands.add_parser('models')
    models.add_argument('component', choices=['speech','ambient'])
    models.add_argument('--install', action='store_true')
    args = parser.parse_args()
    if args.action == 'sound-next':
        return sound_next()
    if args.action == 'sound-submit':
        return sound_submit(json.load(sys.stdin) if args.batch == '-' else journal.load(_safe(Path(args.batch))))
    if args.action == 'overview':
        return overview(journal.load(_safe(Path(args.batch))))
    if args.action == 'live':
        return live_audio(args.item, args.show, args.refresh)
    if args.action == 'review-live':
        return review_live(journal.load(_safe(Path(args.batch))))
    if args.action == 'models':
        name = 'video_speech.py' if args.component == 'speech' else 'video_ambience.py'
        sys.exit(subprocess.call([sys.executable, '-B', '-X', 'utf8', str(vr.HERE / name),
                                  '--install' if args.install else '--status']))
    if args.action == 'review-speech':
        return review_speech(journal.load(_safe(Path(args.batch))), include=not args.advice_only)
    if args.action == 'apply':
        return apply(journal.load(_safe(Path(args.batch))))
    view = vr.read()
    if args.action == 'analyze':
        if args.subtitles and not args.item:
            parser.error('导入字幕时需用 --item 指定单条视频。')
        ids = [args.item] if args.item else [item['id'] for item in view['items']]
        if not ids:
            raise ValueError('请先生成视频预览。')
        summaries = []
        for identifier in ids:
            try:
                item = _item(view, identifier, view['revision'])
                old = _current(item) or {}
                options = dict(id=identifier, revision=view['revision'], mode=args.mode or old.get('requested', 'auto'),
                               language=args.language or old.get('language', 'auto'),
                               audio=control.audio_enabled(vr.HERE) if args.audio is None else args.audio)
                data = prepare(options, subtitles=args.subtitles, reuse=not args.refresh)
                summaries.append(dict(id=identifier, duration=data['duration'], mode=data['mode'],
                                      speech=data['speech']['status'], ambient=data['ambient']['status'],
                                      lines=sum(c['kind'] == 'speech' for c in data['cues']),
                                      speech_reviewed=_voice_review(item, data) is not None,
                                      ocr=data['ocr_status'], cues=len(data['cues']),
                                      reviewed=item.get('discovery', {}).get('context_key') == data['key']))
            except (RuntimeError, ValueError, OSError, subprocess.SubprocessError) as error:
                if args.item:
                    raise
                summaries.append(dict(id=identifier, error=str(error)))
        return summaries
    item = _item(view, args.id, view['revision'])
    if args.action == 'detail':
        return detail(item, args.at, args.end, args.crop)
    data = _context(item)
    if args.visual_only or not control.audio_enabled(vr.HERE):
        data['voice_review'] = None
        data['audio'] = False
        data['cues'] = [c for c in data['cues'] if c.get('kind') == 'screen' and args.start < c['end'] and c['at'] < args.to]
    else:
        data['voice_review'] = _voice_review(item, data)
        data['cues'] = [c for c in data['cues'] if args.start < c['end'] and c['at'] < args.to]
    old = item.get('discovery')
    if old:
        data['reviewed'] = old.get('context_key') == data['key']
        if not (old.get('owner_edited') or old.get('trims') or old.get('feedback_override') or item.get('save_excerpts')):
            data['replace'] = _hash(old)
        else:
            data['protected'] = True
    return data


if __name__ == '__main__':
    try:
        print(json.dumps(main(), ensure_ascii=not sys.stdout.encoding.lower().startswith('utf')))
    except (RuntimeError, ValueError, OSError, subprocess.SubprocessError, KeyError, TypeError) as error:
        sys.exit(str(error))
