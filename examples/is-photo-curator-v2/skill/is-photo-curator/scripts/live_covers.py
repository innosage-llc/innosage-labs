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
    if changed:
        journal.save(state_path, state)
