"""Advisory, run-local accounting. Only project validated scalars into HTTP."""
import hashlib
import json
import math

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


def judgment(state, payload, command='curation-submit'):
    """One attempt before validation. Replayed receipts bypass this boundary."""
    import host_usage
    record = state.get('usage_record')
    if not isinstance(record, dict) or record.get('run') != state.get('run'):
        return
    try:
        attempt = host_usage.submission(state, command)
    except (AttributeError, IndexError, KeyError, OSError, OverflowError, TypeError, ValueError, RecursionError):
        attempt = None
    if attempt:
        record['attempts'].append(attempt)
        return
    external(state)
    offer = record.get('offer') or {}
    known = state.get('begun') and offer.get('stamp') == state['begun']
    row = dict(offer['work']) if known else dict(version=review_work.VERSION, missing=1)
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
    judgment(state, payload, args.command)


def external(state):
    record = state.get('usage_record')
    if isinstance(record, dict):
        record['external'] = True


def empty():
    return dict(method='unknown', status='unavailable', simulated=False, calls=0,
                input=None, cached=None, output=None, reasoning=None, raw=None,
                weighted=None, unit='total', value=None, photos=None, seconds=None,
                usd=None, model=None, price_date=None)


def summary(state, data, videos=(), events=()):
    """A stale, damaged or legacy receipt cannot borrow the current sign-in."""
    try:
        return _summary(state, data, videos, events)
    except (KeyError, TypeError, ValueError, AttributeError, OverflowError, IndexError, RecursionError):
        return empty()


def _summary(state, data, video_items, events):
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
    attempts = record['attempts']
    result.update(photos=photos, videos=videos, seconds=seconds, simulated=record.get('simulated') is True)
    work = list(record.get('unmetered', []))
    if ready and (record['external'] or attempts) and not work and not any(
            a.get('work') or a.get('counts') for a in attempts):
        legacy = review_work.legacy(data, video_items, events, state.get('audio'), photos)
        if legacy:
            work.append(legacy)
    if ready and record['external'] and not work and attempts:
        legacy = review_work.legacy(data, video_items, events, state.get('audio'), photos)
        if legacy:
            work.append(legacy)
    missing_keys = set()
    for attempt in attempts:
        if not attempt.get('work') or valid(attempt.get('counts')):
            continue
        key = attempt.get('key')
        if key and key in missing_keys:
            continue
        missing_keys.add(key)
        work.append(attempt['work'])
    estimate = review_work.estimate(work, photos, videos, seconds)
    if estimate:
        result.update(estimate=estimate, status='estimated')
    if not attempts:
        if ready and not record['external'] and (result['simulated'] or (
                not state.get('claimed') and photos == videos == 0)):
            result.update(status='no_calls', input=0, cached=0, output=0,
                          reasoning=0, raw=0, weighted=0, value=0)
        return result

    totals = [0, 0, 0, 0]
    methods, models, seen = set(), set(), {}
    duplicates = 0
    price, covered = 0, 0
    host_calls = 0
    gap = record['external'] or not ready or videos is None
    for attempt in attempts:
        method = attempt['method']
        methods.add(method if method in METHODS else 'unknown')
        model = attempt.get('model')
        models.add(model if model in RATES else None)
        host = attempt.get('source') == 'codex_host'
        if attempt.get('incomplete') is not False or (not host and method not in ('chatgpt', 'api_key')):
            gap = True
        values = attempt.get('counts')
        key = attempt.get('key')
        if not isinstance(key, str) or not key or not valid(values) or not (values[0] + values[2]):
            gap = True
            continue
        if key in seen:
            duplicates += 1
            gap |= seen[key] != attempt
            continue
        seen[key] = attempt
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
    result.update(calls=len(attempts) - duplicates, model=next(iter(models)) if len(models) == 1 else None)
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
