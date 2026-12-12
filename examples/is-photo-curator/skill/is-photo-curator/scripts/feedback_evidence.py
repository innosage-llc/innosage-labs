"""Small local proof sheets for time-anchored comments, independent of the normal candidate grid."""
import math

import journal
from platform_io import Path, is_link
import video_analysis
import video_grids
import video_segments


def _time(value):
    return type(value) in (int, float) and math.isfinite(value)


def _sampling_times(duration, anchor):
    if not isinstance(anchor, dict) or 'at' not in anchor:
        raise ValueError('请先在视频上标记要复核的时间点或区间')
    at = anchor['at']
    if not _time(duration) or not _time(at) or not 0 <= at < duration:
        raise ValueError('批注时间超出视频范围')
    if 'end' not in anchor:
        return [at + delta for delta in (-1.5, -.65, -.25, 0, .25, .65, 1.5)]
    end = anchor['end']
    if not _time(end) or not at < end <= duration:
        raise ValueError('批注区间超出视频范围')
    if end - at > 30:
        raise ValueError('请将需要补看的时间区间缩短至 30 秒以内')
    return [at - .7, *(at + (end - at) * t for t in (0, .25, .5, .75, .95)), end + .7]


def build(source, duration, anchor, output):
    """Render one sheet and return its row-major map, in playback seconds."""
    targets = _sampling_times(duration, anchor)
    source, output = Path(source), Path(output)
    for path in (source, output):
        journal.check_parents(path)
        if is_link(path):
            raise ValueError('不能通过链接读取或写入复核画面')
    if not source.is_file() or output.suffix.lower() != '.jpg' or source == output:
        raise ValueError('复核画面的来源或目标无效')
    # Decode only the marked area plus a short margin for context and cut detection.
    left = round(max(0., targets[0] - .3), 3)
    right = min(duration, targets[-1] + .3)
    samples, cuts = video_segments.samples(source, left, right - left)
    shots = video_segments.describe(samples, cuts, right)
    # Select by presentation time before excluding black frames. Never substitute
    # a frame from the opposite side of a gap for the user's marked instant.
    chosen = set()
    for target in targets:
        if 0 <= target < duration:
            t = min(samples, key=lambda frame: abs(frame[0] - target))[0]
            if abs(t - target) <= .2:
                chosen.add(t)
    info = video_analysis.probe(source)
    width, height = (162, 288) if info['height'] > info['width'] else (288, 162)
    frames, pixels, windows = [], [], []
    for number, shot in enumerate(shots, 1):
        # Never extend the decision beyond the observed continuous shot.
        start, last = shot[0]['t'], shot[-1]['t']
        # At EOF the final frame can be displayed until the video ends.
        # A missing tail or a cut after the last sample invalidates that extension.
        reaches_end = (right == duration and last == samples[-1][0] and duration - last <= .15
                       and not any(last < cut < duration for cut in cuts))
        stop = duration if reaches_end else min(right, round(last + .001, 3))
        ids = []
        for frame in shot:
            t = frame['t']
            if t not in chosen:
                continue
            # The planner rounds PTS to milliseconds. Avoid seeking just past a
            # rounded-up frame, which would show the following frame instead.
            pixel = video_grids.tile(source, max(0., t - .0005), width, height)
            if not pixel:
                continue
            fid = f'F{len(frames) + 1}'
            frames.append(dict(id=fid, at=t, shot=number))
            pixels.append(pixel)
            ids.append(fid)
        if ids:
            windows.append(dict(shot=number, at=start, end=stop, frames=ids))
    if not frames:
        raise ValueError('批注位置没有可核实的连续画面，请另选时间')
    columns = min(4, len(frames))
    rows = math.ceil(len(frames) / columns)
    video_grids.render(output, pixels, columns, rows, width, height)
    return dict(frames=frames, windows=windows, columns=columns, rows=rows)


def validate(evidence, at, end, frame_ids, *, highlight):
    """Bind a proposed range to the observed frame IDs of a single shot."""
    if not _time(at) or not _time(end) or not 0 <= at < end:
        raise ValueError('复核时间范围无效')
    if (not isinstance(frame_ids, list) or len(frame_ids) != (3 if highlight else 1)
            or not all(isinstance(fid, str) for fid in frame_ids)):
        raise ValueError('高光需引用三个有序画面，代表片段需引用一个画面')
    by_id = {f['id']: f for f in evidence['frames']}
    if not all(fid in by_id for fid in frame_ids):
        raise ValueError('复核画面不在本次证据中')
    chosen = [by_id[fid] for fid in frame_ids]
    times = [f['at'] for f in chosen]
    if (not all(at <= t < end for t in times)
            or any(a >= b for a, b in zip(times, times[1:]))):
        raise ValueError('复核画面必须按时间递增且位于建议区间内')
    if not any(window['at'] <= at < end <= window['end'] and all(
            f['shot'] == window['shot'] and f['id'] in window['frames'] for f in chosen)
            for window in evidence['windows']):
        raise ValueError('建议区间和证据必须位于同一连续镜头内')
    return times
