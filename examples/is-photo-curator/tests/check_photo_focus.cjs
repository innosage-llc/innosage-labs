// Use only the temporary synthetic inventory created by check_live_events.py.
const {webkit,chromium}=require('playwright');
const {execFileSync}=require('node:child_process');
const assert=require('node:assert/strict');
const {url,ids,command}=JSON.parse(require('node:fs').readFileSync(0,'utf8'));
const engine=process.argv[2];
function report(...args){
  execFileSync(command[0],[...command.slice(1),'curation-status','--working',...ids,...args],
    {timeout:20000});
}

async function check(){
  assert.equal(new URL(url).hostname,'127.0.0.1');
  assert.equal(ids.length,30);
  const browser=engine==='chrome'?await chromium.launch({channel:'chrome'}):await webkit.launch();
  try{
    const page=await browser.newPage({viewport:{width:1180,height:800}});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(15000);
    report('--review-step','inspect');
    await page.goto(url);
    const art=page.locator('.ac-art'), rail=page.locator('.ac-photo-rail');
    await page.locator('[data-mode=batch] .ac-sheet img').first().waitFor();
    assert.equal(await rail.locator('.focus').count(),0);
    assert.equal(await art.locator('.ac-pair img').count(),0);
    const counter=await page.locator('.ac-counter').innerText();
    await page.evaluate(()=>{
      window.glances=0;
      document.addEventListener('animationstart',e=>{if(e.animationName==='ac-glance')window.glances++});
    });
    const compare=['--review-step','compare','--criterion','framing','--focus',ids[18],ids[3]];
    report(...compare);
    // Observe the actual screen timeline. The beam must cross only the lifted
    // print and both eyes stay within the visible gap between the two prints.
    const scan=left=>page.waitForFunction(left=>{
      const art=document.querySelector('.ac-art[data-gesture=compare]');
      if(!art)return false;
      const a=art.querySelector('.ac-pair'), b=art.querySelector('.ac-print');
      const eye=art.querySelector('.ac-eyes'), eyes=eye.getBoundingClientRect();
      const x=new DOMMatrix(getComputedStyle(eye).transform).e;
      const beam=node=>Number(getComputedStyle(node,'::after').opacity);
      const l=a.getBoundingClientRect(), r=b.getBoundingClientRect();
      return (left?x<0:x>0)&&beam(left?a:b)>.5&&beam(left?b:a)===0&&
        (left?l.top<r.top:l.top>r.top)&&eyes.left>=l.right&&eyes.right<=r.left;
    },left,{timeout:8500});
    await scan(true);
    await scan(false);
    assert.equal(await art.locator('.ac-pair').getAttribute('data-id'),ids[18]);
    assert.equal(await art.locator('.ac-print').getAttribute('data-id'),ids[3]);
    assert.deepEqual(await rail.locator('.focus').allTextContents(),['右4','左19']);
    assert.match(await page.locator('.ac-message').innerText(),/构图.*30 张/);
    assert.ok(await rail.locator('img').count()<=9);
    report(...compare);
    // The same pair must reach a second left and right pass without a poll
    // restarting the animation or the loop manufacturing a decision.
    await scan(true);
    await scan(false);
    assert.equal(await page.evaluate(()=>window.glances),1);
    assert.equal(await page.locator('.ac-counter').innerText(),counter);
    assert.deepEqual(await rail.locator('.focus').allTextContents(),['右4','左19']);
    await page.locator('.ac-pause').click();
    assert.equal(await art.evaluate(node=>node.getAnimations({subtree:true}).length),0);
    await page.locator('.ac-pause').click();
    await scan(true);
    assert.equal(await page.evaluate(()=>window.glances),2);
    assert.equal(await page.locator('.ac-decide,.ac-arrival').count(),0);
    await page.setViewportSize({width:360,height:740});
    report('--review-step','scene','--focus',ids[3],ids[18]);
    await page.locator('[data-mode=compare] .ac-pair[data-id="'+ids[3]+'"]').waitFor();
    assert.match(await page.locator('.ac-message').innerText(),/场景连续性/);
    assert.equal(await art.locator('.ac-print').getAttribute('data-id'),ids[18]);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await scan(true);
    assert.equal(await art.locator('.ac-eyes').evaluate(node=>
      node.getAnimations()[0].effect.getTiming().iterations),1);
    await page.locator('.ac-pause').click();
    report('--review-step','inspect','--focus',ids[17]);
    await page.locator('[data-mode=close] .ac-print[data-id="'+ids[17]+'"]').waitFor();
    assert.equal(await art.evaluate(node=>node.getAnimations({subtree:true}).length),0);
    assert.equal(await rail.locator('.focus').count(),1);
    assert.equal(await page.locator('.ac-counter').innerText(),counter);
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.reload();
    await page.locator('.still [data-mode=close] .ac-print img').waitFor();
    report(...compare);
    await page.locator('.still [data-mode=compare] .ac-pair img').waitFor();
    assert.equal(await art.evaluate(node=>node.getAnimations({subtree:true}).length),0);
    report('--review-step','confirm');
    await page.locator('[data-mode=batch] .ac-sheet').waitFor();
    assert.equal(await rail.locator('.focus').count(),0);
    assert.match(await page.locator('.ac-message').innerText(),/确认筛选建议/);
    assert.equal(await page.locator('.ac-counter').innerText(),counter);
    assert.deepEqual(errors,[]);
    console.log(engine,'30 photos → repeated ordered scans → pause/resume → scene → close-up → confirmation passed');
  }finally{await browser.close()}
}
check().catch(e=>{console.error(e);process.exitCode=1});
