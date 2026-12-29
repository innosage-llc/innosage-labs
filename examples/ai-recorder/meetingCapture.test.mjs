import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { captureDevices } from './captureDevices.web.ts';
import { meetingCaptureSupported, startMeetingCapture } from './meetingCapture.web.ts';

test('browser copies retain provenance and unverified imported audio does not leave its video', async () => {
  const timestamp = Date.UTC(2026, 11, 3, 7, 37, 42);
  const name = `Recording-${timestamp}-first.m4a`;
  const content = new Blob(['synthetic audio'], { type: 'audio/mp4' });
  const rows = new Map([[name, { name, content, durationMillis: 96000 }]]);
  const store = {
    getAll: () => [...rows.values()],
    get: key => rows.get(key),
    add: (value, key) => rows.set(key, value),
  };
  globalThis.recorderLibraryTestStore = store;
  const oldRange = globalThis.IDBKeyRange;
  globalThis.IDBKeyRange = { bound: (lower, upper) => [lower, upper] };
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (['./audioShareFilename', './meetingLibrary.web', './recorderFiles.web', './videoDownload.web',
        './browserUploadAudio.web'].includes(specifier)) return next(specifier + '.ts', context);
      if (specifier !== './browserDatabase.web') return next(specifier, context);
      return {
        url: 'data:text/javascript,' + encodeURIComponent('export const transaction = async (_, mode, action) => action(globalThis.recorderLibraryTestStore); export const recorderDatabase = () => {};'),
        shortCircuit: true,
      };
    },
  });
  try {
    const { copyMeetingForTranscription, importedAudioKey, listMeetings, readMeetingAudio, recordingPrefix, saveMeeting } = await import('./meetingLibrary.web.ts');
    const [legacy] = await listMeetings();
    assert.equal(legacy.recordedAt, undefined);
    assert.equal(legacy.label, new Date(timestamp).toLocaleString());

    const copy = await copyMeetingForTranscription(recordingPrefix + name);
    const copied = (await listMeetings()).find(row => row.uri === copy);
    assert.equal(copied.recordedAt, undefined);
    assert.equal(copied.label, legacy.label);

    const capture = await saveMeeting(`Recording-${timestamp}-new.m4a`, content, 96000, timestamp);
    const captured = (await listMeetings()).find(row => row.uri === capture);
    assert.equal(captured.recordedAt, timestamp);
    assert.match(captured.label, /^\d{8}-\d{6}\.m4a$/);
    const captureCopy = await copyMeetingForTranscription(capture);
    const copiedCapture = (await listMeetings()).find(row => row.uri === captureCopy);
    assert.equal(copiedCapture.recordedAt, timestamp);
    assert.ok(copiedCapture.createdAt > timestamp);
    assert.equal(copiedCapture.label, captured.label);
    assert.equal(captured.videoKind, undefined);
    const camera = new Blob(['camera'], { type: 'video/webm' });
    const screen = new Blob(['screen'], { type: 'video/webm' });
    const phone = await saveMeeting(`Recording-${timestamp}-phone.m4a`, content, 12000, timestamp, { camera });
    const dual = await saveMeeting(`Recording-${timestamp}-desktop.m4a`, content, 9000, timestamp, { camera, screen });
    const audioCopy = await copyMeetingForTranscription(dual);
    const library = await listMeetings();
    const row = uri => library.find(recording => recording.uri === uri);
    assert.equal(row(phone).label, 'Camera video');
    assert.equal(row(phone).videoKind, 'camera');
    assert.equal(row(dual).label, 'Screen + camera');
    assert.equal(row(dual).videoKind, 'screen-camera');
    assert.equal(row(dual).durationSeconds, 9);
    assert.equal(row(dual).recordedAt, timestamp);
    assert.equal(row(audioCopy).videoKind, undefined);
    assert.equal(row(audioCopy).label, captured.label);
    assert.equal(await readMeetingAudio(dual), content);

    // The detail action belongs to the first take. Joined media, hidden takes,
    // pending saves and any source recovery identity remain on the owner.
    const ownerName = dual.slice(recordingPrefix.length);
    const second = `Recording-${timestamp}-followup.m4a`;
    const staged = `Recording-${timestamp}-pending.m4a`;
    const owner = { ...rows.get(ownerName), durationMillis: 17000,
      timeline: { mode: 'screen-camera', takes: [
        { id: ownerName, durationMs: 9000, recordedAt: timestamp },
        { id: second, durationMs: 8000, recordedAt: timestamp + 86400000 },
      ] }, joined: { content: new Blob(['all sessions']), videos: { camera, screen } },
      pending: { expected: second, take: { name: staged, content } }, audioRecoveryFor: 'prior-source' };
    rows.set(ownerName, owner);
    rows.set(second, { name: second, content, durationMillis: 8000, parent: ownerName });
    const independent = await copyMeetingForTranscription(dual);
    const independentName = independent.slice(recordingPrefix.length);
    assert.deepEqual(Object.keys(rows.get(independentName)).sort(),
      ['content', 'durationMillis', 'label', 'name', 'recordedAt']);
    assert.equal(rows.get(independentName).durationMillis, 9000);
    assert.notEqual(rows.get(independentName).content, content);
    assert.deepEqual(await rows.get(independentName).content.arrayBuffer(), await content.arrayBuffer());
    assert.equal(rows.get(ownerName), owner);
    assert.equal(rows.get(second).parent, ownerName);
    const later = await copyMeetingForTranscription(recordingPrefix + second, undefined, dual);
    assert.equal(rows.get(later.slice(recordingPrefix.length)).durationMillis, 8000);
    assert.equal(rows.get(later.slice(recordingPrefix.length)).parent, undefined);
    await assert.rejects(() => copyMeetingForTranscription(recordingPrefix + second, undefined, phone), /does not belong/);

    const { openMedia } = await import('./meetingTransfer.web.ts');
    const webScope = (owner, id = owner) => ({ owner, id, handoff: start => start() });
    const first = await openMedia({ uri: dual, web: webScope(ownerName) });
    assert.deepEqual(first.assets.map(a => a.blob), [screen, camera, content]);
    assert.equal(first.assets.at(-1).blob, content);
    await assert.rejects(() => openMedia({ uri: dual }), /Unknown session/);
    await assert.rejects(() => openMedia({ uri: dual, web: webScope(ownerName, second) }), /Unknown session/);
    await assert.rejects(() => openMedia({ uri: recordingPrefix + second, web: webScope(name, second) }), /does not belong/);
    const imported = `Import-${timestamp}-edited.m4a`;
    const uri = recordingPrefix + imported;
    const original = new Blob(['original video'], { type: 'video/mp4' });
    const source = { name: imported, content, videos: { camera: original }, label: 'edited.mp4' };
    rows.set(imported, source);
    const count = rows.size;
    await assert.rejects(() => copyMeetingForTranscription(uri), /Prepare audio for export/);
    await assert.rejects(() => readMeetingAudio(uri), /Prepare audio for export/);
    const stale = await openMedia({ uri, web: webScope(imported) });
    assert.equal(rows.size, count);
    assert.equal(rows.get(imported), source);
    assert.equal(stale.recording.size, 0);
    assert.equal(await stale.recording.text(), '');
    assert.deepEqual(stale.assets.map(asset => [asset.kind, asset.blob]), [['camera', original]]);

    const derivativeKey = importedAudioKey(imported);
    const derived = new Blob(['verified audio'], {type:'audio/mp4'});
    rows.set(derivativeKey, { name: derivativeKey, content: derived, audioEditPolicy: 1 });
    const checked = await openMedia({ uri, web: webScope(imported) });
    assert.equal(rows.get(imported), source);
    assert.equal(checked.recording.size, derived.size);
    assert.equal(await checked.recording.text(), 'verified audio');
    assert.ok(!checked.recording.parentDirectory.list().some(file => file.name === derivativeKey));
    assert.throws(() => new checked.recording.constructor(checked.recording.parentDirectory, derivativeKey), /Unknown local recording/);
    assert.ok(derivativeKey > imported + '.' && derivativeKey < imported + '.\uffff');
    assert.equal((await listMeetings()).some(recording => recording.uri.endsWith(derivativeKey)), false);
    assert.deepEqual(checked.assets.map(asset => [asset.kind, asset.blob]), [['camera', original], ['audio', derived]]);
    const checkedCopy = await copyMeetingForTranscription(uri);
    const checkedAudio = await readMeetingAudio(checkedCopy);
    assert.notEqual(checkedAudio, derived);
    assert.deepEqual(await checkedAudio.arrayBuffer(), await derived.arrayBuffer());
    rows.delete(derivativeKey);
    rows.set(imported, { ...source, audioEditPolicy: 1 });
    assert.equal(await readMeetingAudio(uri), content); // prior verified rows are still recognized
    rows.set(imported, { ...source, videos: { camera } });
    assert.equal(await readMeetingAudio(uri), content); // existing WebM does not require the AAC marker
  } finally {
    hooks.deregister();
    delete globalThis.recorderLibraryTestStore;
    if (oldRange === undefined) delete globalThis.IDBKeyRange;
    else globalThis.IDBKeyRange = oldRange;
  }
});

function track(kind, displaySurface = 'browser') {
  return Object.assign(new EventTarget(), { kind, readyState:'live', label: kind,
    stop() { this.readyState = 'ended'; }, getSettings() { return {displaySurface}; } });
}
class Stream {
  constructor(tracks) { this.tracks = tracks; }
  getAudioTracks() { return this.tracks.filter(t => t.kind === 'audio'); }
  getVideoTracks() { return this.tracks.filter(t => t.kind === 'video'); }
  getTracks() { return this.tracks; }
}
function browser(t, mediaDevices) {
  const fakeEncoder = class {
    static isTypeSupported() { return true; }
    constructor(stream, options) {
      assert.deepEqual(stream.getTracks().map(t => t.kind), ['audio']);
      this.mimeType = options.mimeType;
    }
    start() { this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      queueMicrotask(() => {
        this.ondataavailable({data:new Blob(['synthetic'])});
        this.onstop();
      });
    }
  };
  const globals = {
    navigator: { mediaDevices }, window:{isSecureContext:true}, MediaRecorder:fakeEncoder, MediaStream:Stream,
    AudioContext:class {
      state = 'running'; async resume() {} async close() { this.state = 'closed'; }
      createMediaStreamDestination() { return {stream:new Stream([track('audio')])}; }
      createGain() { return {gain:{},connect(){}}; }
      createMediaStreamSource() { return {connect(){}}; }
    },
  };
  for (const [name,value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis,name);
    Object.defineProperty(globalThis,name,{ value, configurable:true });
    t.after(() => previous ? Object.defineProperty(globalThis,name,previous) : delete globalThis[name]);
  }
}
test('microphone-only browsers explain that meeting audio is unavailable before capture', t => {
  browser(t,{getUserMedia(){}});
  assert.equal(meetingCaptureSupported(),false);
});
test('the picker prefers entire screen and system audio, and recording releases the picture', async t => {
  const video = track('video', 'monitor');
  const output = track('audio');
  const mic = track('audio');
  let requestedOptions;
  browser(t, {
    async getDisplayMedia(options) {
      requestedOptions = options;
      return new Stream([video, output]);
    },
    async getUserMedia() {
      assert.equal(video.readyState, 'ended');
      return new Stream([mic]);
    },
  });
  let finish;
  const finished = new Promise(resolve => { finish = resolve; });
  const capture = await startMeetingCapture(new AbortController().signal, finish);
  capture.stop();
  assert.ok((await finished).blob.size > 0);
  assert.equal(requestedOptions.video.displaySurface, 'monitor');
  assert.equal(requestedOptions.systemAudio, 'include');
  assert.equal(requestedOptions.audioSelection, 'preferred');
  assert.match(capture.label, /^Screen audio \+ /);
});
test('a chosen tab and headset microphone reach the real media request constraints', async t => {
  const output = track('audio');
  const mic = track('audio');
  let displayOptions;
  let micOptions;
  browser(t, {
    async getDisplayMedia(options) {
      displayOptions = options;
      return new Stream([track('video'), output]);
    },
    async getUserMedia(options) {
      micOptions = options;
      return new Stream([mic]);
    },
  });
  const finished = Promise.withResolvers();
  const capture = await startMeetingCapture(new AbortController().signal, finished.resolve, {
    surface: 'browser', microphoneId: 'chosen-headset',
  });
  capture.stop();
  await finished.promise;
  assert.equal(displayOptions.video.displaySurface, 'browser');
  assert.deepEqual(micOptions, {
    video: false, audio: { echoCancellation: true, deviceId: { exact: 'chosen-headset' } },
  });
});
test('a disconnected selected mic does not fall back during capture and releases shared audio', async t => {
  const output = track('audio');
  let requests = 0;
  browser(t, {
    async getDisplayMedia() { return new Stream([track('video'), output]); },
    async getUserMedia() {
      requests++;
      throw new DOMException('Input disconnected', 'NotFoundError');
    },
  });
  await assert.rejects(
    startMeetingCapture(new AbortController().signal, assert.fail, { microphoneId: 'chosen-headset' }),
    /selected microphone is unavailable/,
  );
  assert.equal(requests, 1);
  assert.equal(output.readyState, 'ended');
});
test('cancelling sharing never opens the microphone', async t => {
  let mic = 0;
  browser(t,{async getDisplayMedia(){throw new Error('cancel');},getUserMedia(){mic++;}});
  await assert.rejects(startMeetingCapture(new AbortController().signal,assert.fail), /sharing did not start/);
  assert.equal(mic,0);
});
test('a selected surface without sound releases the display and leaves the microphone closed', async t => {
  const video = track('video'); let mic = 0;
  browser(t,{async getDisplayMedia(){return new Stream([video]);},getUserMedia(){mic++;}});
  await assert.rejects(startMeetingCapture(new AbortController().signal,assert.fail), /no meeting audio/);
  assert.equal(video.readyState,'ended'); assert.equal(mic,0);
});
test('denied microphone releases shared audio and display', async t => {
  const video=track('video'), output=track('audio');
  browser(t,{async getDisplayMedia(){return new Stream([video, output]);},async getUserMedia(){throw new Error('denied');}});
  await assert.rejects(startMeetingCapture(new AbortController().signal,assert.fail),/Microphone access/);
  assert.deepEqual([video.readyState, output.readyState],['ended','ended']);
});
test('leaving while the microphone prompt is open releases even a late grant', async t => {
  const video=track('video'), output=track('audio'), mic=track('audio'), controller=new AbortController();
  let grant;
  browser(t,{async getDisplayMedia(){return new Stream([video,output]);},getUserMedia(){return new Promise(r=>{grant=r;});}});
  const attempt=startMeetingCapture(controller.signal,assert.fail);
  await new Promise(r=>setImmediate(r)); controller.abort();
  assert.equal(output.readyState,'ended'); grant(new Stream([mic]));
  await assert.rejects(attempt,/Sharing ended/); assert.equal(mic.readyState,'ended');
});
test('ending shared audio saves the captured portion once and releases both sources', async t => {
  const video=track('video'), output=track('audio'), mic=track('audio'), results=[];
  browser(t,{async getDisplayMedia(){return new Stream([video,output]);},async getUserMedia(constraints){
    assert.equal(constraints.video,false);
    assert.equal(constraints.audio.deviceId, undefined);
    return new Stream([mic]); }});
  const session=await startMeetingCapture(new AbortController().signal, result=>results.push(result));
  assert.equal(video.readyState,'ended'); output.dispatchEvent(new Event('ended')); session.stop();
  await new Promise(r=>setImmediate(r));
  assert.equal(results.length,1);assert.ok(results[0].blob.size>0);
  assert.match(results[0].interruption,/sharing ended/);assert.equal(mic.readyState,'ended');
});
const device = (kind, deviceId, label) => ({ kind, deviceId, label });

test('lists named headset inputs and reports the browser defaults independently', () => {
  assert.deepEqual(captureDevices([
    device('audioinput', 'default', 'Default - Wireless Headset'),
    device('audioinput', 'communications', 'Communications - Wireless Headset'),
    device('audioinput', 'wireless', 'Wireless Headset'),
    device('audioinput', 'wired-mic', 'External Microphone'),
    device('audiooutput', 'default', 'Default - Wired Headphones'),
    device('audiooutput', 'wired', 'Wired Headphones'),
    device('videoinput', 'camera', 'Camera'),
    device('audioinput', 'wireless', 'Wireless Headset'),
  ]), {
    microphones: [
      { id: 'wireless', label: 'Wireless Headset' },
      { id: 'wired-mic', label: 'External Microphone' },
    ],
    defaultInputLabel: 'Wireless Headset',
    defaultOutputLabel: 'Wired Headphones',
  });
});

test('unavailable labels and output-only earphones do not appear as selectable microphones', () => {
  assert.deepEqual(captureDevices([
    device('audioinput', '', ''),
    device('audiooutput', 'default', 'Wired Headphones'),
  ]), { microphones: [], defaultInputLabel: '', defaultOutputLabel: 'Wired Headphones' });
});
