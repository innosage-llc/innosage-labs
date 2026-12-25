"""Export a slow-motion GIF of a visually confirmed burst using cached previews."""
import hashlib
import json
import os
import re
import subprocess
import tempfile

from platform_io import is_link, replace_file, Path, run_media_process

ID = re.compile(r'[0-9a-f]{20}\Z')
ORDER = lambda item: (item.get('display_time') or '9999', item['path'])


def usable_bursts(state, bursts):
    items = {item['id']: item for item in state['items'] if item['kind'] == 'photo'
             and item.get('preview') and item.get('sha256') and not item.get('analysis_unavailable')}
    scenes = {member: n for n, group in enumerate(state['groups']) for member in group}
    for record in bursts:
        ids = record['items']
        if len(ids) < 2 or len(set(ids)) != len(ids) or record.get('best') not in ids or any(i not in items or i not in scenes for i in ids):
            continue
        if len({scenes[i] for i in ids}) != 1:
            continue
        if any(items[i]['sha256'] != record['hashes'].get(i) for i in ids):
            continue
        yield record


def record_bursts(state, index, new_groups):
    photos = {item['id']: item for item in state['items'] if item['kind'] == 'photo'}
    lookup = {entry['number']: entry['id'] for entry in index}
    incoming = []
    assigned = set()
    for group in new_groups:
        ids = sorted((lookup[number] for number in group['numbers']), key=lambda pid: ORDER(photos[pid]))
        reason = group.get('reason')
        if not isinstance(reason, str) or not reason.strip():
            raise ValueError('请说明连拍首选图的画面依据。')
        if assigned.intersection(ids):
            raise ValueError('一张照片只能属于一段已确认的连拍。')
        assigned.update(ids)
        fingerprints = {pid: photos[pid].get('sha256') for pid in ids}
        key = hashlib.sha256(json.dumps(fingerprints).encode()).hexdigest()[:20]
        incoming.append({'id': key, 'items': ids, 'hashes': fingerprints,
                         'best': lookup[group['best']], 'reason': reason.strip()})
    valid = list(usable_bursts(state, incoming))
    if len(valid) != len(incoming):
        raise ValueError('连拍必须包含同一已确认场景内两张或以上可预览的照片。')
    retained = (old for old in state.get('bursts', []) if not assigned.intersection(old['items']))
    state['bursts'] = list(usable_bursts(state, retained)) + valid


def preview_file(runtime, pid):
    if not ID.fullmatch(pid):
        raise ValueError('无效的照片编号。')
    preview = runtime / 'previews' / (pid + '.jpg')
    if is_link(preview.parent) or is_link(preview) or not preview.is_file():
        raise ValueError('连拍预览已缺失。请先重新生成照片预览。')
    return preview


def output_file(runtime, identifier):
    if not isinstance(identifier, str) or not ID.fullmatch(identifier):
        raise ValueError('无效的连拍编号。')
    folder = runtime / 'exports'
    path = folder / ('burst-' + identifier + '.gif')
    if is_link(folder) or is_link(path):
        raise ValueError('GIF 缓存位置不能是链接。')
    return path


def ffmpeg(arguments, timeout):
    result = run_media_process(['ffmpeg', '-nostdin', '-v', 'error', '-y', *arguments],
                            stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=timeout)
    if result.returncode:
        raise RuntimeError('连拍预览生成失败：' + result.stderr.decode('utf-8', 'replace')[-450:])


def export(runtime, state, identifier):
    output = output_file(runtime, identifier)
    record = next((burst for burst in usable_bursts(state, state.get('bursts', [])) if burst['id'] == identifier), None)
    if record is None:
        raise ValueError('这段连拍尚未确认，或对应分组已经变化。')
    if output.is_file() and output.stat().st_size > 0:
        return output
    output.parent.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as path:
        stage = Path(path)
        for n, pid in enumerate(record['items']):
            ffmpeg(['-i', os.fspath(preview_file(runtime, pid)), '-vf',
                    'scale=640:640:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=640:640:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1',
                    '-frames:v', '1', '-threads', '1', os.fspath(stage / f'{n:06d}.png')], timeout=30)
        staged = stage / 'preview.gif'
        ffmpeg(['-framerate', '4', '-i', os.fspath(stage / '%06d.png'), '-filter_complex_threads', '1',
                '-filter_complex', '[0:v]split[a][b];[a]palettegen[p];[b][p]paletteuse',
                '-loop', '0', os.fspath(staged)], timeout=180)
        replace_file(staged, output)
    return output
