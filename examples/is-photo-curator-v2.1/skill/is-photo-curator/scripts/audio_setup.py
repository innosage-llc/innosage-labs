"""Device-level progress shared by the optional installers and open workbenches."""
from contextlib import contextmanager

import journal
from platform_io import file_lock, is_link


def phase(home, component):
    """A phase is live only while the installer owns the lock. Never start a download."""
    record = home / (component + '-setup.json')
    lock = record.with_suffix('.lock')
    try:
        if is_link(record) or is_link(lock) or not record.is_file():
            return None
        value = journal.load(record)['phase']
        if value == 'failed':
            return value
        if value in ('installing', 'verifying') and lock.is_file():
            try:
                with file_lock(lock):
                    pass
            except BlockingIOError:
                return value
            return 'unverified'
    except (OSError, ValueError, KeyError, TypeError):
        return 'unverified'


@contextmanager
def track(home, component):
    record = home / (component + '-setup.json')
    lock = record.with_suffix('.lock')
    journal.check_parents(record)
    if is_link(record) or is_link(lock):
        raise ValueError('声音安装记录位置异常。')
    home.mkdir(parents=True, exist_ok=True, mode=0o700)
    with file_lock(lock):
        def update(value):
            journal.save(record, {'phase': value})
        update('installing')
        try:
            yield lambda: update('verifying')
        except Exception:
            update('failed')
            raise
        else:
            update('done')
