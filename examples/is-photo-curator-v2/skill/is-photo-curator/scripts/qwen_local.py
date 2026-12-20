"""Optional Apple Silicon ASR. Only install() can download packages or checkpoints."""
import atexit
import json
import os
from pathlib import Path
import platform
import re
import select
import shutil
import subprocess
import sys
import threading

ENGINE = 'Qwen3-ASR-1.7B'
MODELS = [('Qwen/' + ENGINE, '7278e1e70fe206f11671096ffdd38061171dd6e5', 'model'),
          ('Qwen/Qwen3-ForcedAligner-0.6B', 'c7cbfc2048c462b0d63a45797104fc9db3ad62b7', 'aligner')]
APPLE = sys.platform == 'darwin' and platform.machine() == 'arm64'
_LOCK = threading.Lock()
_worker = None


def location(home):
    return Path(home) / 'qwen-mlx-0.4.4'


def runtime(home):
    if not APPLE:
        return
    root = location(home)
    python = root / 'venv/bin/python'
    try:
        files = json.loads((root / 'verified.json').read_text())
        if ('model/config.json' in files and 'aligner/config.json' in files and os.access(python, os.X_OK) and
                all((root / f).stat().st_size == size for f, size in files.items())):
            return ENGINE, str(python), root
    except (OSError, ValueError, AttributeError, TypeError):
        pass


def install(home):
    if not APPLE:
        raise RuntimeError('Qwen MLX 需要 Apple 芯片的 Mac。')
    root = location(home)
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    python = root / 'venv/bin/python'
    # Apple system Python may still be 3.9. Keep MLX outside the workbench environment.
    candidates = [sys.executable, '/opt/homebrew/bin/python3.12', '/opt/homebrew/bin/python3',
                  shutil.which('python3.12'), shutil.which('python3')]
    for exe in candidates:
        if exe and os.path.isabs(exe) and os.access(exe, os.X_OK) and subprocess.run(
                [exe, '-I', '-c', 'import sys,platform; sys.exit(sys.version_info < (3,10) or platform.machine()!="arm64")']).returncode == 0:
            break
    else:
        raise RuntimeError('请先配置 Apple 芯片版本的 Python 3.10+。')
    def run(*args):
        subprocess.run(args, check=True, cwd=root, stdout=sys.stderr, timeout=3600)
    run(exe, '-I', '-m', 'venv', str(root / 'venv'))
    run(python, '-I', '-m', 'pip', '--isolated', 'install', '--only-binary=:all:',
        '--disable-pip-version-check', 'mlx-qwen3-asr==0.4.4')
    run(python, '-I', str(Path(__file__).resolve()), 'download')


def download():
    from huggingface_hub import snapshot_download
    files = {}
    for repo, revision, folder in MODELS:
        snapshot_download(repo, revision=revision, local_dir=folder,
                          allow_patterns=['*.safetensors', '*.json', 'merges.txt'])
        for file in Path(folder).iterdir():
            if file.is_file():
                files[str(file)] = file.stat().st_size
    for package in ('mlx_qwen3_asr', 'numpy', 'regex', 'huggingface_hub', 'mlx'):
        directory = next(Path('venv/lib').glob('python*/site-packages/' + package))
        for file in directory.iterdir():
            if file.is_file() and (file.suffix in ('.so', '.dylib', '.metallib') or file.name == '__init__.py'):
                files[str(file)] = file.stat().st_size
    # Exercise both model loaders offline before advertising readiness.
    run_check = [sys.executable, '-I', str(Path(__file__).resolve()), 'check']
    subprocess.run(run_check, check=True, timeout=240)
    manifest = Path('verified.tmp')
    manifest.write_text(json.dumps(files))
    manifest.replace('verified.json')


def phrases(words):
    """Group aligned characters and words into readable, bounded subtitle cues."""
    lines = []
    for word in words:
        text = word['text'].strip()
        start, end = word['start'], word['end']
        if not text:
            continue
        if lines and start - lines[-1][1] < .65 and end - lines[-1][0] <= 6 and len(lines[-1][2]) < 54:
            line = lines[-1]
            space = ' ' if re.search('[a-zA-Z0-9]$', line[2]) and re.match('[a-zA-Z0-9]', text) else ''
            line[1] = max(line[1], end)
            line[2] += space + text
        else:
            lines.append([start, end, text])
    return lines


def serve(check):
    os.environ.update(HF_HUB_OFFLINE='1', HF_HUB_DISABLE_TELEMETRY='1')
    from mlx_qwen3_asr import ForcedAligner, transcribe
    aligner = ForcedAligner(str(Path('aligner').resolve()))
    model = str(Path('model').resolve())
    if check:
        from mlx_qwen3_asr import load_model
        load_model(model)
        aligner._ensure_loaded()
        return
    while select.select([sys.stdin], [], [], 90)[0]:
        line = sys.stdin.readline()
        if not line:
            return
        path, language = json.loads(line)
        result = transcribe(path, model=model, language={'zh':'Chinese', 'en':'English',
                            'yue':'Cantonese'}.get(language), forced_aligner=aligner, return_timestamps=True)
        if getattr(result, 'truncated', False) or (result.text.strip() and not result.segments):
            raise RuntimeError('Incomplete timestamp alignment')
        print(json.dumps([result.language, phrases(result.segments or [])]), flush=True)


def stop():
    global _worker
    if _worker:
        if _worker.poll() is None:
            _worker.kill()
        _worker.wait()
        _worker.stdin.close()
        _worker.stdout.close()
        _worker = None


atexit.register(stop)


def transcribe(runtime_info, wav, language, span):
    # Reuse MLX across short recordings. Release memory after 90 seconds idle.
    global _worker
    _, python, root = runtime_info
    with _LOCK:
        for attempt in range(2):
            if not _worker or _worker.poll() is not None:
                stop()
                _worker = subprocess.Popen([python, '-I', str(Path(__file__).resolve()), 'serve'],
                    cwd=root, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
            try:
                _worker.stdin.write((json.dumps([str(wav), language]) + '\n').encode())
                _worker.stdin.flush()
                if not select.select([_worker.stdout], [], [], max(180, 5 * span))[0]:
                    stop()
                    raise TimeoutError('Local ASR timed out')
                line = _worker.stdout.readline()
                if line:
                    return json.loads(line)
            except BrokenPipeError:
                pass
            stop()
        raise RuntimeError('无法加载本机 Qwen 模型或时间对齐工具。')


if __name__ == '__main__':
    if sys.argv[1] == 'download':
        download()
    else:
        serve(sys.argv[1] == 'check')
