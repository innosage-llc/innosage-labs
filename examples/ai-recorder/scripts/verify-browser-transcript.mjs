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
const firstPassage = 'The blue notebook is on the table.';
const lastPassage = 'We will revisit this decision during the next interview.';
const editedText = 'Reviewed transcript from Library. 已核对，café 🎧';
const fixtureText = [firstPassage, ...Array.from({length: 32}, (_, i) =>
  `Interview excerpt ${i + 1}. We returned to the recording to check the wording before sharing our notes with the team.`
), lastPassage].join('\n\n');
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
  await page.getByRole('radio',{name:/Production/}).click();
  await page.getByRole('button',{name:/Back to settings/i}).click();
  await page.getByRole('button',{name:/Transcription service.*Production/i}).waitFor();
  await page.reload();
  await page.getByRole('button',{name:'Settings',exact:true}).click();
  await page.getByRole('button',{name:/Transcription service.*Production/i}).click();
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
  if (!hosted) {
    await page.getByRole('button',{name:'Menu',exact:true}).click();
    await page.getByRole('dialog',{name:'Workspace menu'}).getByRole('button',{name:'Library',exact:true}).waitFor();
    await page.keyboard.press('Escape');
  }
  await page.screenshot({path:resolve(output,'settings-narrow.png'),animations:'disabled'});
  await page.setViewportSize({width:1240,height:900});
  await page.getByRole('button',{name:'Library',exact:true}).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button',{name:'Import audio',exact:true}).first().click();
  await (await chooser).setFiles(file);
  const row = page.getByRole('button',{name:new RegExp(basename(file).replaceAll('.','\\.'))});
  await row.first().click();
  await page.getByText(/^(?:Your audio stays here until you choose to send it|Audio is sent to InnoSage when you start transcription)\.$/).waitFor();
  const returnButton = page.getByRole('button', {name:'Back to Library',exact:true});
  await returnButton.waitFor();
  const submit = page.getByRole('button',{name:'Send audio and transcribe',exact:true});
  if (!hosted) {
    const player = page.getByTestId('compact-recording-player');
    const play = player.getByRole('button',{name:/^Play /});
    const shareAudio = page.getByRole('button',{name:/^(Share original|Download audio)$/});
    const more = page.getByRole('button',{name:'More recording actions',exact:true});
    for (const width of [390, 1240]) {
      await page.setViewportSize({width,height:900});
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      for (const button of [returnButton, play, shareAudio, more]) {
        const box = await button.boundingBox();
        assert.ok(box && box.width >= 44 && box.height >= 44, 'Recording controls need a 44 px target');
      }
      const face = await play.locator(':scope > [aria-hidden="true"]').boundingBox();
      assert.ok(face && face.width === 36 && face.height === 36, 'Play face should remain 36 px');
      const action = await submit.boundingBox();
      const label = await submit.getByText('Send audio and transcribe',{exact:true}).boundingBox();
      assert.ok(action && label && action.height >= 44 && Math.abs(action.width - label.width - 32) < 1,
        'Transcribe should fit its label with 16 px padding on each side');
    }
  }
  assert.deepEqual(writes, []);
  permitSubmit = true;
  await submit.click();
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
    const back = page.getByRole('button',{name:'Back to Library',exact:true});
    await back.click({timeout:2000});
    await page.getByRole('dialog').waitFor({state:'hidden',timeout:2000});
    await row.first().waitFor();
    nextStatus = 'COMPLETED';
    releaseStatus?.();
    await row.first().click();
    assert.equal(uploads,1,'returning and reopening should recover the same upload');
  }
  await page.getByRole('button',{name:'Share transcript',exact:true}).waitFor({timeout:hosted ? 240000 : 18000});
  const original = hosted ? /notebook|meeting|agenda/i : firstPassage;
  await page.getByText(original).first().waitFor();
  const requestCount = writes.length;
  const moreActions = page.getByRole('button', {name:'More recording actions'});
  if (!hosted) {
    const scroller = page.getByTestId('transcript-scroll');
    const share = page.getByRole('button', {name:'Share transcript', exact:true});
    const summarize = page.getByRole('button', {name:'Summarize', exact:true});
    const rect = async control => {
      const bounds = await control.boundingBox();
      assert.ok(bounds);
      return bounds;
    };
    for (const viewport of [{width:390,height:844},{width:1240,height:900}]) {
      await page.setViewportSize(viewport);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await scroller.evaluate(node => { node.scrollTop = 0; });
      const top = await rect(share), menu = await rect(moreActions);
      for (const fraction of [0.5, 1]) {
        const y = await scroller.evaluate((node, value) => {
          node.scrollTop = (node.scrollHeight - node.clientHeight) * value;
          return node.scrollTop;
        }, fraction);
        assert.ok(y > viewport.height / 2, 'fixture must exceed one viewport');
        assert.deepEqual(await rect(share), top, 'sharing moved with the transcript');
        assert.deepEqual(await rect(moreActions), menu, 'editing menu moved with the transcript');
        assert.ok(top.y < viewport.height / 4 && menu.y < viewport.height / 4);
        if (fraction === 1) {
          const end = await rect(page.getByText(lastPassage,{exact:true}));
          assert.ok(end.y + end.height <= viewport.height, 'the final line is cut off');
        }
      }
    }
    const readingY = await scroller.evaluate(node => {
      node.scrollTop = (node.scrollHeight - node.clientHeight) * 0.5;
      return node.scrollTop;
    });
    await moreActions.click();
    await page.getByRole('button',{name:'Generate subtitle timing',exact:true}).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('button',{name:'Generate subtitle timing',exact:true}).waitFor({state:'hidden'});
    const pane = name => page.getByRole('tab',{name,exact:true});
    await pane('Summary').click();
    await summarize.click();
    await page.getByRole('button',{name:'Back to summary',exact:true}).click();
    await pane('Transcript').click();
    await page.waitForFunction(y => Math.abs(document.querySelector('[data-testid="transcript-scroll"]').scrollTop - y) < 3, readingY);
    await context.grantPermissions(['clipboard-read','clipboard-write'], {origin: new URL(server.url).origin});
    await page.evaluate(() => Object.defineProperty(navigator, 'canShare', {configurable:true, value:() => false}));
    const dialog = page.getByRole('dialog', {name:'Share transcript',exact:true});
    const copy = dialog.getByRole('button', {name:'Copy Markdown',exact:true});
    const download = dialog.getByRole('button', {name:'Download Markdown',exact:true});
    await share.click();
    assert.equal(await dialog.getByRole('heading').evaluate(heading => heading === document.activeElement),true);
    assert.equal(await dialog.getByRole('button',{name:'Share file…'}).count(),0);
    await copy.click();
    await dialog.getByText('Markdown copied. Paste it into your chat.',{exact:true}).waitFor();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    assert.ok(copied.includes('Transcript source: Original') && copied.includes(firstPassage));
    assert.ok(copied.endsWith(lastPassage), 'the final line was lost');

    const desktop = dialog.getByRole('link', {name:'Open desktop app'});
    assert.equal(await desktop.getAttribute('href'), 'codex://threads/new');
    await context.route('https://chatgpt.com/**', route => {
      assert.equal(route.request().url(), 'https://chatgpt.com/');
      assert.equal(route.request().method(), 'GET');
      assert.equal(route.request().postData(), null);
      assert.equal(route.request().headers().referer, undefined);
      return route.fulfill({contentType:'text/html',body:'<textarea aria-label="Test composer"></textarea>'});
    });
    const popup = page.waitForEvent('popup');
    await dialog.getByRole('link', {name:'Open ChatGPT in a new tab'}).click();
    const chat = await popup;
    const composer = chat.getByRole('textbox', {name:'Test composer'});
    await composer.focus();
    await chat.keyboard.press(process.platform === 'darwin' ? 'Meta+v' : 'Control+v');
    assert.equal(await composer.inputValue(), copied);
    assert.equal(await chat.evaluate(() => window.opener), null);
    await chat.close();

    const downloadEvent = page.waitForEvent('download');
    await download.click();
    const file = await downloadEvent;
    assert.ok(file.suggestedFilename().endsWith('.md'));
    assert.equal(await readFile(await file.path(), 'utf8'), copied);
    await dialog.getByText('Markdown download started.',{exact:true}).waitFor();

    // Denying clipboard access still leaves the Markdown file available.
    await page.evaluate(() => {
      Object.defineProperty(navigator.clipboard, 'writeText', {configurable:true, value:async () => {
        throw new DOMException('clipboard blocked', 'NotAllowedError');
      }});
    });
    await copy.click();
    await dialog.getByText('Could not copy to the clipboard. Download the Markdown file to attach it.',{exact:true}).waitFor();
    assert.ok(await download.isEnabled());
    await page.evaluate(() => Reflect.deleteProperty(navigator.clipboard, 'writeText'));

    await page.evaluate(() => {
      Object.defineProperty(navigator.clipboard, 'writeText', {configurable:true, value:() =>
        new Promise(resolve => { window.finishClipboardWrite = resolve; })});
    });
    await copy.click();
    await page.waitForFunction(() => typeof window.finishClipboardWrite === 'function');
    assert.equal(await copy.isDisabled(), true);
    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'hidden'});
    await share.waitFor();
    assert.equal(await share.evaluate(button => document.activeElement === button), true);
    await page.evaluate(() => {
      window.finishClipboardWrite();
      Reflect.deleteProperty(navigator.clipboard, 'writeText');
    });

    // The OS picker is simulated here. It gets one file during the click gesture.
    let automaticDownloads = 0;
    const onDownload = () => { automaticDownloads++; };
    page.on('download', onDownload);
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'canShare', {configurable:true, value:({files}) =>
        files.length === 1 && files[0].type === 'text/markdown' && files[0].name.endsWith('.md')});
      Object.defineProperty(navigator, 'share', {configurable:true, value:async ({files}) => {
        const activation = navigator.userActivation.isActive;
        window.recorderFileShare = {activation, name:files[0].name, text:await files[0].text()};
        throw new DOMException('dismissed', 'AbortError');
      }});
    });
    await share.click();
    const fileShare = dialog.getByRole('button', {name:'Share file…',exact:true});
    await fileShare.click();
    await page.waitForFunction(() => !!window.recorderFileShare);
    assert.deepEqual(await page.evaluate(() => window.recorderFileShare), {
      activation:true, name:file.suggestedFilename(), text:copied,
    });
    assert.equal(automaticDownloads, 0);
    await dialog.getByRole('button',{name:'Close',exact:true}).click();
    await dialog.waitFor({state:'hidden'});
    await page.setViewportSize({width:390,height:844});
    await page.getByTestId('carbon-shell-mobile').waitFor();
    await share.click();
    await download.waitFor();
    const panel = await rect(dialog);
    assert.ok(panel.x >= 0 && panel.x + panel.width <= 390 && panel.y >= 0 && panel.y + panel.height <= 844);
    await page.screenshot({path:resolve(output,'transcript-share-narrow.png'),animations:'disabled'});
    await dialog.getByRole('button',{name:'Close',exact:true}).click();
    await dialog.waitFor({state:'hidden'});
    page.off('download',onDownload);
    await page.setViewportSize({width:1240,height:900});
  }
  async function openSavedTranscript(tab) {
    await tab.getByRole('button',{name:'Library',exact:true}).click();
    await tab.getByRole('button',{name:new RegExp(basename(file).replaceAll('.','\\.'))}).first().click();
    await tab.getByRole('tab',{name:'Transcript',exact:true}).waitFor();
  }
  async function verifyEditedShare(screenshot) {
    await page.getByRole('button',{name:'Share transcript',exact:true}).click();
    const dialog = page.getByRole('dialog',{name:'Share transcript',exact:true});
    await dialog.getByRole('button',{name:'Copy Markdown'}).click();
    await dialog.getByText('Markdown copied. Paste it into your chat.',{exact:true}).waitFor();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    assert.ok(copied.includes('Transcript source: Edited (saved revision)') && copied.endsWith(editedText));
    assert.ok(!copied.includes(firstPassage), 'Share must read the latest committed revision');
    const downloadEvent = page.waitForEvent('download');
    await dialog.getByRole('button',{name:'Download Markdown'}).click();
    assert.equal(await readFile(await (await downloadEvent).path(),'utf8'),copied);
    if (screenshot) await page.screenshot({path:resolve(output,'transcript-share.png'),animations:'disabled'});
    await dialog.getByRole('button',{name:'Close',exact:true}).click();
  }

  // Keep one reader open before the first edit is committed in another tab.
  const editor = hosted ? page : await context.newPage();
  if (!hosted) {
    await editor.goto(server?.url ?? site);
    await openSavedTranscript(editor);
  }
  await editor.getByRole('button',{name:'More recording actions',exact:true}).click();
  await editor.getByRole('button',{name:'Edit transcript',exact:true}).click();
  await editor.getByRole('textbox',{name:'Transcript text'}).fill(editedText);
  assert.equal(await editor.evaluate(() => !window.dispatchEvent(new Event('beforeunload', {cancelable:true}))),true, 'unsaved transcript revision is protected on reload');
  if (!hosted) {
    editor.once('dialog', dialog => dialog.dismiss());
    await editor.goBack();
    const revisionText = editor.getByRole('textbox', {name:'Transcript text'});
    await revisionText.waitFor();
    assert.equal(await revisionText.inputValue(), editedText, 'browser Back discard cancellation preserves the unsaved revision');
  }
  await editor.getByRole('button',{name:'Save revision',exact:true}).click();
  await editor.getByText('Revision saved on this device.',{exact:true}).waitFor();
  await editor.getByRole('textbox',{name:'Transcript text'}).waitFor({state:'hidden'});
  await editor.getByText(editedText,{exact:true}).first().waitFor();
  if (!hosted) {
    await editor.close();
    await page.bringToFront();
    await page.getByText(firstPassage,{exact:true}).waitFor();
    await verifyEditedShare(false);
  }
  await page.reload();
  await openSavedTranscript(page);
  await page.getByText(editedText,{exact:true}).waitFor();
  if (!hosted) await verifyEditedShare(true);
  await moreActions.click();
  await page.getByRole('button',{name:'View original',exact:true}).click();
  await page.getByText(original).first().waitFor();
  assert.equal(writes.length,requestCount, 'reopening contacted transcription');
  if (!hosted) assert.equal(uploads,1);
  assert.deepEqual(errors,[]);
  await page.screenshot({path:resolve(output,'reopened-transcript.png')});
  console.log(JSON.stringify({status:'PASS',mode:hosted?'public Staging, real speech service':'local Chromium, controlled transcription service',browser:browser.version(),bytes:bytes.length,serviceRequests:writes,originalAndEditSurviveReload:true,markdownHandoff:hosted?undefined:"copy and paste, download, simulated share cancellation"}));
} catch (error) {
  await page.screenshot({path:resolve(output,'failure.png')}).catch(()=>{});
  console.error('Screen:',(await page.locator('body').innerText()).slice(-1600),'Runtime errors:',errors);
  throw error;
} finally {
  releaseStatus?.();
  await context.close(); await browser.close(); await server?.close();
}
