"""Advisory, run-local accounting. Only project validated scalars into HTTP."""
import hashlib
import json
import math
import time

import review_work

# pc-work-v1, as in benchmarks/usage.py. Independent of review eligibility.
# Standard short-context USD per million, uncached / cached / output.
# https://developers.openai.com/api/docs/pricing/
PRICE_DATE = '2026-12-26'
RATES = {'gpt-6-luna': (.10, .01, .50)}
METHODS = ('chatgpt', 'api_key', 'ambiguous', 'unknown')
METRICS = ('input', 'cached', 'output', 'reasoning')
VIDEO_TASKS = ('video', 'visual', 'selection', 'overview')


def count(value):
    return type(value) is int and 0 <= value <= 2**53 - 1


def valid(values):
    return (isinstance(values, list) and len(values) == 4
            and all(count(v) for v in values[:3]) and values[1] <= values[0]
            and (values[3] is None or (count(values[3]) and values[3] <= values[2])))


def inventory(data):
    # Bind to the scanned originals, independent of manual picks and edits.
    keys = sorted((str(i.get('id')), i.get('size'), i.get('mtime_ns'), i.get('sha256'))
                  for i in data.get('items', []) if not i.get('cleared'))
    return hashlib.sha256(json.dumps(keys).encode()).hexdigest()


def begin(state):
    state['usage_record'] = dict(run=state['run'], attempts=[], external=False)


def scope(state, data, pending, videos):
    """Freeze unique targets before decisions. Media prep can lag the photo claim."""
    record = state.get('usage_record')
    if not isinstance(record, dict) or record.get('run') != state.get('run'):
        return
    stamp = inventory(data)
    if record.setdefault('inventory', stamp) != stamp:
        record['changed'] = True
    record.setdefault('photos', len(set(pending.get('photos', []))))
    if not state.get('pipeline') and 'videos' not in record and not (
            pending.get('preview') or pending.get('context')):
        targets = {key for kind in VIDEO_TASKS for key in pending.get(kind, [])}
        durations = {v['id']: (v.get('analysis') or {}).get('duration') for v in videos}
        record['videos'] = len(targets)
        times = [durations.get(key) for key in targets]
        record['seconds'] = sum(times) if all(
            type(t) in (int, float) and 0 < t < 1e10 for t in times) else None


def offer(state, report, runtime):
    """Bind the reference packet to the exact begun evidence, including resumed claims."""
    record = state.get('usage_record')
    if not isinstance(record, dict) or record.get('run') != state.get('run'):
        return
    record.pop('offer', None)
    try:
        record['offer'] = dict(stamp=state['begun'], work=review_work.evidence(report, runtime))
    except (AttributeError, IndexError, KeyError, OSError, TypeError, ValueError, RecursionError):
        pass


def judgment(state, payload):
    """One attempt before validation. Replayed receipts bypass this boundary."""
    import host_usage
    record = state.get('usage_record')
    if not isinstance(record, dict) or record.get('run') != state.get('run'):
        return
    try:
        ticket = host_usage.ticket(state)
    except (AttributeError, IndexError, KeyError, OSError, OverflowError, TypeError, ValueError, RecursionError):
        ticket = None
    if record['external'] and not record.get('unmetered'):
        record['prior_gap'] = True
    external(state)
    offer = record.get('offer') or {}
    known = state.get('begun') and offer.get('stamp') == state['begun']
    row = dict(offer['work']) if known else dict(version=review_work.VERSION, missing=1)
    if ticket:
        row.update(ticket=ticket, since=state.get('claimed_at', state.get('started')), collecting_until=time.time() + 60)
    if payload:
        try:
            row['output'] = review_work.text(payload)
        except (TypeError, ValueError, RecursionError):
            row['missing'] = 1
    record.setdefault('unmetered', []).append(row)


def helper(state, args):
    from pathlib import Path
    if state.get('status') != 'review':
        return
    if args.command == 'live-moments':
        payload = args.suggest
    else:
        path = (args.args[1] if len(args.args) > 1 else None) if args.command == 'video-context' else (
            getattr(args, 'analysis_batch', None) or getattr(args, 'batch', None))
        try:
            file = Path(path)
            if not file.is_file() or file.is_symlink() or file.stat().st_size > 2 * 1024 * 1024:
                raise ValueError
            payload = json.loads(file.read_bytes())
        except (ValueError, TypeError, OSError, RecursionError):
            payload = None
    judgment(state, payload)
    if args.command == 'apply-review' and (state.get('claim') or {}).get('requirement') == 'finish':
        # The accepted page is consumed. Only a later observed page may supply more inputs.
        state['usage_record'].pop('offer', None)


def external(state):
    record = state.get('usage_record')
    if isinstance(record, dict):
        record['external'] = True


def empty():
    return dict(method='unknown', status='unavailable', simulated=False, calls=0,
                input=None, cached=None, output=None, reasoning=None, raw=None,
                weighted=None, unit='total', value=None, photos=None, seconds=None,
                usd=None, model=None, price_date=None)


def summary(state, data, videos=(), events=(), live_notes=None):
    """A stale, damaged or legacy receipt cannot borrow the current sign-in."""
    try:
        return _summary(state, data, videos, events, live_notes or {})
    except (KeyError, TypeError, ValueError, AttributeError, OverflowError, IndexError, RecursionError):
        return empty()


def unique_attempts(attempts):
    """Count a response once. A damaged or conflicting duplicate forecloses pricing."""
    seen = {}
    rows = []
    conflict = False
    for attempt in attempts:
        if not isinstance(attempt, dict):
            conflict = True
            continue
        key = attempt.get('key')
        if not isinstance(key, str) or not key:
            rows.append(attempt)
        elif key not in seen:
            seen[key] = len(rows)
            rows.append(attempt)
        else:
            old = rows[seen[key]]
            conflict |= old != attempt
            if not counted(old) and counted(attempt):
                rows[seen[key]] = attempt
    return rows, conflict


def counted(attempt):
    counts = attempt.get('counts')
    return valid(counts) and bool(counts[0] + counts[2])


def _summary(state, data, video_items, events, live_notes):
    import curation_control
    ready = curation_control.verified(state)
    if 'usage_record' not in state:
        # Pre-accounting checkpoints retain an independent scanned-inventory binding.
        import event_desk
        import video_review
        photos = [i for i in data.get('items', []) if i['kind'] == 'photo']
        stamp = event_desk.digest([[i.get('id'), i.get('size'), i.get('mtime_ns')]
                                   for i in (*photos, *video_review.mixed_sources(data))])
        if not (ready and state.get('submitted') and state.get('timing_inventory') == stamp):
            return empty()
        record = dict(run=state['run'], attempts=[], external=True, photos=None,
                      inventory=inventory(data))
    else:
        record = state['usage_record']
    if (not state['run'] or state['run'] != record['run']
            or record['inventory'] != inventory(data) or record.get('changed')):
        return empty()
    if state['status'] == 'ready' and not ready:
        return empty()
    result = empty()
    photos, videos, seconds = record['photos'], record.get('videos'), record.get('seconds')
    if ('usage_record' in state and not count(photos)) or (videos is not None and not count(videos)):
        return empty()
    if seconds is not None and not (type(seconds) in (int, float) and
                                    math.isfinite(seconds) and 0 <= seconds <= 2**53):
        return empty()
    attempts, conflict = unique_attempts(record['attempts'])
    result.update(photos=photos, videos=videos, seconds=seconds, simulated=record.get('simulated') is True)
    work = list(record.get('unmetered', []))
    if any(isinstance(row, dict) and row.get('ticket') and
           type(row.get('collecting_until')) in (float, int) and time.time() < row['collecting_until'] for row in work):
        result['collecting'] = True
    work.extend(a['work'] for a in attempts if a.get('work') and not counted(a))
    if ready and not work and (record['external'] or (not result['simulated'] and
            (attempts or state.get('submitted')) and not any(counted(a) for a in attempts))):
        legacy = review_work.legacy(data, video_items, events, state.get('audio'), photos, videos, live_notes)
        if legacy:
            work.append(legacy)
    estimate = review_work.estimate(work, photos, videos, seconds)
    if estimate:
        if record.get('prior_gap') or not ready or any(not counted(a) and not a.get('work') for a in attempts):
            estimate['partial'] = True
        if not estimate['legacy']:
            result['estimated_submissions'] = len(work)
        result.update(estimate=estimate, status='estimated')
    if not attempts:
        if ready and not conflict and not work and not record['external'] and (result['simulated'] or (
                not state.get('claimed') and photos == videos == 0)):
            result.update(status='no_calls', input=0, cached=0, output=0,
                          reasoning=0, raw=0, weighted=0, value=0)
        return result

    totals = [0, 0, 0, 0]
    methods, models = set(), set()
    price, covered = 0, 0
    host_calls = 0
    gap = conflict or bool(work) or record['external'] or not ready or videos is None
    for attempt in attempts:
        method = attempt.get('method')
        methods.add(method if method in METHODS else 'unknown')
        model = attempt.get('model')
        models.add(model if model in RATES else None)
        host = attempt.get('source') == 'codex_host'
        if attempt.get('incomplete') is not False or (not host and method not in ('chatgpt', 'api_key')):
            gap = True
        values = attempt.get('counts')
        key = attempt.get('key')
        if not isinstance(key, str) or not key or not counted(attempt):
            gap = True
            continue
        covered += 1
        host_calls += int(host)
        for i, value in enumerate(values):
            totals[i] = None if value is None or totals[i] is None else totals[i] + value
        if (attempt.get('source') == 'responses' and model in RATES
                and attempt.get('standard') is True and values[0] <= 272000):
            unit, cache, output = RATES[model]
            price += (values[0] - values[1]) * unit + values[1] * cache + values[2] * output
        else:
            price = math.nan
    if 'ambiguous' in methods or ('unknown' in methods and len(methods) > 1):
        result['method'] = 'ambiguous'
    else:
        result['method'] = 'mixed' if len(methods) > 1 else next(iter(methods))
    result.update(calls=len(attempts), model=next(iter(models)) if len(models) == 1 else None)
    if not covered or not valid(totals) or not count(totals[0] + totals[2]):
        return result
    i, c, o, _ = totals
    result.update(zip(METRICS, totals))
    result.update(covered=covered, host_calls=host_calls)
    result.update(raw=i + o, status='partial' if gap else 'simulated' if result['simulated'] else 'measured')
    weighted = ((i - c) * 20 + c + 100 * o) / 20
    unit, value = review_work.normalize(weighted, photos, videos, seconds)
    if gap:
        result.update(recorded_index=dict(unit=unit, value=round(value, 4)))
        return result
    result.update(weighted=weighted, unit=unit, value=round(value, 4))
    if result['method'] == 'api_key' and math.isfinite(price):
        result.update(usd=round(price / 1_000_000, 10), price_date=PRICE_DATE)
    return result
