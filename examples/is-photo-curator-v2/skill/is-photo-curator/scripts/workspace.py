"""Set up a self-contained local runtime for Photo Curator v2."""
import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import webbrowser

import curation_control as control
import curation_diagnostics as diagnostics
import journal
from platform_io import (
    APP_PROTOCOL, RUNTIME, SHARED_ASSETS, STATE_FILENAME, WINDOWS,
    Path, active_v1_round, detached_options, file_lock, hide_directory,
    is_link, service_address, staged_file,
)

PACKAGE = Path(__file__).resolve().parents[1]
MODULES = (
    'review_help.py', 'curation_control.py', 'curation_batch.py', 'curation_diagnostics.py',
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
    'icon.svg', 'innosage-mark.png', 'workbench.html', 'workbench.css', 'workbench.js', 'sound-panel.js', 'sound-example.wav',
    'review-help.js', 'diagnostics.js', 'activity.js', 'activity.css', 'curation.html',
    'next-video.js', 'next-video.css', 'highlights.js', 'highlights.css',
    'feedback-picker.js', 'feedback-picker.css', 'feedback.js', 'feedback.css',
)
LAUNCHERS = {'选片台': 'app_v2.py'}
MENU = {'1': ('unified', 'all'), '2': ('unified', 'photos')}


def runtime_for(root, *, create=True):
    if sys.platform not in ('darwin', 'win32'):
        raise RuntimeError('请在已经选好照片文件夹的 macOS 或 Windows 电脑上启动。')
    root = root.resolve(strict=True)
    if not root.is_dir() or root in (root.parent, Path.home()):
        raise RuntimeError('请将要整理的照片文件夹设为工作区。')
    runtime = root / RUNTIME
    if is_link(runtime):
        raise RuntimeError('工具目录不能是符号链接。')
    if not create:
        return runtime
    runtime.mkdir(mode=0o700, exist_ok=True)
    hide_directory(runtime)
    for name in (SHARED_ASSETS, 'previews'):
        path = runtime / name
        if is_link(path):
            raise RuntimeError('工具子目录不能是符号链接。')
        path.mkdir(exist_ok=True)
    return runtime


UPGRADE_WAIT = ('选片台服务仍在运行，版本不同或暂时无法核实。请先退出这个文件夹的旧选片台服务后再打开。'
                '仅关闭网页不会停止后台服务。')


def service_url(runtime, expected_revision=None):
    try:
        url = service_address(runtime)
        with urllib.request.urlopen(url + 'health', timeout=0.5) as response:
            health = json.load(response)
            if health.get('workspace') == str(runtime.parent) and health.get('protocol') == APP_PROTOCOL:
                expected = expected_revision or revision()
                if health.get('revision') != expected or (runtime / 'package.revision').read_text() != expected:
                    raise RuntimeError(UPGRADE_WAIT)
                return url
    except (OSError, ValueError, urllib.error.URLError):
        pass
    return None


def deploy(runtime):
    v1_guard = active_v1_round(runtime.parent)
    if v1_guard and not (runtime / STATE_FILENAME).exists():
        raise RuntimeError(v1_guard)
    for folder, target, names in (('scripts', runtime, MODULES),
                                  ('assets', runtime / SHARED_ASSETS, ASSETS)):
        for name in names:
            with staged_file(target / name) as temp:
                shutil.copyfile(PACKAGE / folder / name, temp)
    for name, command in LAUNCHERS.items():
        launcher = runtime.parent / (name + ('.cmd' if WINDOWS else '.command'))
        if launcher.exists() or launcher.is_symlink():
            continue
        with launcher.open('x', encoding='utf-8') as file:
            if WINDOWS:
                file.write(
                    f'@echo off\nsetlocal\ncd /d "%~dp0{RUNTIME}" || exit /b 1\n'
                    'set "KIT=%LOCALAPPDATA%\\PhotoCurator\\v2"\n'
                    'set "PATH=%KIT%\\media;%PATH%"\nset "PY=python"\n'
                    'if exist "%KIT%\\python\\python.exe" set "PY=%KIT%\\python\\python.exe"\n'
                    f'"%PY%" -X utf8 {command}\nif errorlevel 1 pause\n'
                )
            else:
                file.write(
                    '#!/bin/sh\n'
                    f'cd "$(dirname "$0")/{RUNTIME}" || exit 1\n'
                    'export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"\n'
                    f'exec /usr/bin/python3 {command}\n'
                )
        if not WINDOWS:
            launcher.chmod(0o755)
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
            raise RuntimeError('未能建立本地素材清单，请检查扫描提示。')


def start(runtime, open_browser, *, ensure_scan=True, query='?tab=curate', quiet=False):
    with file_lock(runtime / 'startup.lock', wait=True):
        version = revision()
        url = service_url(runtime, version)
        if not url:
            try:
                with file_lock(runtime / f'server-v{APP_PROTOCOL}.lock'):
                    deploy(runtime)
            except BlockingIOError as error:
                raise RuntimeError(UPGRADE_WAIT) from error
            if is_link(runtime / 'service.log') or is_link(runtime / 'service.url'):
                raise RuntimeError('服务文件位置不能是链接。')
            with (runtime / 'service.log').open('ab') as log:
                subprocess.Popen(
                    [sys.executable, os.fspath(runtime / 'app_v2.py'), '--no-open'],
                    cwd=runtime, stdin=subprocess.DEVNULL, stdout=log, stderr=log,
                    **detached_options(),
                )
            deadline = time.monotonic() + 8
            while time.monotonic() < deadline:
                url = service_url(runtime, version)
                if url:
                    break
                time.sleep(0.15)
            if not url:
                raise RuntimeError('选片台未启动。请检查系统权限及隐藏目录内的 service.log。')
        if ensure_scan:
            run = journal.event_run(runtime)
            if run:
                query = '?curating=' + run
            else:
                ensure_inventory(runtime)
        full_url = url + (query or '')
        if open_browser:
            webbrowser.open(full_url)
    if not quiet:
        print(full_url, flush=True)
    return full_url


def curation(runtime, *args, begin_first=False):
    for name in MODULES:
        path = runtime / name
        if is_link(path) or not path.is_file() or path.read_bytes() != (PACKAGE / 'scripts' / name).read_bytes():
            raise RuntimeError(UPGRADE_WAIT)
    cmd = [sys.executable, '-B', '-X', 'utf8', os.fspath(runtime / 'curation.py'), *args]
    if not begin_first:
        return subprocess.call(cmd, cwd=runtime)
    # Stream stderr (link and provisional sheet). Return exactly one JSON result on stdout.
    prepared = subprocess.run(cmd, cwd=runtime, stdout=subprocess.PIPE, encoding='utf-8',
                              env=dict(os.environ, PC_BEGIN_FIRST='1'))
    if prepared.returncode:
        print(prepared.stdout, end='')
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


def advance(runtime, run, *, begin=False, follow=False, no_open=False, timeout=60, command='curation-step'):
    # Release each polling window without dropping the run binding or taking the writer lock.
    while True:
        started = time.monotonic()
        report = control.follow(runtime, timeout, run)
        if not report.get('timed_out'):
            break
        diagnostics.command(runtime, 'poll', started, 2, expected=run,
                            poll='following' if follow else 'timed_out')
        if not follow:
            print(json.dumps(report), flush=True)
            return 2  # Nonterminal. No batch claimed.
        print('REVIEW_PENDING ' + run + ' Still waiting. Keep following this process.',
              file=sys.stderr, flush=True)
    if command == 'curation-step' and not report.get('worker_busy') and report['status'] in ('review','checking','ready'):
        start(runtime, False, ensure_scan=False, quiet=True)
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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, default=Path.cwd())
    sub = parser.add_subparsers(dest='command', required=True)
    prepare = sub.add_parser('curate')
    prepare.add_argument('--begin-first', action='store_true', help='Stay attached through preparation and begin the first review batch')
    prepare.add_argument('--menu', choices=MENU, help='1 = smart folder review, 2 = fast photos-only review')
    prepare.add_argument('--scope', choices=('all', 'photos', 'videos'))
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
    task.add_argument('--follow', action='store_true', help='Keep waiting across timeout windows for the same run')
    task.add_argument('--timeout', type=int, default=60)
    for name in ('curation-begin', 'curation-submit'):
        task = sub.add_parser(name)
        task.add_argument('--run', required=True)
        task.add_argument('--batch', type=int, required=True)
        task.add_argument('--no-open', action='store_true')
        if name == 'curation-submit':
            task.add_argument('--begin-next', action='store_true')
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
    for action in ('scan', 'grids', 'scene-check', 'group-check', 'status', 'finish'):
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
    if args.command == 'curation-submit' and args.use_stdin:
        if args.decisions and args.decisions != '-':
            parser.error('Pass either a decisions file path or --stdin (not both)')
        args.decisions = '-'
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
    try:
        if not WINDOWS:
            os.environ['PATH'] = '/opt/homebrew/bin:/usr/local/bin:' + os.environ.get('PATH', '')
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
        runtime = runtime_for(args.root, create=not observe)
        operation = 'working' if getattr(args, 'working', None) else args.command
        if operation != 'curate':
            diagnostics.command(runtime, operation, started, None, expected=getattr(args, 'run', None))
        if observe:
            if not runtime.is_dir():
                raise ValueError('没有可接续的工作台。')
            stamp = runtime / 'package.revision'
            mismatch = is_link(stamp) or not stamp.is_file() or stamp.read_text() != revision()
            if args.command == 'diagnostics':
                data = diagnostics.bundle(runtime, mismatch=mismatch, probe_tools=True)
                with tempfile.NamedTemporaryFile(prefix='Photo-Curator-v2-Diagnostics-', suffix='.zip', delete=False) as out:
                    out.write(data)
                print(out.name)
                return 0
            if mismatch:
                raise RuntimeError(UPGRADE_WAIT)
            if args.command in ('curation-begin', 'curation-submit'):
                current = control.snapshot(runtime)
                if current.get('run') != args.run:
                    print(json.dumps(dict(status='changed', completed=False, may_finish=False,
                                          next_action=dict(type='check_workspace'))))
                    return 0
                if current.get('status') == 'paused':
                    print(json.dumps(dict(control.instruction(current), status='paused')))
                    return 0
                if current.get('status') != 'review' or current.get('claimed') != args.batch or not current.get('claim'):
                    raise ValueError('当前任务已改变，请核对本轮与批次。')
                start(runtime, False, ensure_scan=False, quiet=True)
                flags = ['--no-open'] if args.no_open else []
                if args.command == 'curation-submit' and args.begin_next:
                    flags.append('--begin-next')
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
        receipt = PACKAGE / '.innosage-labs-revision'
        if args.command == 'curate' and receipt.is_file() and not is_link(receipt):
            with receipt.open(encoding='utf-8-sig', errors='replace') as f:
                os.environ['PC_SKILL_REVISION'] = f.readline(42).strip()
        result = dispatch(args, runtime)
        return result
    except (OSError, ValueError, RuntimeError) as error:
        mismatch = str(error) == UPGRADE_WAIT
        print(str(error), file=sys.stderr)
        return 1
    finally:
        if runtime is not None:
            diagnostics.command(runtime, operation, started, result, mismatch, getattr(args, 'run', None))


def dispatch(args, runtime):
    if args.command in ('curate', 'curation-status', 'open-curated'):
        start(runtime, False, ensure_scan=False, quiet=True)
        flags = []
        if args.command == 'curate':
            if not control.audio_enabled(runtime):
                args.visual_only = True
            desk, scope = MENU[args.menu] if args.menu else ('unified', args.scope or 'all')
            flags = ['--scope', scope, '--desk', desk]
            if args.menu == '1':
                os.environ['PC_SHARE_WORKBENCH_URL'] = '1'
            if args.menu:
                flags.append('--resume')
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
        return curation(runtime, args.command, *flags, begin_first=getattr(args, 'begin_first', False))
    if args.command == 'live-moments':
        start(runtime, False, ensure_scan=False, quiet=True)
    if args.command == 'feedback':
        from feedback import main as review_feedback
        return review_feedback(runtime, args.args)
    if args.command in ('open', 'start'):
        query = f'?tab={args.tab}' + (f'&media={args.media}' if args.media != 'all' and args.tab == 'curate' else '')
        start(runtime, not args.no_open, ensure_scan=True, query=query)
    elif args.command == 'event-plan':
        start(runtime, False, ensure_scan=False, quiet=True)
        extra = [os.fspath(args.batch.resolve())] if args.batch else []
        result = subprocess.call([sys.executable, '-B', '-X', 'utf8', os.fspath(runtime / 'event_desk.py'), *extra], cwd=runtime)
        return reviewed(runtime, result) if args.batch else result
    elif args.command == 'video-context':
        start(runtime, False, ensure_scan=False, quiet=True)
        extra = args.args
        if len(extra) >= 2 and extra[0] in ('apply', 'review-speech', 'review-live', 'overview', 'sound-submit') and not extra[1].startswith('-'):
            extra[1] = os.fspath(Path(extra[1]).resolve())
        result = subprocess.call([sys.executable, '-B', '-X', 'utf8', os.fspath(runtime / 'video_context.py'), *extra], cwd=runtime)
        return reviewed(runtime, result) if extra and extra[0] in ('apply', 'review-speech', 'review-live', 'overview') else result
    elif args.command == 'video-grids':
        start(runtime, False, ensure_scan=False, quiet=True)
        mode = '--retention' if args.retention else '--discover' if args.discover else '--grids'
        return subprocess.call([sys.executable, '-B', os.fspath(runtime / 'video_review.py'), mode, *(args.extra or [])], cwd=runtime)
    elif args.command == 'video-review':
        start(runtime, False, ensure_scan=False, quiet=True)
        extra = [str(args.analysis_batch.resolve())] if args.analysis_batch else []
        result = subprocess.call([sys.executable, os.fspath(runtime / 'video_review.py'), *extra], cwd=runtime)
        url = service_url(runtime)
        if result == 0 and not args.no_open and url:
            webbrowser.open(url + '?tab=curate&media=videos')
        return reviewed(runtime, result)
    else:
        workflow = runtime / 'workflow.py'
        if not workflow.is_file():
            raise RuntimeError('请先启动选片台。')
        extra = [args.batch] if args.command == 'apply-review' else []
        if args.command == 'live-moments':
            extra = [str(args.number)] + (['--suggest', *args.suggest] if args.suggest else [])
        result = subprocess.call([sys.executable, os.fspath(workflow), args.command, *extra], cwd=runtime)
        return reviewed(runtime, result) if args.command in ('apply-review', 'finish') else result
    return 0


if __name__ == '__main__':
    sys.exit(main())
