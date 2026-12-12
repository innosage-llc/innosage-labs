import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { basename, resolve } from 'node:path';
import { chromium } from 'playwright';
import { serveExport } from '../../../scripts/recorder-gate/web.mjs';

const [directory, fixture] = process.argv.slice(2);
assert.ok(directory && fixture, 'Usage: browser-service-realms.mjs dist-web synthetic.m4a');
const server = await serveExport(resolve(directory));
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  for (const [origin, service] of [['https://recorder.innosage.co', 'Production'], ['https://preview.recorder.test', 'OpenAI']]) {
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    const outside = [], errors = [];
    let syntheticPaidUploads = 0;
    // Every resource is local. Production and the speech providers receive no requests.
    await ctx.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (service === 'OpenAI' && url.origin === 'https://api.openai.com') {
        if (url.pathname === '/v1/models/gpt-transcribe') return route.fulfill({ json: { id: 'gpt-transcribe' } });
        if (url.pathname === '/v1/audio/transcriptions') {
          syntheticPaidUploads++;
          return route.fulfill({ json: { text: 'Locally simulated provider result.' } });
        }
      }
      if (url.origin !== origin) { outside.push(url.origin); return route.abort(); }
      const asset = await fetch(new URL(url.pathname + url.search, server.url));
      await route.fulfill({ status: asset.status, contentType: asset.headers.get('content-type') ?? undefined, body: Buffer.from(await asset.arrayBuffer()) });
    });
    try {
      const page = await ctx.newPage(); page.on('pageerror', error => errors.push(error.message));
      await page.goto(origin);
      await page.getByRole('button', {name:'Settings',exact:true}).click();
      await page.getByRole('button', {name:new RegExp('Transcription service.*' + service)}).waitFor();
      if (service === 'OpenAI') {
        await page.getByRole('button',{name:/Transcription service.*OpenAI/}).click();
        await page.getByLabel(/OpenAI.*key/i).filter({visible:true}).first().fill('sk-local-simulated-key');
        await page.getByRole('button',{name:'Verify and save key'}).click();
        await page.getByText(/OpenAI model access verified/).waitFor();
        await page.getByRole('button',{name:/Back to settings/i}).click();
      }
      await page.getByRole('button',{name:'Library',exact:true}).click();
      if (service === 'Production') {
        const video = execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=size=24x24:duration=0.25','-an','-c:v','mpeg4','-movflags','frag_keyframe+empty_moov','-f','mp4','-']);
        const badPicker = page.waitForEvent('filechooser');
        await page.getByRole('button',{name:'Import audio',exact:true}).first().click();
        await (await badPicker).setFiles({name:'renamed-video.m4a',mimeType:'audio/mp4',buffer:video});
        await page.getByText(/Choose an audio-only M4A file/).waitFor();
        assert.equal(await page.getByRole('button',{name:/renamed-video/}).count(),0);
      }
      const picker = page.waitForEvent('filechooser');
      await page.getByRole('button',{name:'Import audio',exact:true}).first().click();
      await (await picker).setFiles(fixture);
      await page.getByRole('button', { name: new RegExp(basename(fixture).replaceAll('.', '\\.')) }).first().click();
      const transcript = page.getByRole('tabpanel', { name: 'Transcript' });
      await transcript.waitFor();
      assert.equal(syntheticPaidUploads, 0, 'opening an import is not upload consent');
      if (service === 'Production') {
        await transcript.getByText(/Your audio stays here until you choose to send it/).waitFor();
        await transcript.getByRole('button', { name: 'Send audio and transcribe', exact: true }).waitFor();
      } else {
        await transcript.getByText(/Send this M4A to OpenAI using your project quota/).waitFor();
        // Inject one local write failure after the simulated provider has returned.
        await page.evaluate(() => {
          const put = IDBObjectStore.prototype.put;
          IDBObjectStore.prototype.put = function(...args) {
            if (typeof args[0]?.name === 'string' && args[0].name.endsWith('.original.txt')) {
              IDBObjectStore.prototype.put = put;
              throw new DOMException('Simulated quota failure', 'QuotaExceededError');
            }
            return put.apply(this, args);
          };
        });
        await transcript.getByRole('button', { name: 'Transcribe', exact: true }).click();
        await page.getByRole('button',{name:'Retry save'}).waitFor();
        assert.equal(await page.evaluate(() => !window.dispatchEvent(new Event('beforeunload',{cancelable:true}))),true);
        await page.getByRole('button',{name:'Retry save'}).click();
        await page.getByText('Locally simulated provider result.',{exact:true}).waitFor();
        assert.equal(syntheticPaidUploads,1);
      }
      assert.deepEqual(errors, []); assert.deepEqual(outside, []);
      console.log(JSON.stringify({host:new URL(origin).host,service,status:'PASS',externalRequests:0}));
    } finally { await ctx.close(); }
  }
} finally { await browser.close(); await server.close(); }
