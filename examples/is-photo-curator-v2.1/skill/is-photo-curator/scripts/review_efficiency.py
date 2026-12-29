"""Run-local workload projections shared by the workbench and private export."""
import hashlib
import json
import math
import time

import review_work

VIDEO_TASKS = ('video', 'visual', 'selection', 'overview')
PHOTO_TASKS = ('photos', 'live_review', 'finish')
STAGES = (*PHOTO_TASKS, *VIDEO_TASKS, 'events', 'shared')
PART = ('stage', 'clip', 'round', 'elapsed_ms', 'retry', 'sequence')


def number(n):
    return type(n) is int and 0 <= n <= 2**53 - 1


def claim(state, report):
    """Capture before --begin-next changes the focused clip or retires the claim."""
    current = state.get('claim') or {}
    stage = current.get('requirement')
    if stage not in STAGES or report.get('requirement', stage) != stage:
        return {}
    meta = dict(stage=stage, started=state.get('started'))
    if stage in VIDEO_TASKS:
        clip = state.get('clip') or {}
        if (clip.get('id') and current.get('ids') == [clip['id']] and not clip.get('example')
                and clip['id'] == (report.get('video') or {}).get('id')):
            meta.update(clip=clip.get('number'), round=state.get('timing_round', 1))
    if stage == 'finish':
        # Several different interactive check pages can have one claim number.
        page = report.get('pending_checks', report)
        meta['page'] = hashlib.sha256(json.dumps(page, sort_keys=True).encode()).hexdigest()
    return meta


def tag(record, offer=None):
    """Called once per dispatch or submitted judgment, never on accepted replay."""
    offer = record.get('offer', {}) if offer is None else offer
    meta = offer.get('attribution') or {}
    if not meta:
        return {}
    record['sequence'] = record.get('sequence', 0) + 1
    part = dict(stage=meta['stage'], sequence=record['sequence'])
    started = meta.get('started')
    if type(started) in (float, int) and 0 < started <= time.time():
        part['elapsed_ms'] = round((time.time() - started) * 1000)
    if meta.get('clip'):
        part.update(clip=meta['clip'], round=meta['round'])
    identity = [offer['stamp'], meta.get('page')]
    part['retry'] = record.get('last_offer') == identity
    record['last_offer'] = identity
    return part


def part(row):
    return {k: row[k] for k in PART if k in row}


def point(row, counts, estimated=False):
    parts = row.get('parts') or [row]
    # One response can cover multiple submissions. Preserve only agreed attribution.
    def agreed(field):
        value = parts[0].get(field)
        return value if all(p.get(field) == value for p in parts) else None

    stage = agreed('stage')
    clip, revision = agreed('clip'), agreed('round')
    subject = None
    if (stage in VIDEO_TASKS and number(clip) and 0 < clip < 10**8
            and number(revision) and 0 < revision < 10**8):
        subject = f'video:{clip}' + (f':{revision}' if revision > 1 else '')
    at = min((p['elapsed_ms'] for p in parts if number(p.get('elapsed_ms'))), default=None)
    ctx = row.get('context_tokens')
    return dict(stage=stage if stage in STAGES else 'shared', subject=subject, at=at,
                retry=all(p.get('retry') is True for p in parts), contributions=len(parts),
                estimated=estimated, counts=counts, context=ctx if number(ctx) else None,
                partial=bool(row.get('missing') or row.get('incomplete')))


def estimate_point(row):
    if not isinstance(row, dict) or row.get('version') != review_work.VERSION or not all(
            number(row.get(k, 0)) for k in ('text', 'vision', 'output', 'images', 'missing')):
        return
    i = row.get('text', 0) + row.get('vision', 0)
    o = row.get('output')
    if i or o:
        return point(row, [i if 'text' in row or row.get('vision') else None, None, o, None], True)


def total(values):
    known = [v for v in values if v is not None]
    return sum(known) if known else None


def aggregate(rows, estimated=False):
    counts = [r['counts'] for r in rows]
    pairs = [(i, c) for i, c, _, _ in counts if i is not None and c is not None]
    raw = [i + o for i, _, o, _ in counts if i is not None and o is not None]
    result = dict(count=len(rows), input=total(c[0] for c in counts),
                  output=total(c[2] for c in counts), raw=total(raw), raw_coverage=len(raw),
                  input_coverage=sum(c[0] is not None for c in counts),
                  output_coverage=sum(c[2] is not None for c in counts))
    if estimated:
        result.update(raw=total(v for c in counts for v in (c[0], c[2])),
                      partial=len(raw) != len(rows) or any(r['partial'] for r in rows))
    else:
        matched = total(i for i, _ in pairs)
        cached = total(c for _, c in pairs)
        result.update(matched_input=matched, cached=cached, cache_coverage=len(pairs),
                      uncached=matched - cached if pairs else None,
                      cache_percent=100 * cached / matched if matched else None,
                      reasoning=total(c[3] for c in counts),
                      reasoning_coverage=sum(c[3] is not None for c in counts))
    return result


def breakdown(rows, units=None):
    result = {}
    for key, estimated in (('measured', False), ('estimated', True)):
        group = [r for r in rows if r['estimated'] == estimated]
        if group:
            values = result[key] = aggregate(group, estimated)
            if units:
                for field in ('raw', 'uncached'):
                    if values.get(field) is not None:
                        values[field + '_per_unit'] = values[field] / units
    return result


def timeline(rows):
    ordered = sorted((r for r in rows if r['at'] is not None), key=lambda r: r['at'])
    if not ordered:
        return []
    # At most six elapsed-time windows. A final timestamp belongs to the final window.
    span = max(1000, math.ceil((ordered[-1]['at'] + 1) / 6000) * 1000)
    result = []
    for start in range(0, ordered[-1]['at'] + 1, span):
        group = [r for r in ordered if start <= r['at'] < start + span]
        if group:
            contexts = [r['context'] for r in group if r['context'] is not None]
            result.append(dict(start_ms=group[0]['at'], end_ms=group[-1]['at'],
                               context=contexts[-1] if contexts else None, **breakdown(group)))
    return result


def report(state, record, measured, work, observations, ready, clips=None):
    rows = [point(a, a['counts']) for a in measured]
    rows += [p for row in work if (p := estimate_point(row))]
    photos, videos, seconds = (record.get(k) for k in ('photos', 'videos', 'seconds'))
    minutes = seconds / 60 if videos and seconds else None
    result = dict(observed=len(observations), attributed=sum(r['stage'] != 'shared' for r in rows),
                  photos=photos, videos=videos, source_seconds=seconds,
                  measured=aggregate([r for r in rows if not r['estimated']]),
                  estimated=aggregate([r for r in rows if r['estimated']], True))
    result['stages'] = {stage: breakdown(group) for stage in STAGES
                        if (group := [r for r in rows if r['stage'] == stage])}
    result['photo'] = breakdown([r for r in rows if r['stage'] in PHOTO_TASKS], photos)
    video = [r for r in rows if r['stage'] in VIDEO_TASKS]
    result['video'] = breakdown(video, minutes)
    frames, sampled = record.get('sampled_frames'), record.get('sampled_videos')
    if number(frames) and number(sampled) and videos and 0 < sampled <= videos:
        result.update(sampled_frames=frames, sampled_videos=sampled)
        if frames and sampled == videos:
            for values in result['video'].values():
                if values['raw'] is not None:
                    values['per_frame'] = values['raw'] / frames
    # Use the same exclusive foreground phases as the timing report. Its per-item
    # intervals are projections of these totals and must never be added again.
    timing = state.get('timing') or {}
    durations = [v for k, v in timing.get('totals', {}).items() if k.startswith('videos/')]
    if (ready and minutes and timing.get('active') == 'ready' and durations and all(
            type(v) in (int, float) and 0 <= v < 10**8 for v in durations)):
        result.update(review_seconds=sum(durations), seconds_per_minute=sum(durations) / minutes)
    # Resubmissions are attempts. Tokens belong to a response and only count
    # as repeated input if every contribution to that response is a retry.
    parts = [p for a in observations for p in (a.get('parts') or [a] if isinstance(a, dict) else [{}])]
    flags = [p['retry'] for p in parts if type(p.get('retry')) is bool]
    retries = [r for r in rows if r['retry']]
    result.update(submissions=len(parts), retry_count=sum(flags) if flags else None, retry_coverage=len(flags),
                  retry_input_coverage=sum(r['contributions'] for r in retries if r['counts'][0] is not None),
                  retries=breakdown(retries), timeline=timeline(rows))
    # Per-response input includes context but is not a measure of window occupancy.
    requests = sorted((r for r in rows if not r['estimated'] and r['at'] is not None
                       and r['counts'][0] is not None), key=lambda r: r['at'])
    if requests and requests[0]['at'] < requests[-1]['at']:
        result.update(first_input=requests[0]['counts'][0], last_input=requests[-1]['counts'][0])
    contexts = [r['context'] for r in sorted(rows, key=lambda r: r['at'] or 0)
                if r['at'] is not None and r['context'] is not None]
    if len(contexts) >= 2:
        result.update(first_context=contexts[0], last_context=contexts[-1])
    if clips is not None:
        for r in video:
            if r['subject']:
                clips.setdefault(r['subject'], []).append(r)
        for key, group in clips.items():
            clips[key] = breakdown(group)
    return result
