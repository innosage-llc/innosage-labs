"""Set up a self-contained local runtime for the current photo workspace."""
import argparse
import tempfile
import curation_control as control
import curation_diagnostics as diagnostics
import hashlib
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
import webbrowser
import journal
import operations
from platform_io import (APP_PROTOCOL, SHARED_ASSETS, STATE_FILENAME, WINDOWS, Path, detached_options,
                         file_lock, hide_directory, is_link, replace_file, service_address, staged_file)

PACKAGE = Path(__file__).resolve().parents[1]
RUNTIME = '.photo-curator'
MODULES = (
    'review_help.py', 'curation_control.py', 'curation_batch.py', 'curation_diagnostics.py', 'curation.py', 'video_progress.py', 'video_jobs.py', 'library_export.py',
    'preview_media.py', 'event_desk.py', 'app_v2.py', 'highlights.py', 'event_movie.py', 'movie_brief.py', 'movie_assist.py', 'movie_score.py', 'movie_styles.py', 'feedback.py', 'feedback_evidence.py', 'scan.py', 'merge_review.py', 'recover.py', 'live_preview.py',
    'journal.py', 'operations.py', 'reconcile.py', 'preview.swift', 'grids.swift', 'movie_cover.swift',
    'video_context.py', 'video_waveform.py', 'video_screen.py', 'screen_ocr.ps1', 'screen_ocr.swift',
    'video_detail.py', 'video_ambience.py', 'video_speech.py',
    'video_previews.py', 'video_analysis.py', 'video_segments.py', 'video_people.swift', 'video_grids.py', 'video_review.py', 'video_export.py', 'workflow.py', 'live_covers.py', 'platform_io.py', 'portable_images.py', 'burst_gif.py', 'asset_manifest.py',
)
ASSETS = ('review-help.js', 'diagnostics.js', 'activity.js', 'activity.css', 'curation.html', 'events.js', 'events.css', 'review_v2.html', 'live.js', 'video-review.js', 'video-review.css',
          'next-video.js', 'next-video.css', 'highlights.js', 'highlights.css',
          'feedback-picker.js', 'feedback-picker.css', 'feedback.js', 'feedback.css')
LAUNCHERS = {'照片审核台': 'app_v2.py', '一键还原': 'recover.py'}
MENU = {'1': ('classic', 'photos'), '2': ('events', 'all'), 'split': ('split', 'all')}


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


UPGRADE_WAIT = ('审核台服务仍在运行，版本不同或暂时无法核实。请先等整理或还原结束，'
                '退出这个文件夹的旧审核台服务后再打开。仅关闭网页不会停止后台服务。')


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
    if (runtime.parent / '.照片整理系统' / 'scan.json').is_file() and not any((runtime / name).exists() for name in ('scan.json', STATE_FILENAME)):
        raise RuntimeError('此文件夹已有旧版整理记录。请使用原审核台继续或还原，避免跨版本混用恢复日志。')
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
                    '@echo off\nsetlocal\ncd /d "%~dp0.photo-curator" || exit /b 1\n'
                    'set "KIT=%LOCALAPPDATA%\\PhotoCurator\\v2"\n'
                    'set "PATH=%KIT%\\media;%PATH%"\nset "PY=python"\n'
                    'if exist "%KIT%\\python\\python.exe" set "PY=%KIT%\\python\\python.exe"\n'
                    f'"%PY%" -X utf8 {command}\n'
                    + ('pause\n' if command == 'recover.py' else 'if errorlevel 1 pause\n')
                )
            else:
                file.write(
                '#!/bin/sh\n'
                'cd "$(dirname "$0")/.photo-curator" || exit 1\n'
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


def migrate_state(runtime):
    current = runtime / STATE_FILENAME
    older = [runtime / name for name in ('scan-v3.json', 'scan.json')]
    older = [path for path in older if path.exists() or is_link(path)]
    if not older:
        return
    if current.is_file() and not is_link(current) and all(
        not is_link(path) and journal.load(path)['status'] == 'upgraded' for path in older
    ):
        return
    with operations.exclusive(runtime):
        if any(is_link(path) for path in [current, *older]):
            raise RuntimeError('审核记录位置不能是链接。')
        states = [(path, journal.load(path)) for path in older]
        active = [(path, state) for path, state in states if state['status'] != 'upgraded']
        if not active:
            if not current.is_file():
                raise RuntimeError('升级后的审核记录缺失。请保留整理日志并检查本地记录。')
            return
        if current.exists() or len(active) != 1:
            raise RuntimeError('同一目录检测到两份审核记录，已保留它们以便核对。')
        legacy, state = active[0]
        if state['status'] in ('organizing', 'restoring', 'auditing'):
            raise RuntimeError('旧审核台有尚未结束的文件操作。请先完成整理或还原，再打开新版。')
        # Older servers check their own state file before moving anything.
        replace_file(legacy, current)
        journal.save(legacy, {'status': 'upgraded', 'roots': state.get('roots', []),
                              'items': [], 'groups': [], 'errors': []})


def next_page(runtime, *, before_scan=None):
    """Route from the existing inventory. Never rebuild a review just to switch desks."""
    state = runtime / STATE_FILENAME
    standalone = runtime / 'video-review.json'
    if any(is_link(p) or (p.exists() and not p.is_file()) for p in (state, standalone)):
        raise RuntimeError('审核记录位置异常，请先核对本地记录。')
    if standalone.exists():
        if state.exists():
            raise RuntimeError('检测到两份审核记录，请先核对。')
        return '?next=1&video=1'
    if not state.exists():
        if runtime.parent.name == '独立视频':
            # Never make a second writer inside a managed archive. An unrelated
            # new folder with this name can use the normal shared inventory.
            from video_review import guard_parent
            try:
                guard_parent(runtime.parent.parent)
            except ValueError as error:
                raise RuntimeError('此目录已有上级整理记录，请从原工作区打开。') from error
        def inventory():
            return subprocess.run([sys.executable, '-B', os.fspath(runtime / 'workflow.py'), 'scan'],
                                  cwd=runtime, stdout=sys.stderr)
        if before_scan:
            # Let the first calendar follow the real inventory before even the
            # first scan snapshot exists. A crash releases the OS lock.
            lock = runtime / 'event-inventory.lock'
            if is_link(lock):
                raise RuntimeError('素材清单进度位置异常。')
            with file_lock(lock, wait=True):
                before_scan()
                result = inventory()
        else:
            result = inventory()
        if result.returncode:
            raise RuntimeError('未能建立本地素材清单，请检查扫描提示。')
    try:
        data = journal.load(state)
        media = [item for item in data['items'] if item['kind'] != 'other']
        videos_only = (data['status'] in ('awaiting_visual_review', 'adjusting')
                       and not data.get('current_round') and not data.get('errors') and media
                       and all(i['kind'] == 'video' and not i.get('paired_id') for i in media))
    except (KeyError, ValueError, TypeError) as error:
        raise RuntimeError('本地审核记录无法读取，已保留原记录。') from error
    return '?next=1&video=1' if videos_only else '?next=1'


def event_page(runtime, *, view_results=False):
    """A switch promises an editable desk. Viewing filed results is explicit."""
    data = journal.load(runtime / STATE_FILENAME)
    status = data['status']
    if status not in ('organized', 'awaiting_visual_review', 'adjusting'):
        raise RuntimeError('暂不能切换，请先在照片页查看进度或处理恢复提示。')
    if view_results:
        if status != 'organized':
            raise RuntimeError('当前没有已整理的只读结果，请重新检查工作台状态。')
    elif data.get('current_round') and data.get('archive_layout') != 'unified-v1':
        raise RuntimeError('尚未切换。当前为经典归档。要进入可编辑的事件整理 Beta，请在照片页点击「一键还原」。'
                           '本轮原件将回到原位，已保存的选择会保留。核验成功后再切换。')
    elif status == 'organized':
        raise RuntimeError('事件整理已完成。请先在照片页点击「继续调整」，再进入可编辑的事件整理 Beta。')
    return '?next=1&events=1'


def start(runtime, open_browser, *, next_desk=False, events=False, view_results=False, quiet=False):
    with file_lock(runtime / 'startup.lock', wait=True):
        version = revision()
        url = service_url(runtime, version)
        if not url:
            # A busy desk can time out on /health. Never replace its code or assets.
            try:
                with file_lock(runtime / f'server-v{APP_PROTOCOL}.lock'):
                    migrate_state(runtime)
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
                raise RuntimeError('审核台未启动。请检查系统权限及隐藏目录内的 service.log。')
        if next_desk or events:
            if view_results and not (runtime / STATE_FILENAME).exists():
                raise RuntimeError('当前没有已整理的只读结果。')
            run = journal.event_run(runtime) if events and not view_results else None
            def show_inventory():
                nonlocal open_browser
                if webbrowser.open(url + '?next=1&events=1'):
                    open_browser = False
            query = '?curating=' + run if run else next_page(
                runtime, before_scan=show_inventory if events and open_browser else None)
            if events and not run:
                if not (runtime / STATE_FILENAME).exists():
                    raise RuntimeError('当前为独立视频工作台，请先核对原工作区。')
                query = event_page(runtime, view_results=view_results)
            url += query
        if open_browser:
            webbrowser.open(url)
    if not quiet:
        print(url, flush=True)


def curation(runtime, *args):
    # A running service can retain its original version after files on disk change.
    for name in MODULES:
        path = runtime / name
        if is_link(path) or not path.is_file() or path.read_bytes() != (PACKAGE/'scripts'/name).read_bytes():
            raise RuntimeError(UPGRADE_WAIT)
    return subprocess.call([sys.executable,'-B','-X','utf8',os.fspath(runtime/'curation.py'),*args],cwd=runtime)


def reviewed(runtime, result):
    if result == 0 and (runtime/'curation-progress.json').exists():
        return curation(runtime,'refresh')
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, default=Path.cwd())
    sub = parser.add_subparsers(dest='command', required=True)
    prepare = sub.add_parser('curate')
    prepare.add_argument('--menu', choices=MENU, help='Start or resume a review by number or split mode')
    prepare.add_argument('--scope', choices=('all','photos','videos'))
    prepare.add_argument('--desk',choices=('events','classic','split'))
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
    task.add_argument('--timeout', type=int, default=60)
    for name in ('curation-begin','curation-submit'):
        task = sub.add_parser(name)
        task.add_argument('--run', required=True)
        task.add_argument('--batch', type=int, required=True)
        task.add_argument('--no-open', action='store_true')
        if name == 'curation-submit':
            task.add_argument('--begin-next', action='store_true')
            task.add_argument('decisions', nargs='?', type=lambda value: '-' if value == '-' else str(Path(value).resolve()))
        else:
            task.add_argument('--review-step')
            task.add_argument('--criterion')
            task.add_argument('--focus', nargs='+', type=int)
    sub.add_parser('diagnostics')
    sub.add_parser('event-plan').add_argument('batch', nargs='?', type=Path)
    for command in ('start', 'next', 'events'):
        entry = sub.add_parser(command)
        entry.add_argument('--no-open', action='store_true')
        if command == 'events':
            entry.add_argument('--view-results', action='store_true', help='Only browse an organized round')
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
    batch = sub.add_parser('apply-review')
    batch.add_argument('batch', type=lambda value: str(Path(value).resolve()))
    args = parser.parse_args()
    if args.command == 'curate' and args.menu and (args.scope or args.desk):
        parser.error('--menu selects both desk and scope')
    if args.command in ('curation-step','curation-wait') and not 1 <= args.timeout <= 300:
        parser.error('--timeout must be 1–300 seconds')
    run = getattr(args, 'run', None)
    if run is not None and not (run.isascii() and run.isalnum() and len(run)<=64):
        parser.error('Invalid review ID')
    runtime = None
    started = time.monotonic()
    result = 1
    mismatch = False
    try:
        if not WINDOWS:
            os.environ['PATH'] = '/opt/homebrew/bin:/usr/local/bin:' + os.environ.get('PATH', '')
        if args.command == 'status':
            # A mode check can precede deployment. Read data with the installed
            # code, even if the folder contains an older launcher.
            from workflow import status
            status(runtime_for(args.root, create=False))
            return 0
        observe = args.command in ('curation-next','curation-wait','curation-step','curation-begin','curation-submit','diagnostics')
        runtime = runtime_for(args.root, create=not observe)
        operation = 'working' if getattr(args, 'working', None) else args.command
        if operation != 'curate':
            diagnostics.command(runtime, operation, started, None, expected=getattr(args,'run',None))
        if observe:
            if not runtime.is_dir():
                raise ValueError('没有可接续的工作台。')
            stamp = runtime / 'package.revision'
            mismatch = is_link(stamp) or not stamp.is_file() or stamp.read_text() != revision()
            if args.command == 'diagnostics':
                data = diagnostics.bundle(runtime, mismatch=mismatch, probe_tools=True)
                with tempfile.NamedTemporaryFile(prefix='Photo-Curator-Diagnostics-', suffix='.zip',
                                                 delete=False) as out:
                    out.write(data)
                print(out.name)
                return 0
            if mismatch:
                raise RuntimeError(UPGRADE_WAIT)
            if args.command in ('curation-begin','curation-submit'):
                current = control.snapshot(runtime)
                if current.get('run') != args.run:
                    print(json.dumps(dict(status='changed', completed=False, may_finish=False,
                                          next_action=dict(type='check_workspace'))))
                    return 0
                if current.get('status')=='paused':
                    print(json.dumps(dict(control.instruction(current), status='paused')))
                    return 0
                if current.get('status')!='review' or current.get('claimed')!=args.batch or not current.get('claim'):
                    raise ValueError('当前任务已改变，请核对本轮与批次。')
                # A long inspection can outlive the desk. Rejoin before writing or
                # handing off, then revalidate run and claim under the worker lock.
                start(runtime,False,quiet=True)
                flags = ['--no-open'] if args.no_open else []
                if args.command == 'curation-submit' and args.begin_next:
                    flags.append('--begin-next')
                for field in ('decisions','review_step','criterion','focus'):
                    value = getattr(args,field,None)
                    if value:
                        flags.append('--'+field.replace('_','-'))
                        flags.extend(map(str,value) if isinstance(value,list) else [value])
                result = curation(runtime,args.command,'--run',args.run,'--batch',str(args.batch),*flags)
                return result
            report = control.follow(runtime, getattr(args, 'timeout', 0), args.run)
            if report['status'] == 'changed':
                runtime = None  # Never append an old wait to the replacement run.
            elif args.command == 'curation-step' and not report.get('worker_busy') and report.get('status') in ('review','checking','ready'):
                start(runtime,False,quiet=True)
                flags = ['--no-open'] if args.no_open else []
                if args.begin:
                    flags.append('--begin')
                result = curation(runtime, 'curation-step', '--run', args.run, *flags)
                return result
            print(json.dumps(report))
            result = 0
            return result
        receipt = PACKAGE / '.innosage-labs-revision'
        if args.command == 'curate' and receipt.is_file() and not is_link(receipt):
            with receipt.open(encoding='utf-8', errors='replace') as f:
                os.environ['PC_SKILL_REVISION'] = f.readline(42).strip()
        result = dispatch(args, runtime)
        return result
    except (OSError, ValueError, RuntimeError) as error:
        mismatch = str(error) == UPGRADE_WAIT
        print(str(error), file=sys.stderr)
        return 1
    finally:
        if runtime is not None:
            diagnostics.command(runtime, operation, started, result, mismatch, getattr(args,'run',None))


def dispatch(args, runtime):
    if args.command in ('curate','curation-status','open-curated'):
        start(runtime,False,quiet=True)
        flags = []
        if args.command == 'curate':
            desk, scope = MENU[args.menu] if args.menu else (args.desk or 'events', args.scope or 'all')
            flags = ['--scope', scope, '--desk', desk]
            if args.menu:
                flags.append('--resume')
        for flag in ('no_open','visual_only','pause'):
            if getattr(args, flag, False):
                flags.append('--'+flag.replace('_','-'))
        if getattr(args, 'working', None):
            flags.extend(['--working', *args.working])
        if args.command == 'curation-status':
            if args.review_step:
                flags.extend(['--review-step', args.review_step])
            if args.focus:
                flags.extend(['--focus', *args.focus])
            if args.criterion:
                flags.extend(['--criterion', args.criterion])
        return curation(runtime,args.command,*flags)
    if args.command == 'feedback':
        # Execute trusted installed code against the existing local desk.
        from feedback import main as review_feedback
        return review_feedback(runtime, args.args)
    if args.command in ('start', 'next', 'events'):
        start(runtime, not args.no_open, next_desk=args.command == 'next',
              events=args.command == 'events', view_results=getattr(args, 'view_results', False))
    elif args.command == 'event-plan':
        start(runtime, False)
        extra = [os.fspath(args.batch.resolve())] if args.batch else []
        result = subprocess.call([sys.executable, '-B', '-X', 'utf8', os.fspath(runtime / 'event_desk.py'),
                                *extra], cwd=runtime)
        return reviewed(runtime,result) if args.batch else result
    elif args.command == 'video-context':
        start(runtime, False)
        extra = args.args
        if len(extra) >= 2 and extra[0] in ('apply', 'review-speech', 'review-live', 'overview') and not extra[1].startswith('-'):
            # Resolve the batch from the launch directory before changing cwd.
            extra[1] = os.fspath(Path(extra[1]).resolve())
        result = subprocess.call([sys.executable, '-B', '-X', 'utf8', os.fspath(runtime / 'video_context.py'),
                                *extra], cwd=runtime)
        return reviewed(runtime,result) if extra and extra[0] in ('apply','review-speech','review-live','overview') else result
    elif args.command == 'video-grids':
        start(runtime, False)
        mode = '--retention' if args.retention else '--discover' if args.discover else '--grids'
        return subprocess.call([sys.executable, '-B', os.fspath(runtime / 'video_review.py'),
                                mode, *(args.extra or [])], cwd=runtime)
    elif args.command == 'video-review':
        start(runtime, False)
        extra = [str(args.analysis_batch.resolve())] if args.analysis_batch else []
        result = subprocess.call([sys.executable, os.fspath(runtime / 'video_review.py'), *extra], cwd=runtime)
        url = service_url(runtime)
        if result == 0 and not args.no_open:
            webbrowser.open(url + '?video=1')
        return reviewed(runtime,result)
    else:
        workflow = runtime / 'workflow.py'
        if not workflow.is_file():
            raise RuntimeError('请先启动审核台。')
        extra = [args.batch] if args.command == 'apply-review' else []
        result = subprocess.call([sys.executable, os.fspath(workflow), args.command, *extra], cwd=runtime)
        return reviewed(runtime,result) if args.command in ('apply-review','finish') else result
    return 0


if __name__ == '__main__':
    sys.exit(main())
