import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { serveExport } from '../../../scripts/recorder-gate/web.mjs';

const [site, fixture, output] = process.argv.slice(2);
assert.ok(site && fixture && output && !site.includes('://'), 'loopback export directory, generated audio fixture, evidence directory');
const bytes = await readFile(fixture);
const filename = 'synthetic-handoff.m4a';
const secret = 'local-synthetic-pro-key';
const sid = 'tx_' + 'Abcd0123'.repeat(4);
const reference = 'RH1-' + createHash('sha256').update('innosage:recorder:staging-pro-handoff:v1\0' + sid).digest('hex');
const worker = 'https://api-staging.draft.innosage.co';
const router = 'https://rd.innosage.co:8443';
const server = await serveExport(resolve(site));
const origin = new URL(server.url).origin;
let browser;
await mkdir(output,{recursive:true});
try {
  browser = await chromium.launch({channel:'chrome',headless:true});
  const context=await browser.newContext({viewport:{width:1220,height:900},serviceWorkers:'block'});
  let reservations=0, uploads=0, statusReads=0, rejected=0, authorized=false;
  await context.route('**/*', async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin===origin) return route.continue();
    if (req.method()==='OPTIONS' && [worker,router].includes(url.origin)) return route.fulfill({status:204,headers:{
      'access-control-allow-origin': origin,'access-control-allow-headers':'authorization,content-type,x-content-sha256',
      'access-control-allow-methods':'GET,POST,PUT,OPTIONS'}});
    if(url.origin===worker&&url.pathname==='/api/transcriptions/identity'&&req.method()==='GET'){
      assert.equal(req.headers().authorization,'Bearer '+secret);
      return route.fulfill({json:{success:true,accountScope:'a'.repeat(64)}});
    }
    if(authorized&&url.origin===worker&&url.pathname==='/api/transcriptions/reserve'&&req.method()==='POST'){
      reservations++;
      assert.equal(reservations,1);
      return route.fulfill({json:{routerBaseUrl:router,decision:'created',sessionId:sid,state:'RESERVED',
        uploadCapability:'u'.repeat(32), controlCapability:'c'.repeat(32),maxBytes:50000000,allowedContentTypes:['audio/mp4'],
        uploadExpiresAt:Math.floor(Date.now()/1000)+900,controlExpiresAt:Math.floor(Date.now()/1000)+7200}});
    }
    if (authorized&&url.origin===router&&url.pathname==='/v1/sessions/'+sid+'/upload'&&req.method()==='POST'){
      uploads++;
      assert.equal(uploads,1);
      assert.deepEqual(req.postDataBuffer(),bytes);
      return route.fulfill({json:{state:'QUEUED'}});
    }
    if (authorized&&url.origin===router&&url.pathname==='/v1/sessions/'+sid&&req.method()==='GET'){
      statusReads++;
      return route.fulfill({json:uploads?{state:'QUEUED',failureCode:'edge_submit_uncertain'}:{state:'RESERVED'}});
    }
    rejected++;
    return route.abort();
  });
  const page=await context.newPage();
  page.setDefaultTimeout(12000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.name)); // no raw stack or storage errors
  await page.addInitScript(()=>{
    const calls={write:0,clipboard:0};
    Object.defineProperty(window,'__diagnosticFixtureCalls',{value:calls});
    for(const method of ['put','add','delete','clear']){
      const previous=IDBObjectStore.prototype[method];
      IDBObjectStore.prototype[method]=function(...args){calls.write++;return previous.apply(this,args);};
    }
    if (navigator.clipboard) {
      for(const method of ['write','writeText']) {
        const previous=navigator.clipboard[method];
        navigator.clipboard[method]=function(...args){calls.clipboard++;return previous.apply(this,args);};
      }
    }
  });
  await page.clock.install({time: Date.now()});
  await page.goto(server.url);
  const button=(name)=>page.getByRole('button',{name,exact:true});
  await button('Settings').click();
  await page.getByRole('button',{name:/Transcription service.*Staging/i}).click();
  await page.getByLabel(/Staging.*Pro API key/i).fill(secret);
  await button('Verify and save key').click();
  await page.getByText('Pro transcription access verified and saved.').waitFor();
  await page.getByRole('button',{name:/Back to settings/i}).click();
  await button('Library').click();
  const chooser=page.waitForEvent('filechooser');
  await button('Import audio').first().click();
  await (await chooser).setFiles({name:filename,mimeType:'audio/mp4',buffer:bytes});
  await page.getByRole('button',{name:new RegExp(filename.replace('.','\\.'))}).first().click();
  const paid=page.getByLabel('Use Pro',{exact:true});
  if(!await paid.isChecked()) await paid.click();
  authorized=true;
  await button('Send audio and transcribe').last().click();
  await page.getByRole('heading',{name:'Upload handoff unconfirmed'}).waitFor().catch(async error=>{
    console.error(JSON.stringify({reservations,uploads,statusReads,rejected,screen:(await page.locator('body').innerText()).slice(-1300)}));
    await page.screenshot({path:resolve(output,'fixture-debug.png')});
    throw error;
  });
  await button('View handoff diagnostic').waitFor();
  assert.equal(await page.getByText(reference,{exact:true}).count(),0);
  // Hold normal background timers still while exercising the local-only disclosure.
  const appTime=await page.evaluate(() => Date.now());
  await page.clock.pauseAt(new Date(appTime+500));
  const before=await page.evaluate(()=>({...window.__diagnosticFixtureCalls}));
  const readsBefore=statusReads;
  await button('View handoff diagnostic').click();
  await page.getByText(reference,{exact:true}).waitFor();
  assert.equal(await page.getByText(/Last observed on this device:/).count(),1);
  assert.equal(await page.getByText(/does not confirm engine acceptance/).count(),1);
  const panel=await page.getByText(reference,{exact:true}).locator('..').innerText();
  for(const value of [sid,secret,filename,'c'.repeat(32),'u'.repeat(32)]) assert.ok(!panel.includes(value));
  await page.screenshot({path:resolve(output,'web-desktop.png'),animations:'disabled'});
  await button('Hide diagnostic').click();
  assert.equal(await page.getByText(reference,{exact:true}).count(),0);
  assert.deepEqual(await page.evaluate(()=>({...window.__diagnosticFixtureCalls})),before);
  assert.equal(statusReads,readsBefore,'opening and closing the panel requested no status');
  assert.equal(uploads,1);
  assert.equal(reservations,1);
  // A different viewport mounts the same shared feature from a fresh presentation.
  await page.setViewportSize({width:390,height:844});
  await button('View handoff diagnostic').click();
  await page.getByText(reference,{exact:true}).waitFor();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'mobile overflow');
  const code = page.getByText(reference,{exact:true});
  assert.ok(await code.evaluate(element=>element.scrollWidth<=element.clientWidth),'reference text overflows');
  assert.equal(await page.getByRole('heading',{name:'Upload handoff unconfirmed'}).count(),1);
  await button('Hide diagnostic').scrollIntoViewIfNeeded();
  await page.screenshot({path:resolve(output,'web-narrow.png'),animations:'disabled'});
  const stamp = page.getByText(/Last observed on this device:/);
  const earlier = await stamp.innerText();
  await page.clock.runFor(3300);
  await page.waitForFunction(previous => [...document.querySelectorAll('div')].some(el =>
    el.childElementCount===0 && el.textContent?.startsWith('Last observed on this device:') && el.textContent!==previous),earlier);
  assert.ok(statusReads>readsBefore,'existing background observation refreshed the same reference');
  const afterObservation = statusReads;
  await page.getByRole('button',{name:'Back to Library',exact:true}).first().click();
  assert.equal(await page.getByText(reference,{exact:true}).count(),0,'selection change must remove receipt');
  assert.equal(await button('View handoff diagnostic').count(),0);
  assert.equal(afterObservation,statusReads,'leaving the failure card did not refresh');
  assert.equal(rejected,0,'unexpected external requests were blocked');
  assert.deepEqual(errors,[]);
  const result={verdict:'PASS',environment:'offline loopback; worker and router simulated',fixture_uploads:uploads,
    diagnostic_extra_status_reads:0,diagnostic_writes:0,diagnostic_clipboard_changes:0,
    export_sha256:server.artifact.sha256,views:['desktop','390px']};
  await writeFile(resolve(output,'verification.json'),JSON.stringify(result,null,2)+'\n');
  console.log(JSON.stringify(result));
} finally { if(browser) await browser.close(); await server.close(); }
