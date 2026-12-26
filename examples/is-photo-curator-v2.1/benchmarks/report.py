"""A delta never affects exit status. Group only matched, fully observed pairs."""
from statistics import median


MATCH = ('source', 'metric', 'case', 'fixture', 'eligible', 'seconds', 'mixed', 'unit',
         'model', 'effort', 'speed', 'cache', 'adapter', 'cli')


def available(row):
    return (row and row['value'] is not None and not row.get('gap')
            and row['status'] in ('verified', 'empty')
            and row['completed'] == row['eligible'] and row['missing'] == 0)


def compare(left, right):
    if not (available(left) and available(right) and
            all(k in left and k in right and left[k] == right[k] for k in MATCH)):
        return dict(direction='inconclusive', change=None, percent=None)
    delta = round(right['value'] - left['value'], 4)
    return dict(change=delta, percent=round(100 * delta / left['value'], 4) if left['value'] else None,
                direction='increased' if delta > 0 else 'decreased' if delta < 0 else 'unchanged')


def stats(values):
    return dict(median=median(values), low=min(values), high=max(values))


def summarize(pairs, repetitions):
    if len(pairs) != repetitions or any(pair['change'] is None for pair in pairs):
        return dict(direction='inconclusive')
    diffs = stats([pair['change'] for pair in pairs])
    return dict(baseline=stats([pair['baseline']['value'] for pair in pairs]),
                candidate=stats([pair['candidate']['value'] for pair in pairs]),
                change=diffs, direction='increased' if diffs['median'] > 0 else
                'decreased' if diffs['median'] < 0 else 'unchanged')


def settings(case, source, cli):
    from usage import VERSION
    import codex_review
    if source == 'measured':
        return dict(source=source, metric=VERSION, model=codex_review.MODEL, effort=codex_review.EFFORT,
                    speed='default requested', cache='new thread, provider managed', cli=cli,
                    adapter='codex-grid-v1')
    return dict(source=source, metric=VERSION, model='scripted', effort='none', speed='local',
                cache='half cached' if case == 'warm' else 'cold', cli=None, adapter='replay-v1')


def build(runs, cases, source, cli, revisions, explanation=None, evidence=None):
    from usage import VERSION
    report = dict(metric=VERSION, source=source, advisory=True, revisions=revisions, scenarios=[])
    if explanation:
        report['explanation'] = explanation
    if evidence:
        report['evidence'] = evidence
    for case in cases:
        pairs = []
        for index, run in enumerate(runs, 1):
            pair = dict(repetition=index)
            for side in ('baseline', 'candidate'):
                row = next((r for r in run.get(side, []) if r['case'] == case), None)
                pair[side] = dict(settings(case, source, cli), **row) if row else None
            pair.update(compare(pair['baseline'], pair['candidate']))
            pairs.append(pair)
        report['scenarios'].append(dict(case=case, pairs=pairs, summary=summarize(pairs, len(runs))))
    return report


def number(value, signed=False):
    if value is None:
        return '—'
    return (f'{value:+,.4f}' if signed else f'{value:,.4f}').rstrip('0').rstrip('.')


def observation(row):
    if not row:
        return '—'
    q = row['quality']
    if 'rubric_n' in q:
        return f"{q['rubric_matches']}/{q['rubric_n']} rubric"
    if 'events' in q:
        return f"{q['events']} events, {q['live_suggestions']} live picks"
    return row['status']


def render(report):
    rev = report['revisions']
    lines = [f"### {report['source'].capitalize()} · {report['metric']} · advisory",
             f"Main `{rev.get('baseline', 'uncompared')}` · Candidate `{rev['candidate']}`", '',
             '| Scenario · unit | Main | Candidate | Change | Direction | Coverage M → C | Quality M → C |',
             '|---|---:|---:|---:|---|---|---|']
    for scenario in report['scenarios']:
        for pair in scenario['pairs']:
            a, b = pair['baseline'], pair['candidate']
            title = f"{scenario['case']} · {(a or b)['unit']} · {pair['repetition']}"
            values = [number(r['value']) if r else '—' for r in (a, b)]
            coverage = [f"{r['completed']}/{r['eligible']}" if r else '—' for r in (a, b)]
            delta = number(pair['change'], True)
            if pair['percent'] is not None:
                delta += f" ({number(pair['percent'], True)}%)"
            direction = pair['direction'] if a else 'single run'
            notes = ' → '.join(observation(r) for r in (a, b))
            lines.append(f"| {title} | {values[0]} | {values[1]} | {delta} | {direction} | "
                         f"{' → '.join(coverage)} | {notes} |")
        summary = scenario['summary']
        if len(scenario['pairs']) > 1:
            def interval(key):
                if key not in summary:
                    return '—'
                s = summary[key]
                return f"{number(s['median'])} [{number(s['low'])}, {number(s['high'])}]"
            lines.append(f"| Median [range] | {interval('baseline')} | {interval('candidate')} | "
                         f"{interval('change')} | {summary['direction']} | | |")
    lines += ['', '| Scenario | Side | I | C | O | Raw | Weighted | Calls | Retries / rejected | '
              'Sheets / frames / cues | Reused / rechecked / missing | Observation |',
              '|---|---|---:|---:|---:|---:|---:|---:|---|---|---|---|']
    for scenario in report['scenarios']:
        for pair in scenario['pairs']:
            for side in ('baseline', 'candidate'):
                row = pair[side]
                if not row:
                    continue
                work = row['work']
                metrics = ' | '.join(number(row[k]) for k in ('I', 'C', 'O', 'raw', 'weighted'))
                counts = ' | '.join(' / '.join(str(work.get(k, '—')) for k in group) for group in
                                    [('calls',), ('retries', 'rejected'), ('sheets', 'frames', 'cues')])
                scope = ' / '.join(str(row[k]) for k in ('reused', 'rechecked', 'missing'))
                lines.append(f"| {row['case']} · {pair['repetition']} | {side} | {metrics} | {counts} | "
                             f"{scope} | {row['gap'] or row['status']} |")
    for field in ('explanation', 'evidence'):
        if field in report:
            lines.extend(['', report[field]])
    return '\n'.join(lines) + '\n'
