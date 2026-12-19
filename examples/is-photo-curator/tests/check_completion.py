"""Browser regression for verified results on disposable media."""
import json
from pathlib import Path
import subprocess
import sys
from contextlib import ExitStack

from test_event_desk import EventDeskTest
from test_feedback import FeedbackTest, journal, quiet_fixtures


def classic_fixture(desk, pending=False):
    for item in desk.items:
        desk.api('selection', dict(id=item['id'], selection=False))
    desk.api('confirm', {})
    desk.wait_status('organized')
    if pending:
        # Model a legacy inventory with a classified video outside the archive.
        clip = desk.root / 'pending.mp4'
        quiet_fixtures.encode('glance', clip)
        state = journal.load(desk.state)
        state['items'].append(dict(id=f'{2:020x}', path=str(clip), kind='video',
                                   size=clip.stat().st_size, sha256=journal.digest(clip)))
        journal.save(desk.state, state)
    assert not desk.api('highlights')['events']
    if pending:
        assert desk.api('state')['current_summary']['videos_pending'] == 1
    else:
        # Reopen a result that was ended by an older client.
        desk.api('end', {})
        assert desk.api('state')['finished']


def check(engine):
    with ExitStack() as stack:
        event, classic, empty, pending = EventDeskTest(), FeedbackTest(), FeedbackTest(), FeedbackTest()
        for fixture in (event, classic, empty, pending):
            stack.callback(fixture.doCleanups)
            fixture.setUp()
        model = event.api('events')
        for group in model['events']:
            model = event.mark(group, model)
        classic.api('confirm', {})
        classic.wait_status('organized')
        classic_fixture(empty)
        classic_fixture(pending, pending=True)
        subprocess.run(['node', str(Path(__file__).with_suffix('.cjs')), engine],
                       input=json.dumps(dict(event=event.desk.url, classic=classic.url,
                                             empty=empty.url, pending=pending.url)),
                       text=True, check=True, timeout=90)
        assert event.api('state')['status'] == 'adjusting'
        assert event.api('state')['archive_layout'] == 'unified-v1'
        assert len(list((event.root / '保留').glob('*.jpg'))) == 2
        assert not (event.root / '精选集').exists()
        assert classic.api('state')['status'] == 'organized'
        assert empty.api('state')['status'] == 'organized'
        assert pending.api('state')['status'] == 'adjusting'
        assert (pending.root / 'pending.mp4').is_file()


if __name__ == '__main__':
    check(sys.argv[1] if len(sys.argv) > 1 else 'chrome')
