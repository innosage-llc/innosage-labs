// Run through check_live_events.py on the disposable orange/red still fixture.
const {chromium,webkit}=require('playwright');
const assert=require('node:assert/strict'), fs=require('node:fs'), path=require('node:path');
const {execFileSync}=require('node:child_process');
const {base,runtime,command}=JSON.parse(fs.readFileSync(0,'utf8'));
const engine=process.argv[2];
function cli(...args){
  const out=execFileSync(command[0],command.slice(1).concat(args),{encoding:'utf8',timeout:40000});
  return out.trim().split('\n').at(-1);
}
function publish(name,payload){
  const file=path.join(runtime,'fixture.json');
  fs.writeFileSync(file,JSON.stringify(payload));
  cli(name,file);
}
async function check(){
  assert.equal(new URL(base).hostname,'127.0.0.1');
  const browser=engine==='chrome'?await chromium.launch({channel:'chrome'}):await webkit.launch();
  try{
    const context=await browser.newContext({viewport:{width:980,height:480}});
    const errors=[];
    context.on('page',tab=>tab.on('pageerror',e=>errors.push(e.message)));
    context.setDefaultTimeout(16000);
    const page=await context.newPage(), calendar=base+'?next=1&events=1';
    await page.goto(calendar);
    await page.locator('.ev-title').first().waitFor();
    const menu2=()=>JSON.parse(cli('curate','--menu','2','--no-open'));
    const prepared=menu2();
    assert.equal(prepared.status,'review');
    assert.equal(prepared.may_finish,false);
    assert.equal(prepared.next_action.type,'review_photo_batch');
    const follow=()=>JSON.parse(cli('curation-next','--run',prepared.run));
    assert.equal(follow().next_action.type,'review_photo_batch');
    await page.locator('.ac-card').first().waitFor();
    const url=cli('events','--no-open');
    assert.equal(url,page.url());
    assert.equal(menu2().status,'review');
    assert.equal(cli('events','--no-open'),url);
    await page.reload();
    await page.locator('.ac-card').first().waitFor();
    const other=await context.newPage();
    await other.goto(calendar);
    await other.locator('.ac-card').first().waitFor();
    assert.equal(other.url(),url);
    assert.equal(await other.getByText(/开始筛选|继续筛选/).count(),0);
    await other.evaluate(()=>window.scrollTo(0,document.body.scrollHeight));
    await other.locator('.ac-pin').waitFor();
    await other.locator('.ac-pin').click();
    await other.waitForFunction(()=>scrollY===0);
    await other.close();
    await page.bringToFront();
    await require('./check_item_history.cjs')(page);
    // Exercise long and revisited histories without delaying the real worker.
    const compact=await page.evaluate(()=>{
      const host=document.createElement('section');
      document.body.append(host);
      const timing={active:'preview/play',since:100,totals:{
        'preview/play':23,'preview/scene':90,'preview/frames':8,'preview/verify':0.1,
        'preview/skim':8,'preview/probe':3},recent:['preview/skim','preview/frames','preview/scene','preview/probe']};
      const state={status:'preparing',now:151,rows:{},clip:{number:3},timing};
      window.curationTiming(host,state);
      const phase=host.querySelector('.pc-prepare'), more=phase.querySelector('.pc-more');
      const x=node=>node.getBoundingClientRect().left;
      const nested=x(host.querySelector('.pc-name'))>x(host.querySelector('strong')) &&
        x(phase.querySelector('.pc-now strong'))>x(phase.querySelector('.pc-name'));
      const planned=host.querySelectorAll('div.pc-future').length;
      const live=phase.querySelector('.pc-now').innerText;
      const recent=phase.querySelector('.pc-recent').innerText;
      const hidden=more.open;
      more.open=true;
      more.firstChild.focus();
      state.now++;
      window.curationTiming(host,state);
      const retained=more.open&&more.firstChild===document.activeElement;
      const history=more.lastChild.innerText;
      host.remove();
      return {live,recent,hidden,retained,history,nested,planned};
    });
    assert.ok(compact.nested);
    assert.equal(compact.planned,3);
    assert.match(compact.live,/生成播放副本.*第 3 条视频/s);
    assert.match(compact.live,/00:51.*01:14/s);
    assert.match(compact.recent,/生成短预览.*提取画面/s);
    assert.doesNotMatch(compact.recent,/检查镜头/);
    assert.match(compact.history,/检查镜头/);
    assert.doesNotMatch(compact.history,/核验副本/);
    assert.ok(!compact.hidden&&compact.retained);
    const index=JSON.parse(fs.readFileSync(path.join(runtime,'grids','index.json')));
    assert.equal(index.length,2);
    const step=()=>JSON.parse(cli('curation-step','--no-open','--run',prepared.run));
    await page.locator('.ac-stage.awaiting').waitFor();
    assert.match(await page.locator('.ac-message').innerText(),/等待 AI 开始复核/);
    const first=step();
    assert.equal(first.task.batch,1);
    assert.equal(first.task.total_batches,1);
    assert.deepEqual(first.task.ids,index.map(i=>i.id));
    assert.equal(first.task.artifact,path.join(runtime,'grids','grid-01.jpg'));
    assert.equal(step().task.repeated,true);
    await page.locator('.ac-message').filter({hasText:'已领取任务'}).waitFor();
    const begin=task=>JSON.parse(cli(...task.begin_command.split(' ')));
    const submit=(task,payload)=>{
      const file=path.join(runtime,'decisions.json');
      if(payload)fs.writeFileSync(file,JSON.stringify(payload));
      return JSON.parse(cli('curation-submit','--run',prepared.run,'--batch',String(task.number),
        '--no-open',...(payload?[file]:[])));
    };
    assert.deepEqual(begin(first.task).numbers,[1,2]);
    await page.locator('#pc-batch').filter({hasText:'正在复核第 1 / 1 批 · 本批 2 张'}).waitFor();
    await page.locator('[data-mode=compare] .ac-pair img').waitFor();
    await page.locator('.pc-steps .pc-active').filter({hasText:'比较照片'}).waitFor();
    // With photos only there is no playback or audio pass left to start.
    assert.equal(await page.locator('.pc-prepare.pc-future').count(),0);
    await page.locator('.pc-scan > summary').click();
    await page.waitForTimeout(1550);
    assert.ok(await page.locator('.pc-scan').evaluate(d=>d.open));
    assert.equal(await page.locator('.ac-card.working').count(),1);
    // Flights only run with the buddy in view. The checklist can scroll it offscreen.
    await page.evaluate(()=>window.scrollTo(0,0));
    await page.waitForFunction(()=>scrollY===0);
    const finished=submit(first.task,{decisions:[{numbers:[1,2],keep:true,reason:'Two solid colour swatches with different hues.'}],
      groups:[[1,2]],scene_coherence:[{numbers:[1,2],subject:'Colour samples',continuity:'Same full-frame composition.'}]});
    await page.locator('.ac-decide').waitFor().catch(async e=>{
      console.error(await page.locator('main').innerText(), errors);
      throw e;
    });
    await page.locator('.ac-arrival').waitFor();
    assert.equal(await page.locator('.ac-card .ac-stats').innerText().then(s=>s.includes('2 / 2')),true);
    assert.equal(step().next_action.type,'check_groups_and_finish');
    assert.equal(finished.task.requirement,'finish');
    await page.locator('#pc-batch').filter({hasText:'已提交 1 批'}).waitFor();
    begin(finished.task);
    const grouped=submit(finished.task);
    assert.equal(grouped.task.requirement,'events');
    assert.equal(step().next_action.type,'submit_event_plan');
    const plan=JSON.parse(cli('event-plan'));
    publish('event-plan',{inventory:plan.inventory,events:[{title:'Colour study',daily:true,summary:'Two warm colours.',
      scenes:[{ids:index.map(i=>i.id),advice:'Keep both samples for comparison.'}]}]});
    await page.locator('.ac-card').filter({hasText:'Colour study'}).waitFor();
    assert.equal(JSON.parse(cli('curation-status')).status,'checking');
    await page.locator('.ac-card').first().click();
    assert.equal(follow().next_action.type,'verify');
    const receipt=step();
    assert.equal(receipt.status,'ready');
    assert.equal(receipt.verification.run,prepared.run);
    assert.equal(receipt.may_finish,true);
    assert.equal(follow().verification.pending_count,0);
    await page.getByText('准备完成，关闭预览后继续筛选本组。').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('.ev-trail').waitFor();
    assert.equal(menu2().status,'ready');
    assert.equal(cli('events','--no-open'),calendar);
    assert.equal(JSON.parse(cli('curation-status')).status,'ready');
    await page.goto(calendar);
    const summary=page.locator('.pc-breakdown > summary');
    await summary.waitFor();
    assert.match(await summary.innerText(),/查看本轮用时报告/);
    await summary.click();
    await page.locator('.pc-photos > summary').click();
    await page.locator('.pc-steps').filter({hasText:'比较照片'}).waitFor();
    assert.ok(await page.locator('.pc-photos meter').count()>0);
    await page.locator('.pc-report-items > summary').click();
    const record=page.locator('.pc-report-items .pc-record').first();
    await record.locator('summary').click();
    await record.locator('.pc-operation').first().waitFor();
    assert.match(await record.innerText(),/第 1 批照片.*复核 · 比较照片/s);
    assert.deepEqual(errors,[]);
    console.log(engine,'calendar → real review → verified handoff passed');
  }finally{await browser.close()}
}
check().catch(e=>{console.error(e);process.exitCode=1});
