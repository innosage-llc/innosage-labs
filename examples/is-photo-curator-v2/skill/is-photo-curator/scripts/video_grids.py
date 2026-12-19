"""Anonymous, local contact sheets of proposed video segments."""
import hashlib
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from itertools import islice
import json
import math
import os
import re
import subprocess
import tempfile

import journal
import video_segments
from platform_io import Path, is_link, replace_file, run_media_process
from video_analysis import run_media

def tile(source, at, width, height):
    # Raw pixels strip all source metadata. No on-disk intermediate can be reused
    # accidentally if seeking beyond the last frame returns success with no data.
    try:
        data = run_media([
            'ffmpeg', '-nostdin', '-v', 'error', '-ss', str(at), '-i', os.fspath(source),
            '-map', '0:V:0', '-frames:v', '1', '-vf',
            f'scale={width-4}:{height-4}:force_original_aspect_ratio=decrease:force_divisible_by=2,'
            f'setsar=1,pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:0x181818',
            '-threads', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'], timeout=30).stdout
        if len(data) == width * height * 3:
            return data
    except (OSError, subprocess.SubprocessError):
        pass


def tiles(source, times, width, height):
    # Keep the existing seek for every cell and preserve order and missing slots.
    with ThreadPoolExecutor(max_workers=2) as pool:
        return list(pool.map(lambda at: tile(source, at, width, height), times))


def render(path, pixels, columns, rows, width, height):
    jpg = run_media_process([
        'ffmpeg', '-nostdin', '-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24',
        '-s', f'{width}x{height}', '-i', '-', '-vf', f'tile={columns}x{rows}', '-frames:v', '1',
        '-threads', '1', '-q:v', '3', '-c:v', 'mjpeg', '-f', 'image2pipe', '-'],
        input=b''.join(pixels), capture_output=True, check=True, timeout=30).stdout
    if not jpg:
        raise RuntimeError('未生成视频预览网格')
    with tempfile.TemporaryDirectory(dir=os.fspath(path.parent)) as temp:
        staged = Path(temp) / path.name
        staged.write_bytes(jpg)
        replace_file(staged, path)
    return hashlib.sha256(jpg).hexdigest()


def candidates(state, cache, extra_ids, discover=False, only_id=None):
    # Nominate only a center seen in the first pass. A bare ID means H1.
    requested = defaultdict(list)
    for spec in extra_ids:
        identifier, _, event = spec.partition(':')
        if (event or 'H1') not in requested[identifier]:
            requested[identifier].append(event or 'H1')
    seen = set()
    for item in state['items']:
        plan, digest = item.get('segment_plan'), item.get('sha256')
        if not item.get('analysis') or not plan or digest in seen or not re.fullmatch('[0-9a-f]{64}', digest or ''):
            continue
        if item.get('preview_unavailable'):
            continue
        reviewed = (item.get('discovery', {}).get('key') == plan['key'] if discover else
                    item.get('feedback_text') or (item.get('segments') or {}).get('review_key') == plan['key'])
        if reviewed:
            seen.add(digest)
            continue
        identifier = item['id']
        if only_id is not None and identifier != only_id:
            continue
        if extra_ids and identifier not in requested:
            continue
        seen.add(digest)
        source = cache / digest / 'play.mp4'
        journal.check_parents(source)
        if is_link(source) or not source.is_file():
            continue
        info = source.stat()
        events = {event['id']: event for event in plan['events']}
        selections = requested.pop(identifier, [None])
        if len(selections) > 2:
            raise ValueError('每条录像最多补看两个候选的上下文')
        for event_id in selections:
            if event_id is not None:
                if event_id not in events:
                    raise ValueError('没有对应的候选事件')
                columns = events[event_id]['frames'][::2]
            else:
                columns = [f['id'] for f in plan['evidence'] if len(f['id']) == 1]
            evidence = [f for f in plan['evidence'] if f['id'] in columns]
            if not evidence:
                continue
            row = {'id': identifier, 'sha256': digest, 'key': plan['key'], 'evidence': evidence,
                   'columns': columns, 'events': plan['events'], 'representatives': plan['representatives']}
            analysis = item['analysis']
            shape = (162, 288) if analysis['height'] > analysis['width'] else (288, 162)
            yield (shape, len(columns)), (row, source, (info.st_size, info.st_mtime_ns))
    if requested:
        raise ValueError('补看对象不在本轮未复核视频中')


def _index(folder):
    index = folder / 'index.json'
    journal.check_parents(index)
    if is_link(index) or is_link(folder / 'index.json.tmp'):
        raise ValueError('视频预览网格索引不能是链接')
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    try:
        previous = journal.load(index) if index.is_file() else {'sheets': []}
        cached = {sheet['file']: sheet for sheet in previous['sheets']}
    except (ValueError, TypeError, KeyError):
        previous, cached = {}, {}
    return index, previous, cached


def _keep_other(folder, previous, only_id):
    kept = []
    for sheet in previous.get('sheets') or []:
        if not isinstance(sheet, dict):
            continue
        name, rows = sheet.get('file'), sheet.get('rows')
        if not isinstance(name, str) or not name or not isinstance(rows, list):
            continue
        if not all(isinstance(r, dict) and r.get('id') != only_id for r in rows):
            continue
        candidate = folder / name
        if candidate.parent == folder and not is_link(candidate) and candidate.is_file():
            kept.append(sheet)
    return kept


def build(state, cache, folder, extra_ids=(), discover=False, only_id=None):
    cache, folder = Path(cache), Path(folder)
    index, previous, cached = _index(folder)
    result = {'sheets': [], 'failed': []}
    batches = defaultdict(list)
    for layout, item in candidates(state, cache, extra_ids, discover, only_id=only_id):
        batches[layout].append(item)
    for ((width, height), count), batch in batches.items():
        items = iter(batch)
        while page := list(islice(items, 4)):
            rows, sources, stamps = zip(*page)
            signature = json.dumps([2, width, height, rows, stamps], sort_keys=True).encode()
            path = folder / ('grid-' + hashlib.sha256(signature).hexdigest()[:24] + '.jpg')
            if is_link(path):
                raise ValueError('视频预览网格不能是链接')
            # A partial sheet must never stand in for a complete one on a retry.
            prior = cached.get(path.name, {})
            if prior.get('rows') == list(rows) and path.is_file() and journal.digest(path) == prior.get('digest'):
                result['sheets'].append(prior)
                continue
            visible, pixels = [], []
            for row, source in zip(rows, sources):
                cells = tiles(source, (f['at'] for f in row['evidence']), width, height)
                frames = dict(zip((f['id'] for f in row['evidence']), cells))
                missing = [key for key, data in frames.items() if not data]
                if missing:
                    result['failed'].append({'id': row['id'], 'frames': missing})
                    row['evidence'] = [f for f in row['evidence'] if f['id'] not in missing]
                if row['evidence']:
                    visible.append(row)
                    pixels.extend(frames.get(key) or bytes([24]) * (width*height*3) for key in row['columns'])
            if visible:
                digest = render(path, pixels, count, len(visible), width, height)
                result['sheets'].append({'file': path.name, 'digest': digest, 'rows': visible,
                                         'pixels': [width * count, height * len(visible)]})
    persisted = ({'sheets': _keep_other(folder, previous, only_id) + result['sheets'],
                  'failed': result['failed']}
                 if only_id is not None else result)
    if persisted != previous or not index.is_file():
        journal.save(index, persisted)
    return result


def _overview(source, duration, spans, focus):
    """Use real presentation times. Never bridge cuts, dark frames or timestamp gaps."""
    samples, cuts = video_segments.samples(source)
    shots = video_segments.describe(samples, cuts, duration)
    times = [frame['t'] for shot in shots for frame in shot]
    if not times:
        return [], []
    selected = set()

    def spread(available, count):
        if not available:
            return
        first, last = available[0], available[-1]
        for n in range(count):
            target = first + n * (last - first) / (count - 1)
            selected.add(min(available, key=lambda t: abs(t - target)))

    spread(times, min(10, 15 - 3 * len(spans)))
    for start, end in spans:
        spread([t for t in times if start <= t < end], 3)
    for start, end in focus:
        spread([t for t in times if start <= t < end], 7)

    evidence, windows = [], []
    for number, shot in enumerate(shots, 1):
        ids = []
        for frame in shot:
            if frame['t'] in selected:
                fid = 'F' + str(len(evidence) + 1)
                ids.append(fid)
                evidence.append(dict(id=fid, at=frame['t'], shot=number))
        if ids:
            last = shot[-1]['t']
            at_end = (last == samples[-1][0] and duration - last <= .36
                      and not any(last < cut < duration for cut in cuts))
            end = duration if at_end else min(duration, round(last + .001, 3))
            windows.append(dict(shot=number, at=shot[0]['t'], end=end, frames=ids))
    return evidence, windows


def build_retention(state, cache, folder, extra_ids=(), only_id=None):
    """One overview per distinct recording, including previously reviewed clips."""
    cache, folder = Path(cache), Path(folder)
    index, previous, cached = _index(folder)
    requested = defaultdict(list)
    for spec in extra_ids:
        identifier, start, end = spec.split(':')
        requested[identifier].append((float(start), float(end)))
    result = {'sheets': [], 'failed': []}
    seen = set()
    for item in state['items']:
        plan, digest = item.get('segment_plan'), item.get('sha256')
        review = item.get('discovery', {})
        if (not item.get('analysis') or not plan or item.get('preview_unavailable')
                or review.get('feedback_override') or review.get('trims') or review.get('owner_edited') or digest in seen
                or not re.fullmatch('[0-9a-f]{64}', digest or '')):
            continue
        identifier = item['id']
        if only_id is not None and identifier != only_id:
            continue
        analysis = item['analysis']
        duration = analysis['duration']
        focus = requested.pop(identifier, [])
        if len(focus) > 2 or any(not 0 <= a < b <= duration or b - a > 30 for a, b in focus):
            raise ValueError('每条视频最多补看两个范围，每个范围不超过 30 秒且不得越界')
        seen.add(digest)
        source = cache / digest / 'play.mp4'
        journal.check_parents(source)
        if is_link(source) or not source.is_file():
            result['failed'].append({'id': identifier, 'frames': []})
            continue
        stamp = video_segments.fingerprint_for(source.parent, duration, digest)
        if video_segments.plan_key(plan, stamp) != plan['key']:
            raise ValueError('预览已改变，需重新取样')
        picks = review.get('picks') if review.get('key') == plan['key'] else None
        spans = [(p['at'], p['end']) for p in (picks or plan['representatives'][:1])[:3]]
        signature = json.dumps([1, identifier, plan['key'], spans, focus]).encode()
        path = folder / ('overview-' + hashlib.sha256(signature).hexdigest()[:24] + '.jpg')
        if is_link(path):
            raise ValueError('视频预览网格不能是链接')
        prior = cached.get(path.name)
        if prior and path.is_file() and journal.digest(path) == prior['digest']:
            result['sheets'].append(prior)
            continue
        try:
            evidence, windows = _overview(source, duration, spans, focus)
        except (OSError, ValueError, subprocess.SubprocessError):
            evidence = []
        width, height = (130, 200) if analysis['height'] > analysis['width'] else (156, 104)
        pixels = tiles(source, (max(0., f['at'] - .0005) for f in evidence), width, height)
        missing = [f['id'] for f, data in zip(evidence, pixels) if not data]
        if not evidence or missing:
            result['failed'].append({'id': identifier, 'frames': missing})
            continue
        if video_segments.fingerprint_for(source.parent, duration, digest) != stamp:
            raise ValueError('生成复核画面时预览已改变')
        columns = min(len(pixels), 5)
        lines = math.ceil(len(pixels) / columns)
        checksum = render(path, pixels, columns, lines, width, height)
        row = dict(id=identifier, sha256=digest, key=plan['key'], evidence=evidence, windows=windows)
        result['sheets'].append(dict(file=path.name, digest=checksum, rows=[row], columns=columns,
                                     pixels=[columns * width, lines * height]))
    if requested:
        raise ValueError('请指定可复核视频的预览网格标识')
    persisted = ({'sheets': _keep_other(folder, previous, only_id) + result['sheets'],
                  'failed': result['failed']}
                 if only_id is not None else result)
    if persisted != previous or not index.is_file():
        journal.save(index, persisted)
    return result
