"""Offline nonverbal sound candidates. Only the explicit --install command uses a network.

Google LLC YAMNet (Apache-2.0), converted by mydubber-org. Class identifiers
adapted from Google's AudioSet ontology (CC BY 4.0), translated and grouped.
https://huggingface.co/mydubber-org/yamnet-onnx
https://research.google.com/audioset/ontology/
"""
import argparse
from functools import lru_cache
import hashlib
import json
import math
import os
import platform
import subprocess
import sys
import tempfile
import zipfile

import journal
import video_progress as vp
from platform_io import Path, WINDOWS, is_link, run_media_process

_MODEL = 'https://huggingface.co/mydubber-org/yamnet-onnx/resolve/main/yamnet.onnx'
_SHA = '844ee869ca5426d12c6aa1876280c40099487bda74827da1ccbeeaffbe7143dd'
# The bundled Windows CPython has no pip. Use the official CPU wheels directly.
_WHEELS = (
    ('20/12/38679034af332785aac8774540895e234f4d07f7545804097de4b666afd8/'
     'packaging-25.0-py3-none-any.whl',
     '29572ef2b1f17581046b3a2227d5c611fb25ec70ca1ba8554b24b0e69331a484'),
    ('cb/3b/d58c12eafcb298d4e6d0d40216866ab15f59e55d148a5658bb3132311fcf/'
     'numpy-2.2.6-cp313-cp313-win_amd64.whl',
     'b0544343a702fa80c95ad5d3d608ea3599dd54d4632df855e4c8d24eb6ecfa1c'),
    ('3e/89/2f64e250945fa87140fb917ba377d6d0e9122e029c8512f389a9b7f953f4/'
     'onnxruntime-1.22.0-cp313-cp313-win_amd64.whl',
     '5a31d84ef82b4b05d794a4ce8ba37b0d9deb768fd580e36e17b39e0b4840253b'),
)
_BASE = (Path(os.environ.get('LOCALAPPDATA') or Path.home() / 'AppData/Local') if WINDOWS
         else Path.home() / ('Library/Application Support' if sys.platform == 'darwin' else '.local/share'))
_HOME = _BASE / 'PhotoCurator/v2/audio/ambient'
_LIB = _HOME / f'{sys.implementation.cache_tag}-{platform.machine()}-v1'
_WEIGHTS = _HOME / 'yamnet.onnx'
_GROUPS = {
    '笑声': (13, 14, 15, 16, 17, 18), '欢呼声': (61,), '掌声': (58, 62),
    '人群声': (64,), '鸟鸣': (107, 108), '虫鸣': (121,), '风声': (277,),
    '雷声': (280, 281), '雨声': (283, 284, 285), '流水声': (286, 287),
    '海浪声': (288, 289), '水声': (282,), '车流声': (321,),
}
_STEP = .48
_FRAMES = 100
_CHUNK = _STEP * _FRAMES


def _verified(path, sha):
    if is_link(path) or not path.is_file() or path.stat().st_size > 24 * 1024**2:
        raise ValueError('声音模型或依赖文件无效')
    blob = path.read_bytes()
    if hashlib.sha256(blob).hexdigest() != sha:
        raise ValueError('声音模型或依赖文件未通过校验')
    return blob


@lru_cache(maxsize=1)
def _session():
    journal.check_parents(_WEIGHTS)
    model = _verified(_WEIGHTS, _SHA)
    if is_link(_LIB):
        raise ValueError('声音分析依赖目录无效')
    sys.path.insert(0, str(_LIB))
    try:
        import numpy as np
        import onnxruntime as ort
    finally:
        sys.path.remove(str(_LIB))
    ort.disable_telemetry_events()
    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    options.inter_op_num_threads = 1
    options.log_severity_level = 3
    session = ort.InferenceSession(model, options, providers=['CPUExecutionProvider'])
    return np, session


def _download(url, sha, dest):
    run_media_process(['curl.exe' if WINDOWS else 'curl', '-q', '-fsSL', '--proto', '=https',
                       '--proto-redir', '=https', '--retry', '2', '--max-time', '240',
                       '--max-filesize', str(24 * 1024**2), '-o', os.fspath(dest), url],
                      check=True, timeout=760)
    _verified(dest, sha)


def install():
    """Install only under the user's local app data, outside every photo workspace."""
    journal.check_parents(_WEIGHTS)
    _HOME.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=str(_HOME)) as staging:
        stage = Path(staging)
        if not _LIB.exists():
            lib = stage / 'lib'
            lib.mkdir()
            if WINDOWS and sys.version_info[:2] == (3, 13) and platform.machine().lower() in ('amd64', 'x86_64'):
                for wheel, sha in _WHEELS:
                    archive = stage / 'wheel.zip'
                    _download('https://files.pythonhosted.org/packages/' + wheel, sha, archive)
                    with zipfile.ZipFile(archive) as wheel_file:
                        wheel_file.extractall(lib)
            else:
                # pip selects an Intel / Apple Silicon wheel for the running Python and macOS.
                versions = ('numpy<2', 'onnxruntime==1.19.2') if sys.version_info[:2] == (3, 9) else (
                    'numpy>=1.26,<3', 'onnxruntime>=1.19.2,<2')
                run_media_process([sys.executable, '-I', '-m', 'pip', '--isolated', 'install',
                                   '--disable-pip-version-check', '--no-input', '--only-binary=:all:',
                                   '--no-deps', '--target', str(lib), 'packaging==25.0', *versions],
                                  stdout=sys.stderr, check=True, timeout=300)
            lib.rename(_LIB)
        try:
            _verified(_WEIGHTS, _SHA)
        except (ValueError, OSError):
            temp_model = stage / 'yamnet.onnx'
            _download(_MODEL, _SHA, temp_model)
            temp_model.replace(_WEIGHTS)


def _self_test():
    np, session = _session()
    _scores(np, session, np.zeros(16000, dtype=np.float32))


def _decode(path, at, span, fmt):
    return run_media_process(
        ['ffmpeg', '-nostdin', '-v', 'error', '-protocol_whitelist', 'file',
         '-ss', str(at), '-i', os.fspath(path), '-t', str(span), '-map', '0:a:0',
         '-vn', '-af', 'aresample=16000:async=1:first_pts=0', '-ac', '1', '-ar', '16000', '-f', fmt, '-'],
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=True, timeout=45).stdout


def _scores(np, session, samples):
    scores = session.run(None, {session.get_inputs()[0].name: samples})[0]
    if (scores.ndim != 2 or not scores.shape[0] or scores.shape[1] != 521
            or not np.isfinite(scores).all() or scores.min() < 0 or scores.max() > 1):
        raise ValueError('声音分类结果无效')
    return scores


def _events(path, duration, np, session):
    groups = {name: [] for name in _GROUPS}
    decoded = False
    for chunk in range(math.ceil(duration / _CHUNK)):
        vp.step('ambient', part=chunk+1, parts=math.ceil(duration/_CHUNK))
        offset = chunk * _CHUNK
        # Overlap one window, retaining each hop just once across chunk boundaries.
        pcm = _decode(path, offset, min(duration - offset, _CHUNK + .975), 'f32le')
        if not pcm:
            continue
        decoded = True
        samples = np.frombuffer(pcm, dtype='<f4').clip(-1, 1)
        scores = _scores(np, session, samples)[:_FRAMES]
        for name, ids in _GROUPS.items():
            track = groups[name]
            for index, probability in enumerate(scores[:, ids].max(axis=1)):
                start = round(offset + index * _STEP, 3)
                end = min(duration, offset + len(samples) / 16000, round(start + .96, 3))
                if probability < .32 or end - start < .24:
                    continue
                if track and start <= track[-1]['end'] + .01:
                    last = track[-1]
                    last['end'] = end
                    last['score'] = max(last['score'], round(float(probability), 3))
                    last['frames'] += 1
                else:
                    track.append(dict(at=start, end=end, label=name,
                                      score=round(float(probability), 3), frames=1))
    if not decoded:
        raise ValueError('无可分析声音')
    # Suppress isolated, weak classifications. Prefer specific sounds over parent classes.
    events = [event for track in groups.values() for event in track
              if event['frames'] >= 2 or event['score'] >= .60]
    water = [event for event in events if event['label'] in ('雨声', '海浪声', '流水声')]
    events = [event for event in events if event['label'] != '水声' or not any(
        other['at'] < event['end'] and other['end'] > event['at'] for other in water)]
    best = sorted(events, key=lambda event: -event['score'])[:64]
    return sorted(best, key=lambda event: event['at'])


def analyze(source, duration):
    """Return time-aligned candidate classes. A missing model never implies silence."""
    result = dict(status='failed', engine='', reason='无法读取原声', events=[])
    try:
        if type(duration) not in (int, float) or not math.isfinite(duration) or duration <= 0:
            return result
        path = Path(source).absolute()
        journal.check_parents(path)
        if is_link(path) or not path.is_file():
            return result
        if not _WEIGHTS.is_file():
            result.update(status='unavailable', reason='未安装本机环境声模型，未识别声音内容。')
        else:
            result.update(engine='YAMNet', reason='本机环境声模型未能完成分析。')
            np, session = _session()
            events = _events(path, duration, np, session)
            result.update(status='ready', reason='', events=events)
            return result
    except Exception:
        # Native ORT bindings use backend-specific errors. Keep private path details local.
        pass
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='安装并自检本机环境声模型。安装时下载公开模型与依赖，不读取素材。')
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument('--status', action='store_true', help='检查本地推理环境，离线执行')
    action.add_argument('--install', action='store_true', help='下载并校验 YAMNet 和本地运行依赖')
    args = parser.parse_args()
    try:
        if args.install:
            import audio_setup
            with audio_setup.track(_HOME.parent, 'ambient') as verifying:
                install()
                verifying()
                _self_test()
        elif _WEIGHTS.is_file():
            _self_test()
        else:
            print(json.dumps(dict(status='unavailable', engine='')))
            sys.exit(0)
        print(json.dumps(dict(status='ready', engine='YAMNet')))
    except BlockingIOError:
        sys.exit('环境声组件正在安装，请稍后再检查。')
    except Exception as error:
        print(json.dumps(dict(status='failed', engine='YAMNet', error=type(error).__name__)))
        sys.exit(1)
