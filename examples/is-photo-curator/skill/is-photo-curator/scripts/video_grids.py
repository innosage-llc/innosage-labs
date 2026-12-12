"""Anonymous, local contact sheets of proposed video segments."""
import hashlib
from collections import defaultdict
from itertools import islice
import json
import os
import re
import subprocess
import tempfile

import journal
from platform_io import Path, is_link, replace_file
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


def render(path, pixels, columns, rows, width, height):
    jpg = subprocess.run([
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


def candidates(state, cache, extra_ids):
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
        if item.get('feedback_text') or (item.get('segments') or {}).get('review_key') == plan['key']:
            seen.add(digest)
            continue
        identifier = item['id']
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


def build(state, cache, folder, extra_ids=()):
    cache, folder = Path(cache), Path(folder)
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
    result = {'sheets': [], 'failed': []}
    batches = defaultdict(list)
    for layout, item in candidates(state, cache, extra_ids):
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
                frames = {f['id']: tile(source, f['at'], width, height) for f in row['evidence']}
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
    if result != previous:
        journal.save(index, result)
    return result
