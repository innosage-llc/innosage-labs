"""Find review windows on the local playback clock. Motion alone is never a highlight."""
from bisect import bisect_left
from collections import Counter
import hashlib
import json
import math
import os
import re
from statistics import median
import subprocess
import time

import journal
from platform_io import is_link

VERSION = 1
SPAN = 3.5
W, H = 32, 18
PIXELS = W * H


def samples(path, start=0, span=None):
    # select preserves presentation times (fps=3 would invent a new clock).
    # Run cut detection before thinning so a cut between samples also splits the shot.
    step = .09 if span else .31
    vf = ("scale=32:18:flags=area,format=gray,scdet=t=11,"
          f"select='isnan(prev_selected_t)+gte(t-prev_selected_t,{step})',showinfo=checksum=0")
    seek = ['-ss', str(start)] if start else []
    limit = ['-t', str(span)] if span else []
    result = subprocess.run(
        ['ffmpeg', '-nostdin', '-hide_banner', '-nostats', '-v', 'info', *seek, *limit,
         '-threads', '2', '-i', os.fspath(path), '-map', '0:V:0', '-an', '-vf', vf,
         '-vsync', '0', '-threads', '1', '-f', 'rawvideo', '-'],
        capture_output=True, check=True, timeout=120)
    times = [round(start + float(v), 3) for v in re.findall(rb'\bpts_time:\s*([\d.e+-]+)', result.stderr)]
    cuts = [round(start + float(v), 3) for v in re.findall(rb'lavfi\.scd\.time: ([\d.e+-]+)', result.stderr)]
    raw = result.stdout
    if not times or len(raw) != len(times) * PIXELS:
        raise ValueError('未能核对取样时间')
    return [(t, raw[i * PIXELS:(i + 1) * PIXELS]) for i, t in enumerate(times)], cuts


# Small block motion estimate. Discount camera translation and global light changes.
POINTS = [y * W + x for y in range(2, H - 2, 2) for x in range(2, W - 2, 2)]
SHIFTS = [0, 1, -1, W, -W, W+1, W-1, 1-W, -W-1, 2, -2]


def change(before, after):
    if before == after:
        return 0., 0.
    light = round((sum(after) - sum(before)) / PIXELS)
    def error(shift):
        return sum(min(32, abs(after[i] - before[i + shift] - light)) for i in POINTS)
    best = min(SHIFTS, key=error)
    residuals = sorted(abs(after[i] - before[i + best] - light) for i in POINTS)
    common = residuals[len(residuals) // 2]
    motion = max(0., sum(residuals[-8:]) / 8 - common * 1.5 - 3)
    shake = min(1., (common + abs(light) * .7) / 28 + (.35 if best else 0.))
    return motion * (1 - shake), shake


def describe(frames, cuts, duration):
    shots, shot = [], []
    for t, pixels in frames:
        if not 0 <= t < duration:
            continue
        black = max(pixels) < 24 or sum(pixels) / PIXELS < 8
        if shot and (black or t - shot[-1]['t'] > .7 or
                     bisect_left(cuts, t + .0001) > bisect_left(cuts, shot[-1]['t'] + .0001)):
            shots.append(shot)
            shot = []
        if black:
            continue
        edges = sum(abs(pixels[i] - pixels[i + 1]) + abs(pixels[i] - pixels[i + W]) for i in POINTS)
        quality = min(1., edges / (len(POINTS) * 32)) * .7 + .3 * min(1., (255 - sum(pixels) / PIXELS) / 36)
        motion, shake = change(shot[-1]['pixels'], pixels) if shot else (0., 0.)
        key = tuple(sum(pixels[r * W:(r + 3) * W]) // (3 * W * 40) for r in range(0, H, 3))
        shot.append(dict(t=t, pixels=pixels, key=key, quality=quality, motion=motion, shake=shake))
    if shot:
        shots.append(shot)
    return shots


def interval(a, b):
    return {'at': round(a, 3), 'end': round(b, 3)}


def ranked_windows(shots, duration):
    counts = Counter(f['key'] for shot in shots for f in shot)
    windows, peaks = [], []
    for shot in shots:
        lo, hi = shot[0]['t'], shot[-1]['t']
        if hi <= lo:
            continue
        times = [f['t'] for f in shot]
        span = min(SPAN, hi - lo)
        starts = [lo + i * .5 for i in range(int((hi - lo - span) * 2) + 1)] + [hi - span]
        for start in set(starts):
            part = shot[bisect_left(times, start):bisect_left(times, start + span + .0001)]
            coverage = sum(math.sqrt(counts[k]) for k in {f['key'] for f in part})
            quality = sum(f['quality'] for f in part) / len(part)
            activity = sum(min(30, f['motion']) for f in part) / len(part)
            stable = 1 - sum(f['shake'] for f in part) / len(part)
            windows.append((start, span, coverage, quality, activity, stable))
        for i in range(2, len(shot) - 2):
            f = shot[i]
            if f['motion'] < 4 or f['shake'] > .55:
                continue
            context = shot[max(0, i-12):i-2] + shot[i+3:i+13]
            base = median([c['motion'] for c in context] or [0.])
            contrast = f['motion'] - base * 1.45
            if contrast > 4:
                peaks.append((contrast, f['t'], lo, hi, base))
    maxima = [max((w[i] for w in windows), default=0.) or 1. for i in range(2, 6)]
    def score(w):
        value = sum(a * b / c for a, b, c in zip(w[2:], (.4, .3, .2, .1), maxima))
        return (min(w[1], SPAN) >= 3., value * min(1., w[1] / SPAN), -abs(w[0] + w[1]/2 - duration/2))
    choices = []
    for start, span, *_ in sorted(windows, key=score, reverse=True):
        if any(start < other['end'] and start + span > other['at'] for other in choices):
            continue
        choices.append(interval(start, start + span))
        if len(choices) == 2:
            break
    return choices, sorted(peaks, reverse=True)


def refine(path, peak):
    _, at, lo, hi, base = peak
    left, right = max(lo, at - 3.5), min(hi, at + 3.5)
    frames, cuts = samples(path, round(left, 3), round(right - left, 3))
    shot = next((s for s in describe(frames, cuts, right + .001)
                 if s[0]['t'] <= at <= s[-1]['t'] + .1), [])
    if len(shot) < 7:
        return None
    center = min(range(len(shot)), key=lambda i: abs(shot[i]['t'] - at))
    middle = max(range(max(0, center-3), min(center+2, len(shot))), key=lambda i: shot[i]['motion'])
    threshold = max(3., base * .55, shot[middle]['motion'] * .16)
    if shot[middle]['motion'] < threshold:
        return None
    def edge(direction):
        i = middle
        while 0 <= i + direction < len(shot):
            i += direction
            if all(shot[k]['motion'] < threshold for k in range(i, i+5*direction, direction)
                   if 0 <= k < len(shot)):
                break
        return i
    a, b = edge(-1), edge(1)
    if a == 0 or b == len(shot)-1:
        return None
    start = max(lo, shot[0]['t'], shot[a]['t'] - .4)
    end = min(hi, shot[-1]['t'], shot[b]['t'] + .6)
    evidence = [shot[max(0, a-2)]['t'], shot[(a+b)//2]['t'], shot[min(len(shot)-2, b+3)]['t']]
    if start <= evidence[0] < evidence[1] < evidence[2] < end:
        return {**interval(start, end), 'times': evidence}
    return None


def find(path, duration):
    frames, cuts = samples(path)
    shots = describe(frames, cuts, duration)
    choices, peaks = ranked_windows(shots, duration)
    if duration <= SPAN and shots:
        choices = [{'at': 0., 'end': duration}]
    events, attempted = [], []
    for peak in peaks:
        if any(abs(peak[1] - previous) < 3.5 for previous in attempted):
            continue
        attempted.append(peak[1])
        try:
            event = refine(path, peak)
        except (OSError, ValueError, subprocess.SubprocessError):
            continue
        if event and not any(event['at'] < e['end'] and event['end'] > e['at'] for e in events):
            events.append(event)
        if len(attempted) == 2:
            break
    if not choices:
        raise ValueError('缺少连续可见的镜头')
    return choices, events, [f['t'] for shot in shots for f in shot]


def make_plan(path, duration, fingerprint):
    try:
        reps, events, visible = find(path, duration)
        source = 'local'
    except (ValueError, OSError, subprocess.SubprocessError):
        start = max(0., (duration - SPAN) / 2)
        reps, events, visible = [{'at': round(start, 3), 'end': min(duration, start + SPAN)}], [], []
        source = 'fallback'
    # Only the first event is sent for visual judgement. Do not pad the review
    # with unobserved frames or treat a second possible event as verified.
    times = list(events[0]['times']) if events else []
    for n, rep in enumerate(reps, 1):
        rep.update(id=f'R{n}', source=source)
        center = (rep['at'] + rep['end']) / 2
        timestamp = min(visible, key=lambda t: abs(t-center)) if visible else round(center, 3)
        if not any(rep['at'] <= t < rep['end'] for t in times):
            times.append(timestamp)
    for target in (duration * .9, duration * .1, duration * .5):
        if len(times) >= 3 or not visible:
            break
        timestamp = min(visible, key=lambda t: abs(t-target))
        if timestamp not in times:
            times.append(timestamp)
    evidence = [{'id': chr(65+i), 'at': t} for i, t in enumerate(times[:5])]
    eligible = [dict(interval(e['at'], e['end']), id='H1', frames=['A','B','C']) for e in events[:1]]
    plan = dict(representatives=reps, events=eligible, evidence=evidence, event_count=len(events))
    return dict(plan, key=plan_key(plan, fingerprint))


def fingerprint_for(directory, duration, digest):
    path = directory / 'play.mp4'
    journal.check_parents(path)
    if is_link(path):
        raise ValueError('视频预览不能是链接')
    info = path.stat()
    return [digest, duration, info.st_size, info.st_mtime_ns, VERSION]


def plan_key(plan, fingerprint):
    body = {k: v for k, v in plan.items() if k != 'key'}
    return hashlib.sha256(json.dumps([VERSION, fingerprint, body], sort_keys=True).encode()).hexdigest()


def prepare(directory, duration, digest):
    path = directory / 'play.mp4'
    fingerprint = fingerprint_for(directory, duration, digest)
    cache = directory / 'segments.json'
    journal.check_parents(cache)
    if is_link(cache) or is_link(cache.with_suffix('.json.tmp')):
        raise ValueError('视频片段缓存不能是链接')
    if cache.is_file():
        try:
            stored = journal.load(cache)
            if (stored.get('fingerprint') == fingerprint
                    and stored['plan']['key'] == plan_key(stored['plan'], fingerprint)):
                return stored['plan']
        except (ValueError, KeyError, OSError):
            pass
    start = time.monotonic()
    plan = make_plan(path, duration, fingerprint)
    journal.save(cache, dict(fingerprint=fingerprint, plan=plan, elapsed_ms=round((time.monotonic()-start)*1000)))
    return plan


def local_segments(plan):
    rep = plan['representatives'][0]
    label = '画面分析不足，先看中段' if rep['source'] == 'fallback' else '依据画面清晰度、变化与镜头连贯性选取'
    return {'representative': dict(rep, label=label), 'highlight': None}


def reviewed_segments(plan, answer, duration, shown):
    """Accept candidate IDs, never arbitrary time ranges from the visual reviewer."""
    if answer.get('key') != plan['key']:
        raise ValueError('片段候选已更新，请重新查看画面')
    result = dict(local_segments(plan), review_key=plan['key'])
    times = {f['id']: f['at'] for f in plan['evidence'] if f['id'] in shown}
    rep_id = answer.get('representative')
    if rep_id is not None:
        chosen = next((r for r in plan['representatives'] if r['id'] == rep_id), None)
        if (not chosen or not 0 <= chosen['at'] < chosen['end'] <= duration or
                not any(chosen['at'] <= t < chosen['end'] for t in times.values())):
            raise ValueError('所选代表片段缺少对应画面')
        result['representative'] = dict(chosen, source='visual', label=(answer.get('event') or answer['reason']).strip()[:85])
    highlight = answer.get('highlight')
    if highlight is not None:
        if not isinstance(highlight, dict):
            raise ValueError('高光必须引用已复核的候选')
        event = next((e for e in plan['events'] if e['id'] == highlight.get('id')), None)
        labels = highlight.get('phases', [])
        if (not event or highlight.get('frames') != event['frames'] or not isinstance(labels, list) or len(labels) != 3
                or not all(isinstance(label, str) and label.strip() for label in labels)
                or not all(fid in times for fid in event['frames'])):
            raise ValueError('高光需同一事件的前态、变化与结果')
        a, b, c = (times[fid] for fid in event['frames'])
        if not 0 <= event['at'] <= a < b < c < event['end'] <= duration:
            raise ValueError('高光证据超出连续时间范围')
        phases = [dict(at=at, label=label.strip()[:40]) for at, label in zip((a,b,c), labels)]
        result['highlight'] = dict(event, source='visual', label=labels[1].strip()[:40], phases=phases)
    return result
