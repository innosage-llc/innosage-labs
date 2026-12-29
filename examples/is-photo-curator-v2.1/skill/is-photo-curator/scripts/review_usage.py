"""Advisory, run-local accounting. Only project validated scalars into HTTP."""
import hashlib
import json
import math
import time

import review_work
import review_efficiency as efficiency

# pc-work-v1, as in benchmarks/usage.py. Independent of review eligibility.
MODELS = ('gpt-6-luna',)
METHODS = ('chatgpt', 'api_key', 'ambiguous', 'unknown')
METRICS = ('input', 'cached', 'output', 'reasoning')
VIDEO_TASKS = efficiency.VIDEO_TASKS


def count(value):
    return type(value) is int and 0 <= value <= 2**53 - 1


def valid(values):
    """Missing details do not invalidate the parent counts. Reject contradictions."""
    if not isinstance(values, list) or len(values) != 4:
        return False
    i, c, o, r = values
    return (all(v is None or count(v) for v in values)
            and (i is not None or o is not None)
            and (c is None or (i is not None and c <= i))
            and (r is None or (o is not None and r <= o)))


def consistent(values, total):
    if not valid(values):
        return False
    i, _, o, _ = values
    known = (i or 0) + (o or 0)
    return bool(known) and (total is None or (count(total) and (
        total >= known if i is None or o is None else total == known)))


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
    record.setdefault('photos', len(set(pending.get('photos', [])) | set(pending.get('live_review', []))))
    if not state.get('pipeline') and 'videos' not in record and not (
            pending.get('preview') or pending.get('context')):
        targets = {key for kind in VIDEO_TASKS for key in pending.get(kind, [])}
        analyses = {v['id']: v.get('analysis') or {} for v in videos}
        record['videos'] = len(targets)
        times = [analyses.get(key, {}).get('duration') for key in targets]
        record['seconds'] = sum(times) if all(
            type(t) in (int, float) and 0 < t < 1e10 for t in times) else None
        samples = [analyses.get(key, {}).get('frames') for key in targets]
        known = [len(frames) for frames in samples if isinstance(frames, list)]
        if known:
            record.update(sampled_frames=sum(known), sampled_videos=len(known))


def offer(state, report, runtime):
    """Bind the reference packet to the exact begun evidence, including resumed claims."""
    record = state.get('usage_record')
    if not isinstance(record, dict) or record.get('run') != state.get('run'):
        return
    record.pop('offer', None)
    try:
        record['offer'] = dict(stamp=state['begun'], work=review_work.evidence(report, runtime),
                               attribution=efficiency.claim(state, report))
    except (AttributeError, IndexError, KeyError, OSError, TypeError, ValueError, RecursionError):
        pass


def judgment(state, payload, *, helper=False):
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
    # A legacy helper can write unrelated material between two claimed batches.
    if helper and helper != 'finish':
        known = False
    row = dict(offer['work']) if known else dict(version=review_work.VERSION, missing=1)
    row.update(efficiency.tag(record, offer if known else {}))
    if ticket:
        row.update(ticket=ticket, since=state.get('claimed_at', state.get('started')), collecting_until=time.time() + 60)
    if payload:
        try:
            row['output'] = review_work.text(payload)
        except (TypeError, ValueError, RecursionError):
            row['missing'] = 1
    # A host bridge can explicitly bind a single response to this run and batch.
    # Never add it to a native Codex observation, or trust ambient totals.
    supplied = host_usage.supplied(state) if not (ticket or helper) and known else None
    if supplied:
        supplied['parts'] = [efficiency.part(row)]
        record['attempts'].append(supplied)
        record['external'] = bool(record.get('unmetered') or record.get('prior_gap'))
    else:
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
    finish = args.command == 'apply-review' and (state.get('claim') or {}).get('requirement') == 'finish'
    judgment(state, payload, helper='finish' if finish else True)
    if finish:
        # The accepted page is consumed. Only a later observed page may supply more inputs.
        state['usage_record'].pop('offer', None)


def external(state):
    record = state.get('usage_record')
    if isinstance(record, dict):
        record['external'] = True


def empty():
    return dict(method='unknown', status='unavailable', simulated=False, calls=None,
                input=None, cached=None, output=None, reasoning=None, raw=None,
                weighted=None, unit='total', value=None, photos=None, seconds=None,
                usd=None, model=None, price_date=None)


def read_saved(path):
    import journal
    import video_context
    return journal.load(path) if video_context._safe(path).is_file() else {}


def saved_review_data(runtime, data, video_view, read=read_saved):
    """One read model for the workbench, Help and reopened review diagnostics."""
    import video_review as vr
    live_notes = read(runtime / 'video-context' / 'live-notes.json')
    embedded_v = (data.get('video_review') or {}).get('items') if isinstance(data.get('video_review'), dict) else None
    if isinstance(video_view, dict) and isinstance(video_view.get('items'), list):
        v_items = video_view['items']
    else:
        if isinstance(embedded_v, list) and embedded_v:
            v_items = embedded_v
        else:
            v_state = read(runtime / 'video-review.json')
            v_items = v_state.get('items', []) if isinstance(v_state.get('items'), list) else []
    # The current view can require new previews for legacy decisions. Use
    # the saved rows only for historical usage and only for the same sources.
    usage_videos = v_items
    if (not v_items and isinstance(embedded_v, list) and embedded_v
            and vr.identities(vr.mixed_sources(data)) == vr.identities(embedded_v)):
        usage_videos = embedded_v
    event_map = read(runtime / 'event-map.json')
    evidence = dict(videos=usage_videos,
                    events=event_map.get('events', []) if isinstance(event_map.get('events'), list) else [],
                    live_notes=live_notes if isinstance(live_notes, dict) else {})
    return v_items, event_map, evidence


def summary(state, data, videos=(), events=(), live_notes=None, *, clips=None, runtime=None):
    """A stale, damaged or legacy receipt cannot borrow the current sign-in."""
    try:
        return _summary(state, data, videos, events, live_notes or {}, clips, runtime)
    except (KeyError, TypeError, ValueError, AttributeError, OverflowError, IndexError, RuntimeError, OSError):
        return empty()


def combine_response(copies):
    """A response can serve several tools. Reconcile all copies before aggregation."""
    first = copies[0]
    if all(a == first for a in copies):
        return first, False

    def agreed(field):
        value = first.get(field)
        return value if all(a.get(field) == value for a in copies) else None

    parts = []
    for row in copies:
        for part in row.get('parts') or [efficiency.part(row)]:
            if part not in parts:
                parts.append(part)
    # Ambiguous work must never inherit the first submission's stage or retry flag.
    combined = dict(key=first['key'], source=agreed('source'), method=agreed('method') or 'ambiguous',
                    model=agreed('model'), incomplete=agreed('incomplete'),
                    context_tokens=agreed('context_tokens'), parts=parts)
    measured = [a['counts'] for a in copies if counted(a)]
    if measured:
        # A conflicting detail invalidates only that detail. A conflicting parent
        # also invalidates its paired detail. Do not revive it on a third replay.
        values = []
        for column in zip(*measured):
            known = {n for n in column if n is not None}
            values.append(known.pop() if len(known) == 1 else None)
        for parent in (0, 2):
            if values[parent] is None:
                values[parent+1] = None
        combined['counts'] = values
    elif agreed('work'):
        combined['work'] = first['work']
    # Distinct tool calls with the same counters are a valid shared response.
    conflict = (len(measured) != len(copies) or agreed('counts') is None
                or any(a.get(k) != first.get(k) for a in copies
                       for k in ('source', 'method', 'model', 'context_tokens', 'incomplete')))
    return combined, conflict


def unique_attempts(attempts):
    """Never combine separate, unbound attempts, even when their payloads match."""
    groups = {}
    conflict = False
    for index, attempt in enumerate(attempts):
        if not isinstance(attempt, dict):
            conflict = True
            continue
        key = attempt.get('key')
        groups.setdefault(key if isinstance(key, str) and key else index, []).append(attempt)
    rows = []
    for copies in groups.values():
        row, inconsistent = combine_response(copies)
        rows.append(row)
        conflict |= inconsistent
    return rows, conflict


def counted(attempt):
    counts = attempt.get('counts')
    return (isinstance(attempt.get('key'), str) and bool(attempt['key'])
            and consistent(counts, None))


def _summary(state, data, video_items, events, live_notes, clips, runtime):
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
    work.extend(dict(a['work'], parts=a.get('parts'), **efficiency.part(a)) for a in attempts
                if isinstance(a.get('work'), dict) and not counted(a))
    if ready and not work and (record['external'] or (not result['simulated'] and
            (attempts or state.get('submitted')) and not any(counted(a) for a in attempts))):
        if runtime is not None:
            # Diagnostics have no open desk. Resolve saved decisions for this folder
            # only after verifying its run and inventory, without opening previews.
            import video_review
            unified = data.get('status') in (*video_review.EDITABLE, 'organized')
            view = video_review.mixed_view(data, verify=False) if unified else None
            _, _, evidence = saved_review_data(runtime, data, view)
            video_items, events, live_notes = evidence['videos'], evidence['events'], evidence['live_notes']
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
    measured = [a for a in attempts if counted(a)]
    observations = attempts + list(record.get('unmetered', []))
    if observations or work:
        result['efficiency'] = efficiency.report(state, record, measured, work, observations, ready, clips)
    if not attempts:
        if ready and not conflict and not work and not record['external'] and (result['simulated'] or (
                not state.get('claimed') and photos == videos == 0)):
            result.update(status='no_calls', calls=0, input=0, cached=0, output=0,
                          reasoning=0, raw=0, weighted=0, value=0)
        return result

    methods = {a.get('method') if a.get('method') in METHODS else 'unknown' for a in attempts}
    models = {a.get('model') if a.get('model') in MODELS else None for a in attempts}
    if 'ambiguous' in methods or ('unknown' in methods and len(methods) > 1):
        result['method'] = 'ambiguous'
    else:
        result['method'] = 'mixed' if len(methods) > 1 else next(iter(methods))
    result.update(calls=len(attempts), model=next(iter(models)) if len(models) == 1 else None)
    if not measured:
        return result
    totals = result['efficiency']['measured']
    if any(v is not None and not count(v) for v in (totals[k] for k in (*METRICS, 'raw'))):
        return empty()
    gap = (conflict or bool(work) or record['external'] or not ready or videos is None
           or len(measured) != len(attempts) or any(a.get('incomplete') is not False
           or (a.get('source') not in ('codex_host', 'host') and a.get('method') not in ('chatgpt', 'api_key'))
           or None in a['counts'][:3] for a in measured))
    result.update({k:totals[k] for k in (*METRICS, 'raw')})
    result.update(covered=len(measured), host_calls=sum(a.get('source') == 'codex_host' for a in measured),
                  status='partial' if gap else 'simulated' if result['simulated'] else 'measured')
    if totals['cache_coverage'] < len(measured) or totals['raw_coverage'] < len(measured):
        return result
    weighted = totals['uncached'] + totals['cached'] * .05 + totals['output'] * 5
    unit, value = review_work.normalize(weighted, photos, videos, seconds)
    if gap:
        result.update(recorded_index=dict(unit=unit, value=round(value, 4)))
    else:
        result.update(weighted=weighted, unit=unit, value=round(value, 4))
    return result
