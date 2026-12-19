"""Translate reviewed choices into a recoverable move journal."""
from contextlib import contextmanager
import journal
from platform_io import file_lock, Path


@contextmanager
def exclusive(state_directory, *, wait=False, recovering=False):
    with_lock = file_lock(Path(state_directory) / 'operation.lock', wait=wait)
    try:
        with_lock.__enter__()
    except BlockingIOError as error:
        raise RuntimeError('另一个整理或还原操作正在运行') from error
    try:
        if not recovering and (Path(state_directory)/'review-transition.json').exists():
            raise RuntimeError('上次重置中断，请在帮助中恢复。')
        yield
    finally:
        with_lock.__exit__(None, None, None)


def source_digests(state):
    return {item['path']: item['sha256'] for item in state['items'] if item.get('sha256')}


def create_round(state, journal_path, progress=None):
    if state.get('status') != 'awaiting_visual_review':
        raise ValueError('扫描尚未完成')
    # The reconciliation planner chooses exact, pair-aware destinations after snapshotting.
    return journal.new_round(journal_path, state['roots'], [], progress, expected=source_digests(state))


def verify_round_sources(state, journal_path):
    data = journal.load(journal_path)
    journal.check_source_digests({item['path']: item for item in data['inventory']}, source_digests(state))


def archive(journal_path):
    journal.apply(journal_path)


def restore_and_verify(journal_path, progress=None):
    errors = journal.restore(journal_path, progress)
    if errors:
        return errors
    journal.sync_asset_manifest(journal_path)
    return journal.verify_inventory(journal_path, progress)
