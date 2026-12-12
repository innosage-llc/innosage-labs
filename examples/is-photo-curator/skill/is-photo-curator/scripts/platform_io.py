"""Small platform-specific filesystem and process operations."""
from contextlib import contextmanager
from pathlib import Path as NativePath
import errno
import ntpath
import os
import subprocess
import sys
import time

WINDOWS = sys.platform == 'win32'
APP_PROTOCOL = 4
SHARED_ASSETS = f'assets-v{APP_PROTOCOL}'
STATE_FILENAME = f'scan-v{APP_PROTOCOL}.json'
KEEP_PHOTOS = '保留照片'
DISCARD_PHOTOS = '待删除照片'
DISCARD_VIDEOS = '待删除视频'
ARCHIVE_FOLDERS = frozenset({KEEP_PHOTOS, DISCARD_PHOTOS, DISCARD_VIDEOS, '截图', '独立视频', 'Live动态附件'})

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


def sync_directory(path):
    if WINDOWS:
        # The journal contents are flushed explicitly. Windows does not open directories
        # through Python's POSIX-style os.open for directory fsync.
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


def move_verified(source, destination, expected, digest):
    """Move on one volume without ever replacing the destination."""
    if destination.exists():
        if not source.is_file() or not os.path.samefile(source, destination):
            raise FileExistsError(destination)
    elif WINDOWS:
        # Windows os.rename fails if the destination exists or the volume differs.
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


def detached_options():
    if WINDOWS:
        return {'creationflags': subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP}
    return {'start_new_session': True}


def open_folder(path):
    if WINDOWS:
        os.startfile(path)
    else:
        subprocess.Popen(['/usr/bin/open', path])
