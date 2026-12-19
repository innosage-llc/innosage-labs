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
                    advice='Test movement beside still swatches') for n in range(1,12)],
                    unmatched=[dict(candidate=n,reason=f'Check pattern {n}') for n in (12,13,14)]))
        receipt = cli('curation-submit', *args, str(path))
        assert not receipt['may_finish'] and receipt['accepted_batch']['number']==task['number']
        second = receipt['task']
        assert second['number'] != task['number'] and second['requirement']=='events'
        args = ['--run',run,'--batch',str(second['number'])]
        retry = cli('curation-begin',*args)
        assert len(retry['candidates'])==3 and len(retry['existing_events'][0]['clips'])==11
        assert Path(retry['candidates'][0]['nearby'][0]['preview']).is_file()
        last = retry['candidates'][-1]
        assert last['candidate']==3 and last['previous_reason']=='Check pattern 14'
        assert last['times'] != clips[-1]['times'] and Path(last['artifact']).is_file()
        journal.save(path,dict(reuse_events=True,recheck_token=retry['recheck_token'],
                          links=[dict(event=1,candidate=n,title=f'Retry {n}',advice='Same test pattern') for n in (1,2)],
                          unmatched=[dict(candidate=3,reason='Insufficient scene evidence')]))
        receipt = cli('curation-submit', *args, str(path))
        assert receipt['may_finish'] and receipt['verification']['pending_count']==0
        assert cli('curate','--menu','2')['pending']=={}
        subprocess.run(['node','-e',BROWSER,engine],input=desk.url,text=True,check=True,timeout=70)
        assert all(journal.digest(p)==h for p,h in originals.items())
        print(sum(len(c['times']) for c in clips), 'initial frames, 11 linked, 3 rechecked, 2 recovered, 1 manually grouped, verified reopen, originals intact')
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
    await page.goto(url+'?next=1&events=1');
    await page.getByText('视频归组 13 / 14 · 92.8%').waitFor();
    await page.setViewportSize({width:390,height:844});
    await page.getByText('查看未归组的 1 条').click();
    await page.getByRole('button',{name:/设置归属/}).click();
    const capture=process.env.CURATOR_FIXTURE_DIR;
    if(capture)await page.screenshot({path:capture+'/assign-'+process.argv[1]+'.png'});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.getByLabel('短片归属',{exact:true}).selectOption('keep');
    await page.getByText('保存归属').click();
    await page.getByText('暂未关联 · 已选择保持独立').waitFor();
    await page.getByRole('button',{name:/设置归属/}).click();
    await page.getByLabel('短片归属',{exact:true}).selectOption('new');
    await page.getByLabel('新事件名称').fill('Water light');
    await page.getByText('保存归属').click();
    await page.getByText('视频归组 14 / 14 · 100%').waitFor();
    await page.setViewportSize({width:1280,height:900});
    await page.evaluate(()=>window.scrollTo(0,0));
    if(capture)await page.screenshot({path:capture+'/grouped-'+process.argv[1]+'.png'});
    await page.reload();
    await page.getByText('Water light',{exact:true}).click();
    await page.getByText('由你指定所属事件').waitFor();
    assert.equal(await page.locator('.ev-linked').count(),1);
    assert.deepEqual(errors,[]);
  } finally { await browser.close() }
})().catch(e=>{console.error(e);process.exitCode=1});
"""


if __name__=='__main__':
    if sys.argv[1:] not in (['chrome'],['webkit']):
        raise SystemExit('Choose chrome or webkit')
    check(sys.argv[1])
