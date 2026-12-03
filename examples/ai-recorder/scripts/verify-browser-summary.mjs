import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { chromium } from 'playwright';
import { serveExport } from '../../../scripts/recorder-gate/web.mjs';

const [directory, recording, output] = process.argv.slice(2);
assert.ok(directory && recording && output, 'dist-directory synthetic.m4a evidence-directory');
const server = await serveExport(resolve(directory));
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
const staging = 'https://rd.innosage.co:8443/recorder/v1/';
const openai = 'https://api.openai.com/v1/';
const original = 'In the interview the team chose the short onboarding exercise.';
const revised = 'In the approved revision, Zoe owns the short onboarding exercise.';
const last = 'What does the participant expect to happen after the first recording?';
const versions = [];
const runtimeErrors = [];
const unexpected = [];
let modelChecks = 0;
let complete;
let rejectKey = true;
let releaseResponse;
let pendingFailure = false;

await context.route('**/*', route => {
  const request = route.request(), url = request.url();
  if (url.startsWith(server.url)) return route.continue();
  if (url.startsWith(staging)) {
    return route.fulfill({ json: url === staging + 'guests' ? { token: 'fixture-guest'.padEnd(45, 'x'), environment: 'staging' }
      : request.method() === 'PUT' ? { state: 'PROCESSING' } : { state: 'COMPLETED', transcript: original } });
  }
  if (url === openai + 'models') {
    modelChecks++;
    return rejectKey ? route.fulfill({ status: 401, json: { error: 'controlled invalid key' } }) :
      route.fulfill({ json: { data: [{ id: 'gpt-5.6-mini' }, { id: 'gpt-5.6' }] } });
  }
  if (url === openai + 'responses') {
    versions.push(request.postDataJSON());
    if (pendingFailure) {
      pendingFailure = false;
      return route.fulfill({ status: 429, json: { error: 'controlled rate limit' } });
    }
    const n = versions.length;
    const text = ['## Overview', '', 'Review version ' + n + '.', '', '## Key decisions', '', '- Keep the onboarding exercise short.', '',
      '## Action items', '', ...Array.from({length: 30}, (_, i) => '- Action ' + (i + 1) + '. Review the recording with the product team.'),
      '', '## Open questions', '', '- ' + last].join('\n');
    const response = () => route.fulfill({ json: { status: 'completed', output: [
      {type: 'message', role: 'assistant', content: [{type: 'output_text', text, annotations: []}]},
    ] } });
    if (complete) return response();
    return new Promise(resolve => { releaseResponse = resolve; }).then(response);
  }
  unexpected.push(new URL(url).origin);
  return route.abort();
});

const page = await context.newPage();
page.on('pageerror', error => runtimeErrors.push(error.stack || error.message));
const button = name => page.getByRole('button', { name, exact: true });
const heading = name => page.getByRole('heading', { name, exact: true });
try {
  await page.goto(server.url);
  await button('Library').click();
  const picker = page.waitForEvent('filechooser');
  await button('Import audio').first().click();
  await (await picker).setFiles(recording);
  if (!(await button('Transcribe').isVisible())) {
    await page.getByRole('button', {name: new RegExp(basename(recording).replaceAll('.', '\\.'))}).first().click();
  }
  await button('Transcribe').first().click();
  await page.getByText(/Send a copy of this recording to InnoSage/).waitFor();
  await button('Transcribe').last().click();
  await page.getByText(original, {exact: true}).waitFor({ timeout: 20000 });
  await button('Edit transcript').click();
  await page.getByRole('textbox', {name: 'Transcript text'}).fill(revised);
  await button('Save revision').click();
  await page.getByText(revised, {exact: true}).waitFor();
  await button('Summarize').click();
  await button('Set up OpenAI key').waitFor();
  assert.equal(modelChecks, 0);
  assert.equal(versions.length, 0);
  await page.screenshot({path: resolve(output, 'missing-key.png')});
  await button('Set up OpenAI key').click();
  const key = page.getByLabel('OpenAI API key', { exact: true });
  await key.fill('sk-controlled-summary-fixture');
  await button('Verify and save key').click();
  await page.getByText('OpenAI rejected this API key.', { exact: true }).waitFor();
  rejectKey = false;
  await button('Verify and save key').click();
  await button('Generate summary').waitFor();
  assert.equal(modelChecks, 2);
  assert.equal(versions.length, 0);
  assert.equal(await page.getByTestId('summary-format').inputValue(), 'meeting-essentials');
  assert.equal(await page.getByTestId('summary-model').inputValue(), 'gpt-5.6-mini');
  await page.getByTestId('summary-transcript').selectOption('revision');
  await button('Advanced options').click();
  await page.getByTestId('summary-thinking-effort').selectOption('high');
  await button('Hide advanced options').click();
  await page.screenshot({path: resolve(output, 'setup.png')});

  // A write failure leaves the completed response available for a local retry.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (typeof args[0]?.name === 'string' && args[0].name.includes('.summary.json.')) {
        IDBObjectStore.prototype.put = put;
        throw new DOMException('Simulated storage limit', 'QuotaExceededError');
      }
      return put.apply(this, args);
    };
  });
  const sent = page.waitForRequest(request => request.url() === openai + 'responses' && request.method() === 'POST');
  await button('Generate summary').click();
  await page.getByText('Generating summary…', {exact: true}).waitFor();
  await sent;
  assert.equal(await button('Generate summary').isDisabled(), true);
  assert.equal(await button('Back to transcript').isDisabled(), true);
  assert.equal(versions.length, 1);
  assert.equal(versions[0].input, revised);
  assert.deepEqual(versions[0].reasoning, {effort: 'high'});
  assert.equal(versions[0].tools, undefined);
  await page.screenshot({path: resolve(output, 'generating.png')});
  complete = true;
  releaseResponse();
  await button('Retry saving summary').click();
  await heading('Key decisions').waitFor();
  assert.equal(versions.length, 1, 'a local retry must not generate a second summary');
  const scroll = page.getByTestId('saved-summary-scroll');
  const newer = button('Generate a new summary version');
  const nav = button('Summary sections');
  await newer.waitFor({ timeout: 3000 });
  const first = await newer.boundingBox();
  assert.ok(first && first.y + first.height < 844);
  await scroll.evaluate(node => { node.scrollTop = (node.scrollHeight - node.clientHeight) / 2; });
  assert.deepEqual(await newer.boundingBox(), first, 'new version must remain in the viewport while reading');
  await nav.click();
  await button('Open questions').click();
  const final = page.getByText(last, { exact: true });
  const finalBounds = await final.boundingBox();
  assert.ok(finalBounds && finalBounds.y > 0 && finalBounds.y + finalBounds.height <= first.y);
  await page.screenshot({path: resolve(output, 'saved-summary-end.png')});

  await newer.click();
  await button('Back to summary').click();
  await page.getByText('Review version 1.', { exact: true }).waitFor();
  await newer.click();
  await button('Generate summary').waitFor();
  pendingFailure = true;
  await button('Generate summary').click();
  await page.getByText(/Check your OpenAI project quota/).waitFor();
  await button('Generate summary').click();
  await heading('Review new summary').waitFor();
  await button('Keep saved summary').click();
  await page.getByText('Review version 1.', { exact: true }).waitFor();
  await newer.click();
  await button('Generate summary').click();
  await button('Replace saved summary').click();
  await page.getByText('Review version 4.', { exact: true }).waitFor();
  await button('Back to transcript').click();
  await button('Open summary').click();
  await page.getByText('Review version 4.', { exact: true }).waitFor();
  assert.deepEqual(runtimeErrors, []);
  assert.deepEqual(unexpected, []);
  console.log(JSON.stringify({status:'PASS', models: modelChecks, attempts: versions.length,
    retryLocalSaveWithoutSecondSend: true, fixedActions: true, sectionsJump: true, replaceRequiresChoice: true}));
} catch (error) {
  await page.screenshot({path: resolve(output, 'failure.png')}).catch(() => {});
  console.error((await page.locator('body').innerText()).slice(0, 1600), runtimeErrors);
  throw error;
} finally {
  releaseResponse?.();
  await context.close();
  await browser.close();
  await server.close();
}
