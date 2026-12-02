import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile, mkdir } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { chromium } from 'playwright';
import { serveExport } from '../../../scripts/recorder-gate/web.mjs';

const [site, enrollment, meeting, output] = process.argv.slice(2);
assert.ok(site && enrollment && meeting && output && !site.includes('://'), 'export-directory local-enrollment.m4a local-two-speaker-meeting.m4a evidence-directory');
await mkdir(output, { recursive: true });
const server = await serveExport(resolve(site));
const fakeMic = resolve(output, 'synthetic-mic.wav');
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', enrollment, '-ar', '48000', '-ac', '1', fakeMic]);
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: [
  '--use-fake-device-for-media-stream', '--use-file-for-fake-audio-capture=' + fakeMic,
] });
const context = await browser.newContext();
const origin = new URL(server.url).origin;
await context.grantPermissions(['microphone'], { origin });
const worker = 'https://api-staging.draft.innosage.co';
const router = 'https://rd.innosage.co:8443';
const first = 'The team will meet again next week.';
const second = 'The second participant introduces a different idea.';
const expectedMeeting = await readFile(meeting);
const hash = createHash('sha256').update(expectedMeeting).digest('hex');
const remote = [];
const failures = [];
let uploaded = false;
let sessionNumber = 0;
let authorizeTransfer = false;
let finished = false;
let currentScope = 'a'.repeat(64);
await context.route('**/*', async route => {
  const req = route.request(), url = new URL(req.url());
  if (url.origin === origin) return route.continue();
  // Every non-loopback request is intercepted. Only the controlled ordinary Pro contract is simulated.
  remote.push(req.method() + ' ' + url.pathname);
  if (url.origin === worker && url.pathname === '/api/transcriptions/identity') {
    assert.equal(req.headers().authorization, 'Bearer controlled-fixture-test-key');
    return route.fulfill({ json: { success: true, accountScope: currentScope } });
  }
  if (authorizeTransfer && url.origin === worker && req.method() === 'POST' && url.pathname === '/api/transcriptions/reserve') {
    assert.equal(req.postDataJSON().diarization.enabled, true);
    sessionNumber++; uploaded = false; finished = false;
    return route.fulfill({ json: {
      routerBaseUrl: router, decision: 'created', sessionId: 'tx_browser_voice_' + sessionNumber, state: 'RESERVED',
      uploadCapability: 'u'.repeat(32), controlCapability: 'c'.repeat(32),
      uploadExpiresAt: Math.floor(Date.now()/1000) + 3600, controlExpiresAt: Math.floor(Date.now()/1000) + 7200,
      allowedContentTypes: ['audio/mp4'], maxBytes: 50000000, diarization: { enabled: true }, speakerResultContract: 'draft-speaker-attribution/v1',
    } });
  }
  if (authorizeTransfer && url.origin === router && url.pathname.startsWith('/v1/sessions/tx_browser_voice_' + sessionNumber)) {
    if (url.pathname.endsWith('/upload')) {
      assert.equal(uploaded, false); assert.equal(req.headers()['x-content-sha256'], hash);
      assert.deepEqual(req.postDataBuffer(), expectedMeeting);
      uploaded = true; return route.fulfill({ json: { state: 'COMPLETED' } });
    }
    if (url.pathname.endsWith('/transcript')) return route.fulfill({ contentType: 'text/plain', body: '[00:00.000 - 00:04.000] ' + first + '\n[00:04.000 - 00:08.000] ' + second });
    if (url.pathname.endsWith('/speakers')) return route.fulfill({ json: {
      schema_version: 'draft-speaker-attribution/v1', requested: true, status: 'completed', duration_ms: 8000,
      segments: [{start_ms:0,end_ms:4000,text:first}, {start_ms:4000,end_ms:8000,text:second}],
      annotations: [{index:0,speaker:'SPEAKER_01',reason:'unique_full_coverage'}, {index:1,speaker:'SPEAKER_02',reason:'unique_full_coverage'}],
    } });
    if (url.pathname.endsWith('/cleanup')) { finished = true; return route.fulfill({ json: { state: 'CLEANED' } }); }
    return route.fulfill({ json: uploaded ? { state:'COMPLETED', speakerLabeling: {requested:true,status:'completed'} } : { state:'RESERVED' } });
  }
  failures.push(req.method() + ' ' + url.pathname);
  return route.abort();
});
const page = await context.newPage();
page.setDefaultTimeout(8500);
const errors = [];
page.on('pageerror', err => errors.push(err.message));
const button = (name, exact = false) => page.getByRole('button', { name, exact });
async function toSettings() { await button('Settings', true).click(); }
async function toLibrary() { await button('Library', true).click(); }
async function importLocal(path, label = basename(path)) {
  await toLibrary();
  const chooser = page.waitForEvent('filechooser');
  await button('Import audio', true).first().click();
  await (await chooser).setFiles({ name: label, mimeType: 'audio/mp4', buffer: await readFile(path) });
  await page.getByText(label, { exact: true }).first().waitFor();
}
async function setup() {
  await toSettings();
  await button(/Transcription service.*Staging/i).click();
  await page.getByLabel(/Staging.*Pro API key/i).fill('controlled-fixture-test-key');
  await button('Verify and save key', true).click();
  await page.getByText('Pro transcription access verified and saved.', { exact: true }).waitFor();
  await button(/Back to settings/i).click();
}
async function submitNumbered() {
  const title = sessionNumber ? 'second-numbered-meeting.m4a' : basename(meeting);
  await importLocal(meeting, title);
  if (!await button(/^Transcribe( recording)?$/i).first().isVisible()) await button(new RegExp(title.replaceAll('.','\\.'))).first().click();
  await button(/^Transcribe( recording)?$/i).first().click();
  const paid = page.getByLabel('Use Pro', {exact:true});
  if (!await paid.isChecked()) await paid.click();
  const identify = page.getByLabel('Identify speakers', {exact:true});
  if (!await identify.isChecked()) await identify.click();
  authorizeTransfer = true;
  await button(/^(Transcribe|Transcribe with Pro)$/i).last().click();
  await button('Match speakers', true).waitFor({timeout:22000});
  assert.ok(uploaded);
  for (let i=0; i<25 && !finished; i++) await new Promise(r=>setTimeout(r,80));
  assert.equal(finished,true, 'The controlled ordinary operation should be cleaned up.');
}
async function profiles() { await toSettings(); await button(/Voice profiles, On this device/i).click(); }
try {
  await page.goto(server.url);
  await setup();
  await importLocal(enrollment);
  await profiles();
  await button('Choose Library clip', true).click();
  await page.getByRole('radio', { name: basename(enrollment), exact: true }).click();
  await button(/Play preview of /i).click();
  await button(/Stop preview of /i).click();
  await page.getByRole('textbox', { name: 'Participant name' }).fill('Local test speaker');
  const register = button('Register on this device', true);
  assert.equal(await register.isDisabled(), true, 'Enrollment requires consent.');
  await page.getByLabel(/Participant consent to register their voice/).click();
  await register.click();
  await page.getByText('Voice profile registered on this device.', { exact: true }).waitFor();
  await button('Delete profile Local test speaker', true).waitFor();
  assert.deepEqual(remote, ['GET /api/transcriptions/identity']);
  await page.reload();
  await profiles();
  await button('Delete profile Local test speaker', true).waitFor();
  const encrypted = await page.evaluate(async () => {
    const db = await new Promise((ok,fail) => { const req = indexedDB.open('innosage.audio-recorder'); req.onsuccess=()=>ok(req.result); req.onerror=()=>fail(req.error); });
    const tx = db.transaction('settings');
    const rows = await new Promise((ok,fail) => { const req = tx.objectStore('settings').openCursor(); const found=[];
      req.onsuccess=()=>{const c=req.result;if(!c)return ok(found);if(String(c.key).startsWith('voice.v1.'))found.push(c.value);c.continue();};req.onerror=()=>fail(req.error); });
    db.close(); return { count: rows.length, extractable: rows[0]?.key.extractable, ciphertext: rows[0]?.ciphertext.byteLength, clearName: JSON.stringify(rows).includes('Local test speaker') };
  });
  assert.equal(encrypted.count, 1); assert.equal(encrypted.extractable, false); assert.ok(encrypted.ciphertext > 768); assert.equal(encrypted.clearName, false);
  // One controlled denial checks the retry path. Subsequent calls use Chrome's actual
  // media pipeline with a looped, synthetic input file as the microphone.
  await page.evaluate(() => {
    const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async options => {
      navigator.mediaDevices.getUserMedia = getUserMedia;
      throw new DOMException('Controlled denial', 'NotAllowedError');
    };
  });
  await button('Record a new clip', true).click();
  await page.getByText(/Allow microphone access in this browser/).waitFor();
  await button('Record a new clip', true).click();
  await button('Stop recording', true).waitFor();
  await button('Cancel recording', true).click();
  assert.equal(await button('Discard take', true).count(), 0);

  await button('Record a new clip', true).click();
  await button('Stop recording', true).waitFor();
  await new Promise(r => setTimeout(r, 4000));
  await button('Stop recording', true).click();
  await button(/Play preview of New recording/i).click();
  await button(/Stop preview of New recording/i).click();
  await page.getByRole('radio', {name:'Local test speaker', exact:true}).click();
  await page.getByLabel(/Participant consent to add New recording/).click();
  await button(/Add sample to Local test speaker/i).click();
  await page.getByText('Sample added to Local test speaker.', {exact:true}).waitFor();
  await button('Record a new clip', true).click();
  await button('Stop recording', true).waitFor();
  await new Promise(r => setTimeout(r, 3400));
  await button('Stop recording', true).click();
  await button(/Play preview of New recording/i).click();
  await button(/Stop preview of New recording/i).click();
  await page.getByRole('textbox', {name:'Participant name'}).fill('Microphone profile');
  await page.getByLabel(/Participant consent to register their voice/).click();
  await button('Register on this device',true).click();
  await button('Delete profile Microphone profile',true).waitFor();
  await page.reload();
  await profiles();
  await button('Delete profile Microphone profile',true).waitFor();
  await button('Back to Settings', true).click();
  await submitNumbered();
  const speechCalls = remote.length;
  await button('Match speakers', true).click();
  const profileSwitch = page.getByLabel('Include Local test speaker in speaker match', { exact: true });
  if (!await profileSwitch.isChecked()) await profileSwitch.click();
  await button('Match selected speakers', true).click();
  await page.getByText('Match results',{exact:true}).waitFor();
  await page.getByLabel('Speaker 1. Suggested profile Local test speaker', { exact: true }).first().waitFor();
  await page.getByText('Unknown speaker',{exact:true}).first().waitFor();
  assert.equal(remote.length,speechCalls,'Speaker matching made an external request.');
  await page.screenshot({path:resolve(output,'browser-voice-matches.png')});
  await page.getByLabel('Speaker 2. Unknown speaker', {exact:true}).waitFor();
  await button('Assign Local test speaker to Speaker 1', true).click();
  const learn = button('Assign Local test speaker to Speaker 1 and learn up to 2 samples', true);
  assert.equal(await learn.isDisabled(),true);
  await page.getByLabel(/I confirm Local test speaker consents to saving meeting learning/).click();
  await learn.click();
  const undo = button(/Undo assignment of Local test speaker to Speaker 1 and remove 1 sample/);
  await undo.waitFor();
  await undo.click();
  await page.getByText(/Assignment removed and 1 sample withdrawn/).waitFor();
  await button('Speaker 1', true).click();
  await button('Assign Local test speaker to Speaker 1 and learn up to 2 samples', true).click();
  await button('Local test speaker, Speaker 1',true).waitFor();
  await button('Speaker 2', true).click();
  await button('Create new profile',true).click();
  await button(/Play excerpt for Speaker 2/).click();
  await page.getByText('Played in full',{exact:true}).waitFor();
  await page.getByRole('textbox', {name:'Participant name'}).fill('Reviewed guest');
  await page.getByLabel(/I confirm this excerpt contains only Reviewed guest/).click();
  await button(/Create .* assign/i).click();
  await button('Reviewed guest, Speaker 2',true).waitFor();
  assert.equal(remote.length,speechCalls,'Local learning or review contacted the speech service.');
  await page.reload();
  await toLibrary();
  await button(new RegExp(basename(meeting).replaceAll('.','\\.'))).first().click();
  await button(/Open transcript/i).first().click();
  await button('Local test speaker, Speaker 1',true).waitFor();
  await button('Reviewed guest, Speaker 2',true).waitFor();
  assert.equal(remote.length,speechCalls,'Reopening the labeled transcript contacted the service.');

  await page.reload();
  await submitNumbered();
  assert.equal(sessionNumber, 2);
  await button('Speaker 1',true).click();
  await button('Assign Local test speaker to Speaker 1 and learn up to 2 samples',true).click();
  await page.getByText('Local test speaker assigned to Speaker 1. 0 new samples added.',{exact:true}).waitFor();
  await button('Local test speaker, Speaker 1',true).waitFor();
  const callsBeforeTamper=remote.length;
  await page.evaluate(async () => {
    // Negative control in the disposable test browser: change just the most recent local audio.
    const db = await new Promise((ok,fail) => {const req=indexedDB.open('innosage.audio-recorder');req.onsuccess=()=>ok(req.result);req.onerror=()=>fail(req.error);});
    const tx=db.transaction('files','readwrite'), store=tx.objectStore('files'), req=store.getAll();
    req.onsuccess=()=>{const matches=req.result.filter(row=>row.label==='second-numbered-meeting.m4a').sort((a,b)=>b.name.localeCompare(a.name));const row=matches[0];
      row.content=new Blob([row.content,new Uint8Array([1])],{type:row.content.type});store.put(row,row.name);};
    await new Promise((ok,fail)=>{tx.oncomplete=ok;tx.onerror=()=>fail(tx.error);}); db.close();
  });
  await button('Match speakers',true).click();
  const selected = page.getByLabel('Include Local test speaker in speaker match', {exact:true});
  if (!await selected.isChecked()) await selected.click();
  await button('Match selected speakers',true).click();
  await page.getByText(/Could not match speakers/).waitFor();
  assert.equal(await page.getByText('Match results',{exact:true}).count(),0);
  assert.equal(remote.length,callsBeforeTamper,'The changed audio check contacted the speech service.');
  await page.reload();
  currentScope='b'.repeat(64);
  await setup();
  await profiles();
  await page.getByText('No voice profiles saved on this device.',{exact:true}).waitFor();
  await button('Back to Settings',true).click();
  currentScope='a'.repeat(64);
  await setup();
  await profiles();
  for (const name of ['Local test speaker','Microphone profile','Reviewed guest']) {
    await button('Delete profile ' + name, true).click();
    await button('Confirm deletion of ' + name,true).click();
    await button('Delete profile ' + name, true).waitFor({state:'detached'});
  }
  await page.getByText('No voice profiles saved on this device.',{exact:true}).waitFor();
  const vaultKeys = await page.evaluate(async () => {
    const db=await new Promise((ok,fail) => {const req=indexedDB.open('innosage.audio-recorder');req.onsuccess=()=>ok(req.result);req.onerror=()=>fail(req.error);});
    const keys=await new Promise((ok,fail) => {const req=db.transaction('settings').objectStore('settings').getAllKeys();req.onsuccess=()=>ok(req.result);req.onerror=()=>fail(req.error);});db.close();
    return keys.filter(k=>String(k).startsWith('voice.v1.'));
  });
  assert.deepEqual(vaultKeys,[]);
  assert.deepEqual(errors,[]); assert.deepEqual(failures,[]);
  console.log(JSON.stringify({status:'PASS',mode:'Chrome on loopback; controlled Pro service; genuine local CAM++',browser:browser.version(),enrollment:true,profileAfterReload:true,vault:encrypted,realLocalSuggestions:['known','unknown'],inferenceExternalRequests:0,ordinaryCleanup:true,controlledMicrophone:true,microphoneProfileAfterReload:true,denialAndCancel:true,learnUndo:true,secondTranscriptLearn:true,tamperRefused:true,reviewedCreation:true,retainedLabels:true,accountIsolation:true,deletedVaultAndKey:true},null,2));
} catch (error) {
  console.error('Visible text at failure:',(await page.locator('body').innerText()).slice(-1950),'Page errors:',errors,'Controlled routes:',remote,'Blocked:',failures);
  await page.screenshot({path:resolve(output,'browser-voice-failure.png')}).catch(()=>{});
  throw error;
} finally { await context.close(); await browser.close(); await server.close(); }
