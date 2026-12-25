"""Non-locking cleanup for Photo Curator v2.

Kept photos, kept videos, held items (待复核), and unverified clips always stay in place.
Discarded items move either to OS Trash (default/recommended) or to a user-deletable
root outbox folder (`待清理/`). Deleting `待清理/` in Finder/Explorer is handled
gracefully without ever locking or crashing the workbench.
"""
import datetime as dt
import hashlib
import json
import os
import subprocess
import sys
import uuid

import journal
from platform_io import (
    CLEANUP_OUTBOX, LEGACY_V2_RUNTIME, STORAGE_ROOT, TIDY_FOLDER, WINDOWS, Path,
    active_v1_round, is_link, move_verified, workspace_root,
)
from video_screen import capture_marker

HISTORY_FILE = 'cleanup-history.json'


def _digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()


def _history_path(runtime):
    path = Path(runtime) / HISTORY_FILE
    if is_link(path):
        raise ValueError('清理历史记录不能是符号链接。')
    return path


def load_history(runtime):
    path = _history_path(runtime)
    if not path.is_file():
        return {'batches': []}
    try:
        data = journal.load(path)
        if isinstance(data, dict) and isinstance(data.get('batches'), list):
            return data
    except (OSError, ValueError):
        pass
    return {'batches': []}


def save_history(runtime, history):
    journal.save(_history_path(runtime), history)


def _video_effective(video_item):
    if not video_item:
        return 'review'
    if video_item.get('preview_unavailable'):
        return 'review'
    return (video_item.get('selection')
            or (video_item.get('visual_review') or {}).get('recommendation')
            or video_item.get('recommendation')
            or 'review')


def _is_screen_recording(item):
    if item.get('kind') != 'video' or item.get('paired_id'):
        return False
    tags = (item.get('video_metadata') or {}).get('tags') or {}
    return bool(capture_marker(Path(item['path']).name, tags))


def _unique_destination(folder, name):
    stem = Path(name).stem
    suffix = Path(name).suffix
    for index in range(1, 10001):
        candidate = folder / (name if index == 1 else f'{stem} ({index}){suffix}')
        if not candidate.exists() and not is_link(candidate):
            return candidate
    raise ValueError('目标目录同名文件过多，请先整理。')


def _send_to_os_trash(runtime, path):
    path = Path(path)
    journal.check_parents(path)
    if is_link(path) or not path.is_file():
        raise ValueError(f'无法移入废纸篓（文件缺失或不是普通文件）：{path.name}')
    if sys.platform == 'darwin':
        from workflow import build_helper
        helper = build_helper('trash', 'trash.swift')
        res = subprocess.run([os.fspath(helper), os.fspath(path)],
                             capture_output=True, text=True, timeout=60)
        if res.returncode != 0:
            raise RuntimeError(f'移入废纸篓失败（{path.name}）：{(res.stderr or "").strip()}')
        info = json.loads(res.stdout or '{}')
        return info.get('resulting') or ''
    if WINDOWS:
        script = (
            "$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName Microsoft.VisualBasic; "
            "[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile("
            "$env:PC_TRASH_TARGET, 'OnlyErrorDialogs', 'SendToRecycleBin')"
        )
        env = dict(os.environ, PC_TRASH_TARGET=os.fspath(path))
        res = subprocess.run(
            ['powershell', '-NoProfile', '-NonInteractive', '-Command', script],
            env=env, capture_output=True, text=True, timeout=60,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
        if res.returncode != 0 or path.exists():
            raise RuntimeError(f'移入回收站失败（{path.name}）：{(res.stderr or "").strip()}')
        return ''
    raise RuntimeError('当前系统不支持自动移入系统废纸篓，请选择「移入根目录待清理文件夹」。')


def plan(data, video_view=None, *, include_tidy=False):
    """Build a non-destructive preview of what cleanup will touch (and what stays in place)."""
    by_id = {i['id']: i for i in data.get('items', [])}
    v_by_id = {v['id']: v for v in (video_view or {}).get('items', [])}

    discard_entries = []
    tidy_entries = []
    seen_paths = set()
    kept_photos = 0
    kept_videos = 0
    held_count = 0
    unverified_count = 0
    screenshot_count = 0
    screen_video_count = 0
    discard_primary_count = 0
    discard_sidecar_count = 0

    def append_sidecars(owner):
        nonlocal discard_sidecar_count
        for sid in owner.get('sidecar_ids') or ():
            sc = by_id.get(sid)
            if not sc or sc.get('cleared') or sc.get('kind') != 'sidecar' or sc.get('sidecar_for') != owner['id']:
                continue
            sp = Path(sc['path'])
            if str(sp) not in seen_paths:
                seen_paths.add(str(sp))
                discard_sidecar_count += 1
                discard_entries.append({
                    'id': sc['id'], 'path': str(sp), 'name': sp.name,
                    'size': sc.get('size', 0), 'sha256': sc.get('sha256'),
                    'role': 'sidecar', 'paired_owner_id': owner['id'],
                })

    for item in data.get('items', []):
        if item.get('cleared'):
            continue
        kind = item.get('kind')
        path = Path(item['path'])
        if kind == 'photo':
            if item.get('user_hold'):
                held_count += 1
                continue
            if item.get('error'):
                held_count += 1
                continue
            if item.get('selection') is False:
                discard_primary_count += 1
                if str(path) not in seen_paths:
                    seen_paths.add(str(path))
                    discard_entries.append({
                        'id': item['id'], 'path': str(path), 'name': path.name,
                        'size': item.get('size', 0), 'sha256': item.get('sha256'),
                        'role': 'photo',
                    })
                pair = by_id.get(item.get('paired_id'))
                if pair and not pair.get('cleared') and pair.get('kind') == 'live_attachment' and pair.get('paired_id') == item['id']:
                    pp = Path(pair['path'])
                    if str(pp) not in seen_paths:
                        seen_paths.add(str(pp))
                        discard_entries.append({
                            'id': pair['id'], 'path': str(pp), 'name': pp.name,
                            'size': pair.get('size', 0), 'sha256': pair.get('sha256'),
                            'role': 'live_attachment', 'paired_photo_id': item['id'],
                        })
                append_sidecars(item)
            else:
                kept_photos += 1
                # Kept photo with static-only Live mode discards ONLY the .mov attachment!
                if item.get('live_mode') == 'static' and item.get('paired_id'):
                    pair = by_id.get(item['paired_id'])
                    if pair and not pair.get('cleared') and pair.get('kind') == 'live_attachment' and pair.get('paired_id') == item['id']:
                        pp = Path(pair['path'])
                        if str(pp) not in seen_paths:
                            seen_paths.add(str(pp))
                            discard_entries.append({
                                'id': pair['id'], 'path': str(pp), 'name': pp.name,
                                'size': pair.get('size', 0), 'sha256': pair.get('sha256'),
                                'role': 'live_static_attachment', 'paired_photo_id': item['id'],
                            })
        elif kind == 'video' and not item.get('paired_id'):
            v = v_by_id.get(item['id'])
            eff = _video_effective(v) if v else 'review'
            is_screen = _is_screen_recording(item)
            if eff == 'discard':
                discard_primary_count += 1
                if str(path) not in seen_paths:
                    seen_paths.add(str(path))
                    discard_entries.append({
                        'id': item['id'], 'path': str(path), 'name': path.name,
                        'size': item.get('size', 0), 'sha256': item.get('sha256'),
                        'role': 'video',
                    })
                append_sidecars(item)
            elif is_screen:
                screen_video_count += 1
                if include_tidy and str(path) not in seen_paths:
                    seen_paths.add(str(path))
                    tidy_entries.append({
                        'id': item['id'], 'path': str(path), 'name': path.name,
                        'size': item.get('size', 0), 'sha256': item.get('sha256'),
                        'role': 'screen_recording',
                    })
            elif eff == 'keep':
                kept_videos += 1
            else:
                held_count += 1
        elif kind == 'screenshot':
            screenshot_count += 1
            if include_tidy and str(path) not in seen_paths:
                seen_paths.add(str(path))
                tidy_entries.append({
                    'id': item['id'], 'path': str(path), 'name': path.name,
                    'size': item.get('size', 0), 'sha256': item.get('sha256'),
                    'role': 'screenshot',
                })
        elif kind == 'video_unverified':
            unverified_count += 1

    discard_bytes = sum(e['size'] for e in discard_entries)
    tidy_bytes = sum(e['size'] for e in tidy_entries)
    token = _digest({
        'discard': [(e['id'], e['path'], e['sha256'], e['role']) for e in discard_entries],
        'stills': [by_id[e['paired_photo_id']].get('live_still') for e in discard_entries
                   if e['role'] == 'live_static_attachment'],
        'tidy': [(e['id'], e['path'], e['sha256'], e['role']) for e in tidy_entries],
        'include_tidy': bool(include_tidy),
    })
    return {
        'token': token,
        'discard_entries': discard_entries,
        'tidy_entries': tidy_entries,
        'discard_primary_count': discard_primary_count,
        'discard_file_count': len(discard_entries),
        'discard_sidecar_count': discard_sidecar_count,
        'discard_bytes': discard_bytes,
        'tidy_count': len(tidy_entries),
        'tidy_bytes': tidy_bytes,
        'screenshot_count': screenshot_count,
        'screen_video_count': screen_video_count,
        'kept_photos': kept_photos,
        'kept_videos': kept_videos,
        'kept_total': kept_photos + kept_videos,
        'held_count': held_count,
        'unverified_count': unverified_count,
    }


def undo_status(runtime):
    """Report whether the most recent cleanup batch has restorable files on disk."""
    history = load_history(runtime)
    for batch in reversed(history.get('batches', [])):
        if batch.get('undone'):
            continue
        restorable = []
        missing_in_outbox = 0
        for rec in batch.get('records', []):
            if rec.get('action') != 'move':
                continue
            dest = Path(rec['destination'])
            if not is_link(dest) and dest.is_file():
                restorable.append(rec)
            else:
                missing_in_outbox += 1
        if restorable:
            return {
                'available': True,
                'batch_id': batch['id'],
                'restorable_count': len(restorable),
                'missing_count': missing_in_outbox,
                'mode': batch.get('mode'),
                'at': batch.get('at'),
            }
    return {'available': False, 'restorable_count': 0, 'missing_count': 0}


def reconcile_outbox(runtime, data):
    """Gracefully reflect user-deleted outbox files without ever crashing or locking."""
    changed = False
    outbox_deleted_count = 0
    for item in data.get('items', []):
        cleared = item.get('cleared')
        if not isinstance(cleared, dict):
            continue
        if cleared.get('mode') == 'folder' and cleared.get('destination'):
            dest = Path(cleared['destination'])
            exists = not is_link(dest) and dest.is_file()
            if not exists:
                outbox_deleted_count += 1
                if not cleared.get('deleted_by_user'):
                    cleared['deleted_by_user'] = True
                    changed = True
    return {
        'changed': changed,
        'outbox_deleted_count': outbox_deleted_count,
        'undo': undo_status(runtime),
    }


def _verify_entry(root, entry):
    src = Path(entry['path'])
    journal.check_parents(src)
    if (not src.is_relative_to(root) or '..' in src.parts or is_link(src) or not src.is_file()
            or set(src.relative_to(root).parts) & {STORAGE_ROOT, LEGACY_V2_RUNTIME}):
        raise ValueError(f'文件缺失或不在当前文件夹内：{entry["name"]}')
    expected = entry.get('sha256')
    actual = journal.digest(src)
    if expected and actual != expected:
        raise ValueError(f'文件内容已变化，为保护安全已停止清理：{entry["name"]}')
    return src, actual


def execute(runtime, data, video_view=None, *, mode='trash', include_tidy=False, token=None, trash_fn=None):
    """Execute non-locking cleanup: keep keepers in place, move discards to OS Trash or 待清理/."""
    runtime = Path(runtime)
    root = workspace_root(runtime).resolve(strict=True)
    v1_guard = active_v1_round(root)
    if v1_guard:
        raise RuntimeError(v1_guard)
    if mode not in ('trash', 'folder'):
        raise ValueError('请选择移入系统废纸篓或根目录「待清理」文件夹。')
    if data.get('status') not in ('awaiting_visual_review', 'adjusting'):
        raise ValueError('当前状态不可执行清理，请等待扫描完成。')

    current = plan(data, video_view, include_tidy=include_tidy)
    if token is not None and token != current['token']:
        raise ValueError('选片状态已更新，请重新核对清理摘要。')
    if not current['discard_entries'] and not current['tidy_entries']:
        raise ValueError('目前没有需要清理或整理的素材。')

    # Pre-verify every target before mutating any file on disk.
    verified_discard = [(*_verify_entry(root, e), e) for e in current['discard_entries']]
    verified_tidy = [(*_verify_entry(root, e), e) for e in current['tidy_entries']]

    photos = {i['id']:i for i in data['items']}
    for _, digest, entry in verified_discard:
        if entry.get('role') == 'live_static_attachment':
            photo = photos[entry['paired_photo_id']]
            if photo.get('live_still'):
                import library_export
                library_export.protect_still(photo, digest)

    outbox_dir = root / CLEANUP_OUTBOX
    tidy_dir = root / TIDY_FOLDER
    if mode == 'folder' and verified_discard:
        journal.check_parents(outbox_dir)
        if is_link(outbox_dir):
            raise ValueError(f'「{CLEANUP_OUTBOX}」不能是符号链接。')
        outbox_dir.mkdir(exist_ok=True)
    if verified_tidy:
        journal.check_parents(tidy_dir)
        if is_link(tidy_dir):
            raise ValueError(f'「{TIDY_FOLDER}」不能是符号链接。')
        tidy_dir.mkdir(exist_ok=True)

    now_iso = dt.datetime.now(dt.timezone.utc).isoformat()
    batch_id = uuid.uuid4().hex[:12]
    by_id = {i['id']: i for i in data.get('items', [])}
    records = []
    trashed_count = 0
    moved_outbox_count = 0
    moved_tidy_count = 0
    freed_bytes = 0

    for src, sha, entry in verified_discard:
        item = by_id.get(entry['id'])
        if mode == 'trash':
            resulting = (trash_fn(src) if trash_fn else _send_to_os_trash(runtime, src)) or ''
            trashed_count += 1
            freed_bytes += entry['size']
            records.append({
                'id': entry['id'], 'role': entry['role'], 'action': 'trash',
                'source': str(src), 'resulting': str(resulting),
                'sha256': sha, 'size': entry['size'],
            })
            if item is not None:
                item['cleared'] = {
                    'mode': 'trash', 'batch_id': batch_id, 'at': now_iso,
                    'role': entry['role'], 'bytes': entry['size'],
                }
        else:
            dest = _unique_destination(outbox_dir, src.name)
            move_verified(src, dest, sha, journal.digest)
            moved_outbox_count += 1
            freed_bytes += entry['size']
            records.append({
                'id': entry['id'], 'role': entry['role'], 'action': 'move',
                'bucket': CLEANUP_OUTBOX, 'source': str(src), 'destination': str(dest),
                'sha256': sha, 'size': entry['size'],
            })
            if item is not None:
                item['cleared'] = {
                    'mode': 'folder', 'batch_id': batch_id, 'at': now_iso,
                    'role': entry['role'], 'destination': str(dest), 'bytes': entry['size'],
                }

    for src, sha, entry in verified_tidy:
        item = by_id.get(entry['id'])
        dest = _unique_destination(tidy_dir, src.name)
        move_verified(src, dest, sha, journal.digest)
        moved_tidy_count += 1
        records.append({
            'id': entry['id'], 'role': entry['role'], 'action': 'move',
            'bucket': TIDY_FOLDER, 'source': str(src), 'destination': str(dest),
            'sha256': sha, 'size': entry['size'],
        })
        if item is not None:
            item['cleared'] = {
                'mode': 'tidy', 'batch_id': batch_id, 'at': now_iso,
                'role': entry['role'], 'destination': str(dest), 'bytes': entry['size'],
            }

    history = load_history(runtime)
    history['batches'].append({
        'id': batch_id,
        'at': now_iso,
        'mode': mode,
        'include_tidy': bool(include_tidy),
        'records': records,
        'undone': False,
    })
    save_history(runtime, history)

    # Keep workspace editable — NEVER lock into 'organized'!
    data['last_cleanup'] = {
        'batch_id': batch_id,
        'at': now_iso,
        'mode': mode,
        'trashed_count': trashed_count,
        'moved_outbox_count': moved_outbox_count,
        'moved_tidy_count': moved_tidy_count,
        'freed_bytes': freed_bytes,
    }
    return {
        'ok': True,
        'batch_id': batch_id,
        'mode': mode,
        'trashed_count': trashed_count,
        'moved_outbox_count': moved_outbox_count,
        'moved_tidy_count': moved_tidy_count,
        'total_discarded': trashed_count + moved_outbox_count,
        'freed_bytes': freed_bytes,
        'outbox_path': str(outbox_dir) if moved_outbox_count else '',
        'tidy_path': str(tidy_dir) if moved_tidy_count else '',
        'undo': undo_status(runtime),
    }


def undo_last(runtime, data):
    """Restore files still on disk from the latest folder-outbox / tidy cleanup batch."""
    runtime = Path(runtime)
    root = workspace_root(runtime).resolve(strict=True)
    history = load_history(runtime)
    target_batch = None
    for batch in reversed(history.get('batches', [])):
        if batch.get('undone'):
            continue
        if any(r.get('action') == 'move' and not is_link(Path(r['destination'])) and Path(r['destination']).is_file()
               for r in batch.get('records', [])):
            target_batch = batch
            break
    if not target_batch:
        raise ValueError('没有可撤销的文件夹移动记录（已移入系统废纸篓的文件可在废纸篓中点击「放回原处」）。')

    by_id = {i['id']: i for i in data.get('items', [])}
    restored = 0
    skipped_missing = 0
    skipped_occupied = 0
    touched_dirs = set()

    for rec in reversed(target_batch.get('records', [])):
        if rec.get('action') != 'move':
            continue
        dest = Path(rec['destination'])
        src = Path(rec['source'])
        if is_link(dest) or not dest.is_file():
            skipped_missing += 1
            continue
        journal.check_parents(src)
        if not src.is_relative_to(root) or '..' in src.parts or src.exists() or is_link(src):
            skipped_occupied += 1
            continue
        src.parent.mkdir(parents=True, exist_ok=True)
        move_verified(dest, src, rec['sha256'], journal.digest)
        touched_dirs.add(dest.parent)
        item = by_id.get(rec['id'])
        if item is not None:
            item.pop('cleared', None)
        restored += 1

    for folder in touched_dirs:
        try:
            if folder.is_dir() and not is_link(folder) and not any(folder.iterdir()):
                folder.rmdir()
        except OSError:
            pass

    target_batch['undone'] = True
    target_batch['undone_at'] = dt.datetime.now(dt.timezone.utc).isoformat()
    save_history(runtime, history)
    return {
        'ok': True,
        'batch_id': target_batch['id'],
        'restored': restored,
        'skipped_missing': skipped_missing,
        'skipped_occupied': skipped_occupied,
        'undo': undo_status(runtime),
    }
