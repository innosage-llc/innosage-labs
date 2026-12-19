// Exercise the mounted progress renderer without inventing activity in a real receipt.
const assert=require('node:assert/strict');

module.exports=async function checkItemHistory(page){
  const host=page.locator('#history-fixture');
  await page.evaluate(()=>{
    const root=document.createElement('section');
    root.id='history-fixture';
    root.style.cssText='background:#f3f7ee;padding:16px;max-width:780px';
    document.body.prepend(root);
    const timing={active:'sound/context',since:200,item:'video:3',
      totals:{'preview/play':86,'preview/verify':4,'sound/context':10},
      intervals:[
        ['video:1','preview/play',60],['video:1','preview/verify',2],
        ['video:2','preview/play',20],['video:2','preview/verify',2],
        ['video:3','preview/play',6],['video:1','sound/context',3],['video:2','sound/context',7]
      ]};
    window.historyFixture={run:'history-fixture',status:'preparing',now:207,rows:{},timing};
    window.curationTiming(root,window.historyFixture);
  });
  const active=host.locator('.pc-prepare .pc-now');
  assert.match(await active.innerText(),/第 3 条视频.*收集线索.*00:07.*00:13/s);
  assert.match(await host.locator('.pc-prepare .pc-recent').innerText(),/生成播放副本.*00:06/s);
  const history=host.locator('.pc-prepare .pc-more');
  const headers=history.locator('.pc-record > summary');
  await history.locator(':scope > summary').click();
  assert.deepEqual(await headers.allTextContents(),['第 2 条视频00:29','第 1 条视频01:05']);
  await headers.first().focus();
  await page.keyboard.press('Enter');
  const records=history.locator('.pc-record');
  await records.first().locator('.pc-operation').first().waitFor();
  assert.match(await records.first().innerText(),/收集线索.*00:07.*核验.*00:02.*生成播放副本.*00:20/s);
  assert.equal(await records.last().evaluate(d=>d.open),false);
  await page.evaluate(()=>{
    const s=window.historyFixture;
    s.now++;
    window.curationTiming(document.querySelector('#history-fixture'),s);
  });
  assert.ok(await headers.first().evaluate(h=>document.activeElement===h&&h.parentNode.open));
  assert.match(await active.innerText(),/00:08.*00:14/s);
  const x=async el=>(await el.boundingBox()).x;
  assert.ok(await x(records.first().locator('.pc-operation').first())>await x(headers.first()));
  if(process.env.PC_HISTORY_SCREENSHOT)await host.screenshot({path:process.env.PC_HISTORY_SCREENSHOT});
  // Recreate the renderer in the same tab, then finish another item.
  await page.evaluate(()=>{
    const root=document.querySelector('#history-fixture'), s=window.historyFixture;
    root.replaceChildren();
    window.curationTiming(root,s);
    s.timing.intervals.push(['video:3','sound/context',8]);
    s.timing.totals['sound/context']+=8;
    Object.assign(s.timing,{since:s.now,item:'video:4'});
    window.curationTiming(root,s);
  });
  assert.ok(await headers.nth(1).evaluate(h=>h.parentNode.open&&h.closest('.pc-more').open));
  assert.deepEqual(await headers.allTextContents(),['第 3 条视频00:14','第 2 条视频00:29','第 1 条视频01:05']);
  await page.evaluate(()=>{
    const root=document.querySelector('#history-fixture'),s=window.historyFixture;
    s.status='review';
    Object.assign(s.timing,{item:'photos:3',active:'photos/compare'});
    s.timing.intervals.push(['photos:1','photos/compare',3],['photos:2','photos/inspect',1]);
    Object.assign(s.timing.totals,{'photos/compare':3,'photos/inspect':1});
    window.curationTiming(root,s);
  });
  assert.match(await host.locator('.pc-photos .pc-now').innerText(),/第 3 批照片.*比较照片/s);
  assert.deepEqual(await host.locator('.pc-photos .pc-record > summary').allTextContents(),
    ['第 2 批照片00:01','第 1 批照片00:03']);
  await page.evaluate(()=>{
    const root=document.querySelector('#history-fixture'),s=window.historyFixture;
    root.replaceChildren();
    s.status='ready';
    s.timing.active='ready';
    s.timing.intervals.push(['video:2','videos/frames',2]);
    s.timing.totals['videos/frames']=2;
    window.curationTiming(root,s);
  });
  assert.match(await host.locator('.pc-breakdown > summary').innerText(),/01:54/);
  await host.locator('.pc-breakdown > summary').click();
  await host.locator('.pc-report-items > summary').click();
  const entry=host.locator('.pc-report-items .pc-record').first();
  await entry.locator('summary').click();
  await entry.locator('.pc-operation').first().waitFor();
  assert.match(await entry.innerText(),/第 2 条视频.*00:31.*复核 · 核对视频画面.*准备 · 收集线索/s);
  await page.evaluate(()=>{
    const root=document.querySelector('#history-fixture'),s=window.historyFixture;
    root.replaceChildren();
    s.status='ready';
    s.timing.active='ready';
    s.timing.intervals.push(['video:3','videos/video',3],['video:3','videos/visual',1],
      ['video:3','videos/selection',2],['video:3','videos/overview',1]);
    Object.assign(s.timing.totals,{'videos/video':3,'videos/visual':1,'videos/selection':2,'videos/overview':1});
    window.curationTiming(root,s);
  });
  if(!(await host.locator('.pc-breakdown').evaluate(d=>d.open)))
    await host.locator('.pc-breakdown > summary').click();
  if(!(await host.locator('.pc-report-items').evaluate(d=>d.open)))
    await host.locator('.pc-report-items > summary').click();
  const unified=host.locator('.pc-report-items .pc-record').first();
  if(!(await unified.evaluate(d=>d.open)))
    await unified.locator('summary').click();
  await unified.locator('.pc-operation').first().waitFor();
  assert.match(await unified.innerText(),/第 3 条视频.*复核 · 整理智能速览.*复核 · 复核精选片段.*复核 · 初筛视频画面.*复核 · 综合复核视频/s);
  await host.evaluate(root=>{root.remove();delete window.historyFixture});
};
