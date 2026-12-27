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


if __name__ == '__main__':
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'skill/is-photo-curator/scripts'))
    print(json.dumps(mixed()))
