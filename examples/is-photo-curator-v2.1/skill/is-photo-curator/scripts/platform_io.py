"""Small platform-specific filesystem and process operations for Photo Curator v2.1."""
from contextlib import contextmanager
from pathlib import Path as NativePath
import errno
import hashlib
import json
import re
import ntpath
import os
import subprocess
import sys
import tempfile
import time

WINDOWS = sys.platform == 'win32'
APP_PROTOCOL = 5
STORAGE_ROOT = '.photo-curator'
STORAGE_SLOT = 'v2.1'
RUNTIME = f'{STORAGE_ROOT}/{STORAGE_SLOT}'
LEGACY_V2_RUNTIME = '.photo-curator-v2'
V1_RUNTIME = STORAGE_ROOT
ROOT_MANIFEST = 'manifest.json'
SLOT_METADATA = 'storage.json'
ROOT_SCHEMA_VERSION = 1
SLOT_SCHEMA_VERSION = 1
RUNTIME_FAMILY = 'v2'
WRITER_VERSION = '2.1'
SHARED_ASSETS = f'assets-v{APP_PROTOCOL}'
STATE_FILENAME = f'scan-v{APP_PROTOCOL}.json'
CLEANUP_OUTBOX = '待清理'
TIDY_FOLDER = '截图与录屏'
KEEP_PHOTOS = '保留照片'
DISCARD_PHOTOS = '待删除照片'
DISCARD_VIDEOS = '待删除视频'
EXCERPT_FOLDER = '精选片段'
EXPORT_MARKER = '.photo-curator-excerpts'
ARCHIVE_FOLDERS = frozenset({
    CLEANUP_OUTBOX, TIDY_FOLDER,
    '保留', '待删除', KEEP_PHOTOS, DISCARD_PHOTOS, DISCARD_VIDEOS,
    '截图', '录屏', '独立视频', 'Live动态附件',
})

if WINDOWS:
    import ctypes
    import msvcrt
else:
    import fcntl

WINDOWS_PREFIX = r'\\?' + '\\'
WINDOWS_UNC_PREFIX = r'\\?\UNC' + '\\'


def extended_path(name):
    if name.startswith((WINDOWS_PREFIX, r'\\.' + '\\')):
        return name
    if name.startswith(r'\\'):
        return WINDOWS_UNC_PREFIX + name[2:]
    return WINDOWS_PREFIX + name


def display_path(name):
    if name.startswith(WINDOWS_UNC_PREFIX):
        return r'\\' + name[len(WINDOWS_UNC_PREFIX):]
    if name.startswith(WINDOWS_PREFIX):
        return name[len(WINDOWS_PREFIX):]
    return name


if WINDOWS:
    class Path(type(NativePath())):
        """Use extended Windows paths for I/O while preserving stable saved names."""

        def __fspath__(self):
            name = str(self)
            return extended_path(name) if len(name) >= 230 and ntpath.isabs(name) else name

        def resolve(self, strict=False):
            return Path(display_path(str(super().resolve(strict=strict))))
else:
    Path = NativePath


def walk(root, **options):
    start = extended_path(str(root)) if WINDOWS else root
    for name, dirs, files in os.walk(start, **options):
        yield (display_path(name) if WINDOWS else name), dirs, files


@contextmanager
def file_lock(path, wait=False):
    with Path(path).open('a+b', buffering=0) as lock:
        if WINDOWS:
            while True:
                lock.seek(0)
                try:
                    msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
                    break
                except OSError as error:
                    if error.errno not in (errno.EACCES, errno.EAGAIN, errno.EDEADLK):
                        raise
                    if not wait:
                        raise BlockingIOError from error
                    time.sleep(0.1)
        else:
            fcntl.flock(lock, fcntl.LOCK_EX | (0 if wait else fcntl.LOCK_NB))
        try:
            yield
        finally:
            if WINDOWS:
                lock.seek(0)
                msvcrt.locking(lock.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(lock, fcntl.LOCK_UN)


def is_link(path):
    return path.is_symlink() or (WINDOWS and hasattr(path, 'is_junction') and path.is_junction())


def workspace_root(runtime):
    """Resolve the user's media folder from a runtime slot (.photo-curator/<slot>) or legacy dir."""
    runtime = Path(runtime)
    if runtime.parent.name == STORAGE_ROOT:
        return runtime.parent.parent
    return runtime.parent


def storage_root(root):
    return Path(root) / STORAGE_ROOT


def slot_dir(root, slot=STORAGE_SLOT):
    return storage_root(root) / slot


def legacy_v2_dir(root):
    return Path(root) / LEGACY_V2_RUNTIME


def _is_positive_int(value):
    return type(value) is int and value >= 1


def _read_json_object(path, label):
    if is_link(path):
        raise RuntimeError(f'{label} 不能是符号链接。')
    if not path.is_file():
        raise RuntimeError(f'{label} 必须是常规文件。')
    try:
        data = json.loads(path.read_text(encoding='utf-8'))
    except (OSError, ValueError) as exc:
        raise RuntimeError(f'无法读取 {label}，请先检查本地存储元数据。') from exc
    if not isinstance(data, dict):
        raise RuntimeError(f'{label} 格式无效，应为 JSON 对象。')
    return data


def validate_storage_metadata(root, slot=STORAGE_SLOT):
    """Validate single-root .photo-curator/ manifest and slot metadata; reject incompatible future schemas loudly."""
    root = Path(root)
    sroot = storage_root(root)
    if is_link(sroot):
        raise RuntimeError(f'工具目录不能是符号链接：{STORAGE_ROOT}')
    if sroot.exists() and not sroot.is_dir():
        raise RuntimeError(f'工具目录位置被非目录文件占用：{STORAGE_ROOT}')

    manifest = None
    manifest_path = sroot / ROOT_MANIFEST
    if manifest_path.exists() or is_link(manifest_path):
        manifest = _read_json_object(manifest_path, f'{STORAGE_ROOT}/{ROOT_MANIFEST}')
        rver = manifest.get('root_schema_version')
        if not _is_positive_int(rver):
            raise RuntimeError(f'{STORAGE_ROOT}/{ROOT_MANIFEST} 缺少有效的 root_schema_version。')
        if rver > ROOT_SCHEMA_VERSION:
            raise RuntimeError(
                f'此文件夹的 {STORAGE_ROOT}/{ROOT_MANIFEST} 来自更新版本（root_schema_version={rver}），'
                f'当前 Photo Curator v2.1 最高支持 root_schema_version={ROOT_SCHEMA_VERSION}。'
                '请升级 Photo Curator 后重试，原件与现有记录未改动。'
            )
        slots = manifest.get('slots')
        if slots is not None:
            if not isinstance(slots, dict):
                raise RuntimeError(f'{STORAGE_ROOT}/{ROOT_MANIFEST} 的 slots 字段格式无效。')
            entry = slots.get(slot)
            if entry is not None:
                if not isinstance(entry, dict):
                    raise RuntimeError(f'{STORAGE_ROOT}/{ROOT_MANIFEST} 的 slots.{slot} 字段格式无效。')
                sver = entry.get('schema_version', SLOT_SCHEMA_VERSION)
                if not _is_positive_int(sver):
                    raise RuntimeError(f'{STORAGE_ROOT}/{ROOT_MANIFEST} 的 slots.{slot}.schema_version 无效。')
                if sver > SLOT_SCHEMA_VERSION:
                    raise RuntimeError(
                        f'此文件夹的 {STORAGE_ROOT}/{slot} 存储版本较新（schema_version={sver}），'
                        f'当前 Photo Curator v2.1 最高支持 schema_version={SLOT_SCHEMA_VERSION}。'
                        '请升级 Photo Curator 后重试，原件与现有记录未改动。'
                    )

    slot_meta = None
    slot_path = sroot / slot
    if is_link(slot_path):
        raise RuntimeError(f'工具子目录不能是符号链接：{STORAGE_ROOT}/{slot}')
    if slot_path.exists() and not slot_path.is_dir():
        raise RuntimeError(f'工具子目录位置被非目录文件占用：{STORAGE_ROOT}/{slot}')
    meta_path = slot_path / SLOT_METADATA
    if meta_path.exists() or is_link(meta_path):
        slot_meta = _read_json_object(meta_path, f'{STORAGE_ROOT}/{slot}/{SLOT_METADATA}')
        sver = slot_meta.get('schema_version')
        if not _is_positive_int(sver):
            raise RuntimeError(f'{STORAGE_ROOT}/{slot}/{SLOT_METADATA} 缺少有效的 schema_version。')
        if sver > SLOT_SCHEMA_VERSION:
            raise RuntimeError(
                f'此文件夹的 {STORAGE_ROOT}/{slot}/{SLOT_METADATA} 来自更新版本（schema_version={sver}），'
                f'当前 Photo Curator v2.1 最高支持 schema_version={SLOT_SCHEMA_VERSION}。'
                '请升级 Photo Curator 后重试，原件与现有记录未改动。'
            )
    return manifest, slot_meta


def ensure_storage_metadata(root, slot=STORAGE_SLOT, *, migrated_from=None):
    """Create or update .photo-curator/manifest.json and .photo-curator/<slot>/storage.json preserving additive fields and sibling slots."""
    root = Path(root)
    manifest, slot_meta = validate_storage_metadata(root, slot=slot)
    sroot = storage_root(root)
    slot_path = sroot / slot

    next_slot_meta = dict(slot_meta or {})
    next_slot_meta.update(
        schema_version=SLOT_SCHEMA_VERSION,
        slot=slot,
        runtime_family=RUNTIME_FAMILY,
        writer_version=WRITER_VERSION,
    )
    if migrated_from and not next_slot_meta.get('migrated_from'):
        next_slot_meta['migrated_from'] = migrated_from

    meta_path = slot_path / SLOT_METADATA
    if next_slot_meta != slot_meta or not meta_path.is_file():
        with staged_file(meta_path) as tmp:
            tmp.write_text(json.dumps(next_slot_meta, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')

    next_manifest = dict(manifest or {})
    existing_slots = dict(next_manifest.get('slots') or {})
    existing_entry = dict(existing_slots.get(slot) or {})
    existing_entry.update(
        schema_version=SLOT_SCHEMA_VERSION,
        runtime_family=RUNTIME_FAMILY,
        writer_version=WRITER_VERSION,
    )
    if next_slot_meta.get('migrated_from'):
        existing_entry['migrated_from'] = next_slot_meta['migrated_from']
    existing_slots[slot] = existing_entry
    next_manifest['root_schema_version'] = ROOT_SCHEMA_VERSION
    next_manifest['active_slot'] = slot
    next_manifest['slots'] = existing_slots

    manifest_path = sroot / ROOT_MANIFEST
    if next_manifest != manifest or not manifest_path.is_file():
        with staged_file(manifest_path) as tmp:
            tmp.write_text(json.dumps(next_manifest, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    return next_manifest, next_slot_meta


def active_v1_round(root):
    """Return a clear message if an un-restored legacy v1 filing round exists in this folder."""
    root = Path(root)
    launcher = '一键还原.cmd' if WINDOWS else '一键还原.command'
    warning = (f'此文件夹仍有旧版 Photo Curator (v1) 的未完成整理/归档记录。'
               f'为避免跨版本冲突，请先双击目录中的「{launcher}」（或在旧版工作台完成调整），再在 v2.1 中继续。')
    candidates = [
        root / V1_RUNTIME / 'scan-v4.json',
        root / V1_RUNTIME / 'scan-v3.json',
        root / V1_RUNTIME / 'scan.json',
        root / '.照片整理系统' / 'scan.json',
    ]
    for path in candidates:
        if is_link(path.parent) or is_link(path) or not path.is_file():
            continue
        try:
            data = json.loads(path.read_text(encoding='utf-8'))
        except (OSError, ValueError):
            continue
        if not isinstance(data, dict):
            continue
        status = data.get('status')
        if data.get('current_round') or status in ('organized', 'organizing', 'restoring', 'auditing', 'operation_failed'):
            return warning
    if ((root / '待删除').is_dir() and not is_link(root / '待删除')
            and any((root / name).is_file() and not is_link(root / name) for name in ('一键还原.command', '一键还原.cmd'))):
        return warning
    return None


def service_address(runtime):
    path = runtime / 'service.url'
    if is_link(path) or not path.is_file():
        raise ValueError('本机选片台地址不可用。')
    url = path.read_text('ascii').strip()
    match = re.fullmatch(r'http://127\.0\.0\.1:([0-9]{1,5})/[A-Za-z0-9_-]+/', url)
    if not match or not 0 < int(match[1]) < 65536:
        raise ValueError('本机选片台地址无效。')
    return url


def excerpt_receipt(directory, name):
    return directory / (hashlib.sha256(name.encode('utf-8')).hexdigest() + '.json')


def _safe_under(base, target):
    cur = target
    while cur != base:
        if is_link(cur):
            return False
        if cur == cur.parent:
            return False
        cur = cur.parent
    return not is_link(base)


def is_exported_excerpt(root, path):
    """Ignore only our completed renders. Never claim a user's whole directory."""
    runtime_dirs = (RUNTIME, LEGACY_V2_RUNTIME, V1_RUNTIME)
    if path.parent.parent == root / '精选集' and not is_link(path):
        for runtime_name in runtime_dirs:
            receipts = root / runtime_name / 'library-exports'
            name = path.relative_to(root).as_posix()
            record = excerpt_receipt(receipts, name)
            try:
                if not _safe_under(root, record) or not record.is_file():
                    continue
                info = path.stat()
                data = json.loads(record.read_text(encoding='utf-8'))
                if (isinstance(data, dict) and data.get('name') == name and
                        data.get('size') == info.st_size and data.get('mtime_ns') == info.st_mtime_ns):
                    return True
            except (OSError, ValueError):
                continue
        return False
    if path.parent == root or not re.fullmatch(r'.+_精选(?: \(\d+\))?\.mp4', path.name) or is_link(path):
        return False
    marker = path.parent / EXPORT_MARKER
    if marker.is_file() and not is_link(marker):
        return True
    if path.parent.name != EXCERPT_FOLDER:
        return False
    for runtime_name in runtime_dirs:
        receipts = path.parent.parent / runtime_name / 'video-exports'
        record = excerpt_receipt(receipts, path.name)
        try:
            if not _safe_under(path.parent.parent, record) or not record.is_file():
                continue
            data = json.loads(record.read_text(encoding='utf-8'))
            status = path.stat()
            if (isinstance(data, dict) and data.get('name') == path.name
                    and data.get('size') == status.st_size and data.get('mtime_ns') == status.st_mtime_ns):
                return True
        except (OSError, ValueError):
            continue
    return False


def sync_directory(path):
    if WINDOWS:
        return
    fd = os.open(path, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def hide_directory(path):
    if WINDOWS:
        kernel = ctypes.windll.kernel32
        name = os.fspath(path)
        attributes = kernel.GetFileAttributesW(name)
        if attributes != -1:
            kernel.SetFileAttributesW(name, attributes | 2)


def replace_file(source, destination):
    for attempt in range(8):
        try:
            os.replace(source, destination)
            return
        except PermissionError as error:
            if not WINDOWS or getattr(error, 'winerror', None) not in (5, 32, 33) or attempt == 7:
                raise
            time.sleep(0.04)


@contextmanager
def staged_file(destination):
    """Publish through a private sibling, leaving old partial writes untouched."""
    if is_link(destination):
        raise ValueError('写入位置不能是链接。')
    with tempfile.NamedTemporaryFile(dir=destination.parent, prefix='.pc-', delete=False) as file:
        temp = Path(file.name)
    try:
        yield temp
        replace_file(temp, destination)
    finally:
        temp.unlink(missing_ok=True)


def move_verified(source, destination, expected, digest):
    """Move on one volume without ever replacing the destination."""
    if destination.exists():
        if not source.is_file() or not os.path.samefile(source, destination):
            raise FileExistsError(destination)
    elif WINDOWS:
        os.rename(source, destination)
        if digest(destination) != expected:
            raise RuntimeError('移动后的文件内容与原始清单不一致：' + str(destination))
        return
    else:
        os.link(source, destination, follow_symlinks=False)
        sync_directory(destination.parent)
    if digest(destination) != expected:
        raise RuntimeError('移动后的文件内容与原始清单不一致：' + str(destination))
    os.unlink(source)
    sync_directory(source.parent)


def run_media_process(args, **options):
    """Keep FFmpeg and ffprobe off the Windows desktop, including worker threads."""
    if WINDOWS:
        options['creationflags'] = subprocess.CREATE_NO_WINDOW
    try:
        return subprocess.run(args, **options)
    except subprocess.CalledProcessError as error:
        if '-fps_mode' not in args or b"Unrecognized option 'fps_mode'" not in (error.stderr or b''):
            raise
        pos = args.index('-fps_mode')
        legacy = '0' if args[pos + 1] == 'passthrough' else args[pos + 1]
        return subprocess.run([*args[:pos], '-vsync', legacy, *args[pos + 2:]], **options)


def detached_options():
    if WINDOWS:
        return {'creationflags': subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP}
    return {'start_new_session': True}


def open_folder(path):
    if WINDOWS:
        os.startfile(path)
    else:
        subprocess.Popen(['/usr/bin/open', path])
