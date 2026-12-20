"""Build disposable video previews and conservative local comparison evidence."""
from concurrent.futures import ThreadPoolExecutor
import itertools
import json
import math
import os
import re
import subprocess
import tempfile

import journal
import preview_media
import video_progress as vp
from platform_io import Path, is_link, run_media_process

CACHE_VERSION = 1


def run_media(arguments, timeout=120):
    return run_media_process(arguments, capture_output=True, check=True, timeout=timeout)


def probe(path):
    result = run_media(['ffprobe', '-v', 'error', '-show_format', '-show_streams',
                        '-of', 'json', os.fspath(path)], timeout=30)
    data = json.loads(result.stdout)
    streams = data.get('streams', [])
    video = next((stream for stream in streams if stream['codec_type'] == 'video'
                  and not stream.get('disposition', {}).get('attached_pic')), None)
    if not video:
        raise ValueError('未读到视频画面轨')
    info = data.get('format', {})
    # The container duration can include an initial PTS offset or a longer audio tail.
    stream_duration = video.get('duration')
    if stream_duration in (None, '', 'N/A', '0', 0) or float(stream_duration) <= 0:
        stream_duration = None
    duration = float(stream_duration or info.get('duration') or 0)
    if not math.isfinite(duration) or duration <= 0:
        raise ValueError('未读到有效时长')
    tags = [info.get('tags', {}), *(stream.get('tags', {}) for stream in streams)]
    live_id = any(value for group in tags for key, value in group.items()
                  if key.casefold() == 'com.apple.quicktime.content.identifier')
    return {'duration': duration, 'duration_source': 'video' if stream_duration else 'container',
            'width': video['width'], 'height': video['height'],
            'codec': video.get('codec_name'),
            'shooting_date': next((g['com.apple.quicktime.creationdate'] for g in tags
                                   if g.get('com.apple.quicktime.creationdate')), None),
            'capture_time': next((g['creation_time'] for g in tags if g.get('creation_time')), None),
            'has_audio': any(s['codec_type'] == 'audio' for s in streams), 'live_id': live_id}


def inspect_scene(path):
    filters = ('scale=320:-2,scdet=t=11,blackdetect=d=0.5:pix_th=0.1,'
               'freezedetect=n=-55dB:d=2,signalstats,'
               'metadata=mode=print:key=lavfi.scd.time')
    result = vp.run_pass(['ffmpeg', '-nostdin', '-hide_banner', '-v', 'info',
                        '-i', os.fspath(path), '-an', '-vf', filters, '-f', 'null', '-'], 'scene', timeout=90, stderr=subprocess.PIPE)
    log = result.stderr.decode('utf-8', errors='replace')
    cuts = [float(t) for t in re.findall(r'lavfi.scd.time=([\d.]+)', log)]
    flags = []
    for pattern, label in [(r'black_start:([\d.]+)', '疑似黑屏'),
                           (r'lavfi.freezedetect.freeze_start:\s*([\d.]+)', '画面长时间近似静止')]:
        flags.extend({'at': float(at), 'label': label} for at in re.findall(pattern, log)[:6])
    return cuts, flags


def frame_times(duration, cuts):
    count = 3 if duration < 8 else 5 if duration < 45 else 7 if duration < 180 else 9
    offsets = [duration * (i + .25) / (count - .5) for i in range(count)]
    separation = min(2.0, duration / (count * 2))
    for cut in sorted(cuts, key=lambda t: min(abs(t - v) for v in offsets), reverse=True):
        candidate = cut + .3
        if len(offsets) == 12:
            break
        if candidate < duration - .1 and all(abs(candidate - v) >= separation for v in offsets):
            offsets.append(candidate)
    return sorted({round(max(0, min(v, duration - min(.05, duration / 4))), 3) for v in offsets})


def extract_frame(source, out, at):
    preview_media.still(source,out,at)


def frame_signature(path):
    samples = run_media(['ffmpeg', '-nostdin', '-v', 'error', '-i', os.fspath(path),
                         '-vf', 'scale=9:8,format=gray', '-frames:v', '1',
                         '-threads', '1', '-f', 'rawvideo', '-']).stdout
    if len(samples) != 72:
        raise ValueError('关键帧无法读取')
    signature = 0
    for row in range(8):
        for col in range(8):
            signature = signature * 2 + (samples[row * 9 + col] > samples[row * 9 + col + 1])
    return f'{signature:016x}'


def verify_player(path, original):
    # Check the video clock, not the container duration (audio can have a tail).
    player = probe(path)
    comparable = original.get('duration_source') != 'container' and player['duration_source'] == 'video'
    if (player['codec'] != 'h264' or player['has_audio'] != original['has_audio']
            or (comparable and abs(player['duration'] - original['duration']) > max(.5, original['duration'] * .001))):
        raise ValueError('播放副本与原片的画面、音轨或时长不符')
    frame = run_media(['ffmpeg','-nostdin','-v','error','-xerror','-i',os.fspath(path),
                       '-map','0:V:0','-frames:v','1','-vf','scale=2:2,format=gray',
                       '-f','rawvideo','-'], timeout=30)
    if len(frame.stdout) != 4:
        raise ValueError('播放副本首帧无法解码')
    return player['duration'] if player['duration_source'] == 'video' else None


def encode(path, target, seek=None, span=None, width=1280, audio=True, *, original=None):
    import uuid
    temporary=target.with_name(uuid.uuid4().hex+'.partial.mp4')
    try:
        if original and vp.observing():
            # Optional live samples must never make an otherwise playable file fail.
            try:
                with tempfile.TemporaryDirectory(dir=target.parent) as folder:
                    strip = vp.Filmstrip(Path(folder), original['duration'])
                    preview_media.encode(path, temporary, width, strip=strip)
            except (OSError, subprocess.CalledProcessError):
                temporary.unlink(missing_ok=True)
                vp.step('play', frames=[], times=[])
                preview_media.encode(path, temporary, width)
        else:
            preview_media.encode(path,temporary,width,seek,span,audio)
        clock = verify_player(temporary, original) if original else None
        os.replace(temporary,target)
        return clock
    finally:
        temporary.unlink(missing_ok=True)


def preview_stamp(path):
    info = path.stat()
    return [info.st_size, info.st_mtime_ns]


def playback_current(directory, analysis):
    # An interrupted or externally changed preview must not regain a saved choice.
    play, skim = directory / 'play.mp4', directory / 'skim.mp4'
    if is_link(directory) or not all(not is_link(path) and path.is_file() and path.stat().st_size for path in (play, skim)):
        return False
    if 'preview_stamps' in analysis:
        return analysis['preview_stamps'] == [preview_stamp(play), preview_stamp(skim)]
    # Preserve existing playback and edits when upgrading older cached reviews.
    previous = directory / 'segments.json'
    if not previous.is_file() or previous.is_symlink():
        return False
    try:
        return journal.load(previous)['fingerprint'][2:4] == preview_stamp(play)
    except (KeyError, TypeError, ValueError):
        return False


def analyze(path, directory):
    directory.mkdir(parents=True, exist_ok=True)
    vp.step('probe')
    metadata = probe(path)
    vp.step('probe', duration=metadata['duration'])
    # Genuine Live Photo pairs are already bound in scan.identify_videos() (kind='live_attachment');
    # unpaired clips carrying com.apple.quicktime.content.identifier are standalone short videos in v2.
    cache_file = directory / 'analysis.json'
    if cache_file.is_file():
        cached = journal.load(cache_file)
        if cached.get('version') == CACHE_VERSION and playback_current(directory, cached) and all(
            (directory / f['file']).is_file() and (directory / f['file']).stat().st_size
            for f in cached['frames']
        ):
            if metadata['duration_source'] == 'container' and cached.get('duration_source') == 'player':
                metadata.update(duration=cached['duration'], duration_source='player')
            vp.step('reuse', duration=metadata['duration'], **vp.frame_slots(cached['frames']))
            return dict(cached, **metadata)
    player = directory / 'play.mp4'
    clock = encode(path, player, original=metadata)
    if metadata['duration_source'] == 'container' and clock:
        metadata.update(duration=clock, duration_source='player')
        vp.step('verify', duration=clock)
    notes = []
    try:
        cuts, flags = inspect_scene(player)
    except subprocess.SubprocessError:
        cuts, flags = [], []
        notes.append('镜头与质量检测未完成，胶片条采用均匀采样')
    frames = []
    times = frame_times(metadata['duration'], cuts)
    slots = [None]*len(times)
    vp.step('frames', frames=slots.copy(), times=times)

    def sample(pair):
        index, at = pair
        out = directory / f'{index:02}.jpg'
        try:
            extract_frame(player, out, at)
            return {'at': at, 'file': out.name, 'signature': frame_signature(out)}
        except (OSError, ValueError, subprocess.SubprocessError):
            out.unlink(missing_ok=True)
            return None

    # Only independent stills of this clip overlap. Publish in timestamp order
    # from the coordinator and join before either playback encode starts.
    with ThreadPoolExecutor(max_workers=2) as pool:
        for index, frame in enumerate(pool.map(sample, enumerate(times))):
            if frame:
                frames.append(frame)
                slots[index] = index
                vp.step('frames', frames=slots.copy())
    if not frames:
        raise ValueError('无法从影片读取关键帧')
    duration = metadata['duration']
    span = min(7.0, duration)
    starts = [duration * ratio for ratio in (.12, .37, .62)]
    start = max(0, min(duration - span, max(starts, key=lambda t: sum(t <= cut < t + span for cut in cuts))))
    if not cuts:
        start = max(0, (duration - span) * .35)
    encode(player, directory / 'skim.mp4', seek=round(start, 3), span=span, width=540, audio=False)
    data = {**metadata, 'version': CACHE_VERSION, 'display_version':preview_media.VERSION, 'frames': frames, 'flags': flags,
            'preview_stamps': [preview_stamp(directory / name) for name in ('play.mp4', 'skim.mp4')],
            'scene_notes': notes, 'skim_start': round(start, 3), 'skim_seconds': round(span, 2)}
    journal.save(cache_file, data)
    return data


def matching_frames(left, right):
    a = [int(frame['signature'], 16) for frame in left['analysis']['frames'] if 'signature' in frame]
    b = [int(frame['signature'], 16) for frame in right['analysis']['frames'] if 'signature' in frame]
    for shift in (-1, 0, 1):
        pairs = [(i, i + shift) for i in range(len(a)) if 0 <= i + shift < len(b)]
        matches = [(i, j) for i, j in pairs if bin(a[i] ^ b[j]).count('1') <= 10]
        if len(matches) >= max(3, math.ceil(.6 * max(len(a), len(b)))):
            return matches
    return []


def comparison_groups(items):
    groups = []
    valid = [item for item in items if item.get('analysis')]
    for digest, members in itertools.groupby(sorted(valid, key=lambda item: item['sha256']),
                                             key=lambda item: item['sha256']):
        matches = list(members)
        if len(matches) < 2:
            continue
        first, *copies = matches
        groups.append({'kind': 'exact', 'ids': [item['id'] for item in matches]})
        first.update(recommendation='keep', reason='保留这一份，组内其余文件内容完全一致')
        for item in copies:
            item.update(recommendation='discard', reason=f'与 {first["name"]} 的文件指纹完全一致')
    return groups


def event_candidates(items, exact_groups):
    """Return visual leads for review, including candidates with shared backgrounds."""
    exact_ids = {identifier for group in exact_groups for identifier in group['ids']}
    remaining = [item for item in items if item.get('analysis') and item['id'] not in exact_ids]
    candidates = []
    for a, b in itertools.combinations(remaining, 2):
        pairs = matching_frames(a, b)
        if pairs:
            candidates.append({'ids': [a['id'], b['id']], 'alignment': pairs})
    return candidates
