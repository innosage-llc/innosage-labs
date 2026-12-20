"""Optional, offline speech evidence. Only the explicit --install action downloads files."""
import argparse
import hashlib
import importlib.util
import json
import math
import os
import platform
import re
import shutil
import subprocess
import sys
import tempfile
import wave
import zipfile

import journal
import qwen_local
import video_progress as vp
from platform_io import WINDOWS, Path, is_link, run_media_process

# Pinned to the multilingual model's LFS SHA-256 and Scoop's whisper-cpp 1.9.6 manifest.
_MODEL = 'ggml-base.bin'
_MODEL_URL = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/fb5ed9369c26eaf08392504d8446da431e0fffb9/' + _MODEL
_MODEL_SHA = '60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe'
_BUILD = 'b5907'
_WIN = {
    'x64': ('whisper-bin-x64.zip', 'ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b'),
    'arm64': ('whisper-bin-win-cpu-arm64.zip', '4e522946827dcbc517d3cd7ee8d6cfe760e8143076924ac8513622694aa3ccfd'),
}
_CHUNK = 600  # bounded PCM and model memory for long recordings


def _home():
    if WINDOWS:
        base = Path(os.environ.get('LOCALAPPDATA') or Path.home() / 'AppData/Local')
    elif sys.platform == 'darwin':
        base = Path.home() / 'Library/Application Support'
    else:
        base = Path.home() / '.local/share'
    return base / 'PhotoCurator/v2/audio'


def _binary(name):
    paths = [_home() / _BUILD / name, _home() / name] if name == 'whisper-cli' else []
    if WINDOWS:
        paths = [p.with_suffix('.exe') for p in paths]
    else:
        paths.extend([Path('/opt/homebrew/bin') / name, Path('/usr/local/bin') / name])
    found = shutil.which(name)
    if found:
        paths.append(Path(found))
    return next((str(p.absolute()) for p in paths if p.is_file() and os.access(p, os.X_OK)), None)


def _cli():
    override = os.environ.get('PHOTO_CURATOR_WHISPER_CLI')
    if override:
        path = Path(override).expanduser()
        return str(path) if path.is_absolute() and path.is_file() else None
    return _binary('whisper-cli')


def _runtime():
    local = qwen_local.runtime(_home())
    if local:
        return local
    override = os.environ.get('PHOTO_CURATOR_WHISPER_MODEL')
    cli = _cli()
    if override:
        model = Path(override).expanduser()
        if not model.is_absolute():
            return None
        if model.is_dir() and (model / 'model.bin').is_file() and (model / 'tokenizer.json').is_file():
            if importlib.util.find_spec('faster_whisper'):
                return 'faster-whisper', None, model
        elif model.is_file() and model.suffix == '.pt':
            if importlib.util.find_spec('whisper'):
                return 'whisper', None, model
        elif cli and model.is_file():
            return 'whisper.cpp', cli, model
        return None
    if cli and (_home() / _MODEL).is_file():
        return 'whisper.cpp', cli, _home() / _MODEL
    return None


def _download(url, dest, expected):
    # A private staging directory prevents partial downloads from becoming active.
    run_media_process(['curl.exe' if WINDOWS else 'curl', '-q', '-fsSL', '--proto', '=https',
                       '--proto-redir', '=https', '--retry', '2', '--max-time', '900',
                       '-o', os.fspath(dest), url], check=True, timeout=2800)
    digest = hashlib.sha256()
    with dest.open('rb') as data:
        for block in iter(lambda: data.read(1024 * 1024), b''):
            digest.update(block)
    if digest.hexdigest() != expected:
        raise RuntimeError('语音组件校验失败，已停止安装。')


def install(verifying):
    """Explicit opt-in only. Do not run as a side effect of scanning or opening a desk."""
    home = _home()
    if qwen_local.APPLE:
        journal.check_parents(home / 'check')
        qwen_local.install(home, verifying)
        return
    journal.check_parents(home / 'check')
    home.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=home) as tmp:
        stage = Path(tmp)
        if not _cli() and WINDOWS:
            arch = os.environ.get('PROCESSOR_ARCHITEW6432') or platform.machine()
            filename, checksum = _WIN['arm64' if arch.lower() == 'arm64' else 'x64']
            url = f'https://github.com/ggml-org/whisper.cpp/releases/download/{_BUILD}/{filename}'
            _download(url, stage / 'cli.zip', checksum)
            binaries = stage / 'bin'
            binaries.mkdir()
            with zipfile.ZipFile(stage / 'cli.zip') as archive:
                for member in archive.infolist():
                    name = member.filename.replace('\\', '/').split('/')[-1]
                    if name == 'whisper-cli.exe' or re.fullmatch(r'[a-zA-Z0-9_.-]+\.dll', name, re.I):
                        with archive.open(member) as src, (binaries / name).open('xb') as out:
                            shutil.copyfileobj(src, out)
            if not (binaries / 'whisper-cli.exe').is_file():
                raise RuntimeError('未找到 whisper-cli.exe，安装已中止。')
            binaries.rename(home / _BUILD)
        elif not _cli() and sys.platform == 'darwin' and _binary('brew'):
            run_media_process([_binary('brew'), 'install', 'whisper-cpp'],
                              stdout=sys.stderr, check=True, timeout=1800)
        if not _cli():
            raise RuntimeError('请安装 whisper-cli 或通过 PHOTO_CURATOR_WHISPER_CLI 指定本地可执行文件。')
        if not (_home() / _MODEL).exists() and not os.environ.get('PHOTO_CURATOR_WHISPER_MODEL'):
            _download(_MODEL_URL, stage / _MODEL, _MODEL_SHA)
            (stage / _MODEL).rename(home / _MODEL)
        verifying()
        run_media_process([_cli(), '--help'], check=True, capture_output=True, timeout=30)


def _transcribe(runtime, wav, language, span):
    engine, cli, model = runtime
    if engine == qwen_local.ENGINE:
        return qwen_local.transcribe(runtime, wav, language, span)
    if engine == 'whisper.cpp':
        # Relative input/output names also work on Windows builds with narrow argv.
        run_media_process([cli, '-m', str(model), '-f', wav.name, '-l', language,
                           '-oj', '-of', 'result', '-np'], cwd=wav.parent, check=True,
                          stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                          stderr=subprocess.DEVNULL, timeout=max(180, 5 * span))
        data = json.loads((wav.parent / 'result.json').read_text(encoding='utf-8'))
        return data.get('result', {}).get('language'), [
            (s['offsets']['from'] / 1000, s['offsets']['to'] / 1000, s['text'])
            for s in data['transcription']]
    # Existing user-provided checkpoints only. Neither backend receives a remote model ID.
    lang = None if language == 'auto' else language
    if engine == 'faster-whisper':
        from faster_whisper import WhisperModel
        local = WhisperModel(str(model), device='cpu', compute_type='int8', local_files_only=True)
        words, info = local.transcribe(str(wav), language=lang, vad_filter=True)
        return info.language, [(s.start, s.end, s.text) for s in words]
    import whisper
    local = whisper.load_model(str(model), device='cpu')
    data = local.transcribe(str(wav), language=lang, fp16=False, verbose=None)
    return data.get('language'), [(s['start'], s['end'], s['text']) for s in data['segments']]


def _has_signal(audio, start, end):
    """Reject near-digital silence, including model hallucinations over a silent tail."""
    rate = audio.getframerate()
    audio.setpos(min(audio.getnframes(), int(start * rate)))
    left = max(0, int((end - start) * rate))
    while left > 0:
        buf = audio.readframes(min(left, rate))
        if not buf:
            break
        if any(abs(v) > 8 for v in memoryview(buf).cast('h')):
            return True
        left -= len(buf) // 2
    return False


def _audio_args(source):
    """Screen capture may store desktop sound and microphone on separate streams."""
    probe = run_media_process(['ffprobe', '-v', 'error', '-protocol_whitelist', 'file',
                               '-select_streams', 'a', '-show_entries', 'stream=index,codec_name,codec_tag_string',
                               '-of', 'json', os.fspath(source)], capture_output=True, check=True, timeout=30)
    streams = json.loads(probe.stdout)['streams']
    # Some FFmpeg builds only report the APAC sample entry tag.
    return _track_args(['apac' if (s.get('codec_tag_string') or '').lower() == 'apac'
                        else s.get('codec_name') for s in streams])


def _track_args(codecs):
    # iPhone MOV can contain a second spatial rendition (APAC) alongside AAC.
    # Keep all regular tracks, including separate microphones. Some ffmpeg
    # builds identify APAC but fail the entire filter graph if asked to decode it.
    indices = [i for i, name in enumerate(codecs) if name not in ('apple_apac', 'apac')]
    if not indices:
        indices = list(range(len(codecs)))
    tracks = len(indices)
    resample = 'aresample=16000:async=1:first_pts=0'
    if tracks < 2:
        return indices, ['-map', f'0:a:{indices[0] if tracks else 0}', '-af', resample], len(codecs)
    # Preserve late microphone starts and gaps before mixing. Never rewrite the original.
    streams = ''.join(f'[0:a:{stream}]{resample},aformat=channel_layouts=mono[a{i}];'
                      for i, stream in enumerate(indices))
    inputs = ''.join(f'[a{i}]' for i in range(tracks))
    mix = f'{inputs}amix=inputs={tracks}:duration=longest:dropout_transition=0[mix]'
    return indices, ['-filter_complex', streams + mix, '-map', '[mix]'], len(codecs)


def _chunk(source, runtime, language, duration, start, audio_args):
    # Include a few seconds of context across boundaries. Keep each utterance
    # in the chunk containing its midpoint. Never return a truncated file as complete.
    offset = max(0, start - 4)
    stop = min(duration, start + _CHUNK)
    span = min(duration, stop + 4) - offset
    with tempfile.TemporaryDirectory() as tmp:
        wav = Path(tmp) / 'audio.wav'
        run_media_process(['ffmpeg', '-nostdin', '-v', 'error', '-protocol_whitelist', 'file',
                           '-ss', str(offset), '-i', os.fspath(source), '-t', str(span), *audio_args,
                           '-vn', '-ac', '1',
                           '-ar', '16000', '-c:a', 'pcm_s16le', os.fspath(wav)],
                          check=True, capture_output=True, timeout=max(60, span))
        with wave.open(os.fspath(wav), 'rb') as pcm:
            end_audio = min(span, pcm.getnframes() / pcm.getframerate())
            if not _has_signal(pcm, 0, end_audio):
                return None, [], False
            detected, lines = _transcribe(runtime, wav, language, span)
            segments = []
            for begin, end, text in lines:
                if not (math.isfinite(begin) and math.isfinite(end)):
                    continue
                a, b = max(0, begin), min(end_audio, end)
                if a >= b or not start <= offset + (a + b) / 2 < stop:
                    continue
                text = ' '.join(text.split())
                if not text or re.fullmatch(r'\[.*?\]|\(.*?\)|【.*?】|♪+', text):
                    continue
                if not _has_signal(pcm, a, b):
                    continue
                a, b = round(offset + a, 3), min(duration, round(offset + b, 3))
                if a < b:
                    segments.append({'at': a, 'end': b, 'text': text})
            return detected, segments, True


def analyze(source, duration, *, language='auto'):
    """Return candidate speech with source timestamps, never a highlight decision."""
    result = {'engine': '', 'segments': [], 'language': language}
    try:
        path = Path(source).absolute()
        journal.check_parents(path)
        if (not path.is_file() or is_link(path) or type(duration) not in (float, int)
                or not math.isfinite(duration) or duration <= 0 or language not in ('auto', 'zh', 'yue', 'en')):
            return dict(result, status='failed', reason='请检查视频文件、时长或转写语言。')
        indices, audio_args, total = _audio_args(path)
        tracks = len(indices)
        result['audio_tracks'] = total
        if not tracks:
            return dict(result, status='no_audio', reason='没有音轨。')
        runtime = _runtime()
        if not runtime:
            return dict(result, status='unavailable', reason='未配置本地语音引擎或模型，原声待听。')
        result['engine'] = runtime[0]
        note = f'转写混合了 {tracks} 条音轨，预览和导出只含第一条，请核对原片。' if tracks > 1 else ''
        if tracks != total:
            result['transcribed_tracks'] = [i + 1 for i in indices]
            note += '已使用普通音轨，未转写附加的空间音轨。'
            if 0 not in indices:
                note += '预览和导出只含第一条音轨，请核对原片。'
        if language == 'yue' and runtime[0] != qwen_local.ENGINE and 'large-v3' not in runtime[2].name.lower():
            language = 'zh'
            note += '当前模型按中文转写粤语，请对照原声核实。'
        segments, signal = [], False
        for start in range(0, math.ceil(duration), _CHUNK):
            vp.step('speech', part=start//_CHUNK+1, parts=math.ceil(duration/_CHUNK))
            detected, lines, audible = _chunk(path, runtime, language, duration, start, audio_args)
            signal |= audible
            if detected and result['language'] == 'auto':
                result['language'] = detected
            for line in sorted(lines, key=lambda s: s['at']):
                if segments and line['at'] < segments[-1]['end'] and line['text'] == segments[-1]['text']:
                    segments[-1]['end'] = max(segments[-1]['end'], line['end'])
                else:
                    segments.append(line)
        if segments:
            return dict(result, status='ready', reason=note, segments=segments)
        if signal:
            return dict(result, status='no_speech', reason=note+'未识别出可用台词，环境声仍需试听。')
        return dict(result, status='silent', reason='音轨接近静音。')
    except subprocess.TimeoutExpired:
        return dict(result, status='failed', reason='本地转写超时，原声待听。')
    except subprocess.CalledProcessError as error:
        if b'matches no streams' in (error.stderr or b''):
            return dict(result, status='no_audio', reason='没有音轨。')
        if b'no decoder found' in (error.stderr or b'').lower():
            return dict(result, status='failed', reason='本机无法解码此音轨，请检查 FFmpeg 或导入字幕。')
        return dict(result, status='failed', reason='音频解码或本地转写失败，请检查引擎和模型。')
    except Exception as error:
        # Optional model libraries raise backend-specific exceptions. Do not echo paths or private text.
        return dict(result, status='failed', reason=f'本地转写未完成（{type(error).__name__}），原声待听。')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument('--status', action='store_true', help='Check local configuration only')
    action.add_argument('--install', action='store_true', help='Install Qwen MLX on Apple Silicon or multilingual Whisper elsewhere')
    args = parser.parse_args()
    try:
        if args.install and not _runtime():
            import audio_setup
            with audio_setup.track(_home(), 'speech') as verifying:
                install(verifying)
                if not _runtime():
                    raise RuntimeError('未能验证对白组件。')
        local = _runtime()
        print(json.dumps({'status': 'ready' if local else 'unavailable', 'engine': local[0] if local else ''}))
        if args.install and not local:
            sys.exit(1)
    except BlockingIOError:
        sys.exit('对白组件正在安装，请稍后再检查。')
    except (OSError, RuntimeError, ValueError, subprocess.SubprocessError, zipfile.BadZipFile) as error:
        sys.exit('语音安装失败：' + str(error))
