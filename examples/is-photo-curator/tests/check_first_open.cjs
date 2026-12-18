// The launcher opens the ordinary calendar on a new folder. No AI run exists yet.
const {chromium,webkit}=require('playwright');
const fs=require('node:fs'),assert=require('node:assert/strict');
const {url,marker}=JSON.parse(fs.readFileSync(0,'utf8'));
const engine=process.argv[2];
async function check(){
  assert.equal(new URL(url).hostname,'127.0.0.1');
  const browser=engine==='chrome'?await chromium.launch({channel:'chrome'}):await webkit.launch();
  try{
    const page=await browser.newPage({viewport:{width:1120,height:820}});
    page.setDefaultTimeout(25000);
    const writes=[],errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    page.on('request',req=>{if(req.method()==='POST')writes.push(req)});
    await page.goto(url);
    const stage=page.locator('.ac-stage');
    await stage.filter({hasText:'正在建立素材清单'}).waitFor();
    assert.equal(await page.locator('.ev-bottom').count(),0);
    await page.reload();
    await stage.waitFor();
    fs.writeFileSync(marker,'ready');
    const prepare=page.getByRole('button',{name:'生成本地预览'});
    await prepare.waitFor();
    assert.equal(await stage.count(),0);
    assert.equal(writes.length,0);
    assert.match(await page.locator('main').innerText(),/帮我按事件筛选这个文件夹/);
    let release;
    const wait=new Promise(resolve=>release=resolve);
    await page.route('**/video/begin',async route=>{await wait;await route.continue()});
    await prepare.click();
    await stage.waitFor();
    await page.locator('.ac-card').first().waitFor();
    assert.equal(await page.locator('.ev-bottom').count(),0);
    assert.ok(await stage.locator('.ac-body').evaluate(el=>el.getAnimations().length>0));
    release();
    await page.locator('.ac-counter').filter({hasText:/0\s*\/\s*1/}).waitFor();
    await page.locator('.ev-bottom').waitFor();
    assert.equal(await stage.count(),0);
    assert.equal(await prepare.count(),0);
    assert.equal(writes.length,1);
    assert.ok(writes[0].url().endsWith('/video/begin'));
    assert.equal(writes[0].postDataJSON().display_only,undefined);
    assert.deepEqual(errors,[]);
    console.log(engine,'first inventory → calendar → local video preparation → calendar passed');
  }finally{await browser.close()}
}
check().catch(e=>{console.error(e);process.exitCode=1});
