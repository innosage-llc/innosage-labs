"""Set up a self-contained local runtime for Photo Curator v2.1."""
import argparse
import contextlib
import hashlib
import importlib.util
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import webbrowser

if __name__ == '__main__':
    # A pasted invocation without -B must not add files to the managed install.
    sys.dont_write_bytecode = True

import curation_control as control
import curation_diagnostics as diagnostics
import journal
import review_usage
import scan_issue
import fresh_review
from platform_io import (
    APP_PROTOCOL, LEGACY_V2_RUNTIME, RUNTIME, SHARED_ASSETS, SLOT_METADATA,
    STATE_FILENAME, STORAGE_ROOT, STORAGE_SLOT, WINDOWS,
    Path, active_v1_round, detached_options, ensure_storage_metadata, file_lock,
    hide_directory, is_link, legacy_v2_dir, service_address, slot_dir,
    staged_file, storage_root, validate_storage_metadata, workspace_root,
)

PACKAGE = Path(__file__).resolve().parents[1]
MODULES = (
    'host_usage.py', 'review_work.py', 'review_efficiency.py', 'review_usage.py', 'codex_review_usage.py', 'review_sheets.py', 'fresh_review.py', 'review_help.py',
    'curation_control.py', 'curation_batch.py', 'curation_diagnostics.py', 'scan_issue.py',
    'curation.py', 'video_progress.py', 'video_jobs.py', 'library_export.py',
    'preview_media.py', 'event_desk.py', 'app_v2.py', 'highlights.py', 'event_movie.py',
    'movie_brief.py', 'movie_assist.py', 'movie_score.py', 'movie_styles.py',
    'feedback.py', 'feedback_evidence.py', 'scan.py', 'merge_review.py', 'live_preview.py',
    'journal.py', 'operations.py', 'cleanup.py', 'preview.swift', 'trash.swift',
    'grids.swift', 'movie_cover.swift',
    'video_context.py', 'video_waveform.py', 'video_screen.py', 'screen_ocr.ps1', 'screen_ocr.swift',
    'video_detail.py', 'video_ambience.py', 'video_speech.py', 'qwen_local.py', 'audio_setup.py',
    'video_previews.py', 'video_analysis.py', 'video_segments.py', 'video_people.swift',
    'video_grids.py', 'video_review.py', 'video_export.py', 'workflow.py',
    'live_covers.py', 'platform_io.py', 'portable_images.py', 'burst_gif.py', 'asset_manifest.py',
)
ASSETS = (
    'icon.svg', 'innosage-mark.png', 'workbench.html', 'workbench.css', 'workbench.js', 'audio-pass.js', 'sound-panel.js', 'sound-example.wav',
    'review-help.js', 'diagnostics.js', 'activity.js', 'activity.css', 'curation.html',
    'next-video.js', 'next-video.css', 'highlights.js', 'highlights.css',
    'feedback-picker.js', 'feedback-picker.css', 'feedback.js', 'feedback.css',
)
LAUNCHERS = {'选片台': 'app_v2.py'}
MENU = {'1': ('unified', 'all')}
_LAST_SERVER_PID = {}


_MIGRATION_STATE_MARKERS = (
    STATE_FILENAME, 'video-review.json', 'event-map.json', 'event-progress.json',
    'audio-preference.json', 'curation-progress.json', 'review-before.json',
)
_MIGRATION_SKIP_FILES = frozenset({
    'service.url', 'service.log', 'upgrade.request', 'package.revision', 'pause-request.json',
    'preview', 'grids-tool', 'trash-tool', 'movie-cover', 'video-people', 'screen-ocr',
    SLOT_METADATA,
})
_MIGRATION_LOCK_FILES = (
    f'server-v{APP_PROTOCOL}.lock', 'curation.lock', 'operation.lock',
    'media-warm.lock', 'video-prepare.lock', 'video-context.lock', 'startup.lock',
    'event-inventory.lock', 'video-grids.lock', 'video-export.lock',
)


def _rewrite_runtime_paths(value, old_prefix, new_prefix):
    """Rewrite embedded absolute paths inside adopted runtime JSON from .photo-curator-v2 to .photo-curator/v2.1."""
    if isinstance(value, str):
        old_posix = old_prefix.replace('\\', '/')
        new_posix = new_prefix.replace('\\', '/')
        if value == old_prefix:
            return new_prefix
        if value.startswith(old_prefix + os.sep):
            return new_prefix + value[len(old_prefix):]
        if WINDOWS and value == old_posix:
            return new_posix
        if WINDOWS and value.startswith(old_posix + '/'):
            return new_posix + value[len(old_posix):]
        return value
    if isinstance(value, list):
        return [_rewrite_runtime_paths(v, old_prefix, new_prefix) for v in value]
    if isinstance(value, dict):
        return {k: _rewrite_runtime_paths(v, old_prefix, new_prefix) for k, v in value.items()}
    return value


def _check_legacy_locks_idle(legacy):
    names = sorted({
        *_MIGRATION_LOCK_FILES,
        *(entry.name for entry in legacy.iterdir() if entry.name.endswith('.lock')),
    })
    for name in names:
        lock_path = legacy / name
        if is_link(lock_path):
            raise RuntimeError(f'旧版工作目录包含符号链接：{LEGACY_V2_RUNTIME}/{name}')
        if not lock_path.is_file():
            continue
        try:
            with file_lock(lock_path, wait=False):
                pass
        except BlockingIOError as error:
            raise RuntimeError(
                f'检测到旧版 {LEGACY_V2_RUNTIME} 选片台仍在运行，请先退出旧版服务后再切换到 v2.1。'
            ) from error


def _copy_legacy_file(entry, dest, old_prefix, new_prefix):
    shutil.copy2(entry, dest)
    if entry.name.endswith('.json'):
        try:
            parsed = json.loads(dest.read_text(encoding='utf-8'))
        except (OSError, ValueError):
            return
        rewritten = _rewrite_runtime_paths(parsed, old_prefix, new_prefix)
        if rewritten != parsed:
            st = entry.stat()
            dest.write_text(json.dumps(rewritten, ensure_ascii=False), encoding='utf-8')
            os.utime(dest, ns=(st.st_atime_ns, st.st_mtime_ns))


def _copy_legacy_tree(src, dst, old_prefix, new_prefix):
    for entry in sorted(src.iterdir(), key=lambda p: p.name):
        if is_link(entry):
            raise RuntimeError(f'旧版工作目录包含不支持的符号链接：{entry.name}')
        if entry.name.endswith('.lock'):
            continue
        target = dst / entry.name
        if entry.is_dir():
            target.mkdir(mode=0o700, exist_ok=True)
            _copy_legacy_tree(entry, target, old_prefix, new_prefix)
        elif entry.is_file():
            _copy_legacy_file(entry, target, old_prefix, new_prefix)


def _adopt_legacy_v2(root, target):
    """Atomically and non-destructively copy compatible state from .photo-curator-v2/ into .photo-curator/v2.1/."""
    legacy = legacy_v2_dir(root)
    if is_link(legacy) or not legacy.is_dir():
        return False
    if not any((legacy / name).exists() and not is_link(legacy / name) for name in _MIGRATION_STATE_MARKERS):
        return False
    _check_legacy_locks_idle(legacy)

    sroot = storage_root(root)
    staging = Path(tempfile.mkdtemp(prefix='.adopt-v2-', dir=sroot))
    old_prefix = str(legacy)
    new_prefix = str(target)
    try:
        for entry in sorted(legacy.iterdir(), key=lambda p: p.name):
            name = entry.name
            if is_link(entry):
                raise RuntimeError(f'旧版工作目录包含不支持的符号链接：{LEGACY_V2_RUNTIME}/{name}')
            if (name in _MIGRATION_SKIP_FILES or name.endswith(('.lock', '.py', '.swift', '.ps1', '.pyc', '.pyo'))
                    or name.startswith('assets-v') or name == '__pycache__'):
                continue
            dest = staging / name
            if entry.is_dir():
                dest.mkdir(mode=0o700, exist_ok=True)
                _copy_legacy_tree(entry, dest, old_prefix, new_prefix)
            elif entry.is_file():
                _copy_legacy_file(entry, dest, old_prefix, new_prefix)
        for sub in (SHARED_ASSETS, 'previews'):
            (staging / sub).mkdir(exist_ok=True)
        os.replace(staging, target)
    except Exception:
        shutil.rmtree(staging, ignore_errors=True)
        raise
    return True


def runtime_for(root, *, create=True):
    if sys.platform not in ('darwin', 'win32'):
        raise RuntimeError('请在已经选好照片文件夹的 macOS 或 Windows 电脑上启动。')
    root = root.resolve(strict=True)
    if not root.is_dir() or root in (root.parent, Path.home()):
        raise RuntimeError('请将要整理的照片文件夹设为工作区。')
    validate_storage_metadata(root, slot=STORAGE_SLOT)
    sroot = storage_root(root)
    runtime = slot_dir(root, STORAGE_SLOT)
    if not create:
        return runtime
    v1_guard = active_v1_round(root)
    if v1_guard and not (runtime / STATE_FILENAME).exists():
        raise RuntimeError(v1_guard)
    sroot.mkdir(mode=0o700, exist_ok=True)
    hide_directory(sroot)
    with file_lock(sroot / 'storage.lock', wait=True):
        validate_storage_metadata(root, slot=STORAGE_SLOT)
        migrated_from = None
        if not runtime.exists():
            if _adopt_legacy_v2(root, runtime):
                migrated_from = LEGACY_V2_RUNTIME
            else:
                runtime.mkdir(mode=0o700, exist_ok=True)
        for name in (SHARED_ASSETS, 'previews'):
            path = runtime / name
            if is_link(path):
                raise RuntimeError('工具子目录不能是符号链接。')
            path.mkdir(exist_ok=True)
        ensure_storage_metadata(root, slot=STORAGE_SLOT, migrated_from=migrated_from)
    return runtime


UPGRADE_WAIT = ('选片台服务仍在运行，版本不同或暂时无法核实。请先退出这个文件夹的旧选片台服务后再打开。'
                '仅关闭网页不会停止后台服务。')


def _can_list_root(root):
    """O(1) preflight check for root directory listing permission."""
    try:
        with os.scandir(root):
            return None
    except OSError as exc:
        return scan_issue.problem('list_directory', 'root', exc.errno)


def _record_preflight_scan_failure(runtime, issue, expected=None):
    """Persist a privacy-safe preflight scan_issue without spawning app_v2.py or touching scan-v5.json."""
    clean_issue = scan_issue.clean(issue)
    if not clean_issue or not runtime.is_dir():
        return
    try:
        with file_lock(runtime / 'curation.lock'):
            prior = control.snapshot(runtime)
            takeover = os.environ.get('PC_TAKE_OVER') == '1'
            if ((expected and expected != prior.get('run')) or prior.get('clearing')
                    or prior.get('review_schema', 1) > 2
                    or (runtime/'review-transition.json').exists()):
                return
            if prior and takeover:
                # This denial precedes the worker. Fence the old chat just as
                # the worker would, retaining the run, claim and ledger.
                control.authorize(prior, takeover=True, runtime=runtime)
            elif prior:
                if control.is_superseded(prior):
                    return
                if (prior.get('status') != 'ready'
                        and control.has_saved_progress(prior)
                        and control.checkpoint_info(prior)['owner'] == 'other'):
                    return
            if not prior:
                prior = dict(
                    run=secrets.token_hex(12),
                    started=time.time(),
                    scope='all',
                    desk='unified',
                    audio=control.audio_enabled(runtime),
                    counts={},
                    rows={},
                    folder=workspace_root(runtime).name,
                )
                owner = control.reviewer(prior)
                if owner:
                    prior['review_owner'] = owner
                    prior['owner_epoch'] = 1
            if prior.get('status') == 'ready':
                prior['scan_after_ready'] = True
                prior.pop('review_owner', None)
            prior.pop('verification', None)
            prior.setdefault('rows', {})
            prior['rows']['scan'] = dict(label='检查素材', done=None, total=None, status='error', note='', failed=1)
            prior.update(status='blocked', scan_issue=clean_issue, updated=time.time(), review_schema=2)
            # An unsuccessful probe neither deploys nor validates a new build.
            if not prior.get('skill_revision') and os.environ.get('PC_SKILL_REVISION'):
                prior['skill_revision'] = os.environ['PC_SKILL_REVISION']
            journal.save(runtime / 'curation-progress.json', prior)
            try:
                diagnostics.append(
                    runtime, prior, phase='scan', outcome='error', scan_origin='launcher',
                    scan_code=clean_issue['code'], operation=clean_issue['operation'],
                    scope=clean_issue['scope'], errno=clean_issue['errno'],
                )
            except OSError:
                pass
    except (BlockingIOError, OSError, ValueError):
        pass


def _service_health(runtime, expected_revision=None):
    try:
        url = service_address(runtime)
        with urllib.request.urlopen(url + 'health', timeout=0.5) as response:
            health = json.load(response)
            if health.get('workspace') == str(workspace_root(runtime)) and health.get('protocol') == APP_PROTOCOL:
                expected = expected_revision or revision()
                if health.get('revision') != expected or (runtime / 'package.revision').read_text() != expected:
                    raise RuntimeError(UPGRADE_WAIT)
                return url, health
    except (OSError, ValueError, urllib.error.URLError):
        pass
    return None, None


def service_url(runtime, expected_revision=None):
    return _service_health(runtime, expected_revision)[0]


def actual_revision(runtime):
    digest = hashlib.sha256()
    for folder, names in ((runtime,MODULES),(runtime/SHARED_ASSETS,ASSETS)):
        if is_link(folder):
            return None
        for name in names:
            path = folder/name
            if is_link(path) or not path.is_file():
                return None
            digest.update(path.read_bytes())
    return digest.hexdigest()


def build_status(runtime):
    expected = revision()
    stamp = runtime/'package.revision'
    deployed = stamp.read_text().strip() if not is_link(stamp) and stamp.is_file() and stamp.stat().st_size<=128 else None
    if deployed and (len(deployed)!=64 or any(c not in '0123456789abcdef' for c in deployed)):
        deployed = None
    actual = actual_revision(runtime)
    reasons = []
    if deployed!=expected:
        reasons.append('stamp')
    if actual!=expected:
        reasons.append('files')
    return dict(expected=expected, deployed=deployed, actual=actual, reasons=reasons)


def active_review(state):
    if os.environ.get('PC_TAKE_OVER') == '1':
        return False
    info = control.checkpoint_info(state)
    if info['owner'] == 'same':
        return False
    return bool(state.get('review_owner') and control.has_saved_progress(state)
                and (state.get('status') in ('review', 'checking') or state.get('claim')))


def idle_upgrade(runtime, *, allow_unreadable_server=False):
    # The service checks an instance-specific request between requests, with
    # no running handlers. Never kill a process or trust a PID from disk.
    state = control.snapshot(runtime)
    requested = False
    try:
        with urllib.request.urlopen(service_address(runtime)+'health',timeout=1) as response:
            health = json.load(response)
        if not allow_unreadable_server and health.get('root_readable') is not False and active_review(state):
            raise RuntimeError(UPGRADE_WAIT)
        key = health.get('upgrade_key')
        if (not isinstance(key,str) or not key.isalnum() or health.get('workspace')!=str(workspace_root(runtime))
                or health.get('protocol')!=APP_PROTOCOL):
            raise RuntimeError(UPGRADE_WAIT)
        with staged_file(runtime/'upgrade.request') as tmp:
            tmp.write_text(key)
        requested = True
        for _ in range(40):
            try:
                with file_lock(runtime / f'server-v{APP_PROTOCOL}.lock'):
                    return
            except BlockingIOError:
                time.sleep(.05)
    except (OSError,ValueError):
        pass
    finally:
        if requested:
            (runtime/'upgrade.request').unlink(missing_ok=True)
    raise RuntimeError(UPGRADE_WAIT)


def _launcher_content(command, runtime_dir, *, windows=WINDOWS):
    if windows:
        win_runtime = runtime_dir.replace('/', '\\')
        return (
            f'@echo off\nsetlocal\ncd /d "%~dp0{win_runtime}" || exit /b 1\n'
            'set "KIT=%LOCALAPPDATA%\\PhotoCurator\\v2"\n'
            'set "PATH=%KIT%\\media;%PATH%"\nset "PY=python"\n'
            'if exist "%KIT%\\python\\python.exe" set "PY=%KIT%\\python\\python.exe"\n'
            f'"%PY%" -X utf8 {command}\nif errorlevel 1 pause\n'
        )
    return (
        '#!/bin/sh\n'
        f'cd "$(dirname "$0")/{runtime_dir}" || exit 1\n'
        'export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"\n'
        f'exec /usr/bin/python3 {command}\n'
    )


def _is_unmodified_legacy_v2_launcher(content, command, *, windows=WINDOWS):
    return content.replace('\r\n', '\n') == _launcher_content(command, LEGACY_V2_RUNTIME, windows=windows)


def deploy(runtime):
    root = workspace_root(runtime)
    v1_guard = active_v1_round(root)
    if v1_guard and not (runtime / STATE_FILENAME).exists():
        raise RuntimeError(v1_guard)
    for folder, target, names in (('scripts', runtime, MODULES),
                                  ('assets', runtime / SHARED_ASSETS, ASSETS)):
        for name in names:
            with staged_file(target / name) as temp:
                shutil.copyfile(PACKAGE / folder / name, temp)
    for name, command in LAUNCHERS.items():
        launcher = root / (name + ('.cmd' if WINDOWS else '.command'))
        desired = _launcher_content(command, RUNTIME, windows=WINDOWS)
        if is_link(launcher):
            continue
        if launcher.exists():
            if not launcher.is_file():
                continue
            try:
                existing = launcher.read_text(encoding='utf-8')
            except (OSError, UnicodeDecodeError):
                continue
            if not _is_unmodified_legacy_v2_launcher(existing, command, windows=WINDOWS):
                continue
            with staged_file(launcher) as temp:
                temp.write_text(desired, encoding='utf-8')
                if not WINDOWS:
                    temp.chmod(0o755)
            continue
        with launcher.open('x', encoding='utf-8') as file:
            file.write(desired)
        if not WINDOWS:
            launcher.chmod(0o755)
    if actual_revision(runtime)!=revision():
        raise RuntimeError(UPGRADE_WAIT)
    with staged_file(runtime / 'package.revision') as temp:
        temp.write_text(revision())


def revision():
    digest = hashlib.sha256()
    for directory, files in (('scripts', MODULES), ('assets', ASSETS)):
        for name in files:
            digest.update((PACKAGE / directory / name).read_bytes())
    return digest.hexdigest()


def ensure_inventory(runtime):
    state = runtime / STATE_FILENAME
    if is_link(state) or (state.exists() and not state.is_file()):
        raise RuntimeError('审核记录位置异常，请先核对本地记录。')
    if not state.exists():
        result = subprocess.run(
            [sys.executable, '-B', os.fspath(runtime / 'workflow.py'), 'scan'],
            cwd=runtime, stdout=sys.stderr,
        )
        if result.returncode:
            issue = scan_issue.current(runtime, control.snapshot(runtime))
            if issue:
                raise scan_issue.Failure(issue)
            raise RuntimeError('未能建立本地素材清单，请检查扫描提示。')


@contextlib.contextmanager
def startup(runtime, fresh):
    if not fresh:
        with file_lock(fresh_review.safe(runtime / 'startup.lock'), wait=True):
            yield
        return
    # Follow the same helper -> startup order as open-curated. Keep both
    # across the single claim, retirement and deployment, while letting
    # browser saves drain under the service's dispatch and writer locks.
    with fresh_review.locks(runtime, ('review-helper', 'startup'), retry=True):
        fresh.update(fresh_review.redeem(runtime, PACKAGE, fresh.pop('ticket')))
        try:
            idle_upgrade(runtime)
        except RuntimeError as error:
            raise ValueError('busy') from error
        with fresh_review.locks(runtime, ('curation', *fresh_review.WRITERS), retry=True):
            if fresh_review.binding(runtime) != fresh['scope']:
                raise ValueError('changed')
            yield


def recovery_link(runtime, issue, open_browser, *, marker=False):
    """No scan, deployment, old service retirement, ownership change or access to originals."""
    prior = control.snapshot(runtime)
    instance = secrets.token_hex(16)
    locale = os.getenv('LC_ALL') or os.getenv('LC_MESSAGES') or os.getenv('LANG') or ''
    submitted = prior.get('submitted')
    request = dict(instance=instance, issue=scan_issue.clean(issue),
                   submitted=submitted if diagnostics.number(submitted) else None,
                   zh=locale.lower().startswith('zh'))
    with staged_file(runtime / 'recovery.instance') as temp:
        temp.write_text(instance, encoding='ascii')
    proc = subprocess.Popen([sys.executable, '-B', str(PACKAGE/'scripts/app_v2.py'), '--recovery'],
                            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                            cwd=runtime, text=True, encoding='utf-8', **detached_options())
    with proc.stdin, proc.stdout:
        print(json.dumps(request), file=proc.stdin, flush=True)
        url = proc.stdout.readline().strip()
    if not re.fullmatch(r'http://127\.0\.0\.1:[0-9]{1,5}/[A-Za-z0-9_-]{43}/', url):
        raise RuntimeError('无法打开只读选片台。 Could not open the read-only workbench.')
    if issue and not marker:
        try:
            diagnostics.append(runtime, prior, phase='scan', outcome='error', scan_origin='open',
                               scan_code=issue['code'], operation=issue['operation'],
                               scope=issue['scope'], errno=issue['errno'])
        except OSError:
            pass
    if marker:
        print('WORKBENCH_URL ' + url, file=sys.stderr, flush=True)
        print('只读恢复 · Read-only recovery', file=sys.stderr)
    else:
        print(url, flush=True)
        print('只读恢复 · Read-only recovery', scan_issue.message(issue) if issue else
              '使用选项 1 接续已保存的进度。 Choose option 1 to resume saved work.', file=sys.stderr)
    if open_browser:
        webbrowser.open(url)
    return url


def start(runtime, open_browser, *, ensure_scan=True, query='?tab=curate', quiet=False, fresh=None, expected=None):
    root = workspace_root(runtime)
    with startup(runtime, fresh):
        version = revision()
        # Probe this launcher even when a previously authorized server is alive.
        # Never retire a working service just to report a denial in this chat.
        root_problem = _can_list_root(root)
        if root_problem:
            if ensure_scan and not fresh:
                return recovery_link(runtime, root_problem, open_browser)
            if not fresh:
                _record_preflight_scan_failure(runtime, root_problem, expected)
            raise scan_issue.Failure(root_problem, origin='launcher')
        unreadable_server = False
        try:
            if fresh:
                url, health = None, None
            else:
                url, health = _service_health(runtime, version)
            if url and actual_revision(runtime)!=version:
                raise RuntimeError(UPGRADE_WAIT)
            if url and health.get('root_readable') is not True:
                unreadable_server = True
                raise RuntimeError(UPGRADE_WAIT)
        except RuntimeError:
            if ensure_scan and active_review(control.snapshot(runtime)):
                return recovery_link(runtime, None, open_browser)
            try:
                with file_lock(runtime/'curation.lock'), file_lock(runtime/'media-warm.lock'):
                    idle_upgrade(runtime, allow_unreadable_server=unreadable_server)
                url = None
            except BlockingIOError as lock_error:
                raise RuntimeError(UPGRADE_WAIT) from lock_error
        if not url:
            try:
                writers = () if fresh else ('curation', 'media-warm', 'operation')
                with file_lock(runtime / f'server-v{APP_PROTOCOL}.lock'), fresh_review.locks(runtime, writers):
                    state = control.snapshot(runtime)
                    if state.get('review_schema',1)>2:
                        raise RuntimeError(UPGRADE_WAIT)
                    if actual_revision(runtime)!=version:
                        if active_review(state):
                            if ensure_scan:
                                return recovery_link(runtime, None, open_browser)
                            raise RuntimeError(UPGRADE_WAIT)
                    if fresh and fresh_review.installed(PACKAGE) != fresh['build']:
                        raise ValueError(fresh_review.CHANGED)
                    if fresh:
                        # -B suppresses writes but can still read same-size, same-second bytecode.
                        for name in MODULES:
                            if name.endswith('.py'):
                                cache = Path(importlib.util.cache_from_source(str(runtime / name)))
                                if cache.parent == runtime / '__pycache__':
                                    fresh_review.safe(cache).unlink(missing_ok=True)
                    deploy(runtime)
            except BlockingIOError as error:
                raise RuntimeError(UPGRADE_WAIT) from error
            if is_link(runtime / 'service.log') or is_link(runtime / 'service.url'):
                raise RuntimeError('服务文件位置不能是链接。')
            with (runtime / 'service.log').open('ab') as log:
                proc = subprocess.Popen(
                    [sys.executable, '-B', os.fspath(runtime / 'app_v2.py'), '--no-open'],
                    env=dict(os.environ, PC_INSTALLED_SKILL=str(PACKAGE)),
                    cwd=runtime, stdin=subprocess.DEVNULL, stdout=log, stderr=log,
                    **detached_options(),
                )
                _LAST_SERVER_PID[str(runtime)] = proc.pid
            deadline = time.monotonic() + 8
            while time.monotonic() < deadline:
                url = service_url(runtime, version)
                if url:
                    break
                time.sleep(0.15)
            if not url:
                raise RuntimeError('选片台未启动。请检查系统权限及隐藏目录内的 service.log。')
        if fresh:
            if actual_revision(runtime) != version or fresh_review.installed(PACKAGE) != fresh['build']:
                raise ValueError(fresh_review.CHANGED)
            fresh['service'] = url
        if ensure_scan:
            run = journal.event_run(runtime)
            if run:
                query = '?curating=' + run
            else:
                with fresh_review.locks(runtime, ('curation',)):
                    ensure_inventory(runtime)
        full_url = url + (query or '')
        recovery = runtime/'recovery.instance'
        if not is_link(recovery) and recovery.is_file():
            recovery.unlink(missing_ok=True)
        if open_browser:
            webbrowser.open(full_url)
    if not quiet:
        print(full_url, flush=True)
    return full_url


def curation(runtime, *args, begin_first=False, fresh=None):
    for name in MODULES:
        path = runtime / name
        if is_link(path) or not path.is_file() or path.read_bytes() != (PACKAGE / 'scripts' / name).read_bytes():
            raise RuntimeError(UPGRADE_WAIT)
    os.environ['PC_RUNTIME_SHA256'] = revision()
    cmd = [sys.executable, '-B', '-X', 'utf8', os.fspath(runtime / 'curation.py'), *args]
    if not begin_first:
        return subprocess.call(cmd, cwd=runtime)
    # Stream stderr (link and provisional sheet). Return exactly one JSON result on stdout.
    env = dict(os.environ, PC_BEGIN_FIRST='1', PC_INSTALLED_SKILL=str(PACKAGE))
    if fresh:
        env['PC_FRESH_START'] = json.dumps(fresh)
    prepared = subprocess.run(cmd, cwd=runtime, stdout=subprocess.PIPE, encoding='utf-8', env=env)
    if prepared.returncode:
        print(prepared.stdout, end='')
        if fresh:
            print(fresh_review.RECOVERY, file=sys.stderr)
        return prepared.returncode
    if not prepared.stdout.strip():
        raise RuntimeError('未收到准备结果，请用 curation-next 核对当前进度。')
    # Scan and grid helpers can also write progress lines before the JSON summary.
    report = json.loads(prepared.stdout.rstrip().rsplit('\n', 1)[-1])
    if report.get('status') not in ('preparing', 'review', 'checking'):
        print(json.dumps(report))
        return 0
    run = report.get('run')
    if not isinstance(run, str) or not run.isascii() or not run.isalnum() or len(run)>64:
        raise ValueError('进度编号异常。')
    if report.get('next_action',{}).get('type') == 'wait_for_progress':
        print('REVIEW_PENDING ' + run + ' Following the existing worker.', file=sys.stderr, flush=True)
    started = time.monotonic()
    diagnostics.command(runtime, 'auto_step', started, None, expected=run)
    result = 1
    try:
        result = advance(runtime, run, begin=True, follow=True, no_open='--no-open' in args)
        return result
    finally:
        diagnostics.command(runtime, 'auto_step', started, result, expected=run)


def _preflight_ownership(args, runtime):
    """Reject superseded or unauthorized sessions before start() can mutate state or spawn daemons."""
    if getattr(args, 'fresh_request', None):
        return
    if not runtime.is_dir():
        return
    prior = control.snapshot(runtime)
    if not prior:
        return
    takeover = (
        os.environ.get('PC_TAKE_OVER') == '1'
        and args.command in ('curate', 'curation-step')
    )
    if takeover and control.has_saved_progress(prior) and not control.reviewer(prior):
        raise ValueError('请在使用稳定会话标识的对话中接管。 Use a chat with a stable reviewer identity to take over.')
    if not takeover and control.is_superseded(prior):
        raise control.OwnerSuperseded(
            '本轮复核已被另一会话接管，请立即停止当前会话的提交与状态修改。',
            control.superseded_payload(prior),
        )
    takeover_commands = (
        'curate', 'open-curated', 'curation-status', 'scan',
        'apply-review', 'finish', 'event-plan', 'video-context', 'video-review',
        'video-grids', 'live-moments', 'review-checks', 'group-check', 'scene-check', 'grids',
    )
    if not takeover and args.command in takeover_commands:
        if (prior.get('status') != 'ready'
                and control.has_saved_progress(prior)
                and control.checkpoint_info(prior)['owner'] == 'other'):
            raise control.TakeoverRequired(
                '另一会话持有本轮已保存进度的复核。请向用户确认：默认使用 --take-over 接管并从已保存进度继续，或使用 --take-over --restart-fresh 从头重新分析（保留手动选择）。',
                control.takeover_payload(prior, runtime),
            )


def advance(runtime, run, *, begin=False, follow=False, no_open=False, timeout=60, command='curation-step'):
    # Release each polling window without dropping the run binding or taking the writer lock.
    allow_takeover = bool(command == 'curation-step' and begin and os.environ.get('PC_TAKE_OVER') == '1')
    while True:
        started = time.monotonic()
        report = control.follow(runtime, timeout, run, allow_takeover=allow_takeover)
        if not report.get('timed_out'):
            break
        diagnostics.command(runtime, 'poll', started, 2, expected=run,
                            poll='following' if follow else 'timed_out')
        if not follow:
            print(json.dumps(report), flush=True)
            return 2  # Nonterminal. No batch claimed.
        print('REVIEW_PENDING ' + run + ' Still waiting. Keep following this process.',
              file=sys.stderr, flush=True)
    if report.get('status') == 'owner_superseded':
        print(json.dumps(report, ensure_ascii=False), flush=True)
        return 1 if command == 'curation-step' else 0
    if command == 'curation-step' and begin and not report.get('worker_busy') and report['status'] == 'blocked' and report.get('scan_issue'):
        owner_rel = (report.get('checkpoint') or {}).get('owner')
        saved = bool((report.get('checkpoint') or {}).get('has_saved_progress'))
        if os.environ.get('PC_TAKE_OVER') == '1' or owner_rel in ('same', 'unknown') or not saved:
            start(runtime, False, ensure_scan=False, quiet=True, expected=run)
            flags = ['--scope', 'all', '--desk', 'unified', '--resume', '--run', run]
            if report.get('audio') is False:
                flags.append('--visual-only')
            if no_open:
                flags.append('--no-open')
            os.environ['PC_SHARE_WORKBENCH_URL'] = '1'
            return curation(runtime, 'curate', *flags, begin_first=True)
        raise control.TakeoverRequired(
            '另一会话持有本轮已保存进度的复核。请向用户确认：默认使用 --take-over 接管并从已保存进度继续，或使用 --take-over --restart-fresh 从头重新分析（保留手动选择）。',
            control.takeover_payload(control.snapshot(runtime), runtime),
        )
    if command == 'curation-step' and report.get('scope') != 'photos' and not report.get('worker_busy') and report['status'] in ('review','checking','ready'):
        if (os.environ.get('PC_TAKE_OVER') != '1'
                and report['status'] != 'ready'
                and (report.get('checkpoint') or {}).get('has_saved_progress')
                and (report.get('checkpoint') or {}).get('owner') == 'other'):
            raise control.TakeoverRequired(
                '另一会话持有本轮已保存进度的复核。请向用户确认：默认使用 --take-over 接管并从已保存进度继续，或使用 --take-over --restart-fresh 从头重新分析（保留手动选择）。',
                control.takeover_payload(control.snapshot(runtime), runtime),
            )
        start(runtime, False, ensure_scan=False, quiet=True, expected=run)
        flags = ['--no-open'] if no_open else []
        if begin:
            flags.append('--begin')
        return curation(runtime, 'curation-step', '--run', run, *flags)
    print(json.dumps(report), flush=True)
    return 0


def reviewed(runtime, result):
    if result == 0 and (runtime / 'curation-progress.json').exists():
        return curation(runtime, 'refresh')
    return result


def run_sample(*, mode='preview', out_dir=None, open_browser=True, as_json=False):
    """Create a disposable Hero Fixture folder in preview (0 tokens) or live mode."""
    import hero_sample

    if out_dir is None:
        base = Path(tempfile.mkdtemp(prefix='photo-curator-sample-'))
        target = base / 'sunny-park-and-birthday'
    else:
        target = Path(out_dir)
    target = hero_sample.assert_safe_sample_dir(target)

    if mode == 'live':
        if (target / STORAGE_ROOT).exists() or (target / LEGACY_V2_RUNTIME).exists():
            raise ValueError('Live sample target must be a clean folder without existing .photo-curator state.')
        built = hero_sample.build_hero_fixture(target)
        if (target / STORAGE_ROOT).exists() or (target / LEGACY_V2_RUNTIME).exists():
            raise RuntimeError('Live sample unexpectedly created runtime state.')
        prompt = f'请使用 $is-photo-curator 1 智能筛选这个示例文件夹：{target}'
        payload = {
            'mode': 'live',
            'fixture': built['fixture'],
            'folder': str(target),
            'files': len(built['files']),
            'runtime_created': False,
            'prompt': prompt,
        }
        if as_json:
            print(json.dumps(payload, ensure_ascii=False, indent=2), flush=True)
        else:
            print(f'Sample folder (live raw media, {len(built["files"])} files): {target}', flush=True)
            print('Paste this prompt in your AI assistant to run a live trial:', flush=True)
            print(prompt, flush=True)
        return 0

    sys.stdout.flush()
    saved_fd1 = os.dup(1)
    try:
        os.dup2(2, 1)
        with contextlib.redirect_stdout(sys.stderr):
            built = hero_sample.build_preview_workspace(target, ws_pkg=sys.modules[__name__])
    finally:
        sys.stdout.flush()
        os.dup2(saved_fd1, 1)
        os.close(saved_fd1)
    runtime = Path(built['runtime'])
    # Only this freshly generated preview used scripted decisions. A live
    # sample returns above and later Menu 1 reviews create their own records.
    progress = runtime / 'curation-progress.json'
    sample = journal.load(progress)
    review_usage.begin(sample)
    sample['usage_record']['simulated'] = True
    review_usage.scope(sample, journal.load(runtime / STATE_FILENAME), {}, [])
    journal.save(progress, sample)
    url = start(runtime, open_browser, ensure_scan=False, query='?tab=curate', quiet=True)
    payload = {
        'mode': 'preview',
        'fixture': built['fixture'],
        'folder': str(target),
        'runtime': str(runtime),
        'url': url,
        'pid': _LAST_SERVER_PID.get(str(runtime)),
        'verification': built['verification'],
    }
    if as_json:
        print(json.dumps(payload, ensure_ascii=False, indent=2), flush=True)
    else:
        print(f'Sample folder (0-token verified preview): {target}', flush=True)
        print(f'Workbench URL: {url}', flush=True)
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, default=Path.cwd())
    sub = parser.add_subparsers(dest='command', required=True)
    sample_cmd = sub.add_parser('sample', help='Generate a disposable Hero Fixture in preview (0 tokens) or live mode')
    sample_cmd.add_argument('--mode', choices=('preview', 'live'), default='preview')
    sample_cmd.add_argument('--out', type=Path, default=None)
    sample_cmd.add_argument('--no-open', action='store_true')
    sample_cmd.add_argument('--json', action='store_true', dest='as_json')
    prepare = sub.add_parser('curate')
    prepare.add_argument('--begin-first', action='store_true', help='Stay attached through preparation and begin the first review batch')
    prepare.add_argument('--run',help='Expected run for recovery')
    prepare.add_argument('--take-over',action='store_true')
    prepare.add_argument('--restart-fresh',action='store_true', help='Opt-in: restart AI analysis from item 1 on takeover while preserving manual choices')
    prepare.add_argument('--fresh-request', help='Redeem one confirmed Help request in a new chat')
    prepare.add_argument('--menu', choices=MENU, help='1 = smart folder review')
    prepare.add_argument('--scope', choices=('all',))
    prepare.add_argument('--visual-only', action='store_true')
    prepare.add_argument('--no-open', action='store_true')
    report = sub.add_parser('curation-status')
    report.add_argument('--review-step', metavar='STEP')
    report.add_argument('--focus', nargs='+', metavar='PHOTO_ID')
    report.add_argument('--criterion', metavar='CRITERION')
    status = report.add_mutually_exclusive_group()
    status.add_argument('--pause', action='store_true')
    status.add_argument('--working', nargs='+', metavar='MEDIA_ID')
    sub.add_parser('open-curated').add_argument('--no-open', action='store_true')
    for name in ('curation-next', 'curation-wait'):
        follow = sub.add_parser(name)
        follow.add_argument('--run', help='Reject a change of run')
        if name == 'curation-wait':
            follow.add_argument('--timeout', type=int, default=60)
    task = sub.add_parser('curation-step')
    task.add_argument('--run', required=True)
    task.add_argument('--no-open', action='store_true')
    task.add_argument('--begin', action='store_true')
    task.add_argument('--take-over', action='store_true')
    task.add_argument('--follow', action='store_true', help='Keep waiting across timeout windows for the same run')
    task.add_argument('--timeout', type=int, default=60)
    for name in ('curation-begin', 'curation-submit'):
        task = sub.add_parser(name)
        task.add_argument('--run', required=True)
        task.add_argument('--batch', type=int, required=True)
        task.add_argument('--no-open', action='store_true')
        if name == 'curation-submit':
            task.add_argument('--begin-next', action='store_true')
            task.add_argument('--codex', action='store_true',
                              help='Use one measured local Codex review in place of a decision file')
            task.add_argument('--openai-api', action='store_true',
                              help='Review this batch directly with OpenAI Responses using OPENAI_API_KEY')
            task.add_argument('--allow-api-cost', action='store_true',
                              help='Authorize API-key billing for this single review')
            task.add_argument('--stdin', action='store_true', dest='use_stdin',
                              help='Read decisions JSON directly from stdin (alias for "-")')
            task.add_argument('decisions', nargs='?', type=lambda value: '-' if value == '-' else str(Path(value).resolve()))
        else:
            task.add_argument('--review-step')
            task.add_argument('--criterion')
            task.add_argument('--focus', nargs='+', type=int)
    audio = sub.add_parser('audio-status')
    audio.add_argument('--set', choices=('on','off'))
    sub.add_parser('diagnostics')
    sub.add_parser('event-plan').add_argument('batch', nargs='?', type=Path)
    for command in ('open', 'start'):
        entry = sub.add_parser(command)
        entry.add_argument('--no-open', action='store_true')
        entry.add_argument('--tab', choices=('curate', 'library'), default='curate')
        entry.add_argument('--media', choices=('all', 'photos', 'videos', 'other'), default='all')
    for action in ('scan', 'grids', 'review-checks','scene-check', 'group-check', 'status', 'finish'):
        sub.add_parser(action)
    grids = sub.add_parser('video-grids')
    grids.add_argument('--extra', nargs='+')
    mode = grids.add_mutually_exclusive_group()
    mode.add_argument('--discover', action='store_true')
    mode.add_argument('--retention', action='store_true')
    videos = sub.add_parser('video-review')
    videos.add_argument('--analysis-batch', type=Path)
    videos.add_argument('--no-open', action='store_true')
    context = sub.add_parser('video-context')
    context.add_argument('args', nargs=argparse.REMAINDER)
    feedback = sub.add_parser('feedback')
    feedback.add_argument('args', nargs=argparse.REMAINDER)
    frames = sub.add_parser('live-moments')
    frames.add_argument('number', type=int)
    frames.add_argument('--suggest', nargs=3, metavar=('MOTION','FRAME','REASON'))
    batch = sub.add_parser('apply-review')
    batch.add_argument('batch', type=lambda value: str(Path(value).resolve()))

    args = parser.parse_args()
    os.environ.pop('PC_TAKE_OVER', None)
    os.environ.pop('PC_FRESH_START', None)
    if getattr(args, 'fresh_request', None) is not None and (
            not args.fresh_request or args.menu != '1' or args.take_over or args.run or args.visual_only
            or getattr(args, 'restart_fresh', False)):
        parser.error('--fresh-request requires --menu 1 and cannot resume, transfer or change scope')
    if getattr(args, 'restart_fresh', False) and not getattr(args, 'take_over', False):
        parser.error('--restart-fresh requires --take-over')
    if getattr(args,'take_over',False):
        if args.command=='curation-step' and not args.begin:
            parser.error('--take-over requires --begin')
        os.environ['PC_TAKE_OVER']='1'
    if args.command == 'curation-submit' and args.use_stdin:
        if args.decisions and args.decisions != '-':
            parser.error('Pass either a decisions file path or --stdin (not both)')
        args.decisions = '-'
    if args.command == 'curation-submit' and (args.allow_api_cost or args.codex or args.openai_api):
        if args.openai_api == args.codex or args.decisions is not None:
            parser.error('Choose --codex or --openai-api without a decision file or stdin.')
        if args.openai_api and not args.allow_api_cost:
            parser.error('--openai-api requires --allow-api-cost for this batch.')
    if args.command == 'curate' and args.begin_first and not args.menu:
        parser.error('--begin-first requires --menu')
    if args.command == 'curate' and args.menu and args.scope:
        parser.error('--menu already selects the review scope')
    if args.command in ('curation-step', 'curation-wait') and not 1 <= args.timeout <= 300:
        parser.error('--timeout must be 1–300 seconds')
    run = getattr(args, 'run', None)
    if run is not None and not (run.isascii() and run.isalnum() and len(run) <= 64):
        parser.error('Invalid review ID')

    runtime = None
    started = time.monotonic()
    result = 1
    mismatch = False
    helpers = contextlib.ExitStack()
    ticket = getattr(args, 'fresh_request', None)
    operation = 'working' if getattr(args, 'working', None) else args.command
    try:
        if not WINDOWS:
            os.environ['PATH'] = '/opt/homebrew/bin:/usr/local/bin:' + os.environ.get('PATH', '')
        if args.command == 'sample':
            return run_sample(
                mode=args.mode,
                out_dir=args.out,
                open_browser=not args.no_open,
                as_json=args.as_json,
            )
        if args.command == 'audio-status':
            import video_context
            folder = runtime_for(args.root, create=bool(args.set))
            if args.set:
                control.set_audio(folder, args.set == 'on')
            print(json.dumps(dict(video_context.capabilities(), enabled=control.audio_enabled(folder))))
            return 0
        if args.command == 'video-context' and args.args[:1] == ['models']:
            # Status and explicitly requested installs need neither a scan nor a server.
            return subprocess.call([sys.executable, '-B', '-X', 'utf8',
                                    str(PACKAGE / 'scripts' / 'video_context.py'), *args.args])
        if args.command == 'status':
            from workflow import status as workflow_status
            workflow_status(runtime_for(args.root, create=False))
            return 0
        observe = args.command in ('curation-next', 'curation-wait', 'curation-step', 'curation-begin', 'curation-submit', 'diagnostics')
        # Never create a new slot or import legacy choices to satisfy a handoff.
        runtime = runtime_for(args.root, create=not observe and not ticket)
        if ticket and not runtime.is_dir():
            raise ValueError(fresh_review.CHANGED)
        # Serialize helpers that lack a run argument across the handoff boundary.
        guarded = args.command in ('apply-review', 'finish', 'event-plan', 'video-context', 'video-review',
                                    'video-grids', 'live-moments', 'review-checks', 'group-check', 'scene-check',
                                    'grids', 'scan')
        if guarded or args.command in ('curation-status', 'open-curated'):
            try:
                helpers.enter_context(file_lock(fresh_review.safe(runtime / 'review-helper.lock')))
            except BlockingIOError as error:
                raise ValueError(fresh_review.REASONS['busy']) from error
            fresh_review.authorize_helper(args, control.snapshot(runtime))
        # Both paths can start a Menu 1 worker, including a blocked step retry
        # without --take-over. Bind its revision before either can dispatch.
        if args.command in ('curate', 'curation-step'):
            receipt = PACKAGE / '.innosage-labs-revision'
            if receipt.is_file() and not is_link(receipt):
                with receipt.open(encoding='utf-8-sig', errors='replace') as f:
                    os.environ['PC_SKILL_REVISION'] = f.readline(42).strip()
        transfer_step = args.command == 'curation-step' and args.take_over
        resume_menu = (args.command == 'curate' and args.menu == '1' and not ticket) or transfer_step
        if not ticket and args.command not in ('diagnostics', 'curation-next', 'curation-wait', 'open', 'start'):
            current = control.snapshot(runtime)
            if current.get('fresh_build') and current.get('status') != 'ready':
                _preflight_ownership(args, runtime)
                fresh_review.check_continuation(current, PACKAGE, resume_menu)
        if operation != 'curate':
            diagnostics.command(runtime, operation, started, None, expected=getattr(args, 'run', None))
        if observe:
            if not runtime.is_dir():
                raise ValueError('没有可接续的工作台。')
            build = build_status(runtime)
            try:
                service_url(runtime,build['expected'])
            except RuntimeError:
                build['reasons'].append('service')
            state = control.snapshot(runtime)
            if state.get('review_schema',1)>2:
                build['reasons'].append('schema')
            if state.get('runtime_sha256') not in (None,build['expected']) and state.get('status')!='ready':
                build['reasons'].append('run')
            if state.get('fresh_build') and state.get('status') != 'ready':
                try:
                    active = state.get('resume_build', state['fresh_build'])
                    if fresh_review.installed(PACKAGE) != active:
                        build['reasons'].append('installation')
                except (OSError, ValueError):
                    build['reasons'].append('installation')
            mismatch = bool(build['reasons'])
            if args.command == 'diagnostics':
                data = diagnostics.bundle(runtime, mismatch=mismatch, probe_tools=True, build=build)
                with tempfile.NamedTemporaryFile(prefix='Photo-Curator-v2-Diagnostics-', suffix='.zip', delete=False) as out:
                    out.write(data)
                print(out.name)
                return 0
            if control.is_superseded(state) and not getattr(args, 'take_over', False):
                if args.command in ('curation-next', 'curation-wait'):
                    print(json.dumps(control.superseded_payload(state)))
                    result = 0
                    return 0
                raise control.OwnerSuperseded(
                    '本轮复核已被另一会话接管，请停止当前会话。 Stop this superseded chat.',
                    control.superseded_payload(state),
                )
            if (mismatch and args.command == 'curation-next' and state.get('review_schema', 1) <= 2
                    and scan_issue.current(runtime, state)):
                # A read-only observer can explain an older failure before idle upgrade.
                print(json.dumps(dict(control.follow(runtime, expected=args.run), build=build)))
                result = 0
                return 0
            if transfer_step and mismatch and state.get('review_schema', 1) <= 2:
                if state.get('run') != args.run:
                    print(json.dumps(dict(status='changed', completed=False, may_finish=False,
                                          next_action=dict(type='check_workspace'))))
                    result = 0
                    return 0
                # Dispatch through Menu 1 without changing the original operation
                # recorded in the diagnostic trace.
                resume = argparse.Namespace(**vars(args))
                resume.command, resume.menu = 'curate', '1'
                resume.visual_only = state.get('audio') is False
                result = dispatch(resume, runtime)
                return result
            if mismatch:
                print(json.dumps(dict(status='version_mismatch', completed=False, may_finish=False,
                                      run=state.get('run'), build=build, checkpoint=control.checkpoint_info(state),
                                      next_action=dict(type='resume_smart_review',command='curate --menu 1 --begin-first'))))
                if args.command=='curation-next':
                    result = 0
                    return 0
                raise RuntimeError(UPGRADE_WAIT)
            if args.command in ('curation-begin', 'curation-submit'):
                current = control.snapshot(runtime)
                if control.is_superseded(current):
                    raise control.OwnerSuperseded(
                        '本轮复核已被另一会话接管，请立即停止当前会话的提交与状态修改。',
                        control.superseded_payload(current),
                    )
                if (current.get('status') != 'ready'
                        and control.has_saved_progress(current)
                        and control.checkpoint_info(current)['owner'] == 'other'):
                    raise control.TakeoverRequired(
                        '另一会话持有本轮已保存进度的复核。请向用户确认：默认使用 --take-over 接管并从已保存进度继续，或使用 --take-over --restart-fresh 从头重新分析（保留手动选择）。',
                        control.takeover_payload(current, runtime),
                    )
                if current.get('run') != args.run:
                    print(json.dumps(dict(status='changed', completed=False, may_finish=False,
                                          next_action=dict(type='check_workspace'))))
                    return 0
                if current.get('status') == 'paused':
                    print(json.dumps(dict(control.instruction(current), status='paused')))
                    return 0
                replay = args.command=='curation-submit' and (current.get('last_receipt') or {}).get('number')==args.batch
                if not replay and (current.get('status') != 'review' or current.get('claimed') != args.batch or not current.get('claim')):
                    raise ValueError('当前任务已改变，请核对本轮与批次。')
                start(runtime, False, ensure_scan=False, quiet=True)
                flags = ['--no-open'] if args.no_open else []
                if args.command == 'curation-submit' and args.begin_next:
                    flags.append('--begin-next')
                if args.command == 'curation-submit' and (args.codex or args.openai_api):
                    flags.append('--codex' if args.codex else '--openai-api')
                    if args.allow_api_cost:
                        flags.append('--allow-api-cost')
                for field in ('decisions', 'review_step', 'criterion', 'focus'):
                    value = getattr(args, field, None)
                    if value:
                        flags.append('--' + field.replace('_', '-'))
                        flags.extend(map(str, value) if isinstance(value, list) else [value])
                result = curation(runtime, args.command, '--run', args.run, '--batch', str(args.batch), *flags)
                return result
            result = advance(runtime, args.run, command=args.command, timeout=getattr(args, 'timeout', 0),
                             begin=getattr(args, 'begin', False), follow=getattr(args, 'follow', False),
                             no_open=getattr(args, 'no_open', False))
            return result
        # Legacy evidence and checkpoint helpers share the same ownership boundary.
        judgment = (args.command == 'apply-review'
                    or (args.command == 'event-plan' and args.batch is not None)
                    or (args.command == 'video-review' and args.analysis_batch is not None)
                    or (args.command == 'video-context' and args.args and
                        args.args[0] in ('apply', 'review-speech', 'review-live', 'overview'))
                    or (args.command == 'live-moments' and args.suggest is not None))
        if guarded and (args.command == 'scan' or judgment or control.snapshot(runtime).get('status') in
                        ('preparing','checking','review','paused','blocked')):
            _preflight_ownership(args, runtime)
            if control.snapshot(runtime).get('status') in ('preparing','paused'):
                raise ValueError('请先用选项 1 接续本轮筛选。')
            start(runtime,False,ensure_scan=False,quiet=True)
            with file_lock(runtime/'curation.lock'):
                prior = control.snapshot(runtime)
                control.authorize(prior, runtime=runtime)
                issue = scan_issue.current(runtime, prior)
                if issue and args.command != 'scan':
                    raise scan_issue.Failure(issue)
                if prior.get('status') in ('preparing', 'paused'):
                    raise ValueError('请先用选项 1 接续本轮筛选。')
                if prior.get('runtime_sha256') not in (None,revision()):
                    raise RuntimeError(UPGRADE_WAIT)
                result = dispatch(args,runtime,guarded=True)
                if result == 0 and args.command == 'scan' and prior and (issue or prior.get('scan_issue')):
                    prior['last_scan_issue'] = scan_issue.clean(issue or prior.get('scan_issue'))
                    prior.pop('scan_issue', None)
                    prior.pop('verification', None)
                    after_ready = bool(prior.pop('scan_after_ready', False))
                    prior.setdefault('rows', {})['scan'] = dict(label='检查素材', done=None, total=None, status='ready', note='', failed=0)
                    if prior.get('claim'):
                        prior['status'] = 'review'
                    elif after_ready:
                        prior['status'] = 'checking'
                    else:
                        prior['status'] = 'paused'
                        prior['resume_preparation'] = True
                    journal.save(runtime / 'curation-progress.json', prior)
                # A helper can write between claims, including after local finish.
                external = result == 0 and judgment and isinstance(prior.get('usage_record'), dict)
                renew = result == 0 and prior.get('status') == 'review' and prior.get('claim')
                if external:
                    review_usage.helper(prior, args)
                if renew:
                    if (hasattr(args, 'check_page') and prior.get('begun')
                            and prior['claim'].get('requirement') == 'finish'):
                        review_usage.offer(prior, args.check_page, runtime)
                    # A real helper completed. Split quiet time before renewing.
                    import curation as activity
                    now = time.time()
                    activity.record_timing(prior,now)
                    control.contact(prior,now)
                if external or renew:
                    journal.save(runtime/'curation-progress.json',prior)
            if args.command in ('finish', 'video-review') or (judgment and args.command != 'live-moments'):
                return reviewed(runtime,result)
        else:
            result = dispatch(args, runtime)
        return result
    except control.OwnershipError as error:
        print(json.dumps(error.payload, ensure_ascii=False))
        print(str(error), file=sys.stderr)
        return 1
    except scan_issue.Failure as error:
        if runtime is not None:
            report = control.follow(runtime, expected=run)
            if error.origin == 'launcher' and report.get('status') not in ('changed', 'owner_superseded'):
                # A busy writer or pending transition can prevent persistence.
                # A previous verification is never proof of this failed attempt.
                report.pop('verification', None)
                report.update(status='blocked', completed=False, may_finish=False,
                              scan_issue=scan_issue.describe(error.issue), issue_source='launcher',
                              instruction=scan_issue.message(error.issue))
                if report['next_action']['type'] != 'diagnose_blocker':
                    report['next_action'] = dict(type='diagnose_blocker')
                report['next_action']['reasons'] = [error.issue['code']]
                if (not report.get('worker_busy') and report['checkpoint'].get('submitted')
                        and args.command in ('curate', 'curation-step')):
                    try:
                        with startup(runtime, None):
                            recovery_link(runtime, error.issue, False, marker=True)
                    except (OSError, ValueError, RuntimeError):
                        print('无法打开只读选片台。 Could not open the read-only workbench.', file=sys.stderr)
            print(json.dumps(report, ensure_ascii=False))
        print(str(error), file=sys.stderr)
        return 1
    except (OSError, ValueError, RuntimeError) as error:
        mismatch = str(error) == UPGRADE_WAIT
        message = str(error)
        if ticket:
            print(fresh_review.REASONS.get(message, message), file=sys.stderr)
            if message != 'reopen':
                print(fresh_review.RECOVERY, file=sys.stderr)
        else:
            print(message, file=sys.stderr)
        return 1
    finally:
        helpers.close()
        if runtime is not None and not ticket:
            diagnostics.command(runtime, operation, started, result, mismatch, getattr(args, 'run', None))
            if operation in ('curation-submit', 'apply-review', 'event-plan', 'video-review', 'video-context', 'live-moments'):
                try:
                    import host_usage
                    host_usage.collect(runtime)
                except Exception:
                    pass  # An unsupported host keeps the estimate. Never interrupt the review.


def dispatch(args, runtime, guarded=False):
    if args.command in ('curate', 'curation-status', 'open-curated'):
        fresh = dict(ticket=args.fresh_request) if getattr(args, 'fresh_request', None) else None
        if not guarded:
            _preflight_ownership(args, runtime)
            start(runtime, False, ensure_scan=False, quiet=True, fresh=fresh, expected=getattr(args, 'run', None))
        flags = []
        if args.command == 'curate':
            if fresh:
                os.environ['PC_SKILL_REVISION'] = fresh['build']['revision']
                args.visual_only = not fresh['scope']['audio']
            elif not control.audio_enabled(runtime):
                args.visual_only = True
            desk, scope = MENU[args.menu] if args.menu else ('unified', args.scope or 'all')
            flags = ['--scope', scope, '--desk', desk]
            os.environ['PC_SHARE_WORKBENCH_URL'] = '1'
            args.begin_first = True
            if not fresh:
                flags.append('--resume')
            if getattr(args, 'restart_fresh', False):
                flags.append('--restart-fresh')
            if args.run:
                flags.extend(['--run',args.run])
        for flag in ('no_open', 'visual_only', 'pause'):
            if getattr(args, flag, False):
                flags.append('--' + flag.replace('_', '-'))
        if getattr(args, 'working', None):
            flags.extend(['--working', *args.working])
        if args.command == 'curation-status':
            if args.review_step:
                flags.extend(['--review-step', args.review_step])
            if args.focus:
                flags.extend(['--focus', *args.focus])
            if args.criterion:
                flags.extend(['--criterion', args.criterion])
        return curation(runtime, args.command, *flags, begin_first=getattr(args, 'begin_first', False), fresh=fresh)
    if args.command == 'live-moments':
        if not guarded:
            start(runtime, False, ensure_scan=False, quiet=True)
    if args.command == 'feedback':
        from feedback import main as review_feedback
        return review_feedback(runtime, args.args)
    if args.command in ('open', 'start'):
        query = f'?tab={args.tab}' + (f'&media={args.media}' if args.media != 'all' and args.tab == 'curate' else '')
        start(runtime, not args.no_open, ensure_scan=True, query=query)
    elif args.command == 'event-plan':
        if not guarded:
            start(runtime, False, ensure_scan=False, quiet=True)
        extra = [os.fspath(args.batch.resolve())] if args.batch else []
        result = subprocess.call([sys.executable, '-B', '-X', 'utf8', os.fspath(runtime / 'event_desk.py'), *extra], cwd=runtime)
        return reviewed(runtime, result) if not guarded and args.batch else result
    elif args.command == 'video-context':
        if not guarded:
            start(runtime, False, ensure_scan=False, quiet=True)
        extra = args.args
        if len(extra) >= 2 and extra[0] in ('apply', 'review-speech', 'review-live', 'overview', 'sound-submit') and not extra[1].startswith('-'):
            extra[1] = os.fspath(Path(extra[1]).resolve())
        result = subprocess.call([sys.executable, '-B', '-X', 'utf8', os.fspath(runtime / 'video_context.py'), *extra], cwd=runtime)
        return reviewed(runtime, result) if not guarded and extra and extra[0] in ('apply', 'review-speech', 'review-live', 'overview') else result
    elif args.command == 'video-grids':
        if not guarded:
            start(runtime, False, ensure_scan=False, quiet=True)
        mode = '--retention' if args.retention else '--discover' if args.discover else '--grids'
        return subprocess.call([sys.executable, '-B', os.fspath(runtime / 'video_review.py'), mode, *(args.extra or [])], cwd=runtime)
    elif args.command == 'video-review':
        if not guarded:
            start(runtime, False, ensure_scan=False, quiet=True)
        extra = [str(args.analysis_batch.resolve())] if args.analysis_batch else []
        result = subprocess.call([sys.executable, os.fspath(runtime / 'video_review.py'), *extra], cwd=runtime)
        url = service_url(runtime)
        if result == 0 and not args.no_open and url:
            webbrowser.open(url + '?tab=curate&media=videos')
        return result if guarded else reviewed(runtime, result)
    else:
        workflow = runtime / 'workflow.py'
        if not workflow.is_file():
            raise RuntimeError('请先启动选片台。')
        extra = [args.batch] if args.command == 'apply-review' else []
        if args.command == 'live-moments':
            extra = [str(args.number)] + (['--suggest', *args.suggest] if args.suggest else [])
        if guarded and args.command in ('review-checks', 'apply-review'):
            # Use the exact bounded page printed by this helper. The next apply-review
            # can still have the same batch number after the prior page was consumed.
            page = subprocess.run([sys.executable, '-B', '-X', 'utf8', os.fspath(workflow), args.command, *extra],
                                  cwd=runtime, stdout=subprocess.PIPE, encoding='utf-8')
            sys.stdout.write(page.stdout)
            if not page.returncode:
                try:
                    args.check_page = json.loads(page.stdout)
                except (ValueError, RecursionError):
                    args.check_page = None
            return page.returncode
        result = subprocess.call([sys.executable, os.fspath(workflow), args.command, *extra], cwd=runtime)
        return reviewed(runtime, result) if not guarded and args.command in ('apply-review', 'finish') else result
    return 0


if __name__ == '__main__':
    sys.exit(main())
