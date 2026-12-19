"""Optional 14-clip installed-protocol and browser check with synthetic, disposable files."""
import json
from pathlib import Path
import subprocess
import sys

from test_feedback import FeedbackTest, journal, workspace
import event_desk
import scan


def check(engine):
    desk = FeedbackTest()
    try:
        desk.setUp()
        data = journal.load(desk.state)
        for item in data['items']:
            item['captured'] = '2026:10:05 10:00:00'
        originals = {}
        for n in range(14):
            path = desk.root / (f'20261005_1000{n+1:02d}' + ('.MOV' if n<11 else '.mp4'))
            subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i','testsrc2=size=320x180:rate=15',
                            '-t',str(1+n/10),'-c:v','libx264',str(path)],check=True)
            originals[path] = journal.digest(path)
            data['items'].append(dict(id=f'{n+2:020x}',path=str(path),size=path.stat().st_size,
                                      sha256=originals[path],kind='video_unverified',
                                      video_metadata=scan.video_metadata(path)))
        scan.classify_unverified_videos(data['items'])
        journal.save(desk.state, data)
        media = event_desk.catalog(data)[0]
        old = dict(inventory=event_desk.digest(media),events=[dict(title='Colour study',daily=True,
                   summary='Test pattern',scenes=[dict(ids=list(media),advice='Compare colours')])])
        journal.save(desk.runtime/'event-map.json',old)
        launcher = [sys.executable, '-B', workspace.__file__, '--root', str(desk.root)]

        def cli(*args):
            out = subprocess.check_output([*launcher, *args, '--no-open'], text=True,timeout=120)
            return json.loads(out.splitlines()[-1])

        result = cli('curate','--menu','2')
        run = result['run']
        task = cli('curation-step','--run',run)['task']
        assert task['requirement']=='events'
        args = ['--run',run,'--batch',str(task['number'])]
        clips = cli('curation-begin', *args)['candidates']
        assert len(clips)==14 and all(4 <= len(c['times']) <= 5 and Path(c['artifact']).is_file() for c in clips)
        path = desk.runtime/'decisions.json'
        journal.save(path,dict(reuse_events=True,links=[dict(event=1,candidate=n,title=f'Pattern {n}',
                    advice='Test movement beside still swatches') for n in range(1,14)],
                    unmatched=[dict(candidate=14,reason='Insufficient scene evidence')]))
        receipt = cli('curation-submit', *args, str(path))
        assert receipt['may_finish'] and receipt['verification']['pending_count']==0
        assert cli('curate','--menu','2')['pending']=={}
        subprocess.run(['node','-e',BROWSER,engine],input=desk.url,text=True,check=True,timeout=70)
        assert all(journal.digest(p)==h for p,h in originals.items())
        print(sum(len(c['times']) for c in clips), 'frames from 14 candidates, 13 linked, one held, verified reopen, originals intact')
    finally:
        desk.doCleanups()


BROWSER = """
const { chromium, webkit } = require('playwright');
const assert = require('node:assert/strict');
const url = require('fs').readFileSync(0,'utf8');
assert.equal(new URL(url).hostname,'127.0.0.1');
(async()=>{
  const browser = process.argv[1]==='chrome' ? await chromium.launch({channel:'chrome'}) : await webkit.launch();
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(url+'?next=1&events=1');
    await page.getByText('已关联短片 13 条 · 原件留在原位').waitFor();
    assert.equal(await page.locator('.video_unverified .ev-file').count(),1);
    await page.getByText('暂未关联 · Insufficient scene evidence').waitFor();
    await page.locator('.ev-name').click();
    await page.locator('.ev-linked').first().waitFor();
    assert.equal(await page.locator('.ev-linked').count(),13);
    assert.equal(await page.locator('.ev-linked input').count(),0);
    assert.deepEqual(errors,[]);
  } finally { await browser.close() }
})().catch(e=>{console.error(e);process.exitCode=1});
"""


if __name__=='__main__':
    if sys.argv[1:] not in (['chrome'],['webkit']):
        raise SystemExit('Choose chrome or webkit')
    check(sys.argv[1])
