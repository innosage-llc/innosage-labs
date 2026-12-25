"""Recoverable same-volume moves and verification of the original inventory."""
import base64
import hashlib
import json
import os
import uuid
from datetime import datetime
import asset_manifest
from platform_io import ARCHIVE_FOLDERS, is_exported_excerpt, is_link, move_verified, staged_file, sync_directory, Path, walk, workspace_root


def stamp():
    return datetime.now().astimezone().isoformat(timespec='seconds')


def record_run(path, task, action, status, error='', count=None):
    data=load(path)
    runs=data.setdefault('runs',[])
    run=next((r for r in runs if r['id']==task),None)
    if run is None:
        run={'id':task,'action':action,'started_at':stamp()}; runs.append(run)
    run['status']=status
    if status!='running': run['finished_at']=stamp()
    if error: run['error']=error
    if count is not None: run['changed_files']=count
    save(path,data)


def digest(path):
    h = hashlib.sha256()
    with open(Path(path), 'rb') as f:
        for block in iter(lambda: f.read(1024 * 1024), b''):
            h.update(block)
    return h.hexdigest()


def save(path, data):
    path = Path(path)
    with staged_file(path) as temp, temp.open('w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.flush()
        os.fsync(f.fileno())
    sync_directory(path.parent)


def inventory(roots, progress=None):
    files = []
    def fail(error):
        raise error
    for root in map(lambda x: Path(x).resolve(strict=True), roots):
        for parent, dirs, names in walk(root, followlinks=False, onerror=fail):
            for name in dirs:
                p = Path(parent, name)
                if not name.startswith('.') and is_link(p):
                    files.append({'path': str(p), 'type': 'symlink', 'target': os.readlink(p)})
            dirs[:] = [x for x in dirs if not x.startswith('.') and not is_link(Path(parent, x))]
            for name in names:
                p = Path(parent, name)
                if is_exported_excerpt(root, p):
                    continue
                if name.startswith('.') or (Path(parent) == root and name in ('选片台.command', '选片台.cmd', '照片审核台.command', '一键还原.command', '照片审核台.cmd', '一键还原.cmd')):
                    continue
                if p.is_symlink():
                    files.append({'path': str(p), 'type': 'symlink', 'target': os.readlink(p)})
                    continue
                if not p.is_file():
                    files.append({'path': str(p), 'type': 'special'})
                    continue
                stat = p.stat()
                files.append({'path': str(p), 'type': 'file', 'size': stat.st_size, 'sha256': digest(p)})
                if progress: progress('建立原始清单', len(files), 0)
    return files


def check_source_digests(inventory_by_path, expected):
    for path, digest in expected.items():
        if inventory_by_path.get(path, {}).get('sha256') != digest:
            raise RuntimeError('扫描后文件已改变：' + path)


def new_round(journal_path, roots, moves, progress=None, expected=None, only_sources=None):
    """moves is a list of (absolute source path, archive directory name)."""
    journal_path = Path(journal_path)
    if journal_path.exists():
        raise FileExistsError(journal_path)
    if only_sources is None:
        records = inventory(roots, progress)
    else:
        workspace = {Path(root).resolve(strict=True) for root in roots}
        records = []
        for name in only_sources:
            path = Path(name)
            check_parents(path)
            if path.parent not in workspace or is_link(path) or not path.is_file():
                raise RuntimeError('文件不在选定的视频目录：' + str(path))
            records.append({'path': str(path), 'type': 'file',
                            'size': path.stat().st_size, 'sha256': digest(path)})
    by_path = {r['path']: r for r in records}
    if expected:
        check_source_digests(by_path, expected)
    operations = []
    seen = set()
    for source, category in moves:
        source = str(Path(source).absolute())
        if source in seen or source not in by_path or by_path[source]['type'] != 'file':
            raise ValueError('source missing or repeated: ' + source)
        if category not in ARCHIVE_FOLDERS:
            raise ValueError('invalid category')
        seen.add(source)
        src = Path(source)
        archive = src.parent / category
        if archive.is_symlink():
            raise ValueError('archive directory is a symlink')
        dest = archive / src.name
        if dest.exists() or dest.is_symlink():
            dest = archive / (src.stem + '-' + uuid.uuid4().hex + src.suffix)
        operations.append({'source': source, 'destination': str(dest), 'sha256': by_path[source]['sha256'], 'state': 'planned'})
    data = {'version': 1, 'inventory': records, 'operations': operations}
    save(journal_path, data)
    return data


def load(path):
    with open(Path(path), encoding='utf-8') as f:
        return json.load(f)


def event_run(runtime):
    """Shared by the launcher, API and stale tabs. Recovery always wins."""
    from platform_io import STATE_FILENAME
    progress = runtime / 'curation-progress.json'
    if is_link(progress):
        raise ValueError('进度记录位置异常。')
    if not progress.is_file():
        return None
    s = load(progress)
    if (s.get('scope') not in ('all', 'photos', 'videos')
            or s.get('desk', 'unified') not in ('unified', 'events')
            or s.get('status') not in ('preparing','review','checking','blocked','paused')):
        return None
    run = s.get('run')
    if not isinstance(run, str) or not run.isascii() or not run.isalnum():
        raise ValueError('进度编号异常。')
    state = runtime / STATE_FILENAME
    if is_link(state):
        raise ValueError('审核记录位置异常。')
    if state.is_file():
        data = load(state)
        if data.get('current_round') or data.get('status') not in ('scanning','awaiting_visual_review','adjusting'):
            return None
    return run


def matches_inventory_file(path, item):
    if is_link(path) or not path.is_file():
        return False
    edit = item.get('asset_manifest_edit')
    if edit:
        return digest(path) in (edit['expected_sha256'], edit.get('previous_sha256'))
    return path.stat().st_size == item['size'] and digest(path) == item['sha256']


def sync_asset_manifest(journal_path):
    """Project the original manifest through the round's recorded destinations."""
    data = load(journal_path)
    root = workspace_root(Path(journal_path).parent.parent)
    path = root / 'assets.yml'
    item = next((entry for entry in data['inventory'] if entry['path'] == str(path)), None)
    if not item or item.get('type') != 'file':
        return False
    check_parents(path)
    if is_link(path) or not path.is_file():
        raise RuntimeError('素材清单缺失或路径是链接：' + str(path))
    current = path.read_bytes()
    edit = item.get('asset_manifest_edit')
    if not edit and not current.startswith(asset_manifest.HEADER):
        return False
    current_sha = hashlib.sha256(current).hexdigest()
    if edit:
        if current_sha not in (edit['expected_sha256'], edit.get('previous_sha256')):
            raise RuntimeError('素材清单已被外部修改：' + str(path))
        original = base64.b64decode(edit['original'], validate=True)
    else:
        original = current
    if hashlib.sha256(original).hexdigest() != item['sha256']:
        raise RuntimeError('素材清单原始内容与整理记录不一致：' + str(path))
    updated = asset_manifest.render(original, root, data['operations'])
    if updated != current:
        item['asset_manifest_edit'] = {
            'original': base64.b64encode(original).decode('ascii'),
            'expected_sha256': hashlib.sha256(updated).hexdigest(),
            'previous_sha256': current_sha,
        }
        save(journal_path, data)
        asset_manifest.replace(path, current, updated)
        edit = item['asset_manifest_edit']
    if updated == original and edit:
        item.pop('asset_manifest_edit')
        save(journal_path, data)
    elif edit and 'previous_sha256' in edit:
        edit.pop('previous_sha256')
        save(journal_path, data)
    return updated != current


def verify_inventory(journal_path, progress=None):
    """After restore, report every missing or changed original file."""
    data = load(journal_path)
    issues = []
    for n, item in enumerate(data['inventory'], 1):
        path = Path(item['path'])
        try:
            if item.get('type') == 'symlink':
                if not is_link(path) or os.readlink(path) != item['target']:
                    issues.append(str(path) + ': 符号链接已改变或缺失')
            elif item.get('type') == 'special':
                if not path.exists():
                    issues.append(str(path) + ': 特殊文件缺失')
            elif path.is_symlink() or not path.is_file():
                issues.append(str(path) + ': 缺失')
            elif path.stat().st_size != item['size'] or digest(path) != item['sha256']:
                issues.append(str(path) + ': 内容已改变')
        except OSError as e:
            issues.append(str(path) + ': ' + str(e))
        if progress: progress('核对还原结果', n, len(data['inventory']))
    return issues


def same_inode(a, b):
    return os.path.samefile(a, b)


def check_parents(path):
    for parent in path.parents:
        if is_link(parent):
            raise RuntimeError('目录路径包含符号链接：' + str(parent))


def apply(journal_path):
    data = load(journal_path)
    for op in data['operations']:
        if op['state'] == 'moved':
            continue
        src, dst = Path(op['source']), Path(op['destination'])
        check_parents(src)
        check_parents(dst)
        if dst.parent.is_symlink():
            raise RuntimeError('归档目录是符号链接：' + str(dst.parent))
        if not dst.parent.exists():
            op['created_dir'] = True
            save(journal_path, data)
            dst.parent.mkdir()
            sync_directory(dst.parent.parent)
        if op['state'] == 'moving' and not src.exists() and dst.is_file() and not dst.is_symlink() and digest(dst) == op['sha256']:
            op['state'] = 'moved'
            save(journal_path, data)
            continue
        if not src.is_file() or src.is_symlink() or digest(src) != op['sha256']:
            raise RuntimeError('源文件缺失或已改变：' + str(src))
        op['state'] = 'moving'
        save(journal_path, data)
        if dst.is_symlink():
            raise FileExistsError(dst)
        move_verified(src, dst, op['sha256'], digest)
        op['state'] = 'moved'
        save(journal_path, data)


def restore(journal_path, progress=None):
    data = load(journal_path)
    errors = []
    # Inspect every operation before changing any path.
    all_ops = list(reversed(data['operations']))
    for n, op in enumerate(all_ops, 1):
        if progress: progress('检查还原冲突', n-1, len(all_ops))
        if op['state'] in ('planned', 'restored'):
            continue
        src, dst = Path(op['source']), Path(op['destination'])
        try:
            check_parents(src)
            check_parents(dst)
            if src.is_symlink() or dst.is_symlink() or dst.parent.is_symlink():
                raise RuntimeError('路径是符号链接')
            if not dst.exists():
                if not src.is_file() or digest(src) != op['sha256']:
                    raise RuntimeError('归档文件缺失；若已永久删除，无法通过本工具还原')
            elif not dst.is_file() or digest(dst) != op['sha256']:
                raise RuntimeError('归档文件内容已改变')
            elif src.exists() and not same_inode(src, dst):
                raise RuntimeError('原路径已被其他文件占用')
        except (OSError, RuntimeError) as e:
            errors.append(str(src) + ': ' + str(e))
    active = {op['source'] for op in all_ops if op['state'] not in ('planned', 'restored')}
    originals = [item for item in data['inventory'] if item['path'] not in active]
    for n, item in enumerate(originals, 1):
        path = Path(item['path'])
        try:
            check_parents(path)
            typ = item.get('type', 'file')
            if typ == 'symlink':
                if not is_link(path) or os.readlink(path) != item['target']:
                    raise RuntimeError('原始符号链接缺失或已改变')
            elif typ == 'special':
                if not path.exists(): raise RuntimeError('原始文件缺失')
            elif not matches_inventory_file(path, item):
                raise RuntimeError('原始文件缺失或已改变；已永久删除的文件无法通过本工具还原')
        except (OSError, RuntimeError) as e:
            errors.append(str(path) + ': ' + str(e))
        if progress: progress('检查未移动文件', n, len(originals))
    if errors:
        return errors
    if progress: progress('检查还原冲突', len(all_ops), len(all_ops))
    for n, op in enumerate(all_ops, 1):
        if progress: progress('还原文件', n-1, len(all_ops))
        src, dst = Path(op['source']), Path(op['destination'])
        if op['state'] in ('planned', 'restored'):
            continue
        try:
            if dst.is_symlink() or src.is_symlink():
                raise RuntimeError('路径是符号链接')
            if not dst.exists():
                if src.is_file() and digest(src) == op['sha256']:
                    op['state'] = 'restored'
                    op.setdefault('events', []).append({'action':'restore','status':'complete','time':stamp()})
                    save(journal_path, data)
                    continue
                raise RuntimeError('归档文件缺失；若已永久删除，无法通过本工具还原')
            if digest(dst) != op['sha256']:
                raise RuntimeError('归档文件内容已改变')
            op['state'] = 'restoring'
            op.setdefault('events', []).append({'action':'restore','status':'started','time':stamp()})
            save(journal_path, data)
            src.parent.mkdir(parents=True, exist_ok=True)
            move_verified(dst, src, op['sha256'], digest)
            op['state'] = 'restored'
            op.setdefault('events', []).append({'action':'restore','status':'complete','time':stamp()})
            save(journal_path, data)
            if progress: progress('还原文件', n, len(all_ops))
        except (OSError, RuntimeError) as e:
            errors.append(str(src) + ': ' + str(e))
    if not errors:
        directories={Path(p) for p in data.get('created_dirs',[])} | {Path(op['destination']).parent for op in data['operations'] if op.get('created_dir')}
        for directory in directories:
            try:
                directory.rmdir()
                sync_directory(directory.parent)
            except OSError:
                pass  # Never remove a nonempty or externally changed folder.
    return errors
