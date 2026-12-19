"""Collect local, time-aligned screen evidence. Never infer a click or a decision."""
from collections import Counter
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile

import journal
from platform_io import Path, WINDOWS, is_link, run_media_process

_SIZE = 160 * 90
_LIMIT = 900
_ERRORS = (OSError, RuntimeError, ValueError, subprocess.SubprocessError)
_CAPTURE = re.compile(
    r'录屏|屏幕录[制像影]|螢幕錄[製像影]|屏幕擷取|画面収録|화면\s*녹화|'
    r'screen[ ._-]*(?:rec(?:ord(?:ing|er)?)?|captur(?:e|ekit)|cast)(?![a-z])|'
    r'(?:^|[^a-z])(?:rpreplay|replaykit|obs[ _-]*studio|xbox[ _-]*game[ _-]*bar|'
    r'camtasia|bandicam|screencastify|sharex)(?![a-z])', re.I)
# Only fixed vocabulary enters the cache. Never save OCR lines, identifiers or paths.
_TERMS = [
    ('错误', r'出错|错误|失败|异常|\b(?:error|failed|exception|failure)\b'),
    ('断开连接', r'断开连接|未连接|\b(?:disconnected|not connected)\b'),
    ('连接', r'连接|連接|\b(?:connect(?:ed|ing)?|connection)\b'),
    ('授权', r'授权|权限|允许|許可|\b(?:authorize|authorization|permission|allow|grant)\b'),
    ('登录', r'登[录入]|\b(?:login|log in|sign in)\b'),
    ('等待', r'加载中|请稍候|正在处理|\b(?:loading|please wait|processing)\b'),
    ('完成', r'完成|成功|\b(?:done|success(?:ful(?:ly)?)?|completed|finished)\b'),
    ('结果', r'结果|輸出|输出|\b(?:result[s]?|output|preview)\b'),
    ('运行', r'运行|执行|\b(?:run|execute|start)\b'),
    ('安装', r'安装|下載|下载|\b(?:install|download|setup)\b'),
    ('导出', r'导出|匯出|另存为|\b(?:export|save as)\b'),
    ('保存', r'保存|储存|\bsave\b'),
    ('设置', r'设置|设定|設定|\b(?:settings|preferences|configure)\b'),
    ('文件', r'文件|檔案|\b(?:files?|folders?|directory)\b'),
    ('搜索', r'搜索|搜寻|搜尋|\b(?:search|find)\b'),
    ('确认', r'确定|确认|確認|\b(?:confirm|apply|ok)\b'),
    ('取消', r'取消|关闭|\b(?:cancel|close)\b'),
]


def capture_marker(name, tags):
    return bool(_CAPTURE.search(name) or any(_CAPTURE.search(str(tags.get(key, ''))) for key in (
        'encoder', 'software', 'com.apple.quicktime.software')))


def _terms(raw):
    raw = re.sub(r'(?<=[\u3400-\u9fff])\s+(?=[\u3400-\u9fff])', '', raw.lower())
    tags = [tag for tag, pattern in _TERMS if re.search(pattern, raw)]
    if '断开连接' in tags and '连接' in tags:
        tags.remove('连接')
    return tags[:5]


def _input(path, at):
    journal.check_parents(path)
    if is_link(path) or not path.is_file():
        raise ValueError('无法读取本地视频')
    return ['ffmpeg', '-nostdin', '-v', 'error', '-threads', '2', '-ss', str(at),
            '-protocol_whitelist', 'file', '-format_whitelist', 'mov,avi,matroska,webm',
            '-i', os.fspath(path), '-map', '0:V:0', '-an']


def _run(args, timeout, **options):
    return run_media_process(args, check=True, timeout=timeout, stdout=subprocess.PIPE,
                             stderr=subprocess.DEVNULL, **options).stdout


def _sample(path, at, count, step):
    filters = (f'fps={1 / step:.9f}:start_time=0,' if count > 1 else '')
    data = _run(_input(path, at) + ['-vf', filters + 'scale=160:90:flags=area,format=gray',
                '-frames:v', str(count), '-threads', '1', '-f', 'rawvideo', '-'], 120)
    return [data[i:i+_SIZE] for i in range(0, len(data)-_SIZE+1, _SIZE)]


def _looks_like_ui(frame):
    # Repeated solid fills *and* sharp edges. A still camera or a blank screen
    # alone is insufficient. Reject letterbox bars by checking the central crop.
    frame = b''.join(frame[i:i+136] for i in range(12*160+12, 78*160, 160))
    if max(Counter(frame).values()) < .21 * len(frame):
        return False
    flat = edges = 0
    for x, left, top in zip(frame[137:], frame[136:], frame[1:]):
        flat += abs(x-left) <= 1 and abs(x-top) <= 1
        edges += abs(x-left) > 10
    return flat > .44 * len(frame) and edges > .012 * len(frame)


def _capture_tags(source):
    # Preview encoders discard most capture metadata. Inspect the original and
    # return a boolean only, never the raw title or recording software history.
    try:
        journal.check_parents(source)
        if is_link(source) or not source.is_file():
            return False
        fields = 'encoder,software,handler_name,title,com.apple.quicktime.software'
        tags = _run(['ffprobe', '-v', 'error', '-protocol_whitelist', 'file',
                     '-format_whitelist', 'mov,avi,matroska,webm', '-show_entries',
                     f'format_tags={fields}:stream_tags={fields}',
                     '-of', 'default=nw=1:nk=1', os.fspath(source)], 8)
        return bool(_CAPTURE.search(tags.decode('utf-8', 'replace')))
    except _ERRORS:
        return False


def _detect(path, duration, name, metadata, source=None):
    if _CAPTURE.search(name):
        return '录屏文件名'
    if isinstance(metadata, dict):
        if metadata.get('screen_capture') is True:
            return '录屏元数据'
        for key in ('tags', 'encoder', 'software', 'handler_name', 'title', 'format', 'streams',
                    'com.apple.quicktime.software'):
            value = metadata.get(key)
            if key == 'format' and isinstance(value, dict):
                value = value.get('tags')
            if key == 'streams' and isinstance(value, list):
                value = [s.get('tags') for s in value if isinstance(s, dict)]
            if value and _CAPTURE.search(str(value)):
                return '录屏元数据'
    if source is not None and _capture_tags(source):
        return '录屏元数据'
    matches = 0
    for i, fraction in enumerate((.17, .56, .84)):
        frame = _sample(path, round(duration * fraction, 3), 1, 1)
        if frame and _looks_like_ui(frame[0]):
            matches += 1
        if matches >= 2:
            return '多帧出现大块纯色和密集界面边缘，疑似录屏'
        if i == 1 and not matches:
            break
    return ''


def _change(a, b):
    # Count changed pixels independently of the global mean, so a small modal,
    # a checkbox or a message appearing on a still page can also be proposed.
    delta = [abs(x-y) for x, y in zip(a, b)]
    changed = sum(d >= 12 for d in delta)
    peak = sum(d >= 38 for d in delta)
    if changed < 20 and peak < 6:
        return 0, ''
    kind = '界面切换' if changed >= _SIZE * .10 else '局部变化'
    return math.log1p(changed + peak * 3), kind


def _region(a, b):
    # Isolate small UI changes from persistent menus. Coordinates are fractions
    # of the displayed frame so they work on both landscape and portrait clips.
    points = [i for i, (x,y) in enumerate(zip(a,b)) if abs(x-y) >= 12]
    if not points:
        return None
    left = max(0, min(i%160 for i in points)-2)
    right = min(160, max(i%160 for i in points)+3)
    top = max(0, points[0]//160-1.5)
    bottom = min(90, points[-1]//160+2.5)
    if (right-left)*(bottom-top) >= .18*_SIZE:
        return None
    return [left/160, top/90, (right-left)/160, (bottom-top)/90]


def _moments(frames, step, duration):
    changes = [(0, '')] + [_change(a, b) for a, b in zip(frames, frames[1:])]
    idle, start, ranked = [], 0, []
    for i, (score, kind) in enumerate(changes):
        if not score:
            continue
        if (i-start) * step >= max(3, step*3):
            idle.append({'at': round(start*step, 3), 'end': round(i*step, 3)})
        start = i
        # Prefer changes that settle. Keep candidates throughout a long recording.
        stable = i+1 == len(changes) or not changes[i+1][0]
        ranked.append((score + 2*stable, i, kind))
    end = min(duration, len(frames) * step)
    if end-start*step >= max(3, step*3):
        idle.append({'at': round(start*step, 3), 'end': round(end, 3)})
    chosen = []
    gap = min(5, max(1.5, duration / 25))
    ranked.sort(key=lambda item: (-item[0], item[1]))
    # Budget eight OCR frames, reserve a place for a smaller change if present.
    order = [next((x for x in ranked if x[2] == '局部变化'), None)]
    order += [next((x for x in ranked if int(x[1]*step*5/duration) == slot), None)
              for slot in range(5)]
    for item in order + ranked:
        if item and all(abs(item[1]-j)*step >= gap for j in chosen):
            chosen.append(item[1])
            if len(chosen) == 8:
                break
    if not chosen and frames:
        chosen = [len(frames)//2]
    events, seen = [], []
    for i in sorted(chosen):
        center = min(duration, i*step)
        kind = changes[i][1] or '静态界面'
        before = max(0, center - step*.5)
        after = max(center, min(duration-min(.05, duration/4), center + step*.5))
        event = {'at': round(max(0, before-1), 3), 'end': min(duration, round(after+1.4, 3)),
                 'before': round(before, 3), 'center': round(center, 3), 'after': round(after, 3),
                 'kind': kind, 'label': kind, 'tags': [kind], 'text': ''}
        if kind == '局部变化':
            region = _region(frames[i-1], frames[i])
            if region:
                event['region'] = region
        for previous in seen:
            if not _change(frames[previous], frames[i])[0]:
                event['repeat_of'] = round(previous*step, 3)
                event['tags'].append('界面近似')
                break
        seen.append(i)
        events.append(event)
    return events, idle[:80]


def _native(directory):
    if WINDOWS:
        shell = shutil.which('powershell.exe')
        helper = Path(__file__).with_name('screen_ocr.ps1')
        args = [shell, '-NoLogo', '-NoProfile', '-NonInteractive', '-File']
    elif sys.platform == 'darwin':
        shell = shutil.which('swift')
        helper = Path(__file__).with_name('screen_ocr.swift')
        args = [shell]
    else:
        return {}
    if not shell or is_link(helper) or not helper.is_file():
        return {}
    raw = _run(args + [str(helper), str(directory)], 55)
    rows = json.loads(raw.decode('utf-8-sig'))
    return rows if isinstance(rows, dict) else {}


def _ocr(source, events):
    tess = shutil.which('tesseract')
    if not events or (not WINDOWS and sys.platform != 'darwin' and not tess):
        return 'unavailable'
    with tempfile.TemporaryDirectory(prefix='pc-ocr-') as folder:
        files = {}
        for i, event in enumerate(events):
            image = Path(folder) / f'{i}.jpg'
            try:
                args = _input(source, event['after'])
                outputs = [(image, 'scale=1920:1920:force_original_aspect_ratio=decrease')]
                if event.get('region'):
                    x, y, w, h = event['region']
                    crop = f'crop=iw*{w}:ih*{h}:iw*{x}:ih*{y},scale=800:800:force_original_aspect_ratio=decrease'
                    outputs.append((Path(folder)/f'focus{i}.jpg', crop))
                for index, (target, filters) in enumerate(outputs):
                    if index:
                        args += ['-map', '0:V:0', '-an']
                    args += ['-frames:v', '1', '-vf', filters, '-threads', '1', '-q:v', '2', os.fspath(target)]
                _run(args + ['-n'], 12)
                for target, _ in outputs:
                    if target.is_file() and not is_link(target):
                        files[target.name] = target
            except _ERRORS:
                continue
        try:
            rows = _native(folder) if files else {}
        except _ERRORS:
            rows = {}
        if tess and files.keys()-rows.keys():
            try:
                langs = _run([tess, '--list-langs'], 5).decode('utf-8', 'ignore').split()
                use = '+'.join(x for x in ('chi_sim', 'chi_tra', 'eng') if x in langs)
            except _ERRORS:
                use = ''
            for name, image in files.items():
                if name in rows or not use:
                    continue
                try:
                    psm = '6' if name.startswith('focus') else '11'
                    rows[name] = _run([tess, str(image), 'stdout', '-l', use, '--psm', psm], 8,
                                      env={**os.environ, 'OMP_THREAD_LIMIT': '1'}).decode('utf-8', 'replace')
                except _ERRORS:
                    continue
        read = 0
        for i, event in enumerate(events):
            raw = rows.get(f'{i}.jpg', '')
            focus = rows.get(f'focus{i}.jpg', '')
            if isinstance(raw, str) and isinstance(focus, str) and (raw.strip() or focus.strip()):
                read += 1
                tags = _terms(focus) or _terms(raw)
                if tags:
                    event['text'] = ' · '.join(tags)
                    event['tags'].extend(tags)
                    event['label'] += ' · 界面词「' + '、'.join(tags[:2]) + '」'
        return 'ok' if read == len(events) else 'partial' if read else 'unavailable'


def analyze(source, duration, *, name='', mode='auto', metadata=None, proxy=None):
    """Return bounded hints only. Idle ranges may contain narration or other important sound."""
    if mode not in ('auto', 'life', 'screen'):
        raise ValueError('未知视频模式')
    if type(duration) not in (int, float) or not math.isfinite(duration) or duration <= 0:
        raise ValueError('无效视频时长')
    result = {'mode': 'life', 'basis': '手动指定实拍' if mode == 'life' else '未发现明确录屏特征',
              'ocr_status': 'not_run', 'events': [], 'idle': [], 'sampled': 0}
    if mode == 'life':
        return result
    source = Path(source).absolute()
    path = Path(proxy).absolute() if proxy else source
    try:
        if not path.is_file() or is_link(path):
            path = source
        basis = '手动指定录屏' if mode == 'screen' else _detect(path, duration, name or source.name, metadata, source)
        if not basis:
            return result
        result.update(mode='screen', basis=basis, ocr_status='unavailable')
        step = max(.5, duration / _LIMIT)
        frames = _sample(path, 0, _LIMIT, step)
        if not frames:
            frames = _sample(path, 0, 1, 1)
        if not frames:
            result['incomplete'] = True
            return result
        result.update(sampled=len(frames), step=round(step, 4))
        result['events'], result['idle'] = _moments(frames, step, duration)
        result['ocr_status'] = _ocr(source, result['events'])
    except _ERRORS:
        if result['mode'] == 'life':
            result['basis'] = '无法自动判断，可手动指定录屏'
        else:
            result['incomplete'] = True
    return result
