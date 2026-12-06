"""Translate reviewed choices into a recoverable move journal."""
from contextlib import contextmanager
import journal
from platform_io import file_lock, Path


@contextmanager
def exclusive(state_directory):
    with_lock = file_lock(Path(state_directory) / 'operation.lock')
    try:
        with_lock.__enter__()
    except BlockingIOError as error:
        raise RuntimeError('另一个整理或还原操作正在运行') from error
    try:
        yield
    finally:
        with_lock.__exit__(None, None, None)


def create_round(state, journal_path, progress=None):
    if state.get('status') != 'awaiting_visual_review':
        raise ValueError('扫描尚未完成')
    # The reconciliation planner chooses exact, pair-aware destinations after snapshotting.
    data = journal.new_round(journal_path, state['roots'], [], progress)
    original = {x['path']: x for x in data['inventory']}
    for item in state['items']:
        # Verify that files read for analysis have not changed before any move.
        if item.get('sha256') and original.get(item['path'], {}).get('sha256') != item['sha256']:
            raise RuntimeError('扫描后文件已改变：' + item['path'])
    return data


def archive(journal_path):
    journal.apply(journal_path)


def restore_and_verify(journal_path, progress=None):
    errors = journal.restore(journal_path, progress)
    if errors:
        return errors
    journal.sync_asset_manifest(journal_path)
    return journal.verify_inventory(journal_path, progress)
