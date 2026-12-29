"""Generated, verified mixed summary fixture. Exercises the read model, never the validator."""
import json
from pathlib import Path
import sys
from unittest import mock


def mixed():
    import review_help
    import review_usage
    photos = [dict(id=f'p{i}', kind='photo', recommendation=True, reason='The expression is clear.',
                   width=480, height=320) for i in range(98)]
    pairs = [dict(id=f'm{i}', kind='live_attachment', paired_id=f'p{i}') for i in range(71)]
    for photo, pair in zip(photos, pairs):
        photo['paired_id'] = pair['id']
    for photo in photos[:29]:
        photo['live_sound_advice'] = 'Keep the ambient sound.'
    videos = [dict(id=f'v{i}', kind='video', analysis=dict(duration=12)) for i in range(18)]
    for video in videos[:17]:
        video.update(recommendation='keep', reason='A continuous walk in the park.',
                     visual_review=dict(recommendation='keep', event='Garden walk'))
    events = [dict(title=f'Walk {i}', summary='In the park', idea='A quiet morning',
                   scenes=[dict(title='Trees', advice='The garden path joins the scenes.',
                                ids=[p['id'] for p in photos[i::8]])]) for i in range(8)]
    data = dict(items=photos + pairs + videos, video_review=dict(items=videos))
    state = dict(run='garden', audio=True, status='ready', remaining={}, submitted=30,
                 verification=dict(run='garden', result='passed', pending_count=0))
    # Existing v2.1 ordinary host receipt, before per-batch workload records.
    state['usage_record'] = dict(run='garden', inventory=review_usage.inventory(data), attempts=[],
                                 external=True, photos=98, videos=17, seconds=204)
    with mock.patch.object(review_help.cur, 'load', return_value=state), \
            mock.patch.object(review_help, 'read', side_effect=[{}, dict(events=events)]):
        return review_help.build_review_summary(data)


def usage_cases():
    """Run synthetic receipts through the shipped read model for PC-15 and PC-10."""
    import codex_review_usage
    import review_usage
    import review_work
    import usage_demo
    state = dict(run='garden', status='ready', remaining={},
                 verification=dict(run='garden', result='passed', pending_count=0))
    data = dict(items=[dict(id='portrait', kind='photo')])
    record = dict(run='garden', inventory=review_usage.inventory(data), attempts=[],
                  external=False, photos=1, videos=0)

    def summary(**changes):
        return review_usage.summary(dict(state, usage_record={**record, **changes}), data)

    # The ordinary host attests usage but cannot establish the payment method.
    host = dict(source='codex_host', method='unknown', key='decision', incomplete=False,
                counts=[1000, 400, 200, 50])
    direct = dict(attempts=[])
    with usage_demo.direct_fixture(codex_review_usage, usage_demo.PHOTO, model='unsupported-price') as api:
        reply = codex_review_usage.analyze(dict(input=[]), True, direct, lambda: None, direct=True)
        assert reply == usage_demo.PHOTO and api.calls == 1
    work = dict(version=review_work.VERSION, text=100, output=20)
    return dict(
        absent=review_usage.summary(dict(state, submitted=1), data),
        stale=summary(inventory='other-folder', attempts=[host], unmetered=[work]),
        insufficient=summary(external=True, unmetered=[dict(version=review_work.VERSION, missing=1)]),
        estimate=summary(external=True, unmetered=[work]),
        host=summary(attempts=[host]),
        direct=summary(attempts=direct['attempts']),
        partial=summary(attempts=[host], external=True, unmetered=[work]),
        local=summary(photos=0))


def efficiency_cases():
    """A synthetic album with 207 submissions, a rejected batch and separate shared work."""
    import review_usage
    state = dict(run='test', status='ready', remaining={}, submitted=206,
                 verification=dict(run='test', result='passed', pending_count=0),
                 timing=dict(active='ready', totals={'videos/general': 750, 'videos/video': 1027.5,
                                                      'preview/general': 1000, 'photos/inspect': 450}))
    review_usage.begin(state)
    videos = [dict(id=k, analysis=dict(duration=8, frames=[0, 1, 2, 3])) for k in range(165)]
    videos[0]['analysis']['duration'] = 38
    review_usage.scope(state, {}, dict(photos=range(240), video=list(range(165))), videos)
    record = state['usage_record']
    stages = ['photos'] * 15 + ['live_review'] * 20 + ['finish'] * 5 + ['video'] * 166 + ['events']
    local, measured = [], []
    for index, stage in enumerate(stages):
        meta = dict(stage=stage, retry=index == 41, elapsed_ms=15000 * (index + 1))
        local.append(dict(version='pc-payload-v1', text=500, vision=6500, images=3, output=250, **meta))
        measured.append(dict(source='codex_host', key=str(index), method='unknown', incomplete=False,
                             counts=[10000 + index * 100, 5000 + index * 50, 500, 250], **meta))

    def result(attempts, unmetered):
        return review_usage.summary(dict(state, usage_record=dict(record, attempts=attempts,
                                    unmetered=unmetered, external=bool(unmetered))), {})

    full = result(measured, [])
    # The host may omit details for a subset. Never treat absence as a miss.
    measured[0]['counts'][1] = None
    measured[1]['counts'][3] = None
    return dict(measured=full, estimated=result([], local), partial=result(measured[:100], local[100:]))


if __name__ == '__main__':
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'skill/is-photo-curator/scripts'))
    from usage_demo import without_codex
    with without_codex():
        print(json.dumps(efficiency_cases() if '--efficiency' in sys.argv else
                         usage_cases() if '--cases' in sys.argv else mixed()))
