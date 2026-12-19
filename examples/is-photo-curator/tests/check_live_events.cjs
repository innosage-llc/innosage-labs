// Run only through check_live_events.py.
const {chromium,webkit}=require('playwright');
const assert=require('node:assert/strict'), fs=require('node:fs');
const {base,progress}=JSON.parse(fs.readFileSync(0,'utf8'));
const [, , engine,phase]=process.argv;
async function check(){
  assert.equal(new URL(base).hostname,'127.0.0.1');
  const browser=engine==='chrome'?await chromium.launch({channel:'chrome'}):await webkit.launch();
  try{
    const page=await browser.newPage({viewport:engine==='chrome'?{width:1220,height:850}:{width:390,height:844}});
    page.setDefaultTimeout(14000);
    const errors=[], writes=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',r=>{if(r.method()==='POST')writes.push(r.url().slice(base.length))});
    let release;
    const waiting=new Promise(r=>release=r);
    if(phase==='display')await page.route('**/video/begin',async route=>{await waiting;await route.continue()});
    await page.addInitScript(()=>{
      window.landings=0;
      new MutationObserver(records=>{
        for(const record of records)for(const node of record.addedNodes){
          if(node.classList?.contains('ac-arrival'))window.landings++;
        }
      }).observe(document,{childList:true,subtree:true});
    });
    if(phase==='display')await page.emulateMedia({reducedMotion:'reduce'});
    const start=Date.now();
    await page.goto(base+'?next=1&events=1',{waitUntil:'domcontentloaded'});
    await page.locator('.ac-card').first().waitFor();
    console.log(engine,phase,'first card ms',Date.now()-start);
    assert.equal(await page.locator('.ac-card').count(),3);
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    if(process.env.PC_SCREEN)await page.screenshot({path:process.env.PC_SCREEN+engine+phase+'.png'});
    if(phase==='initial'){
      assert.equal(new URL(page.url()).searchParams.get('curating'),'test');
      assert.equal(await page.evaluate(()=>window.landings),0); // first snapshot is the baseline
      const data=JSON.parse(fs.readFileSync(progress,'utf8'));
      const id=(2).toString(16).padStart(20,'0');
      const report=(position,age,stage='play',frames=[0,null,2])=>{
        const now=Date.now()/1000;
        const clip={id,number:1,stage,duration:14,length:14,position,changed:now-age,
          frames,times:[1,4,8]};
        const preview={label:'视频预览',done:0,total:2,status:'running'};
        fs.writeFileSync(progress+'.new',JSON.stringify({...data,rows:{preview},status:'preparing',
          inspecting:id,updated:now,clip}));
        fs.renameSync(progress+'.new',progress);
      };
      // Replay the quiet review from the field report, then a real media
      // clock stall. Identical elapsed times have different meanings here.
      const review=(age,status='review')=>{
        const changed=Date.now()/1000-age;
        const working=[id,(3).toString(16).padStart(20,'0')];
        const clip={id,number:1,stage:'review',duration:14,changed,frames:[0,null,2]};
        fs.writeFileSync(progress+'.new',JSON.stringify({...data,working,status,operation_at:changed,updated:Date.now()/1000,clip}));
        fs.renameSync(progress+'.new',progress);
      };
      // No agent has begun a batch, even when a status poll just ran.
      const idle=age=>{
        const now=Date.now()/1000;
        fs.writeFileSync(progress+'.new',JSON.stringify({...data,working:[],status:'review',
          counts:{photos:223,videos:4},rows:{photos:{done:0,total:223,status:'running'},videos:{done:0,total:4,status:'waiting'}},
          operation_at:now-age,updated:now}));
        fs.renameSync(progress+'.new',progress);
      };
      assert.match(await page.locator('.ac-message').innerText(),/等待下一批复核/);
      idle(35);
      await page.locator('#pc-attention').filter({hasText:'距上次操作'}).waitFor();
      assert.equal(await page.locator('#pc-copy').isVisible(),false);
      idle(107);
      await page.locator('#pc-copy').waitFor();
      assert.match(await page.locator('.ac-message').innerText(),/等待 AI 开始复核/);
      assert.deepEqual(await page.locator('.ac-body').evaluateAll(nodes=>nodes.map(el=>el.getAnimations().length)),[0,0]);
      idle(260);
      await page.locator('#pc-attention').filter({hasText:'可先导出诊断'}).waitFor();
      assert.deepEqual(await page.locator('.ac-body').evaluateAll(nodes=>nodes.map(el=>el.getAnimations().length)),[0,0]);
      assert.doesNotMatch(await page.locator('#prep').innerText(),/正在筛选照片/);
      await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,
        value:{writeText:async value=>{window.copied=value}}}));
      await page.locator('#pc-copy').click();
      const prompt=await page.evaluate(()=>window.copied);
      assert.match(prompt,/^\$is-photo-curator .*不要重新扫描/);
      assert.ok(!prompt.includes(data.run)&&!prompt.includes(id)&&!prompt.includes('http'));
      review(130);
      await page.locator('.ac-stage.review-batch:not(.holding)').waitFor();
      await page.locator('.ac-print[data-id="'+id+'"] img').waitFor();
      assert.match(await page.locator('.ac-message').innerText(),/复核视频.*本批 2 条/);
      assert.match(await page.locator('.ac-clock').innerText(),/上次报告 2 分/);
      assert.equal(await page.locator('#pc-copy').isVisible(),true);
      assert.match(await page.locator('#pc-attention').innerText(),/请勿重复提交.*Extra High/);
      assert.match(await page.locator('.ac-summary').innerText(),/批次示例/);
      assert.equal(await page.locator('.ac-needle').isVisible(),false);
      assert.equal(await page.locator('.ac-warning').innerText(),'');
      const fixed=await page.locator('.ac-counter').innerText();
      await page.reload();
      await page.locator('.ac-stage.review-batch:not(.holding)').waitFor();
      assert.ok(await page.locator('.ac-art .ac-body').evaluate(el=>el.getAnimations().some(a=>a.playState==='running')));
      // A fresh status query does not make an old report current.
      review(270);
      await page.locator('.ac-banner').filter({hasText:'暂无新结果'}).waitFor();
      assert.equal(await page.locator('.ac-counter').innerText(),fixed);
      assert.equal(await page.locator('.ac-stage.holding').count(),1);
      assert.doesNotMatch(await page.locator('.ac-cards').innerText(),/等待继续/);
      await page.locator('#pc-copy').waitFor();
      await page.route('**/curation-progress**',route=>route.abort());
      await page.locator('#notice').filter({hasText:'正在重试'}).waitFor();
      assert.equal(await page.locator('#pc-copy').isVisible(),false);
      await page.unroute('**/curation-progress**');
      await page.locator('#pc-copy').waitFor();
      const download=page.waitForEvent('download');
      await page.locator('#pc-export').click();
      const diagnostic=await download;
      assert.match(diagnostic.suggestedFilename(),/^Photo-Curator-Diagnostics-.*\.zip$/);
      assert.equal(await diagnostic.failure(),null);
      review(275,'paused');
      await page.locator('#pc-copy').waitFor({state:'hidden'});
      await page.locator('.ac-stage.holding:not(.review-batch)').waitFor();
      assert.equal(await page.locator('.ac-video').isVisible(),false);
      report(1,0,'play',[]);
      const thin=page.locator('.ac-track.ac-no-frames');
      await thin.waitFor();
      assert.equal(await thin.evaluate(t=>t.offsetHeight),5);
      const loaded=n=>page.waitForFunction(n=>[...document.querySelectorAll('.ac-ribbon img')]
        .some(i=>i.naturalWidth&&i.src.endsWith('/'+n)),n);
      report(2,0,'play',[12,null,null]);
      await loaded(12);
      assert.equal(await page.locator('.ac-ribbon img').count(),1);
      report(5,0,'play',[12,13,null]);
      await loaded(13);
      report(1,0,'scene',[12,13,null]);
      await page.locator('.ac-message').filter({hasText:'检测镜头'}).waitFor();
      await loaded(13);
      report(7,35);
      await loaded(0);
      assert.equal(await page.locator('.ac-ribbon img[src$="/12"]').count(),0);
      await page.locator('.ac-stage.holding .ac-warning').waitFor();
      assert.match(await page.locator('.ac-clock').innerText(),/00:07 .*50%/);
      assert.match(await page.locator('.ac-warning').innerText(),/上次更新/);
      await page.reload();
      await page.locator('.ac-stage.holding').waitFor();
      await page.waitForFunction(()=>[...document.querySelectorAll('.ac-ribbon img')].filter(i=>i.naturalWidth).length===2);
      report(10,0);
      await page.locator('.ac-stage:not(.holding) .ac-sample').waitFor();
      assert.match(await page.locator('.ac-clock').innerText(),/71%/);
      assert.equal(await page.locator('.ac-warning').innerText(),'');
      await page.locator('.ac-pause').click();
      report(12,0);
      await page.locator('.ac-clock').filter({hasText:'85%'}).waitFor();
      assert.equal(await page.locator('.ac-sample').count(),0);
    }else assert.equal(await page.evaluate(()=>window.landings),0);
    await page.locator('.ac-stage.still').waitFor();
    await page.locator('.ac-card').first().click();
    await page.locator('.ac-viewer img').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('.ac-card').last().click();
    await page.locator('.ac-viewer video').waitFor();
    await page.evaluate(async()=>{const v=document.querySelector('.ac-viewer video');v.muted=true;await v.play()});
    await page.waitForFunction(()=>document.querySelector('.ac-viewer video').currentTime>0);
    if(phase==='initial'){
      const data=JSON.parse(fs.readFileSync(progress,'utf8'));
      fs.writeFileSync(progress+'.new',JSON.stringify({...data,status:'ready'}));
      fs.renameSync(progress+'.new',progress);
    }else release();
    await page.getByText('准备完成，关闭预览后继续筛选本组。').waitFor();
    assert(await page.locator('.ac-modal').isVisible());
    await page.locator('.ac-bar button').click();
    await page.locator('.ev-trail').waitFor();
    assert(new URL(page.url()).searchParams.has('event'));
    assert.deepEqual(errors,[]);
    assert.deepEqual(writes,phase==='display'?['video/begin']:['diagnostics']);
  }finally{await browser.close()}
}
check().catch(e=>{console.error(e);process.exitCode=1});
