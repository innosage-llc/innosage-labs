"""pc-payload-v1. Local estimates of visible work, never provider or billing records."""
import base64
import json
import math
import re

from platform_io import Path, is_link

VERSION = 'pc-payload-v1'
# Remove identifiers, locations and protocol scaffolding from the reference packet.
PRIVATE = {'path', 'id', 'run', 'artifact', 'preview', 'still', 'review_token',
           'recheck_token', 'key', 'inventory', 'sha256', 'token', 'may_finish'}


def public(value):
    if isinstance(value, dict):
        return {k: public(v) for k, v in value.items() if k not in PRIVATE and not k.endswith('_image')}
    if isinstance(value, list):
        return [public(v) for v in value]
    return value


def text(value):
    if not isinstance(value, str):
        value = json.dumps(public(value), separators=(',', ':'), ensure_ascii=False, sort_keys=True)
    # English word pieces, groups of up to three digits, CJK characters and
    # short punctuation runs. Deliberately independent of a model tokenizer.
    return sum(1 for _ in re.finditer(r'[A-Za-z]{1,6}|[0-9]{1,3}|[!-\/:-@\[-\x60{-~]{1,3}|[^\s]', value))


def patches(width, height):
    if not (0 < width <= 65535 and 0 < height <= 65535):
        raise ValueError
    scale = min(1, 2048 / max(width, height))
    return min(2500, math.ceil(width * scale / 32) * math.ceil(height * scale / 32))


def pixels(header):
    if header.startswith(b'\x89PNG\r\n\x1a\n'):
        return patches(int.from_bytes(header[16:20], 'big'), int.from_bytes(header[20:24], 'big'))
    if header.startswith(b'\xff\xd8'):
        pos = 2
        while pos + 9 <= len(header) and header[pos] == 255:
            if header[pos+1] in (192, 193, 194):
                return patches(int.from_bytes(header[pos+7:pos+9], 'big'),
                               int.from_bytes(header[pos+5:pos+7], 'big'))
            pos += 2 + int.from_bytes(header[pos+2:pos+4], 'big')
    raise ValueError


def media(runtime, path):
    # Only the generated review images supplied by begin. Never read originals
    # or follow a receipt's path when reopening a folder.
    parts = path.relative_to(runtime).parts
    if (len(parts) not in (2, 3) or '..' in parts or parts[0] not in
            ('grids', 'previews', 'video-grids', 'video-extra', 'video-context', 'video-retention', 'short-clip-grids')
            or any(is_link(runtime.joinpath(*parts[:i])) for i in range(1, len(parts)+1))
            or not path.is_file() or path.stat().st_nlink != 1):
        raise ValueError
    with path.open('rb') as stream:
        return pixels(stream.read(128 * 1024))


def evidence(report, runtime):
    row = dict(version=VERSION, text=text(report), images=0, vision=0, missing=0)
    video = report.get('video', {})
    names = [report.get('artifact')]
    names.extend(v for k, v in video.get('evidence', {}).items() if k.endswith('_image'))
    for clip in report.get('candidates', []):
        names.append(clip.get('artifact'))
        names.extend(r.get('preview') for r in clip.get('nearby', []))
        if not clip.get('artifact'):
            row['missing'] += 1
    names.extend(r.get('preview') or r.get('still') for r in report.get('items', []))
    if video.get('context') or any(r.get('context') for r in report.get('items', [])):
        row['missing'] += 1
    seen = set()
    for name in filter(None, names):
        try:
            # Nearby and primary items can reference the same preview with
            # absolute and relative names. Join first, without resolving links.
            path = runtime / name
            if path in seen:
                continue
            seen.add(path)
            row['vision'] += media(runtime, path)
            row['images'] += 1
        except (ValueError, OSError, TypeError):
            row['missing'] += 1
    return row


def packet(inputs):
    """Reference payload for an instrumented request with missing counters."""
    row = dict(version=VERSION, text=0, images=0, vision=0, missing=0)
    for item in inputs['input']:
        if item['type'] == 'text':
            row['text'] += text(item['text'])
        elif item['type'] == 'image':
            row['vision'] += pixels(base64.b64decode(item['url'].split(',', 1)[1][:174760]))
            row['images'] += 1
    if 'outputSchema' in inputs:
        row['text'] += text(inputs['outputSchema'])
    return row


def legacy(data, videos, events, audio, photos, eligible_videos, live_notes):
    """Reconstruct the retained evidence sample. No paths or account access."""
    items = [p for p in data.get('items', []) if not p.get('cleared')]
    reviewed = set(data.get('visually_reviewed') or [])
    stills = [p for p in items if p.get('kind') == 'photo' and
              (type(p.get('recommendation')) is bool or p.get('id') in reviewed)]
    ids = {v['id'] for v in items if v.get('kind') == 'video' and not v.get('paired_id')}
    clips = [v for v in videos if v.get('id') in ids and not v.get('screen_recording') and
             (v.get('visual_review') or v.get('recommendation') in ('keep', 'discard'))]
    if not (stills or clips or events):
        return
    # The installed grid renderer uses 16 slots per 1440x1200 sheet on both
    # platforms. Do not count reused album photos as a new full sheet run.
    sheets = math.ceil(len(stills) / 16) if photos == len(stills) else 0
    outputs = []
    pairs = {m['id']: m.get('paired_id') for m in items if m.get('kind') == 'live_attachment'}
    for p in stills:
        decision = dict(keep=p.get('recommendation'), reason=p.get('reason', ''))
        if p.get('observations'):
            decision['observations'] = p['observations']
        if audio and p.get('paired_id') and pairs.get(p['paired_id']) == p.get('id'):
            # Help reads the scan directly. The desk may already include this annotation.
            note = live_notes.get(p['id'])
            advice = note.get('reason') if isinstance(note, dict) else p.get('live_sound_advice')
            if isinstance(advice, str) and advice:
                decision['advice'] = advice[:90]
        outputs.append(decision)
    for v in clips:
        outputs.append({k: v[k] for k in ('visual_review', 'recommendation', 'reason') if k in v})
    for event in events:
        group = {k: event[k] for k in ('title', 'summary', 'idea') if k in event}
        group['scenes'] = [dict(title=s.get('title'), advice=s.get('advice'),
                                numbers=list(range(1, len(s.get('ids', [])) + 1)))
                           for s in event.get('scenes', [])]
        if any(group.values()):
            outputs.append(group)
    if not any(outputs):
        return
    # Reused judgments cannot be attributed to the smaller incremental scope.
    whole = photos != len(stills) or eligible_videos != len(clips)
    return dict(version=VERSION, images=sheets, vision=sheets * patches(1440, 1200), whole=whole,
                output=text(outputs), missing=1, legacy=True)


def rounded(value):
    """Two significant digits at most. No spurious precision for small scopes."""
    return round(value, 1 - math.floor(math.log10(value))) if value > 0 else 0


def normalize(weighted, photos, videos, seconds):
    if photos and videos == 0:
        return 'photos', weighted * 100 / photos
    if videos and photos == 0 and seconds:
        return 'video', weighted * 60 / seconds
    return 'total', weighted


def estimate(rows, photos, videos, seconds):
    """Project only positive, bounded metrics. Missing components remain unknown."""
    valid = [r for r in rows if isinstance(r, dict) and r.get('version') == VERSION and
             all(type(r.get(k, 0)) is int and 0 <= r.get(k, 0) < 2**53
                 for k in ('text', 'vision', 'images', 'output', 'missing'))]
    input_work = sum(r.get('text', 0) + r.get('vision', 0) for r in valid)
    output = sum(r.get('output', 0) for r in valid)
    if not input_work and not output:
        return
    legacy = any(r.get('legacy') for r in valid)
    if legacy and any(r.get('whole') for r in valid):
        photos = videos = None
    unit, value = normalize(input_work + 5 * output, photos, videos, seconds)
    return dict(version=VERSION, unit=unit, value=rounded(value), raw=rounded(input_work + output),
                images=sum(r.get('images', 0) for r in valid), legacy=legacy,
                partial=len(valid) != len(rows) or any(r.get('missing') or 'output' not in r for r in valid))
