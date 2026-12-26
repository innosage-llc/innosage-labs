"""Repair missing or black Live Photo covers in the workspace preview cache."""
import os
import subprocess
import tempfile

import journal
import portable_images
from platform_io import WINDOWS, Path, run_media_process

HERE = Path(__file__).resolve().parent
COVER_VERSION = 1


def run(args, timeout=20):
    try:
        result = run_media_process(
            args, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=timeout
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    return result.stdout if result.returncode == 0 else None


def has_picture(path):
    if not path.is_file():
        return False
    pixels = run([
        'ffmpeg', '-nostdin', '-v', 'error', '-i', os.fspath(path), '-frames:v', '1',
        '-vf', 'scale=32:32,format=gray', '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1',
    ])
    # A few bright pixels are enough to keep a deliberately dark cover.
    return bool(pixels) and sum(value > 18 for value in pixels) >= 5


def current_path(item, moved):
    path = Path(moved.get(item['path'], item['path']))
    try:
        journal.check_parents(path)
    except RuntimeError:
        return None
    return path if path.is_file() and not path.is_symlink() else None


def repair_cover(output, still, motion, duration):
    if has_picture(output):
        return 'photo'
    with tempfile.TemporaryDirectory(dir=output.parent) as temporary:
        frame = Path(temporary) / 'cover.jpg'
        if still:
            if WINDOWS:
                try:
                    portable_images.preview(still, frame)
                except (OSError, RuntimeError, ValueError):
                    pass
            else:
                run(['/usr/bin/sips', '-s', 'format', 'jpeg', '-Z', '960', str(still), '--out', str(frame)])
            if has_picture(frame):
                os.replace(frame, output)
                return 'photo'
        if motion:
            # The first frame can itself be black. Try the middle and nearby times.
            offsets = (duration * .5, duration * .25, duration * .75, 0) if duration > 0 else (.5, .15, 0)
            for second in offsets:
                written = run([
                    'ffmpeg', '-nostdin', '-v', 'error', '-y', '-ss', str(second),
                    '-i', os.fspath(motion), '-map', '0:v:0', '-frames:v', '1',
                    '-vf', 'scale=960:960:force_original_aspect_ratio=decrease',
                    '-q:v',  '3', os.fspath(frame),
                ])
                if written is not None and has_picture(frame):
                    os.replace(frame, output)
                    return 'video'
    return 'unavailable'


def repair(state, state_path):
    preview_dir = state_path.parent / 'previews'
    by_id = {item.get('id'): item for item in state['items']}
    moved = {}
    if state.get('current_round'):
        log = Path(state['current_round'])
        if log.parent != state_path.parent / 'rounds' or log.is_symlink() or not log.is_file():
            return
        for operation in journal.load(log)['operations']:
            if operation['state'] == 'moved':
                moved[operation['source']] = operation['destination']
    changed = False
    for photo in state['items']:
        if photo['kind'] != 'photo' or photo.get('cleared') or not photo.get('paired_id'):
            continue
        video = by_id.get(photo['paired_id'])
        if not video or video.get('cleared') or video.get('kind') != 'live_attachment' or video.get('paired_id') != photo['id']:
            continue
        output = preview_dir / (photo['id'] + '.jpg')
        if (photo.get('live_cover_version') == COVER_VERSION
                and photo.get('live_cover_source') in ('photo', 'video') and output.is_file()):
            continue
        try:
            duration = float(video.get('video_metadata', {}).get('duration', 0))
        except (TypeError, ValueError):
            duration = 0
        source = repair_cover(output, current_path(photo, moved), current_path(video, moved), duration)
        if photo.get('live_cover_source') != source or photo.get('live_cover_version') != COVER_VERSION:
            photo['live_cover_source'] = source
            photo['live_cover_version'] = COVER_VERSION
            changed = True
        if source != 'unavailable':
            photo['preview'] = str(output)
            if source == 'video':
                photo['review_preview_sha256'] = journal.digest(output)
                changed = True
    if changed:
        journal.save(state_path, state)


# Best Moment derivatives are separate from the original review grids.
def motion_for(items, photo, expected=None):
    import video_review
    v = items.get(photo.get('paired_id'))
    if (photo.get('kind') != 'photo' or photo.get('cleared') or not v or v.get('cleared')
            or v.get('kind') != 'live_attachment' or v.get('paired_id') != photo['id']
            or (expected is not None and expected != v.get('sha256'))
            or not video_review.source_current(photo) or not video_review.source_current(v)
            or journal.digest(Path(v['path'])) != v.get('sha256')):
        raise ValueError('实况原件已改变，请刷新并重新核对。')
    return v


def frame_path(digest):
    import re
    from platform_io import is_link
    if not isinstance(digest, str) or not re.fullmatch('[a-f0-9]{64}', digest):
        raise ValueError('无效静图。')
    target = HERE / 'live-stills' / (digest + '.jpg')
    journal.check_parents(target)
    if is_link(target):
        raise ValueError('静图不能是链接。')
    return target


def dimensions(path):
    import json
    result = run(['ffprobe','-v','error','-protocol_whitelist','file','-select_streams','V:0',
                  '-show_entries','stream=width,height','-of','json',str(path)])
    if result:
        for stream in json.loads(result).get('streams', []):
            if stream.get('width') and stream.get('height'):
                return [stream['width'],stream['height']]
    return []


def timeline(video):
    import json
    from video_export import _LOCAL_INPUT
    raw = run(['ffprobe','-v','error',*_LOCAL_INPUT,'-select_streams','V:0',
               '-read_intervals','%+#1801','-show_frames','-show_entries',
               'frame=best_effort_timestamp_time,width,height:stream_side_data=rotation','-of','json',video['path']])
    probe = json.loads(raw or b'{}')
    frames = probe.get('frames', [])
    if not 1 <= len(frames) <= 1800:
        raise ValueError('无法读取实况帧，请使用原始照片。')
    times = [float(f['best_effort_timestamp_time']) for f in frames]
    size = [frames[0]['width'],frames[0]['height']]
    for stream in probe.get('streams', []):
        if any(abs(side.get('rotation',0)) % 180 == 90 for side in stream.get('side_data_list', [])):
            size.reverse()
    return dict(times=[round((t-times[0])*1000) for t in times],
                size=size,
                motion=video['sha256'])


def jpeg(video, indices, width=None):
    import preview_media
    from video_export import _LOCAL_INPUT
    if not indices or any(type(i) is not int or not 0 <= i < 1800 for i in indices):
        raise ValueError('请选择有效画面。')
    path = Path(video['path'])
    filters = ["select='" + '+'.join(f'eq(n,{i})' for i in indices) + "'"]
    color = preview_media.conversion(path)
    if color:
        filters.append(color)
    if width:
        filters += [f'scale={width}:{width}:force_original_aspect_ratio=decrease:force_divisible_by=2',
                    f'pad={width}:{width}:(ow-iw)/2:(oh-ih)/2:0x101914']
    if len(indices)>1:
        filters.append(f'tile={len(indices)}x1')
    result = run(['ffmpeg','-nostdin','-v','error','-threads','2','-filter_threads','2',
                  *_LOCAL_INPUT,'-i',str(path),'-map','0:V:0','-vf',','.join(filters),
                  '-frames:v','1','-q:v','2','-c:v','mjpeg','-threads','1','-f','image2pipe','-'])
    if not result:
        raise ValueError('无法提取这一帧，请重试或恢复原图。')
    return result


def samples(video):
    info = timeline(video)
    n = len(info['times'])
    indices = sorted({round((n-1)*i/10) for i in range(1,10)})
    info['indices'] = indices
    return info, jpeg(video, indices, 192)


def choose(items, photo, payload):
    import hashlib
    from platform_io import staged_file
    if photo.get('kind') != 'photo' or photo.get('cleared'):
        raise ValueError('照片不存在。')
    index = payload['frame']
    if index is None:
        photo.pop('live_still', None)
        return
    video = motion_for(items, photo, payload['motion'])
    info = timeline(video)
    if type(index) is not int or not 0 <= index < len(info['times']):
        raise ValueError('无效帧。')
    content = jpeg(video, [index])
    digest = hashlib.sha256(content).hexdigest()
    target = frame_path(digest)
    target.parent.mkdir(exist_ok=True)
    with staged_file(target) as stage:
        stage.write_bytes(content)
    photo['live_still'] = dict(frame=index, ms=info['times'][index], digest=digest,
                               motion=info['motion'], size=info['size'])


def agent_samples(state, number, suggestion):
    import re
    from platform_io import staged_file
    index = journal.load(HERE/'grids'/'index.json')
    items = {i['id']:i for i in state['items']}
    entry = next((e for e in index if e['number']==number), None)
    if not entry or not re.fullmatch('[a-f0-9]{20}',entry['id']):
        raise ValueError('请提供当前照片网格编号。')
    photo = items[entry['id']]
    if photo.get('live_cover_source') in ('video','unavailable') or not photo.get('preview'):
        raise ValueError('原始照片无法对比，跳过自动建议。')
    video = motion_for(items, photo)
    info, strip = samples(video)
    if suggestion:
        digest, frame, reason = suggestion
        frame = int(frame)
        if (digest != info['motion'] or frame not in info['indices']
                or not 1 <= len(reason.strip()) <= 180):
            raise ValueError('请重新核对候选帧及建议。')
        photo['live_suggestion'] = dict(motion=digest,frame=frame,reason=reason.strip())
        return dict(suggested=frame)
    path = HERE/'live-samples'/(video['sha256']+'.jpg')
    journal.check_parents(path)
    path.parent.mkdir(exist_ok=True)
    with staged_file(path) as tmp:
        tmp.write_bytes(strip)
    # Rank edge detail within the same clip. The agent still judges expression and action.
    pixels = run(['ffmpeg','-nostdin','-v','error','-i',str(path),'-frames:v','1',
                  '-pix_fmt','gray','-f','rawvideo','pipe:1'])
    ranked = []
    if pixels and len(pixels) == 192*192*len(info['indices']):
        stride = 192*len(info['indices'])
        def detail(column):
            return sum(abs(pixels[k-1]+pixels[k+1]+pixels[k-stride]+pixels[k+stride]-4*pixels[k])
                       for y in range(30,162,2) for x in range(48,144,2)
                       for k in [y*stride+column*192+x])
        ranked = [info['indices'][k] for k in sorted(range(len(info['indices'])), key=detail, reverse=True)]
    return dict(number=number, detail_order=ranked, original=str(HERE/'previews'/(photo['id']+'.jpg')),
                sheet=str(path), motion=info['motion'], frames=info['indices'],
                milliseconds=[info['times'][i] for i in info['indices']])
