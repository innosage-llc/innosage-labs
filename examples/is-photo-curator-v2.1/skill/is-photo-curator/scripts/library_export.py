"""Explicit, local export of checked library tiles. No decision or archive writes."""
import hashlib
import json
import re
import shutil
import tempfile
import threading
import uuid

import event_movie
import journal
import operations
import video_export
from platform_io import Path, is_link, excerpt_receipt, move_verified, workspace_root

HERE = Path(__file__).resolve().parent
ROOT = workspace_root(HERE)
TARGET = ROOT / '精选集'
RECEIPTS = HERE / 'library-exports'
_jobs = {}
_guard = threading.Lock()


def _folder(path):
    journal.check_parents(path)
    if is_link(path):
        raise ValueError('导出位置不能是链接。')
    path.mkdir(exist_ok=True)
    if is_link(path) or not path.is_dir():
        raise ValueError('导出目录不可用。')


def _source(path, expected):
    if not path:
        raise ValueError('实况附件缺失，请先核对原件。')
    p = Path(path)
    journal.check_parents(p)
    if (not p.is_relative_to(ROOT) or '..' in p.parts or is_link(p) or not p.is_file()
            or journal.digest(p) != expected):
        raise ValueError('原件缺失或已改变，请刷新后重新选择。')
    return p


def _safe(text, limit):
    return re.sub(r'[<>:"/\\|?*\x00-\x1f]', '_', text).strip(' .')[:limit].rstrip(' .') or '随拍'


def _existing(path, key):
    if is_link(path):
        raise ValueError('导出目标不能是链接。')
    if not path.exists():
        return 'free'
    name = path.relative_to(ROOT).as_posix()
    receipt = excerpt_receipt(RECEIPTS, name)
    if not is_link(receipt) and receipt.is_file() and path.is_file():
        try:
            record = journal.load(receipt)
            if (record.get('name') == name and record.get('key') == key
                    and journal.digest(path) == record['sha256']):
                return 'same'
        except (OSError, ValueError, KeyError, AttributeError):
            pass
    return 'busy'


def _copy(tile, folder):
    src = _source(tile['_path'], tile['_hash'])
    cut = tile['video'] and not tile.get('whole')
    stem = _safe(Path(tile['name']).stem, 55)
    if cut:
        stem += '_精选_%d-%d' % (round(tile['at']*1000), round(tile['end']*1000))
    entries = [(src, '.mp4' if cut else src.suffix, tile['_hash'], cut)]
    if tile.get('live'):
        if tile.get('custom_still'):
            original, original_hash = tile['_original']
            original = _source(original, original_hash)
            entries = [(original, original.suffix, original_hash, False),
                       (src, '_最佳瞬间.jpg', tile['_hash'], False)]
        motion, digest = tile['_motion']
        paired = _source(motion, digest)
        entries.append((paired, paired.suffix, digest, False))
    # Reserve a shared, collision-free basename for both halves before writing either.
    for index in range(1, 10001):
        base = stem if index == 1 else f'{stem} ({index})'
        files = []
        for source, suffix, digest, render in entries:
            path = folder / (base + suffix)
            key = hashlib.sha256(json.dumps([tile['pick_key'], digest, render]).encode()).hexdigest()
            state = _existing(path, key)
            if state == 'busy':
                break
            files.append((source, path, digest, render, key, state))
        else:
            break
    else:
        raise ValueError('同名文件过多，请核对目标文件夹。')
    written = 0
    with tempfile.TemporaryDirectory(dir=HERE) as tmp:
        staged = []
        for source, path, digest, render, key, state in files:
            if state == 'same':
                continue
            out = Path(tmp) / path.name
            if render:
                video_export.render(source, out, [(tile['at'], tile['end'])])
                _source(str(source), digest)
                checksum = journal.digest(out)
            else:
                shutil.copy2(source, out)
                checksum = digest
                if journal.digest(out) != checksum:
                    raise ValueError('副本校验失败，请核对原件。')
            staged.append((out, path, key, checksum))
        for out, path, key, checksum in staged:
            name = path.relative_to(ROOT).as_posix()
            receipt = excerpt_receipt(RECEIPTS, name)
            journal.check_parents(path)
            journal.check_parents(receipt)
            if any(is_link(p) for p in (path, receipt, receipt.with_name(receipt.name+'.tmp'))):
                raise ValueError('导出路径已改变。')
            # Persist the expected output before making it visible. An interrupted
            # publish can then reuse the first half of a Live pair on retry.
            st = out.stat()
            journal.save(receipt, dict(name=name, key=key, sha256=checksum, size=st.st_size, mtime_ns=st.st_mtime_ns))
            move_verified(out, path, checksum, journal.digest)
            written += 1
    return written


def protect_still(photo, motion_hash):
    import live_covers
    choice = photo['live_still']
    if choice['motion'] != motion_hash:
        raise ValueError('实况已改变，请重新确认静图。')
    digest = choice['digest']
    src = live_covers.frame_path(digest)
    folder = TARGET / '最佳瞬间'
    for directory in (TARGET, RECEIPTS, folder):
        _folder(directory)
    _copy(dict(_path=str(src), _hash=digest, video=False, name=photo['path'],
               pick_key=photo['id'] + digest), folder)


def _run(token, keys, by_event):
    error = ''
    try:
        with operations.exclusive(HERE):
            # Rebuild on the server. Never accept paths, event names or cut ranges from a client.
            tiles, _, _ = event_movie._selection(keys, by_event)
            _folder(TARGET)
            _folder(RECEIPTS)
            for t in tiles:
                day = t.get('_event_day') or '日期未知'
                number = t.get('_event_number', 1)
                label = _safe(t['_event_title'], 40)
                folder = TARGET / (_safe(day, 12) + ' ' + label + (f' ({number})' if number>1 else ''))
                _folder(folder)
                written = _copy(t, folder)
                with _guard:
                    job = _jobs[token]
                    job['done'] += 1
                    job['files'] += written
                    job['reused'] += int(not written)
                    if folder.name not in job['folders']:
                        job['folders'].append(folder.name)
    except (ValueError, RuntimeError) as exc:
        error = str(exc)
    except Exception:
        error = '导出未完成，请检查本地空间、原件和文件夹权限。'
    finally:
        with _guard:
            _jobs[token].update(active=False, error=error)


def status(token):
    with _guard:
        if token in _jobs:
            j = _jobs[token]
            return dict(j, folders=list(j['folders']))


def active():
    with _guard:
        return any(job['active'] for job in _jobs.values())


def start(payload):
    keys = payload.get('tiles')
    if (set(payload) != {'tiles', 'by_event'} or type(payload['by_event']) is not bool
            or not isinstance(keys, list) or not keys
            or any(not isinstance(k, str) or not re.fullmatch('[0-9a-f]{64}', k) for k in keys)
            or len(set(keys)) != len(keys)):
        raise ValueError('请勾选要导出的素材。')
    with _guard:
        if any(j['active'] for j in _jobs.values()):
            raise ValueError('已有导出正在进行，请稍后再试。')
        if len(_jobs) >= 20:
            _jobs.pop(next(iter(_jobs)))
        token = uuid.uuid4().hex
        _jobs[token] = dict(id=token, active=True, total=len(keys), done=0, files=0, reused=0, folders=[], error='')
    threading.Thread(target=_run, args=(token, tuple(keys), payload['by_event']), daemon=True).start()
    return status(token)
