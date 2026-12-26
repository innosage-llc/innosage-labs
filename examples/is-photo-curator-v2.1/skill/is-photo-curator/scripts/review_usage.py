"""Advisory, run-local accounting. Only project validated scalars into HTTP."""
import hashlib
import json
import math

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


def external(state):
    record = state.get('usage_record')
    if isinstance(record, dict):
        record['external'] = True


def empty():
    return dict(method='unknown', status='unavailable', simulated=False, calls=0,
                input=None, cached=None, output=None, reasoning=None, raw=None,
                weighted=None, unit='total', value=None, photos=None, seconds=None,
                usd=None, model=None, price_date=None)


def summary(state, data):
    """A stale, damaged or legacy receipt cannot borrow the current sign-in."""
    try:
        return _summary(state, data)
    except (KeyError, TypeError, ValueError, AttributeError, OverflowError, IndexError):
        return empty()


def _summary(state, data):
    record = state['usage_record']
    if (not state['run'] or state['run'] != record['run']
            or record['inventory'] != inventory(data) or record.get('changed')):
        return empty()
    import curation_control
    ready = curation_control.verified(state)
    if state['status'] == 'ready' and not ready:
        return empty()
    result = empty()
    photos, videos, seconds = record['photos'], record.get('videos'), record.get('seconds')
    if not count(photos) or (videos is not None and not count(videos)):
        return empty()
    if seconds is not None and not (type(seconds) in (int, float) and
                                    math.isfinite(seconds) and 0 <= seconds <= 2**53):
        return empty()
    attempts = record['attempts']
    result.update(photos=photos, seconds=seconds, simulated=record.get('simulated') is True)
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
    gap = record['external'] or not ready or videos is None
    for attempt in attempts:
        method = attempt['method']
        methods.add(method if method in METHODS else 'unknown')
        model = attempt.get('model')
        models.add(model if model in RATES else None)
        if attempt.get('incomplete') is not False or method not in ('chatgpt', 'api_key'):
            gap = True
        values = attempt.get('counts')
        key = attempt.get('key')
        if not isinstance(key, str) or not key or not valid(values):
            gap = True
            continue
        if key in seen:
            duplicates += 1
            gap |= seen[key] != attempt
            continue
        seen[key] = attempt
        covered += 1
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
    result.update(raw=i + o, status='partial' if gap else 'simulated' if result['simulated'] else 'measured')
    if gap:
        return result

    weighted = ((i - c) * 20 + c + 100 * o) / 20
    result.update(weighted=weighted, value=weighted)
    if photos and videos == 0:
        result.update(unit='photos', value=round(weighted * 100 / photos, 4))
    elif videos and not photos and seconds:
        result.update(unit='video', value=round(weighted * 60 / seconds, 4))
    if result['method'] == 'api_key' and math.isfinite(price):
        result.update(usd=round(price / 1_000_000, 10), price_date=PRICE_DATE)
    return result
