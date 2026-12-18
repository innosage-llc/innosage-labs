// Run only via check_live_events.py on the temporary two-photo desk.
const {chromium,webkit}=require('playwright');
const assert=require('node:assert/strict');
const {base}=JSON.parse(require('node:fs').readFileSync(0,'utf8'));
const engine=process.argv[2];
async function check(){
  assert.equal(new URL(base).hostname,'127.0.0.1');
  const browser=engine==='chrome'?await chromium.launch({channel:'chrome'}):await webkit.launch();
  try{
    const page=await browser.newPage({viewport:{width:1150,height:820}});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>window.promptText=text}}));
    page.setDefaultTimeout(24000);
    await page.goto(base+'?curating=help');
    const drawer=page.locator('#rh');
    const click=name=>drawer.getByRole('button',{name,exact:true}).first().click();
    await page.locator('#rh-open').click();
    await click('暂停分析');
    await drawer.getByText(/分析已暂停/).first().waitFor();
    await page.locator('.ac-stage').waitFor({state:'attached'});
    await click('复制继续指令');
    assert.doesNotMatch(await page.evaluate(()=>window.promptText),/独立判断/);
    await click('想换个模型再试？');
    await drawer.locator('#rh-model').waitFor();
    if(process.env.PC_CAPTURE)await page.screenshot({path:process.env.PC_CAPTURE});
    await click('English');
    await click('Start over or undo');
    await click('Reassess with AI');
    await page.setViewportSize({width:370,height:680});
    assert(await drawer.evaluate(el=>el.scrollWidth<=el.clientWidth));
    await click('Cancel');
    await click('Start a clean round');
    await click('Confirm');
    await page.waitForURL(url=>url.search.includes('curating=')&&!url.search.includes('help'));
    await drawer.getByText(/Analysis paused/).first().waitFor();
    await click('Copy resume prompt');
    assert.match(await page.evaluate(()=>window.promptText),/Never reuse prior decision files/);
    await click('中文');
    await click('复制继续指令');
    assert.match(await page.evaluate(()=>window.promptText),/独立判断/);
    await click('重新开始或撤销重置');
    await click('恢复上次快照');
    await click('取消');
    await click('遇到问题，怎样提供诊断？');
    const downloaded=page.waitForEvent('download');
    await click('导出诊断包');
    assert.match((await downloaded).suggestedFilename(),/Diagnostics.*zip/);
    await page.keyboard.press('Escape');
    await drawer.waitFor({state:'hidden'});
    for(const pageName of ['?next=1','?next=1&video=1','?library=1']){
      await page.goto(base+pageName);
      await page.locator('#rh-open').click();
      await click('原件在哪里？如何还原？');
      await drawer.locator('#rh-files').waitFor();
      await click('关闭');
    }
    assert.deepEqual(errors,[]);
    console.log(engine+' help, pause, bilingual reset, diagnostics and keyboard passed');
  }finally{await browser.close()}
}
check().catch(e=>{console.error(e);process.exitCode=1});
