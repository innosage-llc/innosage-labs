"""Anonymous, local contact sheets of proposed video segments."""
import hashlib
from itertools import islice
import json
import os
import re
import subprocess
import tempfile

import journal
from platform_io import Path, is_link, replace_file
from video_analysis import run_media

BLANK = bytes([24]) * (320 * 192 * 3)


def tile(source, at):
    # Raw pixels strip all source metadata. No on-disk intermediate can be reused
    # accidentally if seeking beyond the last frame returns success with no data.
    try:
        data = run_media([
            'ffmpeg', '-nostdin', '-v', 'error', '-ss', str(at), '-i', os.fspath(source),
            '-map', '0:V:0', '-frames:v', '1', '-vf',
            'scale=316:188:force_original_aspect_ratio=decrease:force_divisible_by=2,'
            'setsar=1,pad=320:192:(ow-iw)/2:(oh-ih)/2:0x181818',
            '-threads', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'], timeout=30).stdout
        if len(data) == len(BLANK):
            return data
    except (OSError, subprocess.SubprocessError):
        pass


def render(path, pixels, columns, rows):
    jpg = subprocess.run([
        'ffmpeg', '-nostdin', '-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24',
        '-s', '320x192', '-i', '-', '-vf', f'tile={columns}x{rows}', '-frames:v', '1',
        '-threads', '1', '-q:v', '3', '-c:v', 'mjpeg', '-f', 'image2pipe', '-'],
        input=b''.join(pixels), capture_output=True, check=True, timeout=30).stdout
    if not jpg:
        raise RuntimeError('未生成视频预览网格')
    with tempfile.TemporaryDirectory(dir=os.fspath(path.parent)) as temp:
        staged = Path(temp) / path.name
        staged.write_bytes(jpg)
        replace_file(staged, path)
    return hashlib.sha256(jpg).hexdigest()


def candidates(state, cache, extra_ids, columns):
    seen = set()
    for item in state['items']:
        plan, digest = item.get('segment_plan'), item.get('sha256')
        if not item.get('analysis') or not plan or digest in seen or not re.fullmatch('[0-9a-f]{64}', digest or ''):
            continue
        if extra_ids:
            if item['id'] not in extra_ids:
                continue
        elif (item.get('segments') or {}).get('review_key') == plan['key']:
            continue
        first = {f['at'] for f in plan['evidence'] if f['id'] in ('A', 'B', 'C')} if extra_ids else set()
        evidence = [{'id': f['id'], 'at': f['at']} for f in plan['evidence']
                    if f['id'] in columns and f['at'] not in first]
        if not evidence:
            continue
        seen.add(digest)
        source = cache / digest / 'play.mp4'
        journal.check_parents(source)
        if is_link(source) or not source.is_file():
            continue
        info = source.stat()
        row = {'id': item['id'], 'sha256': digest, 'key': plan['key'], 'evidence': evidence}
        for kind, keys in [('representatives', ('id', 'at', 'end')), ('events', ('id', 'at', 'end', 'frames'))]:
            row[kind] = [{k: value[k] for k in keys} for value in plan[kind]]
        yield row, source, (info.st_size, info.st_mtime_ns)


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
    columns = list('DE' if extra_ids else 'ABC')
    result = {'columns': columns, 'sheets': [], 'failed': []}
    items = candidates(state, cache, set(extra_ids), columns)
    while page := list(islice(items, 4)):
        rows, sources, stamps = zip(*page)
        signature = json.dumps([1, columns, rows, stamps], sort_keys=True).encode()
        path = folder / ('grid-' + hashlib.sha256(signature).hexdigest()[:24] + '.jpg')
        if is_link(path):
            raise ValueError('视频预览网格不能是链接')
        # A partial sheet must never stand in for a complete one on a retry.
        prior = cached.get(path.name, {})
        if prior.get('rows') == list(rows) and path.is_file() and journal.digest(path) == prior.get('digest'):
            result['sheets'].append({'file': path.name, 'digest': prior['digest'], 'rows': list(rows)})
            continue
        visible, pixels = [], []
        for row, source in zip(rows, sources):
            frames = {f['id']: tile(source, f['at']) for f in row['evidence']}
            missing = [key for key, data in frames.items() if not data]
            if missing:
                result['failed'].append({'id': row['id'], 'frames': missing})
                row['evidence'] = [f for f in row['evidence'] if f['id'] not in missing]
            if row['evidence']:
                visible.append(row)
                pixels.extend(frames.get(key) or BLANK for key in columns)
        if visible:
            digest = render(path, pixels, len(columns), len(visible))
            result['sheets'].append({'file': path.name, 'digest': digest, 'rows': visible})
    if result != previous:
        journal.save(index, result)
    return result
