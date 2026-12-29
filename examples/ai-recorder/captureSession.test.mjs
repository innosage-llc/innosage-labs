import test from 'node:test';
import assert from 'node:assert/strict';
import { CaptureSession } from './captureSession.ts';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
const flush=()=>new Promise(r=>setImmediate(r));
function fixture(overrides={}) {
  const calls=[];let listener;let status={isRecording:false};
  const recorder={id:'one',addListener(name,fn){assert.equal(name,'recordingStatusUpdate');listener=fn;return{remove(){calls.push('removeCompletion');}};},
    async prepareToRecordAsync(){calls.push('prepare');},record(){calls.push('record');status={isRecording:true};},
    async stop(){calls.push('stop');status={isRecording:false};},getStatus(){return status;},release(){calls.push('release');}};
  const dependencies={recorder,microphone:async()=>{calls.push('microphone');return{granted:true,canAskAgain:true};},notification:async()=>{calls.push('notification');},audioMode:async()=>{calls.push('audioMode');},save:async url=>{calls.push('save:'+url);return 'saved:'+url;},permissionMessage:again=>again?'ask for microphone':'enable microphone in Settings',savedMessage:'Saved on this device',...overrides};
  const session=new CaptureSession(dependencies);
  session.bindPlayback(() => calls.push('pause'));
  return {session,recorder,dependencies,calls,pause:()=>calls.push('pause'),finish:url=>listener({isFinished:true,hasError:false,url}),emit:status=>listener(status)};
}
function enrollment(overrides = {}) {
  return { isCurrent: () => true, forDuration: 29.5,
    prepare: recorder => recorder.prepareToRecordAsync(), finished() {}, ...overrides };
}
test('an enrollment take returns its exact temporary URI without publishing a Library save', async () => {
  const f = fixture();
  const options = [];
  const takes = [];
  f.recorder.record = (...args) => options.push(args);
  await f.session.start(enrollment({ finished: uri => takes.push(uri) }));
  f.finish('file:///cache/Audio/Enrollment-first.m4a');
  f.finish('file:///cache/Audio/Enrollment-first.m4a');
  await flush();
  assert.deepEqual(takes, ['file:///cache/Audio/Enrollment-first.m4a']);
  assert.equal(f.session.getSnapshot().saveVersion, 0);
  assert.equal(f.session.getSnapshot().savedUri, undefined);
  assert.ok(!f.calls.some(entry => entry.startsWith('save:')));
  await f.session.start();
  f.finish('ordinary'); await flush();
  assert.deepEqual(options, [[{ forDuration: 29.5 }], []]);
  assert.equal(f.session.getSnapshot().savedUri, 'saved:ordinary');
  assert.equal(f.session.getSnapshot().saveVersion, 1);
});
test('leaving the enrollment form during preparation cannot start or publish a detached recording', async () => {
  let current = true;
  const f = fixture();
  await f.session.start(enrollment({ isCurrent: () => current, prepare: async () => { current = false; } }));
  f.finish('cancelled'); await flush();
  assert.equal(f.session.getSnapshot().phase, 'idle');
  assert.ok(f.calls.includes('stop'));
  assert.ok(!f.calls.includes('record'));
  assert.ok(!f.calls.some(entry => entry.startsWith('save:')));
});
test('leaving during a microphone prompt cancels the pending enrollment capture', async () => {
  const permission = deferred();
  const f = fixture({ microphone: () => permission.promise });
  let current = true;
  const starting = f.session.start(enrollment({ isCurrent: () => current }));
  current = false;
  permission.resolve({ granted: true, canAskAgain: true });
  await starting;
  assert.equal(f.session.getSnapshot().phase, 'idle');
  assert.deepEqual(f.calls, []);
});
test('screen unsubscribe/remount keeps the recorder and completion owner',async()=>{
  const f=fixture();let first=0,second=0;const detach=f.session.subscribe(()=>first++);await f.session.start();const prior=first;detach();f.session.subscribe(()=>second++);
  assert.equal(f.session.recorder,f.recorder);assert.equal(f.session.getSnapshot().phase,'recording');f.finish('one');await flush();
  assert.equal(first,prior);assert(second>0);assert.equal(f.session.getSnapshot().savedUri,'saved:one');assert(!f.calls.includes('release'));assert(!f.calls.includes('removeCompletion'));
});
test('remount during a pending permission request cannot issue another Start',async()=>{
  const gate=deferred();let permissions=0;const f=fixture({microphone:()=>{permissions++;return gate.promise;}});const start=f.session.start();f.session.subscribe(()=>{})();
  assert.equal(f.session.getSnapshot().phase,'starting');await f.session.start();assert.equal(permissions,1);gate.resolve({granted:true,canAskAgain:true});await start;assert.equal(f.calls.filter(x=>x==='record').length,1);
});
test('completion without a screen and remount during save preserve one save and its Library URI',async()=>{
  const gate=deferred();let saves=0;const f=fixture({save:()=>{saves++;return gate.promise;}});await f.session.start();f.session.subscribe(()=>{})();f.finish('one');f.finish('one');
  assert.equal(saves,1);assert.equal(f.session.getSnapshot().phase,'saving');await f.session.start();assert.equal(f.calls.filter(x=>x==='record').length,1);gate.resolve('saved:one');await flush();
  assert.deepEqual(f.session.getSnapshot(),{phase:'idle',message:'Saved on this device',saveVersion:1,savedUri:'saved:one'});f.finish('one');await flush();assert.equal(saves,1);
});
test('pending Stop survives screen replacement and rejects duplicate Stop/Start',async()=>{
  const gate=deferred();const f=fixture();f.recorder.stop=()=>{f.calls.push('stop');return gate.promise;};await f.session.start();const stopping=f.session.stop();f.session.subscribe(()=>{})();await f.session.stop();await f.session.start();
  assert.equal(f.calls.filter(x=>x==='stop').length,1);assert.equal(f.calls.filter(x=>x==='record').length,1);gate.resolve();await stopping;f.finish('one');await flush();assert.equal(f.session.getSnapshot().phase,'idle');
});
for(const canAskAgain of [true,false])test(`denial retains microphone contract ${canAskAgain}`,async()=>{
  const f=fixture({microphone:async()=>({granted:false,canAskAgain})});await f.session.start();assert.equal(f.session.getSnapshot().phase,'idle');assert.match(f.session.getSnapshot().message,canAskAgain?/ask/:/Settings/);assert.deepEqual(f.calls,[]);
});
for(const stage of ['microphone','notification','pause','audioMode','prepare','record'])test(`failure at ${stage} has no reset or retry`,async()=>{
  const f=fixture();const fail=()=>{throw Error(stage);};if(stage==='prepare')f.recorder.prepareToRecordAsync=fail;else if(stage==='record')f.recorder.record=fail;else if(stage!=='pause')f.dependencies[stage]=fail;
  if(stage==='pause')f.session.bindPlayback(fail);
  await f.session.start();assert.equal(f.session.getSnapshot().phase,'idle');assert.match(f.session.getSnapshot().message,/Could not start/);assert(!f.calls.includes('stop'));assert(!f.calls.includes('release'));assert(f.calls.filter(x=>x==='record').length<=1);
});
test('startup call order retains awaited stages and synchronous record',async()=>{const f=fixture();await f.session.start();assert.deepEqual(f.calls,['microphone','notification','pause','audioMode','prepare','record']);});
for(const isRecording of [true,false])test(`Stop error follows actual native recording status ${isRecording}`,async()=>{
  const f=fixture();await f.session.start();f.recorder.stop=async()=>{throw Error('stop');};f.recorder.getStatus=()=>({isRecording});await f.session.stop();assert.equal(f.session.getSnapshot().phase,isRecording?'recording':'idle');assert.match(f.session.getSnapshot().message,/Could not stop/);
});
test('save failure and native error do not fabricate a saved URI',async()=>{
  for(const nativeError of [false,true]){let saves=0;const f=fixture({save:async()=>{saves++;throw Error('unavailable');}});await f.session.start();f.emit({isFinished:true,hasError:nativeError,url:'one'});await flush();assert.equal(saves,nativeError?0:1);assert.equal(f.session.getSnapshot().phase,'idle');assert.equal(f.session.getSnapshot().savedUri,undefined);assert.match(f.session.getSnapshot().message,/Could not save/);}
});
test('inactive/duplicate completion cannot save; a distinct later capture can',async()=>{
  const f=fixture();f.finish('old');await flush();assert(!f.calls.some(x=>x.startsWith('save:')));await f.session.start();f.finish('one');await flush();await f.session.start();f.finish('two');await flush();assert.deepEqual(f.calls.filter(x=>x.startsWith('save:')),['save:one','save:two']);assert.equal(f.session.getSnapshot().saveVersion,2);
});
for(const pending of ['microphone','notification']) test(`pending ${pending} resolves against the new player, never disposed old player`,async()=>{
  const gate=deferred();const f=fixture({[pending]:()=>gate.promise});let oldCalls=0,newCalls=0,disposed=false;
  const oldDetach=f.session.bindPlayback(()=>{oldCalls++;if(disposed)throw Error('old player released');});
  const start=f.session.start();if(pending==='notification')await flush();
  oldDetach();disposed=true;f.session.bindPlayback(()=>newCalls++);
  gate.resolve({granted:true,canAskAgain:true});await start;
  assert.equal(oldCalls,0);assert.equal(newCalls,1);assert.equal(f.session.getSnapshot().phase,'recording');
  assert.equal(f.calls.filter(x=>x==='prepare').length,1);assert.equal(f.calls.filter(x=>x==='record').length,1);
});
for(const pending of ['microphone','notification'])test(`pending ${pending} with no attached playback binding skips disposed player`,async()=>{
  const gate=deferred();const f=fixture({[pending]:()=>gate.promise});const detach=f.session.bindPlayback(()=>{throw Error('disposed player');});const start=f.session.start();if(pending==='notification')await flush();detach();
  gate.resolve({granted:true,canAskAgain:true});await start;assert.equal(f.session.getSnapshot().phase,'recording');assert.equal(f.calls.filter(x=>x==='record').length,1);
});
test('overlapping surfaces: old cleanup cannot remove a newer player binding',async()=>{
  const f=fixture();let old=0,current=0;const detachOld=f.session.bindPlayback(()=>old++);f.session.bindPlayback(()=>current++);detachOld();await f.session.start();assert.equal(old,0);assert.equal(current,1);
});
test('an actually active player error remains a startup failure before audio preparation',async()=>{
  const f=fixture();let pauses=0;f.session.bindPlayback(()=>{pauses++;throw Error('active playback failure');});await f.session.start();assert.equal(pauses,1);assert.equal(f.session.getSnapshot().phase,'idle');assert.match(f.session.getSnapshot().message,/Could not start/);assert(!f.calls.includes('prepare'));assert(!f.calls.includes('record'));
});
test('permission denial never pauses the registered playing player',async()=>{
  const f=fixture({microphone:async()=>({granted:false,canAskAgain:false})});let pauses=0;f.session.bindPlayback(()=>pauses++);await f.session.start();assert.equal(pauses,0);assert(!f.calls.includes('notification'));
});

test('screen integration binds current playback in a layout lifetime and starts without retaining a player closure', async()=>{
  const { readFile }=await import('node:fs/promises');
  const ts=(await import('typescript')).default;
  const source=await readFile(new URL('./App.tsx',import.meta.url),'utf8');
  const ast=ts.createSourceFile('App.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
  const layoutBindings=[],starts=[];
  function walk(node){
    if(ts.isCallExpression(node)&&node.expression.getText(ast)==='useLayoutEffect'&&node.arguments[0]?.getText(ast).includes('session.bindPlayback'))layoutBindings.push(node);
    if(ts.isCallExpression(node)&&node.expression.getText(ast)==='session.start')starts.push(node);
    ts.forEachChild(node,walk);
  }
  walk(ast);assert.equal(layoutBindings.length,1);assert.equal(layoutBindings[0].arguments[0].body.expression.getText(ast),'session.bindPlayback');
  assert.equal(layoutBindings[0].arguments[0].body.arguments[0].body.expression.getText(ast),'player.pause');
  assert.equal(layoutBindings[0].arguments[1].getText(ast),'[session, player]');assert.equal(starts.length,1);assert.equal(starts[0].arguments.length,0);
});

test('a continuation cannot start after losing focus and a retry retains its private filename', async () => {
  const names = [];
  const f = fixture({prepare: async name => {names.push(name);}});
  await f.session.startContinuation('Recording-lost', () => false);
  assert.equal(f.session.getSnapshot().phase, 'idle');
  assert.deepEqual(names, []);
  assert(!f.calls.includes('record'));
  await f.session.startContinuation('Recording-safe', () => true);
  assert.deepEqual(names, ['Recording-safe']);
  assert.equal(f.session.getSnapshot().phase, 'recording');
});

test('startup recovery locks capture until it settles and runs once per owner', async () => {
  const gate=deferred();let recoveries=0,prepares=0;
  const f=fixture({recover:()=>{recoveries++;return gate.promise;},prepare:async()=>{prepares++;}});
  assert.equal(f.session.getSnapshot().phase,'starting');
  await f.session.start();assert.equal(prepares,0);assert.equal(recoveries,1);
  gate.resolve();await f.session.ready;assert.equal(f.session.getSnapshot().phase,'idle');
  await f.session.start();assert.equal(prepares,1);assert.equal(recoveries,1);
  assert(!f.calls.includes('prepare'));
});
test('recovery failure retains a retry message without fabricating Saved', async () => {
  const f=fixture({recover:async()=>{throw Error('storage unavailable');}});
  await f.session.ready;
  assert.equal(f.session.getSnapshot().savedUri,undefined);
  assert.equal(f.session.getSnapshot().saveVersion,0);
  assert.match(f.session.getSnapshot().message,/Reopen the app to retry/);
});
test('persistent preparation failure cannot start or report a saved recording', async () => {
  const f=fixture({prepare:async()=>{throw Error('storage unavailable');}});
  await f.session.start();assert(!f.calls.includes('record'));
  assert.equal(f.session.getSnapshot().savedUri,undefined);
  assert.equal(f.session.getSnapshot().phase,'idle');
});

// Exercise the real owner/adapter through the installed SDK option normalizer:
// prepare accepts nested public options, unlike the recorder's native constructor.
function load(path, modules = {}) {
    const source = readFileSync(new URL(path, import.meta.url), 'utf8');
    const code = ts.transpileModule(source, {compilerOptions:{module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022}}).outputText;
    const module = {exports:{}};
    new Function('require', 'module', 'exports', code)(name => {
      assert.ok(name in modules, `unexpected dependency ${name}`);return modules[name];
    }, module, module.exports);
    return module.exports;
  }
test('persistent Android preparation retains the SDK AAC preset across normalization', async () => {

  const Platform = {OS:'android'};
  const {RecordingPresets} = load('./node_modules/expo-audio/src/RecordingConstants.ts');
  const {createRecordingOptions} = load('./node_modules/expo-audio/src/utils/options.ts', {expo:{Platform}});
  let prepared;
  class Recorder {
    addListener(){return {remove(){}};}
    async prepareToRecordAsync(options){prepared=createRecordingOptions(options);}
    record(){}
  }
  const native = {recoverFinalizedRecordings:async()=>[],commitFinalizedRecording:async uri=>uri};
  const adapter = load('./finalizedCapture.android.ts', {
    'expo-file-system': {}, // Used only when deleting a finalized capture.
    expo:{requireNativeModule:()=>native},'expo-crypto':{randomUUID:()=> '12345678-1234-1234-1234-123456789abc'},
  });
  const owner = load('./captureOwner.ts', {
    'react-native':{Platform:{...Platform,Version:35}, PermissionsAndroid:{
      PERMISSIONS:{POST_NOTIFICATIONS:'notifications'},check:async()=>true}},'./finalizedCapture':adapter,
    'expo-audio':{AudioModule:{AudioRecorder:Recorder},RecordingPresets,
      getRecordingPermissionsAsync:async()=>({granted:true}),
      requestRecordingPermissionsAsync:async()=>assert.fail('duplicate microphone prompt'),
      requestNotificationPermissionsAsync:async()=>assert.fail('duplicate notification prompt'),setAudioModeAsync:async()=>{}},
    'expo-file-system':{},'./captureSession':{CaptureSession},
    './audioShareFilename':load('./audioShareFilename.ts'),
    './ui/recordFeedback':{microphonePermissionMessage:()=>'',recordingSavedMessage:'Saved'},
  });
  const session=owner.getCaptureSession();await session.ready;await session.start();
  assert.equal(prepared.audioEncoder,'aac');assert.equal(prepared.outputFormat,'mpeg4');
  assert.equal(prepared.sampleRate,RecordingPresets.HIGH_QUALITY.sampleRate);
  assert.equal(prepared.directory,'document');assert.match(prepared.fileName,/^Recording-[0-9]+-12345678-/);
});

test('ordinary iPhone capture clears the preceding enrollment filename', async () => {
  const preset = { sampleRate: 44100, ios: { extension: '.m4a' } };
  let retained, completion;
  class Recorder {
    addListener(_event, fn) { completion = fn; return { remove() {} }; }
    async prepareToRecordAsync(options) { retained = options ?? retained; }
    record() {}
    async stop() { completion({ isFinished: true, hasError: false, url: retained.fileName ?? 'regular.m4a' }); }
    getStatus() { return { isRecording: true }; }
  }
  const owner = load('./captureOwner.ts', {
    'react-native': { Platform: { OS: 'ios' } }, './finalizedCapture': { getFinalizedCapture: () => undefined },
    'expo-audio': { AudioModule: { AudioRecorder: Recorder }, RecordingPresets: { HIGH_QUALITY: preset },
      getRecordingPermissionsAsync: async () => ({ granted: true }), setAudioModeAsync: async () => {} },
    'expo-file-system': {}, './captureSession': { CaptureSession },
    './audioShareFilename': load('./audioShareFilename.ts'),
    './ui/recordFeedback': { microphonePermissionMessage: () => '', recordingSavedMessage: 'Saved' },
  });
  const session = owner.getCaptureSession();
  await session.start(enrollment({prepare: recorder => recorder.prepareToRecordAsync({fileName:'Enrollment-1.m4a'})}));
  await session.stop();
  await session.start();
  assert.equal(retained, preset);
  assert.equal(session.getSnapshot().phase, 'recording');
});

test('ordinary Stop prepares the recovery boundary before stopping the native recorder', async () => {
  const f = fixture();
  f.dependencies.beforeStop = () => { f.calls.push('journal'); };
  await f.session.start();
  await f.session.stop();
  assert.deepEqual(f.calls.slice(-2), ['journal', 'stop']);
});

test('capture-local metadata is available before recovery and a denied sidecar write leaves audio saved', async () => {
  const prepared = new Date(2026, 11, 3, 15, 37, 39).getTime();
  const recordedAt = prepared + 3000;
  const name = `Recording-${prepared}-12345678-1234-1234-1234-123456789abc.m4a`;
  const savedUri = 'file:///document/recordings/' + name;
  for (const failWrite of [false, true]) {
    const entries = new Map();
    let listener;
    class Directory {
      constructor(parent, leaf) { this.uri = leaf ? parent.uri + '/' + leaf : parent; }
      create() {}
    }
    class File {
      constructor(parent, leaf) { this.uri = leaf ? parent.uri + '/' + leaf : parent; }
      get name() { return this.uri.split('/').at(-1); }
      get parentDirectory() { return new Directory(this.uri.slice(0, this.uri.lastIndexOf('/'))); }
      get exists() { return entries.has(this.uri); }
      textSync() { return entries.get(this.uri); }
      writeSync(value) {
        if (failWrite) throw Error('metadata unavailable');
        entries.set(this.uri, value);
      }
      moveSync(destination) {
        entries.set(destination.uri, entries.get(this.uri));
        entries.delete(this.uri);
      }
    }
    class Recorder {
      uri = 'file:///document/Audio/' + name;
      addListener(_, callback) { listener = callback; return { remove() {} }; }
      record() {}
      async stop() { listener({ isFinished: true, hasError: false, url: this.uri }); }
    }
    const adapter = {
      recover: async () => {},
      prepare: async () => {},
      save: async () => { entries.set(savedUri, 'audio'); return savedUri; },
    };
    const owner = load('./captureOwner.ts', {
      'react-native': { Platform: { OS: 'android', Version: 32 } },
      './finalizedCapture': { getFinalizedCapture: () => adapter },
      'expo-audio': { AudioModule: { AudioRecorder: Recorder }, RecordingPresets: { HIGH_QUALITY: {} },
        getRecordingPermissionsAsync: async () => ({ granted: false }),
        requestRecordingPermissionsAsync: async () => ({ granted: true }), requestNotificationPermissionsAsync: async () => {},
        setAudioModeAsync: async () => {} },
      'expo-file-system': { Directory, File, Paths: { document: new Directory('file:///document') } },
      './captureSession': { CaptureSession },
      './audioShareFilename': load('./audioShareFilename.ts'),
      './ui/recordFeedback': { microphonePermissionMessage: () => '', recordingSavedMessage: 'Saved' },
    });
    const originalNow = Date.now;
    Date.now = () => recordedAt;
    const session = owner.getCaptureSession();
    try {
      await session.ready;
      await session.start();
    } finally {
      Date.now = originalNow;
    }
    assert.deepEqual(owner.readCaptureMetadata(new File(savedUri)), failWrite ? undefined : {
      filename: '20261203-153742.m4a', recordedAt,
    });
    await session.stop();
    await flush();
    assert.equal(session.getSnapshot().savedUri, savedUri);
    assert.equal(entries.get(savedUri), 'audio');
  }
});

test('journal failure cannot leave the microphone recording after Stop', async () => {
  const f = fixture();
  f.dependencies.beforeStop = () => { throw Error('storage unavailable'); };
  await f.session.start();
  await f.session.stop();
  assert.ok(f.calls.includes('stop'));
  assert.equal(f.session.getSnapshot().phase, 'saving');
});

test('iPhone recovery publishes only journaled, playable audio and is idempotent', async () => {
  const entries = new Map();
  const directories = new Set();
  class Entry {
    constructor(parent, name) { this.uri = name === undefined ? parent : parent.uri + '/' + name; }
    get name() { return this.uri.split('/').at(-1); }
  }
  class File extends Entry {
    get exists() { return entries.has(this.uri); }
    get size() { return this.exists ? 100 : 0; }
    create() { entries.set(this.uri, 0); }
    delete() { entries.delete(this.uri); }
    async move(destination) {
      assert.equal(destination.exists, false);
      entries.set(destination.uri, entries.get(this.uri));
      this.delete();
    }
  }
  class Directory extends Entry {
    get exists() { return directories.has(this.uri); }
    create() { directories.add(this.uri); }
    list() {
      return [...entries.keys()]
        .filter(uri => uri.startsWith(this.uri + '/') && !uri.slice(this.uri.length + 1).includes('/'))
        .map(uri => new File(uri));
    }
  }
  const document = new Directory('file:///documents');
  const folder = new Directory(document, 'ExpoAudio');
  folder.create();
  const name = 'Recording-1796091960000-12345678-1234-1234-1234-123456789abc.m4a';
  const pending = new File(folder, name);
  const marker = new File(folder, name + '.stop-requested');
  const target = new File(new Directory(document, 'recordings'), name);
  const { forgetLocalCapture, getFinalizedCapture } = load('./finalizedCapture.ios.ts', {
    'expo-crypto': { randomUUID: () => '12345678-1234-1234-1234-123456789abc' },
    'expo-file-system': { File, Directory, Paths: { document } },
    'expo': { requireNativeModule: () => ({ pendingRecordingDurationMillis: async uri => entries.get(uri) }) },
  });
  const adapter = getFinalizedCapture({ uri: pending.uri });
  entries.set(pending.uri, 1000);
  await adapter.recover();
  assert.equal(target.exists, false);
  adapter.beforeStop();
  assert.equal(marker.exists, true);
  entries.set(pending.uri, 0);
  await assert.rejects(adapter.recover(), /Could not recover/);
  assert.equal(pending.exists, true);
  assert.equal(marker.exists, true);
  entries.set(pending.uri, 1000);
  await adapter.recover();
  assert.equal(pending.exists, false);
  assert.equal(marker.exists, false);
  assert.equal(target.exists, true);
  marker.create();
  await adapter.recover();
  assert.equal(marker.exists, false);
  assert.equal(entries.get(target.uri), 1000);
  marker.create();
  const unrelated = new File(folder, name.replace('1796091960000', '1796091961000'));
  unrelated.create();
  forgetLocalCapture(name);
  target.delete();
  await adapter.recover();
  assert.equal(marker.exists, false);
  assert.equal(unrelated.exists, true);
});

test('retrying a failed local audio commit uses the same finalized source exactly once', async () => {
  const gate = deferred();
  const retried = [];
  const f = fixture({ save: async () => { throw Error('disk temporarily full'); },
    retrySave: uri => { retried.push(uri); return gate.promise; } });
  await f.session.start();
  f.finish('same-finalized-audio.m4a');
  await flush();
  assert.equal(f.session.canRetrySave(), true);
  assert.equal(f.session.getSnapshot().saveVersion, 0);
  const attempt = f.session.retryLastSave();
  await f.session.retryLastSave();
  assert.deepEqual(retried, ['same-finalized-audio.m4a']);
  assert.equal(f.session.getSnapshot().phase, 'saving');
  gate.resolve('saved:one');
  await attempt;
  assert.equal(f.session.canRetrySave(), false);
  assert.equal(f.session.getSnapshot().saveVersion, 1);
  assert.equal(f.session.getSnapshot().savedUri, 'saved:one');
  assert.equal(f.calls.filter(call => call === 'record').length, 1);
});

test('Android Library consumes each ordinary or retried audio save once across screen replacement', async () => {
  const f = fixture({
    save: async url => {
      if (url === 'two') throw new Error('full');
      return 'saved:' + url;
    },
    retrySave: async url => 'saved:' + url,
  });
  const { session } = f;
  const claim = () => {
    const { saveVersion, savedUri } = session.getSnapshot();
    return session.claimAndroidLibrarySave(saveVersion, savedUri);
  };
  const detach = session.subscribe(() => {});
  await session.start();
  f.finish('one');
  await flush();
  assert.equal(session.claimAndroidLibrarySave(1, 'other'), false);
  assert.equal(session.hasAndroidLibrarySave(1, 'saved:one'), true);
  detach(); // unmount after requesting Library, before React commits
  const replace = session.subscribe(() => {});
  assert.equal(session.hasAndroidLibrarySave(1, 'saved:one'), true);
  assert.equal(claim(), true);
  replace();
  session.subscribe(() => {});
  assert.equal(claim(), false, 'do not replay the previous success after remount');
  await session.start();
  f.finish('two');
  await flush();
  assert.equal(session.canRetrySave(), true);
  assert.equal(claim(), false, 'failed saves never navigate');
  await session.retryLastSave();
  assert.equal(session.claimAndroidLibrarySave(1, 'saved:one'), false);
  assert.equal(session.hasAndroidLibrarySave(2, 'saved:two'), true);
  assert.equal(session.hasAndroidLibrarySave(2, 'saved:two'), true, 'an interrupted render leaves Retry pending');
  assert.equal(claim(), true, 'a replacement may handle an outstanding retry');
  assert.equal(claim(), false);
});
