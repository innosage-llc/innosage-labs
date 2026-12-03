import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { chromium } from 'playwright';
import { serveExport } from '../../../scripts/recorder-gate/web.mjs';

// The default route proves browser and persistence behavior using a controlled service.
// --staging is deliberately restricted to the public Staging origin and synthetic input.
const [site, file, output, mode] = process.argv.slice(2);
assert.ok(site && file && output, 'dist-directory|staging-url synthetic.m4a evidence-directory [--staging]');
const hosted = mode === '--staging';
if (hosted) assert.equal(site, 'https://recorder-staging.innosage.co/');
else assert.ok(!site.includes('://'));
const fixtureText = 'The blue notebook is on the table.';
const bytes = await readFile(file);
const server = hosted ? undefined : await serveExport(resolve(site));
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({ viewport: { width: 1240, height: 900 }, acceptDownloads: true });
const writes = [];
const errors = [];
const scope = 'https://rd.innosage.co:8443/recorder/v1/';
let uploads = 0, submittedId, permitSubmit = false;
let nextStatus = 'QUEUED';
let releaseStatus;
function checkRequest(request) {
  if (request.url().startsWith(scope) && request.method() !== 'OPTIONS') {
    writes.push({method: request.method(), path: request.url().slice(scope.length).replace(/jobs\/.+/, 'jobs/{id}')});
  }
}
context.on('request', checkRequest);
context.on('page', tab => tab.on('pageerror', error => errors.push(error.message)));
if (!hosted) {
  await context.route(scope + '**', async route => {
    const request = route.request(), url = request.url();
    assert.ok(permitSubmit, 'transcription service used before explicit submit');
    if (request.method() === 'POST' && url === scope + 'guests') {
      return route.fulfill({json:{token:'test-guest-'.padEnd(45,'x'),environment:'staging'}});
    }
    assert.match(url.slice(scope.length), /^jobs\/[a-f\d-]{36}$/);
    assert.ok(request.headers().authorization?.startsWith('Bearer test-guest-'));
    if (request.method() === 'PUT') {
      assert.deepEqual(request.postDataBuffer(), bytes);
      assert.equal(request.headers()['x-identify-speakers'],'false');
      uploads++; submittedId=url;
      return route.fulfill({json:{state:'PROCESSING'}});
    }
    assert.equal(request.method(),'GET'); assert.equal(url,submittedId);
    if (nextStatus === 'HOLD') {
      await new Promise(resolve => { releaseStatus = resolve; });
      return route.fulfill({json:{state:'QUEUED'}}).catch(() => {});
    }
    return route.fulfill({json:nextStatus === 'COMPLETED'
      ? {state:'COMPLETED',transcript:fixtureText}
      : {state:nextStatus}});
  });
}
const page = await context.newPage();
try {
  await page.goto(server?.url ?? site);
  await page.getByRole('button',{name:'Settings',exact:true}).click();
  const serviceRow = page.getByRole('button',{name:/Transcription service.*Staging/i});
  await serviceRow.waitFor();
  assert.equal(await page.getByText('Saved on this device',{exact:true}).count(),0);
  await serviceRow.click();
  await page.getByRole('radio',{name:/Staging/}).waitFor();
  await page.getByRole('radio',{name:/OpenAI/}).click();
  await page.getByRole('button',{name:/Back to settings/i}).click();
  await page.getByRole('button',{name:/Transcription service.*OpenAI/i}).click();
  await page.getByRole('radio',{name:/Staging/}).click();
  await page.getByRole('button',{name:/Back to settings/i}).click();
  await serviceRow.waitFor();
  await page.screenshot({path:resolve(output,'settings.png'),animations:'disabled'});
  await page.setViewportSize({width:390,height:844});
  await serviceRow.waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Settings overflows at phone width');
  await page.getByTestId('carbon-shell-mobile').waitFor();
  await page.getByRole('button',{name:'Library',exact:true}).waitFor();
  await page.screenshot({path:resolve(output,'settings-narrow.png'),animations:'disabled'});
  await page.setViewportSize({width:1240,height:900});
  await page.getByRole('button',{name:'Library',exact:true}).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button',{name:'Import audio',exact:true}).first().click();
  await (await chooser).setFiles(file);
  const row = page.getByRole('button',{name:new RegExp(basename(file).replaceAll('.','\\.'))});
  if (!(await page.getByRole('button',{name:'Transcribe',exact:true}).isVisible())) await row.first().click();
  await page.getByRole('button',{name:/^Transcribe( recording)?$/i}).first().click();
  await page.getByText('Send a copy of this recording to InnoSage for transcription. The original stays on this device.', {exact:true}).waitFor();
  const returnButton = page.getByRole('button', {name:'Back to recording details',exact:true});
  assert.equal((await returnButton.innerText()).trim(), '', 'Back should have an accessible name and only a visible icon');
  assert.deepEqual(writes, []);
  permitSubmit = true;
  await page.getByRole('button',{name:'Transcribe',exact:true}).last().click();
  if (!hosted) {
    const checkStatus = page.getByRole('button',{name:'Check status',exact:true});
    await page.getByText('Queued',{exact:true}).waitFor();
    assert.equal(await page.getByRole('switch').count(), 0, 'queued options should not look editable');
    await checkStatus.click();
    await page.getByText('Still queued. You can return to the recording and check again later.',{exact:true}).waitFor();

    nextStatus = 'HOLD';
    await checkStatus.click();
    await page.getByText('Checking status…',{exact:true}).waitFor();
    assert.equal(await checkStatus.isDisabled(),true,'a pending status check cannot be started twice');
    const back = page.getByRole('button',{name:'Back to recording details',exact:true});
    await back.click({timeout:2000});
    await page.getByRole('dialog').waitFor({state:'hidden',timeout:2000});
    await page.getByLabel('Recording audio',{exact:true}).waitFor();
    await page.getByRole('heading',{name:basename(file),exact:true}).waitFor();
    nextStatus = 'COMPLETED';
    releaseStatus?.();
    await page.getByRole('button',{name:'Transcribe',exact:true}).click();
    assert.equal(uploads,1,'returning and reopening should recover the same upload');
  }
  await page.getByRole('button',{name:'Edit transcript',exact:true}).waitFor({timeout:hosted ? 240000 : 18000});
  const original = hosted ? /notebook|meeting|agenda/i : fixtureText;
  await page.getByText(original).first().waitFor();
  const requestCount = writes.length;
  await page.getByRole('button',{name:'Edit transcript',exact:true}).click();
  await page.getByRole('textbox',{name:'Transcript text'}).fill('Reviewed transcript from Library.');
  assert.equal(await page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', {cancelable:true}))),true, 'unsaved transcript revision is protected on reload');
  await page.getByRole('button',{name:'Save revision',exact:true}).click();
  await page.getByText('Revision saved on this device.',{exact:true}).waitFor();
  await page.getByRole('textbox',{name:'Transcript text'}).waitFor({state:'hidden'});
  await page.getByText('Reviewed transcript from Library.',{exact:true}).first().waitFor();
  await page.reload();
  await page.getByRole('button',{name:'Library',exact:true}).click();
  await row.first().click();
  await page.getByRole('button',{name:/Open transcript/i}).first().click();
  await page.getByText('Reviewed transcript from Library.',{exact:true}).waitFor();
  await page.getByRole('button',{name:'View original',exact:true}).click();
  await page.getByText(original).first().waitFor();
  assert.equal(writes.length,requestCount, 'reopening contacted transcription');
  if (!hosted) assert.equal(uploads,1);
  assert.deepEqual(errors,[]);
  await page.screenshot({path:resolve(output,'reopened-transcript.png')});
  console.log(JSON.stringify({status:'PASS',mode:hosted?'public Staging, real speech service':'local Chromium, controlled transcription service',browser:browser.version(),bytes:bytes.length,serviceRequests:writes,originalAndEditSurviveReload:true}));
} catch (error) {
  await page.screenshot({path:resolve(output,'failure.png')}).catch(()=>{});
  console.error('Screen:',(await page.locator('body').innerText()).slice(-1600),'Runtime errors:',errors);
  throw error;
} finally {
  releaseStatus?.();
  await context.close(); await browser.close(); await server?.close();
}
