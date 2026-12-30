"""One-use Help handoff. Never execute code or commands named by a browser or folder."""
import contextlib
import hashlib
import http.client
import json
import os
import re
import secrets
import shutil
import subprocess
import time
from urllib.parse import urlsplit

import curation_control as control
import journal
from platform_io import (
    APP_PROTOCOL, Path, SHARED_ASSETS, STATE_FILENAME, STORAGE_SLOT, WINDOWS, active_v1_round, file_lock,
    is_link, service_address, slot_dir, validate_storage_metadata, workspace_root,
)

RECEIPT = '.innosage-labs-revision'
HANDOFF_VERSION = 2  # Consent digest and writer-lock protocol, independent of the app protocol.
TTL = 15 * 60
WRITERS = ('media-warm', 'video-prepare', 'video-context', 'video-grids', 'video-export',
           'event-inventory', 'operation')
LOCKS = ('review-helper', *WRITERS)
REASONS = {
    'changed': '文件夹、选片记录或声音设置已更改。 The folder, review or sound preference changed.',
    'expired': '指令已超过 15 分钟有效期。 The 15-minute prompt expired.',
    'replaced': '指令不匹配或已被替换。 The prompt does not match the latest request.',
    'inactive': '此工作台没有待接手的请求，指令可能已用过或工作台已重启。 '
                'No pending request here. The prompt may have been used or the workbench restarted.',
    'active': '新一轮分析已启动，请查看进度。 A fresh run is already active. Check its progress.',
    'reviewer': '请使用独立的新对话。 Use a new chat with a distinct reviewer identity.',
    'installation': '无法核实指令指定的安装位置或版本，请先核对 v2.1 安装。 '
                    'Could not verify the installation. Check the installed v2.1 path and version.',
    'tools': '请先检查本机媒体工具。 Check the required local media tools.',
    'busy': '文件夹正忙，请先等待当前操作完成。 Wait for the current operation to finish.',
    'offline': '无法联系签发指令的工作台。 Could not reach the workbench that issued the prompt.',
    'reopen': '工作台版本与当前技能不兼容。请用选项 3 重新打开同一文件夹，在新页面的帮助 → 从头重新分析中重新确认并复制指令，在新对话中发送。 '
              'The workbench and installed skill use different handoff versions. Reopen the same folder with option 3. '
              'On the new page use Help → Reset & Analyze from Scratch, confirm, copy and send in a new chat.',
}
RECOVERY = ('先核对新对话中的进度，已启动请勿再次重置。未启动时，在等待页点「获取新指令」并确认，'
            '复制到新对话发送。若已断开，用选项 3 重新打开同一文件夹，进入帮助 → 从头重新分析。\n'
            'Check the new chat for progress first. Never reset a started run. If nothing started, '
            'choose Get new prompt on the waiting page, confirm, then copy and send in a new chat. '
            'If disconnected, reopen the same folder with option 3 and use Help → Reset & Analyze from Scratch.')
CHANGED = REASONS['changed']
GUIDES = ('curation-guide', 'editorial-rubric', 'review', 'video-review', 'video-context', 'events')


def _blob(data):
    # Match setup.sh's git hash-object --no-filters without needing Git on PATH.
    return hashlib.sha1(b'blob %d\0' % len(data) + data).hexdigest()


def installed(package):
    """Verify the whole managed install, including guides absent from the copied runtime."""
    if not package.is_absolute() or package.name != 'is-photo-curator' or is_link(package):
        raise ValueError('installation')
    files = {}
    for path in package.rglob('*'):
        if is_link(path) or not (path.is_dir() or path.is_file()):
            raise ValueError('installation')
        if path.is_file():
            files[path.relative_to(package).as_posix()] = path.read_bytes()
    receipt = files.pop(RECEIPT, b'').decode('ascii').splitlines()
    if len(receipt) != 2 or not re.fullmatch('[a-f0-9]{40}', receipt[0]):
        raise ValueError('installation')
    required = ['SKILL.md', 'scripts/workspace.py', 'references/runtime.sha256',
                'references/quiet-sequences.png', *('references/' + g + '.md' for g in GUIDES)]
    platform = files.get('scripts/platform_io.py', b'')
    if (not all(files.get(k, b'').strip() for k in required)
            or b"STORAGE_SLOT = 'v2.1'" not in platform or b"WRITER_VERSION = '2.1'" not in platform):
        raise ValueError('installation')
    blobs = b''.join(('./%s\0%s\n' % (k, _blob(files[k]))).encode() for k in sorted(files))
    # The receipt covers the exact bytes. Git Bash may have checked out text files with CRLF.
    def runtime_hash(data):
        if WINDOWS and b'\0' not in data:
            data = data.replace(b'\r\n', b'\n')
        return hashlib.sha256(data).hexdigest()
    manifest = ''.join(runtime_hash(files[k]) + '  ' + k + '\n'
                       for k in sorted(files) if k.startswith(('scripts/', 'assets/')))
    if (_blob(blobs) != receipt[1] or
            manifest != files['references/runtime.sha256'].decode('utf-8').replace('\r\n', '\n')):
        raise ValueError('installation')
    return dict(revision=receipt[0], fingerprint=receipt[1])


def check_continuation(state, package, menu_one):
    """A consumed Help ticket stays bound to its original build. Never replay its clear."""
    origin = state['fresh_build']
    active = state.get('resume_build', origin)
    try:
        build = installed(package)
    except (OSError, ValueError) as exc:
        raise ValueError(REASONS['installation']) from exc
    if build == active:
        return build
    if not menu_one:
        raise ValueError('安装已更新，请用选项 1 核对并继续已保存的进度，无需重置。 '
                         'The installation changed. Choose option 1 to validate and resume saved work without a reset.')
    if (state.get('clearing') or not state.get('independent_review') or state.get('review_schema') != 2
            or not all(isinstance(b, dict) and all(re.fullmatch('[0-9a-f]{40}', str(b.get(k, '')))
                                                   for k in ('revision', 'fingerprint')) for b in (origin, active))):
        raise ValueError('无法安全接续此版本的进度。保留当前记录并导出诊断。 '
                         'Cannot safely resume this review version. Keep the saved review and export diagnostics.')
    return build


def safe(path):
    journal.check_parents(path)
    if is_link(path):
        raise ValueError(CHANGED)
    return path


@contextlib.contextmanager
def locks(runtime, keys, *, retry=False):
    # Final verification and usage settlement can still be writing after
    # completion. Retry acquisition only, never a claim or a partial clear.
    deadline = time.monotonic() + 2
    while True:
        with contextlib.ExitStack() as stack:
            try:
                for key in keys:
                    stack.enter_context(file_lock(safe(runtime / (key + '.lock'))))
            except BlockingIOError as error:
                if not retry:
                    raise
                if time.monotonic() >= deadline:
                    raise BlockingIOError(REASONS['busy']) from error
            else:
                yield
                return
        time.sleep(.05)


def authorize_helper(args, state):
    if not state.get('fresh_build'):
        return
    writes = (args.command in ('apply-review', 'finish', 'scan', 'open-curated')
              or (args.command == 'event-plan' and args.batch)
              or (args.command == 'video-review' and args.analysis_batch)
              or (args.command == 'live-moments' and args.suggest)
              or (args.command == 'video-context' and args.args and args.args[0] in
                  ('apply', 'review-speech', 'review-live', 'overview', 'sound-submit'))
              or (args.command == 'curation-status' and (args.pause or args.working)))
    if writes and control.checkpoint_info(state)['owner'] != 'same':
        if state.get('status') != 'ready' or os.environ.get('PC_REVIEW_RUN') != state.get('run'):
            raise ValueError('Use the new review chat or verify the completed run and set PC_REVIEW_RUN.')


def binding(runtime):
    """Compare current membership, including additions since the last *scan*.
    Only changes since consent invalidate the request. Never use old eligibility.
    """
    import scan
    root = workspace_root(runtime)
    manifest, metadata = validate_storage_metadata(root)
    entry = ((manifest or {}).get('slots') or {}).get(STORAGE_SLOT, {})
    if (runtime != slot_dir(root) or root.resolve(strict=True) != root or active_v1_round(root)
            or not metadata or metadata.get('slot') != STORAGE_SLOT
            or any(m.get('runtime_family') != 'v2' or m.get('writer_version') != '2.1'
                   for m in (metadata, entry))
            or any(safe(runtime / f).exists() for f in ('review-transition.json', 'video-review.json'))):
        raise ValueError(CHANGED)
    for folder in (SHARED_ASSETS, 'previews'):
        if not safe(runtime / folder).is_dir():
            raise ValueError(CHANGED)
    for name in ('service.log', 'service.url', 'curation-progress.json', '__pycache__'):
        safe(runtime / name)
    data = journal.load(safe(runtime / STATE_FILENAME))
    progress = control.snapshot(runtime)
    if (data.get('roots') != [str(root)] or data.get('current_round')
            or data.get('status') not in ('awaiting_visual_review', 'adjusting')
            or progress.get('status', 'idle') not in ('idle', 'ready', 'paused', 'blocked')
            or progress.get('review_schema', 1) > 2 or progress.get('claim')):
        raise ValueError(CHANGED)
    files, errors = scan.inventory_paths([root])
    if errors or not any(p.suffix.lower() in scan.IMAGES | scan.VIDEOS for _, p in files):
        raise ValueError(CHANGED)
    tools = [] if WINDOWS else ['swiftc']
    if any(p.suffix.lower() in scan.VIDEOS for _, p in files):
        tools += ['ffmpeg', 'ffprobe']
    if any(not shutil.which(tool) for tool in tools):
        raise ValueError('tools')
    if WINDOWS:
        import portable_images
        portable_images.image_tools()
    inventory = []
    for _, path in files:
        st = safe(path).stat()
        inventory.append((str(path), st.st_size, st.st_mtime_ns, st.st_ino))
    pref = safe(runtime / 'audio-preference.json')
    audio = pref.is_file() and journal.load(pref).get('enabled') is True
    # Compare content rather than the run id alone. Even a late manual edit invalidates consent.
    # A final open-curated can republish the same verified run after Help
    # opens. Bind the receipt and decisions, not the two publication clocks.
    if control.verified(progress):
        progress.pop('updated', None)
        progress['verification'].pop('verified_at', None)
    # The host may settle a decision response after the final command exits.
    usage = progress.get('usage_record')
    if isinstance(usage, dict):
        progress = dict(progress, usage_record={k: v for k, v in usage.items()
                                              if k not in ('attempts', 'external', 'unmetered')})
    state = [str(root), root.stat().st_ino, metadata, entry, inventory, data, progress, audio]
    for name in ('review-before.json', 'event-map.json', 'event-progress.json', 'audio-preference.json'):
        path = safe(runtime / name)
        state.append(journal.digest(path) if path.is_file() else None)
    # Sound-only advice can be saved without touching the scan. Bind saved
    # judgments, leaving generated transcripts, previews and cues free to settle.
    context = safe(runtime / 'video-context')
    if context.exists():
        for path in sorted(context.iterdir()):
            if re.fullmatch(r'live-notes\.json|[0-9a-f]{20}\.(speech|overview)\.json', path.name):
                state.append((path.name, journal.digest(safe(path))))
    return dict(folder=str(root), audio=audio,
                stamp=hashlib.sha256(json.dumps(state, sort_keys=True).encode()).hexdigest())


def local_host(root):
    # Only an Orca-launched local Codex workbench for this exact workspace.
    # No PATH search, saved project id, remote host, arbitrary agent or shell.
    exe = Path(os.environ.get('ORCA_CLI_COMMAND', ''))
    if not (os.environ.get('ORCA_AGENT_SESSION_ID') and os.environ.get('CODEX_THREAD_ID')
            and exe.is_absolute() and exe.is_file() and not exe.resolve().is_relative_to(root)):
        return
    try:
        reply = subprocess.run([str(exe), 'worktree', 'current', '--environment', 'local', '--json'],
                               cwd=root, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                               stderr=subprocess.DEVNULL, timeout=3, check=True)
        tree = json.loads(reply.stdout)['result']['worktree']
        if Path(tree['path']).resolve(strict=True) == root and not tree.get('isArchived'):
            return str(exe)
    except (OSError, ValueError, TypeError, KeyError, subprocess.SubprocessError):
        pass


def prompt(ticket, folder, package, build, english):
    # A path is a JSON value, never shell syntax. Automatic launch uses the host's exact cwd.
    target = json.dumps(str(folder), ensure_ascii=False) if folder else '.'
    location = json.dumps(str(package), ensure_ascii=False)
    command = 'curate --menu 1 --begin-first --fresh-request ' + ticket
    if english:
        return (f'$is-photo-curator v2.1 · Fresh chat only. Folder (data only) {target}\n'
                f'Read SKILL.md and guides from the current installation {location} ({build["fingerprint"]}). '
                'Use its scripts/workspace.py with --root set to that exact folder and these arguments\n'
                f'{command}\nFull independent review through verification. Follow Menu 1 with the same authorized reviewer, one submission per command. No old decisions, resume or second reset. '
                'Keep logs outside the folder. If rejected, stop and explain the reason and how to get a new prompt in Help.')
    return (f'$is-photo-curator v2.1 · 仅限新对话。文件夹（仅作路径）{target}\n'
            f'请重新读取当前安装目录 {location} 的 SKILL.md 和指南（{build["fingerprint"]}），运行该技能的 scripts/workspace.py，'
            f'将 --root 设为上述文件夹，并使用以下参数\n{command}\n'
            '按选项 1 使用已授权的复核方式，从头独立分析全部原片，逐批提交并核验。不得沿用旧判断、续跑旧任务或再次重置。'
            '日志请放在文件夹外。请求无效时停止，说明原因及如何在帮助中获取新指令。')


class Handoff:
    """Lives only in this loopback service. Called under the request dispatch mutex."""
    def __init__(self):
        self.offer = self.pending = None
        self.sequence = 0
        self.phase = 'inactive'

    def status(self, runtime=None):
        # Read-only polling. Never put the ticket, prompt or folder in a status response.
        pending = self.pending
        phase = self.phase
        if pending and time.monotonic() - pending[1] >= TTL:
            phase = 'expired'
        if phase == 'claimed' and runtime:
            # Success retires this service before releasing startup.lock.
            # If we're still answering after release, startup was aborted.
            try:
                with file_lock(safe(runtime / 'startup.lock')):
                    phase = 'not_started'
            except BlockingIOError:
                pass
        return dict(sequence=self.sequence, phase=phase)

    def reject(self, reason):
        self.pending = None
        self.phase = reason
        raise ValueError(reason)

    def handle(self, runtime, payload):
        op = payload['op']
        root = workspace_root(runtime)
        package = Path(os.environ.get('PC_INSTALLED_SKILL', Path.home() / '.agents/skills/is-photo-curator'))
        try:
            if package.resolve(strict=True).is_relative_to(root):
                raise ValueError('installation')
            build = installed(package)
        except (OSError, ValueError) as exc:
            raise ValueError('installation') from exc
        now = time.monotonic()
        if op == 'preview':
            scope = binding(runtime)
            # A manual replacement explicitly retires the old prompt before
            # showing consent. A stale drawer cannot cancel a newer request.
            if 'replace' in payload:
                if payload['replace'] != self.sequence or self.status(runtime)['phase'] == 'claimed':
                    raise ValueError('replaced')
                self.pending = None
                self.phase = 'replaced'
                host = None
            else:
                host = local_host(root)
            self.offer = (secrets.token_hex(24), now, scope, host, package, build)
            return dict(token=self.offer[0], folder=str(root), audio=scope['audio'],
                        revision=build['revision'][:8], automatic=bool(host))
        if op == 'claim':
            if not self.pending:
                raise ValueError('inactive')
            ticket, issued, scope, receipt = self.pending
            if payload.get('ticket') != ticket:
                raise ValueError('replaced')
            if now - issued >= TTL:
                self.reject('expired')
            if not payload.get('reviewer') or payload['reviewer'] == control.reviewer({'run': ticket}):
                raise ValueError('reviewer')
            if build != receipt:
                self.reject('installation')
            if payload.get('package') != str(package) or payload.get('build') != build:
                raise ValueError('installation')
            # The launcher holds review-helper and startup. Browser saves run
            # inside this dispatch mutex, so take the data writers here.
            with locks(runtime, ('curation', *WRITERS), retry=True):
                try:
                    current = binding(runtime)
                except (OSError, RuntimeError, ValueError) as exc:
                    self.reject('tools' if str(exc) == 'tools' else 'changed')
                if current != scope:
                    self.reject('changed')
                if time.monotonic() - issued >= TTL:
                    self.reject('expired')
                self.offer = self.pending = None
                self.phase = 'claimed'
                return dict(scope=scope)
        if op != 'confirm' or not self.offer:
            raise ValueError(CHANGED)
        token, issued, scope, host, offered_package, offered_build = self.offer
        if token != payload.get('token'):
            raise ValueError('replaced')
        if now - issued >= TTL:
            raise ValueError('expired')
        if package != offered_package or build != offered_build:
            raise ValueError('installation')
        with locks(runtime, ('startup', 'curation', *LOCKS)):
            if scope != binding(runtime):
                raise ValueError(CHANGED)
            self.offer = None
            ticket = secrets.token_hex(32)
            self.sequence += 1
            self.phase = 'waiting'
            self.pending = (ticket, time.monotonic(), scope, build)
        english = payload.get('language') == 'en'
        launched = False
        if host and local_host(root) == host:
            try:
                subprocess.run([host, 'agent', 'launch', '--environment', 'local', '--worktree', 'path:' + str(root),
                                '--agent', 'codex', '--surface', 'chat', '--focus', '--json',
                                '--prompt', prompt(ticket, None, package, build, english)],
                               cwd=root, check=True, timeout=10, stdin=subprocess.DEVNULL,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                launched = True
            except (OSError, subprocess.SubprocessError):
                pass  # Even an ambiguous launch can redeem the same request only once.
        return dict(phase='waiting', automatic=launched, sequence=self.sequence,
                    prompts=[prompt(ticket, root, package, build, en) for en in (False, True)])


def redeem(runtime, package, ticket):
    """Launcher only. Contact exactly this session without proxy or redirect handling."""
    if not re.fullmatch('[0-9a-f]{64}', ticket):
        raise ValueError('replaced')
    build = installed(package)
    prior = control.snapshot(runtime)
    reviewer = control.reviewer({'run': ticket})
    if prior.get('fresh_build') and prior.get('status') in ('preparing', 'review', 'checking'):
        raise ValueError('active')
    if not reviewer or control.checkpoint_info(prior)['owner'] == 'same':
        raise ValueError('reviewer')
    request = dict(action='fresh', op='claim', ticket=ticket, package=str(package), build=build, reviewer=reviewer)
    try:
        url = urlsplit(service_address(runtime))
        with contextlib.closing(http.client.HTTPConnection('127.0.0.1', url.port, timeout=15)) as client:
            # An older process can read a new install receipt but still use
            # different consent rules. Check before sending the ticket.
            client.request('GET', url.path + 'health')
            response = client.getresponse()
            health = json.load(response)
    except (OSError, ValueError, http.client.HTTPException) as exc:
        raise ValueError('offline') from exc
    if response.status != 200 or not isinstance(health, dict) or health.get('workspace') != str(workspace_root(runtime)):
        raise ValueError('offline')
    if health.get('protocol') != APP_PROTOCOL or health.get('fresh_handoff') != HANDOFF_VERSION:
        raise ValueError('reopen')
    try:
        with contextlib.closing(http.client.HTTPConnection('127.0.0.1', url.port, timeout=15)) as client:
            client.request('POST', url.path + 'review-help', json.dumps(request),
                           {'Origin': 'http://' + url.netloc, 'Content-Type': 'application/json'})
            response = client.getresponse()
            result = json.load(response)
    except (OSError, ValueError, http.client.HTTPException) as exc:
        raise ValueError('offline') from exc
    if response.status != 200:
        reason = result.get('error') if isinstance(result, dict) else None
        raise ValueError(reason if isinstance(reason, str) and reason in REASONS else 'changed')
    if not isinstance(result, dict) or 'scope' not in result:
        raise ValueError('offline')
    scope = result['scope']
    if scope != binding(runtime):
        raise ValueError(CHANGED)
    return dict(scope=scope, package=str(package), build=build)


# Strictly generated review inputs. Never remove a directory, an unknown file,
# a move journal, an export receipt, the slot or any part of another version.
REVIEW_FILES = (
    'review-before.json', 'scan.pending.json', 'pause-request.json', 'event-map.json',
    'event-progress.json', 'media-warm.json', 'video-preview-progress.json',
    'preview', 'grids-tool', 'screen-ocr', 'video-people',
)
DERIVATIVES = {
    'previews': r'[0-9a-f]{20}\.jpg',
    'grids': r'(index|generation)\.json|grid-\d+\.jpg',
    'video-context': r'live-notes\.json|[0-9a-f]{20}(\.speech|\.overview)?\.json',
    'video-context/live': r'[0-9a-f]{64}\.json',
    'video-context/details': r'[0-9a-f]{64}(\.ref)?|detail-[0-9a-f]{24}\.jpg',
    'video-context/moments': r'[0-9a-f]{64}\.jpg',
    'feedback-evidence': r'[0-9a-f]{64}\.(json|jpg)',
    'live-samples': r'[0-9a-f]{64}\.jpg',
    'live-stills': r'[0-9a-f]{64}\.jpg',
    'short-clip-grids': r'[0-9a-f]{64}\.jpg',
    **{name: r'index\.json|(grid|overview)-[0-9a-f]{24}\.jpg'
       for name in ('video-grids', 'video-extra', 'video-retention')},
}


def review_files(runtime):
    for name in REVIEW_FILES:
        if safe(runtime / name).exists():
            yield runtime / name
    for folder, pattern in DERIVATIVES.items():
        directory = safe(runtime / folder)
        if directory.exists():
            for path in directory.iterdir():
                if re.fullmatch(pattern, path.name):
                    yield safe(path)
    cache = safe(runtime / 'video-preview')
    if cache.exists():
        for folder in cache.iterdir():
            if re.fullmatch('[a-f0-9]{64}', folder.name):
                for name in ('analysis.json', 'segments.json'):
                    path = safe(folder / name)
                    if path.exists():
                        yield path


def keep_import(path):
    # Preserve owner-provided subtitle content separately. Never feed it into a new run.
    if path.parent.name != 'video-context' or not re.fullmatch(r'[0-9a-f]{20}\.json', path.name):
        return
    try:
        data = journal.load(path)
    except (ValueError, UnicodeError):
        return  # A damaged disposable index cannot be used as analysis.
    speech = data.get('speech') if isinstance(data, dict) else None
    if not isinstance(speech, dict) or speech.get('engine') not in ('SRT', 'VTT'):
        return
    folder = safe(path.parent.parent / 'imported-subtitles')
    folder.mkdir(exist_ok=True, mode=0o700)
    output = safe(folder / (journal.digest(path) + '.json'))
    if not output.exists():
        journal.save(output, dict(id=path.stem, sha256=data.get('sha256'), engine=data['speech']['engine'],
                                  cues=[c for c in data['cues'] if c.get('kind') == 'speech']))


def ready(runtime, grant):
    if service_address(runtime) != grant['service']:
        return False
    url = urlsplit(grant['service'])
    with contextlib.closing(http.client.HTTPConnection('127.0.0.1', url.port, timeout=3)) as client:
        client.request('GET', url.path + 'health')
        response = client.getresponse()
        if response.status != 200:
            return False
        health = json.load(response)
    return (health.get('workspace') == str(workspace_root(runtime)) and health.get('protocol') == APP_PROTOCOL
            and health.get('revision') == os.environ['PC_RUNTIME_SHA256'])


def begin(runtime, grant, state, publish):
    """Called only in the running preparation process, with curation.lock held.
    An interrupted clear is repeatable from its new run marker. No undo bundle.
    """
    import video_review
    root = workspace_root(runtime)
    with locks(runtime, LOCKS, retry=bool(grant)):
        video_review.guard_parent(root.parent)
        root_id = hashlib.sha256(str(root).encode()).hexdigest()
        if grant:
            if installed(Path(grant['package'])) != grant['build'] or grant['scope'] != binding(runtime):
                raise ValueError(CHANGED)
            state.update(independent_review=True, audio=grant['scope']['audio'],
                         fresh_build=grant['build'], clearing=root_id)
        else:
            validate_storage_metadata(root)
            if (state.get('clearing') != root_id or state.get('status') != 'preparing'
                    or active_v1_round(root) or not state.get('fresh_build')):
                raise ValueError(CHANGED)
            state['audio'] = control.audio_enabled(runtime)
        safe(runtime / STATE_FILENAME)
        paths = list(review_files(runtime))
        for path in paths:
            if not path.is_file() or not os.access(path.parent, os.W_OK):
                raise ValueError(CHANGED)
        if grant and not ready(runtime, grant):
            raise ValueError(CHANGED)
        for path in paths:
            keep_import(path)
        # This is the commit point. Only the fresh run can recover an interrupted clear.
        publish(state)
        journal.save(runtime / STATE_FILENAME, dict(version=2, roots=[str(root)], status='scanning',
                     total=0, done=0, items=[], groups=[], errors=[], analysis_complete=False))
        for path in paths:
            safe(path).unlink()
        state.pop('clearing')
        publish(state)
