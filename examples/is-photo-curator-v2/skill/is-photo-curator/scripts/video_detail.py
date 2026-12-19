"""Close inspection of a short interval in an original local video."""
import math
import os
import re
import secrets

import journal
from platform_io import Path, is_link
from video_analysis import run_media
import video_grids
import video_segments


def _number(value):
    return type(value) in (int, float) and math.isfinite(value)


def _pixels(source, start, end, times, crop):
    # Repeat the planner's seek and match its millisecond PTS, not frame numbers.
    # Verify the second decode, since an inaccurate seek could show a different shot.
    select = '+'.join(f'lt(abs(t-({t-start:.6f})),0.00056)' for t in times)
    filters = [f"select='{select}'"]
    if crop:
        x, y, w, h = crop
        filters.append(f'crop=iw*{w}:ih*{h}:iw*{x}:ih*{y}:exact=1')
    import preview_media
    filters.append('scale=840:840:force_original_aspect_ratio=decrease:force_divisible_by=2')
    color = preview_media.conversion(Path(source))
    if color:
        filters.append(color)
    filters.extend(['setsar=1', 'pad=iw+4:ih+4:2:2:0x181818', 'showinfo=checksum=0'])
    result = run_media([
        'ffmpeg', '-nostdin', '-hide_banner', '-nostats', '-v', 'info', '-ss', str(start),
        '-t', str(end-start), '-threads', '2', '-protocol_whitelist', 'file', '-format_whitelist',
        'mov,avi,matroska,webm', '-i', os.fspath(source), '-map', '0:V:0',
        '-an', '-vf', ','.join(filters), '-frames:v', str(len(times)), '-fps_mode', 'passthrough',
        '-threads', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'], timeout=90)
    actual = re.findall(rb'\bpts_time:\s*([\d.e+-]+).*?\bs:(\d+)x(\d+)', result.stderr)
    if ([round(start + float(t), 3) for t, _, _ in actual] != times or
            len({(w, h) for _, w, h in actual}) != 1):
        raise ValueError('未能核对高清画面时间和尺寸')
    width, height = map(int, actual[0][1:])
    size = width * height * 3
    if len(result.stdout) != len(times) * size:
        raise ValueError('高清画面不完整')
    return [result.stdout[i:i+size] for i in range(0, len(result.stdout), size)], width, height


def build(source, duration, at, end, folder, *, crop=None):
    """Write an anonymous sheet in row-major order. Crop uses display coordinates."""
    if not (all(map(_number, (duration, at, end))) and 0 <= at < end <= duration and end <= at + 30):
        raise ValueError('请在视频范围内选取不超过 30 秒的区间')
    if crop is not None:
        if (not isinstance(crop, (tuple, list)) or len(crop) != 4 or not all(map(_number, crop))
                or not (0 <= crop[0] < crop[0]+crop[2] <= 1 and 0 <= crop[1] < crop[1]+crop[3] <= 1)):
            raise ValueError('请按画面比例填写裁切框的左、上、宽、高')
        crop = list(crop)
    source, folder = Path(source), Path(folder)
    for path in (source, folder):
        if not path.is_absolute() or path.drive.startswith('\\\\') or '..' in path.parts or is_link(path):
            raise ValueError('请使用本地绝对路径，不能通过链接读写画面')
        journal.check_parents(path)
    if not source.is_file() or source.suffix.lower() not in {'.mp4', '.mov', '.m4v', '.avi', '.mkv', '.webm'} or not folder.is_dir():
        raise ValueError('原片或高清复核目录无效')
    # Reject disguised playlists before invoking the shared sampling code.
    run_media(['ffprobe', '-v', 'error', '-protocol_whitelist', 'file', '-format_whitelist',
               'mov,avi,matroska,webm', '-show_entries', 'format=format_name', os.fspath(source)], timeout=30)
    start = round(max(0., at - .25), 3)
    samples, cuts = video_segments.samples(source, start, end - start)
    shots = video_segments.describe(samples, cuts, end)
    times = [f['t'] for shot in shots for f in shot if at <= f['t'] < end]
    if not times:
        raise ValueError('所选范围没有可核实的画面')
    selected = sorted({min(times, key=lambda t: abs(t - (at + (end-at)*(i+.5)/6))) for i in range(6)})
    pixels, width, height = _pixels(source, start, end, selected, crop)
    frames, windows = [], []
    for number, shot in enumerate(shots, 1):
        ids = []
        for frame in shot:
            if frame['t'] in selected:
                ids.append(f'F{len(frames)+1}')
                frames.append(dict(id=ids[-1], at=frame['t'], shot=number))
        if ids:
            windows.append(dict(at=max(at, shot[0]['t']), end=min(end, round(shot[-1]['t']+.001, 3)),
                                shot=number, frames=ids))
    columns = min(3 if height > width else 2, len(frames))
    rows = math.ceil(len(frames) / columns)
    output = folder / f'detail-{secrets.token_hex(12)}.jpg'
    if is_link(output) or output.exists():
        raise FileExistsError(output)
    digest = video_grids.render(output, pixels, columns, rows, width, height)
    return dict(file=output.name, digest=digest, frames=frames, windows=windows, columns=columns,
                rows=rows, at=at, end=end, crop=crop)


def validate(detail, frame_ids, *, motion=False):
    """Return the verified playback timestamps, never interpolate across a cut."""
    if (not isinstance(frame_ids, list) or len(frame_ids) < (3 if motion else 1)
            or not all(isinstance(fid, str) for fid in frame_ids)):
        raise ValueError('请引用高清画面，动作需至少三个连续阶段')
    by_id = {f['id']: f for f in detail['frames']}
    if not all(fid in by_id for fid in frame_ids):
        raise ValueError('所引画面不在本次复核中')
    chosen = [by_id[fid] for fid in frame_ids]
    times = [f['at'] for f in chosen]
    if (not all(detail['at'] <= t < detail['end'] for t in times)
            or any(a >= b for a, b in zip(times, times[1:]))
            or not any(all(w['shot'] == f['shot'] and f['id'] in w['frames'] and w['at'] <= f['at'] < w['end']
                           for f in chosen) for w in detail['windows'])):
        raise ValueError('请按时间顺序引用同一连续镜头内的高清画面')
    return times
