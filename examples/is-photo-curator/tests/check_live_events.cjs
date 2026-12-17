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
      await page.locator('.ac-pause').click();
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
    assert.deepEqual(writes,phase==='display'?['video/begin']:[]);
  }finally{await browser.close()}
}
check().catch(e=>{console.error(e);process.exitCode=1});
