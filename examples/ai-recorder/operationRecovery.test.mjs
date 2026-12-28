import test from 'node:test';
import assert from 'node:assert/strict';
import { ProServiceError, PRO_SOURCE_LIMIT, deniedSpeakerSetup, SpeakerReservationDenied } from './ProClient.ts';
import { NoTranscribedSpeech } from './transcriptCompletion.ts';
import { freeRecordingLimit, readFreeOperation } from './GatewayGuest.ts';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import ts from 'typescript';
import { KnownServiceFailure, readOperationWithDeadline, statusRecoveryMessage } from './operationRecovery.ts';
import { confirmRecoveryCopyUpload, localAudioRecoveryPolicy } from './localAudioRecoveryPolicy.ts';

test('legacy imported audio recovery distinguishes known reservations, ambiguous providers and terminal jobs', () => {
  const base = { unverified: true, loading: false, bound: true, openAI: false, earlierService: false,
    statusUnknown: false, terminal: false, complete: false, unsavedResult: false };
  const policy = patch => localAudioRecoveryPolicy({ ...base, ...patch });
  // Free and Pro use the same observed status contract. A stale RESERVED
  // read with an unknown current status does not clear the in-place hold.
  assert.deepEqual(policy({ state: 'RESERVED' }), { blocked: true, copy: 'reserved' });
  assert.deepEqual(policy({ state: 'RESERVED', statusUnknown: true }), { blocked: true });
  for (const state of ['UPLOADING', 'QUEUED', 'PROCESSING', undefined]) {
    assert.deepEqual(policy({ state }), { blocked: true });
  }
  assert.deepEqual(policy({ openAI: true }), { blocked: true, copy: 'unconfirmed' });
  assert.deepEqual(policy({ openAI: true, statusUnknown: true }), { blocked: true, copy: 'unconfirmed' });
  assert.deepEqual(policy({ openAI: true, unsavedResult: true }), { blocked: true });
  assert.deepEqual(policy({ openAI: true, bound: false }), { blocked: false });
  assert.deepEqual(policy({ earlierService: true, bound: false }), { blocked: true, copy: 'unconfirmed' });
  assert.deepEqual(policy({ terminal: true }), { blocked: false });
  assert.deepEqual(policy({ complete: true }), { blocked: false });
  assert.deepEqual(policy({ unverified: false, state: 'RESERVED' }), { blocked: true });
  assert(confirmRecoveryCopyUpload(true, undefined, false, false));
  assert(confirmRecoveryCopyUpload(true, 'new-copy-id', true, false));
  assert(confirmRecoveryCopyUpload(true, 'openai-copy-id', false, true));
  assert(!confirmRecoveryCopyUpload(true, 'confirmed-same-service-id', false, false));
  assert(!confirmRecoveryCopyUpload(false, undefined, false, true));
});

test('the deadline rejects a status read even if its transport ignores cancellation', async () => {
  const owner = new AbortController();
  let transportSignal;
  let release;
  try {
    await assert.rejects(readOperationWithDeadline(signal => {
      transportSignal = signal;
      return new Promise(resolve => { release = resolve; });
    }, owner.signal, 5), { name: 'TimeoutError' });
    assert.equal(owner.signal.aborted, false);
    assert.equal(transportSignal.aborted, true);
  } finally {
    release?.({ state: 'QUEUED' });
  }
});

test('owner cancellation releases a status read and does not start one for a closed screen', async () => {
  const owner = new AbortController();
  let transportSignal;
  const pending = readOperationWithDeadline(signal => {
    transportSignal = signal;
    return new Promise(() => {});
  }, owner.signal);
  await Promise.resolve();
  owner.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(transportSignal.aborted, true);
  await assert.rejects(readOperationWithDeadline(
    () => assert.fail('closed screen must not contact the service'), owner.signal,
  ), { name: 'AbortError' });
});

test('known access/service failures retain actionable messages; connection failures keep status uncertain', () => {
  const denied = new ProServiceError('Pro authorization is unavailable or expired. Check your API key.', 'authorization');
  assert.equal(statusRecoveryMessage(denied), denied.message);
  assert.equal(statusRecoveryMessage(new KnownServiceFailure('This recording exceeds the Free upload limit.')), 'This recording exceeds the Free upload limit.');
  assert.match(statusRecoveryMessage(new TypeError('Network request failed')), /status is still unknown/);
  assert.doesNotMatch(statusRecoveryMessage(denied), /offline/);
});

test('a completed same-operation read returns its result without cancelling its owner', async () => {
  const owner = new AbortController();
  const result = { state: 'COMPLETED', transcript: 'Synthetic fixture' };
  let reads = 0;
  assert.equal(await readOperationWithDeadline(async signal => { reads++; assert.equal(signal.aborted, false); return result; }, owner.signal), result);
  assert.equal(reads, 1);
  assert.equal(owner.signal.aborted, false);
});

test('status reads retain authorization guidance and treat speaker denial as terminal', async () => {
  // Exercise the real component handlers without mounting native React views.
  const component = await readFile(new URL('./Transcript.tsx', import.meta.url), 'utf8');
  const manual = component.slice(component.indexOf('async function checkOperationStatus() {'), component.indexOf('\n  async function submit() {'));
  const poll = component.slice(component.indexOf('async function poll() {'), component.indexOf('\n    void poll();'));
  const cases = [
    new ProServiceError('Pro authorization is unavailable or expired. Check your API key.', 'authorization'),
    new ProServiceError('Speaker identification is unavailable.', 'speaker_unavailable'),
  ];
  for (const denied of cases) {
    const state = { busy: false, message: '', unknown: false, job: undefined };
    const dependencies = {
      freeOperation: undefined, paidOperation: { id: 'synthetic-operation' },
      busy: false, submission: { current: null }, manualStatusCheck: { current: false }, active: true,
      owner: undefined, restoreLifetime: { current: undefined }, job: undefined, readStatus: () => ({ controller: new AbortController(), result: Promise.reject(denied) }), pending: new Set(), recoveryInProgress: { current: false },
      setCheckingStatus: value => { state.busy = value; },
      setMessage: value => { state.message = value; },
      setStatusUnknown: value => { state.unknown = value; },
      setJob: value => { state.job = value; },
      statusRecoveryMessage,
      speakerUnavailable: error => error.code === 'speaker_unavailable',
    };
    const bind = source => new Function(...Object.keys(dependencies), 'return (' + stripTypeScriptTypes(source) + ')')(...Object.values(dependencies));
    await bind(manual)();
    assert.equal(state.busy, false);
    assert.equal(state.message, denied.message);
    await bind(poll)();
    assert.equal(state.message, denied.message);
    assert.equal(state.unknown, denied.code === 'authorization');
    assert.deepEqual(state.job, denied.code === 'speaker_unavailable' ? { state: 'FAILED' } : undefined);
  }
});

test('a fired timer and a captured manual check cannot start reads after Back', async () => {
  const source = await readFile(new URL('./Transcript.tsx', import.meta.url), 'utf8');
  const poll = source.slice(source.indexOf('async function poll() {'),source.indexOf('\n    void poll();'));
  const manual = source.slice(source.indexOf('async function checkOperationStatus() {'),source.indexOf('\n  async function submit() {'));
  const owner = new AbortController();
  const deps = {active:true, owner, restoreLifetime:{current:owner}, recoveryInProgress:{current:false},
    freeOperation:undefined, paidOperation:{id:'synthetic'}, busy:false, submission:{current:null},
    manualStatusCheck:{current:false}, readStatus:()=>assert.fail('late read'), setCheckingStatus:()=>assert.fail('late setter')};
  const callbacks = new Function(...Object.keys(deps), stripTypeScriptTypes(poll + '\n' + manual) +
    ';return [poll,checkOperationStatus]')(...Object.values(deps));
  owner.abort();
  for (const invoke of callbacks) await invoke();
});

test('manual handoff feedback clears when automatic polling observes a different status', async () => {
  const component = await readFile(new URL('./Transcript.tsx', import.meta.url), 'utf8');
  const manual = component.slice(component.indexOf('async function checkOperationStatus() {'), component.indexOf('\n  async function submit() {'));
  const message = component.match(/const message = (!observedStatus[^;]+);/)[1];
  const visibleMessage = new Function('text', 'observedStatus', 'job', 'return ' + message);
  const handoff = { state: 'QUEUED', handoffUnconfirmed: true };
  let feedback;
  const deps = {
    freeOperation: undefined, paidOperation: { id: 'synthetic-operation' }, busy: false,
    submission: { current: null }, manualStatusCheck: { current: false },
    owner: undefined, restoreLifetime: { current: undefined }, job: undefined, readStatus: () => ({ controller: new AbortController(), result: Promise.resolve(handoff) }),
    setCheckingStatus() {}, setStatusUnknown() {},
    setMessage: (text, _tone, observation) => { feedback = [text, observation]; },
  };
  const check = new Function(...Object.keys(deps), 'return (' + stripTypeScriptTypes(manual) + ')')(...Object.values(deps));
  await check();
  assert.match(visibleMessage(...feedback, handoff), /cannot confirm the upload handoff/);
  for (const state of ['QUEUED', 'PROCESSING', 'COMPLETED']) {
    assert.equal(visibleMessage(...feedback, { state }), '');
  }
  assert.equal(visibleMessage('Could not save the revision.', undefined, { state: 'COMPLETED' }), 'Could not save the revision.');
});

test('remote cleanup neither delays completion nor replaces a saved-revision warning', async () => {
  const component = await readFile(new URL('./Transcript.tsx', import.meta.url), 'utf8');
  const finish = component.slice(component.indexOf('function cleanupCompleted('), component.indexOf('\n  async function request('));
  const read = component.slice(component.indexOf('function readStatus() {'), component.indexOf('\n  useEffect(() => {\n    if ((!freeOperation'));
  const serviceCleanup = Promise.withResolvers();
  const saved = { state: 'COMPLETED', transcript: 'Synthetic fixture.' };
  const order = [];
  const revisionWarning = 'The original is saved. Reopen this recording to recover its saved revision before editing.';
  let message;
  let cleanupRetryNeeded = false;
  const deps = {
    requireOriginalProSession: () => false, canAccessRecording: () => true, assertRecordingAvailable() {},
    freeOperation: undefined, paidOperation: { id: 'synthetic-operation' }, recording: { name: 'synthetic.m4a' },
    statusRead: { current: null }, restoreLifetime: { current: new AbortController() },
    fetchJob: async () => saved,
    persistResult: async result => { order.push('persist'); message = revisionWarning; return result; },
    clientForOperation: () => ({ cleanup: () => { order.push('cleanup'); return serviceCleanup.promise; } }),
    completedSpeakerOutcome: () => undefined,
    service: 'staging', snapshotHandoff: () => undefined, setHandoffSnapshot: () => {},
    setMessage: value => { message = value; },
    setCleanupRetryNeeded: value => { cleanupRetryNeeded = value; },
    readOperationWithDeadline: (request, signal) => readOperationWithDeadline(request, signal, 5),
  };
  const readStatus = new Function(...Object.keys(deps), stripTypeScriptTypes(finish + '\n' + read) + '\nreturn readStatus;')(...Object.values(deps));
  try {
    const result = await readStatus().result;
    assert.equal(result.state, 'COMPLETED');
    assert.equal(result.transcript, saved.transcript);
    assert.deepEqual(order, ['persist', 'cleanup']);
    assert.equal(cleanupRetryNeeded, false);
    serviceCleanup.reject(new Error('Synthetic cleanup failure'));
    await serviceCleanup.promise.catch(() => {});
    assert.equal(cleanupRetryNeeded, true);
    assert.equal(message, revisionWarning);
  } finally {
    serviceCleanup.resolve();
  }
});

test('manual completion leaves any saved-revision or cleanup warning visible', async () => {
  const component = await readFile(new URL('./Transcript.tsx', import.meta.url), 'utf8');
  const manual = component.slice(component.indexOf('async function checkOperationStatus() {'), component.indexOf('\n  async function submit() {'));
  for (const warning of ['Could not recover the saved revision.', 'Service cleanup will retry when reopened.']) {
    let message;
    let checking;
    let statusUnknown = true;
    const deps = {
      freeOperation: undefined, paidOperation: { id: 'synthetic-operation' }, busy: false,
      submission: { current: null }, manualStatusCheck: { current: false },
      owner: undefined, restoreLifetime: { current: undefined }, job: undefined, readStatus: () => ({
        controller: new AbortController(),
        result: Promise.resolve().then(() => {
          message = warning;
          return { state: 'COMPLETED' };
        }),
      }),
      setCheckingStatus: value => { checking = value; },
      setStatusUnknown: value => { statusUnknown = value; },
      setMessage: value => { message = value; },
    };
    const check = new Function(...Object.keys(deps), 'return (' + stripTypeScriptTypes(manual) + ')')(...Object.values(deps));
    await check();
    assert.equal(message, warning);
    assert.equal(checking, false);
    assert.equal(statusUnknown, false);
  }
});

test('opening Transcript reads local state and does not activate a guest', async () => {
  const component = await readFile(new URL('./Transcript.tsx', import.meta.url), 'utf8');
  const body = component.slice(component.indexOf('async function restore() {'), component.indexOf('\n    void restore().catch'));
  const planEligibility = component.match(/const canChangeInnoSagePlan = ([^;]+);/)[1];
  const canChangePlan = new Function('canUseFree', 'canChooseSpeakers', 'proAvailable', 'proDenied', `return ${planEligibility};`);
  const legacyId = '113e4567-e89b-42d3-a456-426614174000';
  const denied = { lane: 'pro', id: 'synthetic-pro-operation', workerURL: 'https://worker.test', authorizationDeniedBeforeUpload: true };
  for (const saved of [null, legacyId, JSON.stringify(denied)]) {
    const services = [];
    const restored = {};
    let hasProProfile;
    const dependencies = {
      active: true, lifetime: new AbortController(), android: false, canAccessRecording: () => true, committedResult: async () => undefined, operationKey: 'synthetic-operation-key',
      recording: { name: 'selected-recording.m4a' },
      readSavedTranscriptEdit: async () => ({ text: undefined }),
      SecureStore: { getItemAsync: async () => saved }, readFreeOperation, readNoSpeech: async () => undefined,
      selectedService: async () => 'production',
      assertServiceAllowed: service => assert.ok(['staging', 'production'].includes(service)),
      serviceForWorker: url => { assert.equal(url, denied.workerURL); return 'staging'; },
      clientForService: () => ({ profile: async () => undefined }), publicStore: false, stagingInterviewBridge: false, supportsPro: true,
      setService: service => services.push(service),
      setIdentifySpeakers() {}, setOperation() {}, setPaidOperation() {}, setFreeOperation() {},
      setUsePro() {}, setProAvailable: value => { hasProProfile = value; }, setServiceReady() {}, setStatusUnknown() {},
      setJob: job => { restored.job = job; },
      setProDenied: value => { restored.proDenied = value; },
      setMessage() {},
    };
    const restore = new Function(...Object.keys(dependencies), 'return (' + stripTypeScriptTypes(body) + ')')(...Object.values(dependencies));
    await restore();
    assert.deepEqual(services, [saved ? 'staging' : 'production']);
    const deniedBeforeTransfer = saved?.startsWith('{') === true;
    assert.deepEqual(restored, deniedBeforeTransfer ? { job: { state: 'FAILED' }, proDenied: true } : {});
    assert.equal(hasProProfile, false);
    assert.equal(canChangePlan(true, true, hasProProfile, restored.proDenied === true), deniedBeforeTransfer);
    assert.equal(canChangePlan(false, true, hasProProfile, restored.proDenied === true), false);
    assert.equal(canChangePlan(true, false, hasProProfile, restored.proDenied === true), false);
  }
});

test('a removed Pro key blocks paid restart without hiding eligible Use Free or moving uncertain work', async () => {
  const screen = await readFile(new URL('./Transcript.tsx', import.meta.url), 'utf8');
  const source = await readFile(new URL('./ui/InnoSageTranscriptAction.tsx', import.meta.url), 'utf8');
  const host = new Proxy({Platform:{OS:'android'}, useTheme:()=>({palette:{}, typography:{}, spacing:{}})},
    {get:(obj,key)=>obj[key] ?? key});
  const element = (type, props, ...children) => ({type, props, children});
  const js = ts.transpileModule(source, {compilerOptions:{jsx:ts.JsxEmit.React, jsxFactory:'element',
    jsxFragmentFactory:'Fragment', target:ts.ScriptTarget.ES2022, module:ts.ModuleKind.CommonJS}}).outputText;
  const exported = {};
  new Function('require','exports','element','Fragment',js)(()=>host,exported,element,'Fragment');
  const props = screen.slice(screen.indexOf('<InnoSageTranscriptAction\n'));
  const binding = name => new Function('serviceReady','operationEnded','missingProBinding',
    'return ' + props.match(new RegExp(name + '=[{]([^}]+)[}]'))[1]);
  for (const ended of [true, false]) {
    let plan = true;
    const controls = exported.InnoSageTranscriptAction({
      serviceReady:binding('serviceReady')(true,ended,true),
      proTransferBlocked:binding('proTransferBlocked')(true,ended,true),
      hasOperation:true, usePro:true, identifySpeakers:true, operationEnded:ended,
      supportsPro:true, canUseFree:true, canChoosePro:ended, proDenied:ended,
      statusUnknown:!ended, onUsePro:value=>{plan=value;}, onTranscribe:()=>assert.fail('sent'),
    });
    const buttons = new Map();
    function visit(node) {
      if (node?.props?.title && !node.props.disabled) buttons.set(node.props.title,node.props.onPress);
      node?.children?.forEach(visit);
    }
    visit(controls);
    assert.deepEqual([...buttons.keys()], ended ? ['Use Free'] : ['Check status']);
    buttons.get('Use Free')?.();
    assert.equal(plan, !ended);
  }
});

test('a surviving saved edit opens locally without starting or restoring a provider job', async () => {
  const component = await readFile(new URL('./Transcript.tsx', import.meta.url), 'utf8');
  const body = component.slice(component.indexOf('async function restore() {'), component.indexOf('\n    void restore().catch'));
  for (const readOriginal of [async () => undefined, async () => { throw new Error('unreadable original'); }]) {
    const restored = {};
    const owner = { pageId: 'selected-recording' };
    const recording = { name: 'selected-recording.m4a' };
    const dependencies = {
      active: true, lifetime: new AbortController(), canAccessRecording: () => true, committedResult: readOriginal,
      recording,
      readSavedTranscriptEdit: async selected => {
        assert.equal(selected, recording);
        return { document: owner, text: 'Corrected final line.' };
      },
      setDraftDocument: value => { restored.document = value; },
      setRevisionOnly: value => { restored.revisionOnly = value; },
      setDraft: value => { restored.text = value; },
      SecureStore: { getItemAsync: () => assert.fail('must not start remote job recovery') },
    };
    const restore = new Function(...Object.keys(dependencies), 'return (' + stripTypeScriptTypes(body) + ')')(...Object.values(dependencies));
    await restore();
    assert.deepEqual(restored, { document: owner, text: 'Corrected final line.', revisionOnly: true });
  }
  assert.match(component, /: revisionOnly \? \([\s\S]*?\{draft\}<\/Text>/);
  assert.match(component, /if \(!publicStore && \(readerOpen \|\| revisionOnly\)\) \{\s*readerControls\.share = [^\n]+exportTranscript\(false\)/);
});

test('explicit submission checks known tier limits before access or upload, not on local import', async () => {
  const component = await readFile(new URL('./Transcript.tsx', import.meta.url), 'utf8');
  const body = component.slice(component.indexOf('async function submitCurrent(controller: AbortController) {'), component.indexOf('\n  function confirmSetup() {'));
  const run = async ({ service, state, resumed, size = 50_000_000, preparedSize, duration = 900_000, available = true,
    publicStore = false, stagingInterviewBridge = false, identifySpeakers = false, usePro = false,
    rejectBoundAudio = false, nativeVideo = false, sourceAvailable = true }) => {
    const events = [];
    const operationId = 'original-operation';
    const guest = { service, accountScope: 'a'.repeat(64) };
    const prior = { lane: 'free', id: operationId, identifySpeakers: true, ...guest };
    let audioExists = !nativeVideo;
    const recording = Object.freeze({ size, name: 'Import-1234-fixture.m4a', uri: 'recorder-local:/recordings/Import-1234-fixture.m4a',
      get exists() { return audioExists; } });
    const audio = preparedSize === undefined ? recording : { ...recording, size: preparedSize };
    const prepareAudio = async (_signal, resumeBoundAudio) => {
      events.push('extract');
      assert.equal(resumeBoundAudio, !!resumed && state === 'RESERVED');
      if (rejectBoundAudio && resumeBoundAudio) throw new Error('Existing audio operation is bound.');
      audioExists = true;
      return audio;
    };
    const dependencies = {
      service, connecting: false, publicStore, stagingInterviewBridge, supportsPro: !publicStore, usePro, serviceReady: true,
      PRO_SOURCE_LIMIT, proClient: { profile: async () => { events.push('profile'); return undefined; } },
      canAccessRecording: () => true, assertRecordingAvailable() { assert.equal(audioExists, true); },
      submission: { current: null }, busy: false, isOpenAI: false, statusUnknown: false,
      operation: resumed ? operationId : undefined, freeOperation: resumed ? prior : undefined,
      paidOperation: resumed && usePro ? { lane: 'pro', id: operationId, sourceBytes: size } : undefined,
      job: state ? { state } : undefined, identifySpeakers,
      recording, unsavedOpenAI: undefined, committedResult: async () => undefined,
      workspace: preparedSize === undefined ? undefined : nativeVideo
        ? { native: { available: () => sourceAvailable, video: { prepareAudio } } }
        : { web: { prepareAudio } },
      terminal: new Set(['FAILED', 'CANCELLED', 'CLEANED', 'EXPIRED']),
      gatewayAvailable: id => id === service && available, freeRecordingLimit,
      recordingDurationMillis: async file => { assert.equal(file, audio); return duration; },
      connectGateway: async id => { assert.equal(id, service); events.push('guest'); return guest; },
      restoreGateway: async existing => { assert.deepEqual(existing, prior); events.push('restore'); return guest; },
      randomUUID: () => 'new-operation', operationKey: 'synthetic-operation-key',
      SecureStore: { setItemAsync: async (_key, value) => { events.push(['save', JSON.parse(value)]); } },
      request: async (operation, upload) => { assert.equal(upload, audio); events.push(['upload', operation]); },
      setBusy() {}, setOperation() {}, setFreeOperation() {}, setPaidOperation() {}, setJob() {}, setStatusUnknown() {},
      setMessage: message => { if (message) events.push(message); },
      KnownServiceFailure, ProServiceError, NoTranscribedSpeech, deniedSpeakerSetup, SpeakerReservationDenied, forgetProNoSpeech: async () => {}, speakerUnavailable: () => false,
    };
    const submit = new Function(...Object.keys(dependencies), 'return (' + stripTypeScriptTypes(body) + ')')(...Object.values(dependencies));
    await submit(new AbortController());
    return { events, prior, guest };
  };
  for (const service of ['staging', 'production']) {
    for (const state of [undefined, 'UPLOADING', 'QUEUED', 'COMPLETED']) {
      assert.deepEqual((await run({ service, state, resumed: true })).events, []);
    }
    assert.deepEqual((await run({ service, size: 50_000_001 })).events, ['This recording is larger than the Free limit of 50 MB.']);
    assert.deepEqual((await run({ service, duration: 900_001 })).events, ['This recording is longer than the Free limit of 15 minutes.']);
    assert.deepEqual((await run({ service, usePro: true, size: PRO_SOURCE_LIMIT + 1 })).events,
      ['This recording is larger than the Pro limit of 512 MiB.']);
    assert.deepEqual((await run({ service, usePro: true, duration: 14_400_001 })).events,
      ['This recording is longer than the Pro limit of 4 hours.']);
    assert.deepEqual((await run({ service, usePro: true, size: PRO_SOURCE_LIMIT, duration: 14_400_000 })).events,
      ['profile', 'Configure your InnoSage Pro API key first.']);
    assert.deepEqual((await run({ service, available: false })).events, ['Free transcription is unavailable for this environment in this build.']);
    const fresh = await run({ service });
    const freshOperation = { lane: 'free', id: 'new-operation', identifySpeakers: false, ...fresh.guest };
    assert.deepEqual(fresh.events, ['guest', ['save', freshOperation], ['upload', freshOperation]]);
    assert.deepEqual((await run({ service, size: 372_000_000, preparedSize: 1234 })).events, ['extract', ...fresh.events]);
    assert.deepEqual((await run({ service, nativeVideo: true, preparedSize: 1234 })).events, ['extract', ...fresh.events]);
    assert.deepEqual((await run({ service, nativeVideo: true, preparedSize: 1234, sourceAvailable: false })).events,
      ['This local video is not available.']);
    assert.deepEqual((await run({ service, size: 0, preparedSize: 50_000_001 })).events,
      ['extract', 'This recording is larger than the Free limit of 50 MB.']);
    assert.deepEqual((await run({ service, size: 0, preparedSize: PRO_SOURCE_LIMIT + 1, usePro: true })).events,
      ['extract', 'This recording is larger than the Pro limit of 512 MiB.']);
    assert.deepEqual((await run({ service, state: 'QUEUED', resumed: true, preparedSize: 1234 })).events, []);
    const retry = await run({ service, state: 'RESERVED', resumed: true });
    assert.deepEqual(retry.events, ['restore', ['save', retry.prior], ['upload', retry.prior]]);
    const legacyPaid = await run({ service, state: 'RESERVED', resumed: true, usePro: true,
      preparedSize: 1234, rejectBoundAudio: true });
    assert.deepEqual(legacyPaid.events, ['extract', 'Existing audio operation is bound.']);
  }
  const publicUpload = await run({ service: 'production', publicStore: true });
  const freshOperation = { lane: 'free', id: 'new-operation', identifySpeakers: false, ...publicUpload.guest };
  assert.deepEqual(publicUpload.events, ['guest', ['save', freshOperation], ['upload', freshOperation]]);
  assert.deepEqual((await run({ service: 'staging', publicStore: true })).events, []);
  assert.deepEqual((await run({ service: 'production', stagingInterviewBridge: true })).events, []);
  assert.deepEqual((await run({ service: 'staging', stagingInterviewBridge: true, identifySpeakers: true })).events, []);
  const bridge = await run({ service: 'staging', stagingInterviewBridge: true });
  const stageOperation = { lane: 'free', id: 'new-operation', identifySpeakers: false, ...bridge.guest };
  assert.deepEqual(bridge.events, ['guest', ['save', stageOperation], ['upload', stageOperation]]);
});

test('verified offline recovery copy is idempotent and never changes the reserved original', async () => {
  const component = await readFile(new URL('./importedVideoAudio.web.ts', import.meta.url), 'utf8');
  const body = component.slice(component.indexOf('export async function makeVerifiedAudioRecoveryCopy')).replace('export ', '');
  const sourceName = 'Import-1234-old-fixture.m4a';
  const original = { name: sourceName, label: 'Reserved.mov', durationMillis: 3000,
    content: new Blob(['reserved old bytes']), videos: { camera: new Blob(['original video']) } };
  const copyName = 'Recording-1234-old-fixture-verified-audio.m4a';
  const rows = new Map([[sourceName, original], [sourceName + '.original.txt', { content: 'Existing result' }]]);
  const safe = new Blob(['verified visible audio']);
  let derives = 0;
  let deleteBeforeSave = false;
  const dependencies = {
    readMeetingEntry: async () => original, recordingPrefix: 'recorder-local:/recordings/',
    missingVideo: 'Missing original', storageError: 'Could not save audio',
    deriveImportedAudio: async camera => {
      assert.equal(camera, original.videos.camera);
      derives++;
      if (deleteBeforeSave) rows.delete(sourceName);
      return { content: safe, audioDurationMillis: 1000, subtitleOffsetMs: 250, subtitleVideoDurationMs: 3000 };
    },
    transaction: async (_store, _mode, action, signal) => {
      const pending = [];
      const files = {
        get(name) { const request = { result: rows.get(name) }; pending.push(request); return request; },
        add(value, name) { assert(!rows.has(name)); rows.set(name, value); },
        transaction: { abort() { throw new Error('aborted'); } },
      };
      signal.throwIfAborted();
      const result = action(files);
      while (pending.length) pending.shift().onsuccess?.();
      return result.result;
    },
  };
  const copy = new Function(...Object.keys(dependencies), 'return (' + stripTypeScriptTypes(body) + ')')(...Object.values(dependencies));
  const signal = new AbortController().signal;
  const first = await copy('source', signal);
  assert.deepEqual(await copy('source', signal), first);
  assert.equal(derives, 1);
  assert.equal(first.uri, dependencies.recordingPrefix + copyName);
  assert.equal(rows.get(sourceName), original);
  assert.equal(rows.get(sourceName + '.original.txt').content, 'Existing result');
  assert.deepEqual(rows.get(copyName), { name: copyName, label: 'Reserved (verified audio).m4a',
    content: safe, audioDurationMillis: 1000, durationMillis: 1000, subtitleOffsetMs: 250,
    subtitleVideoDurationMs: 3000, recordedAt: null, audioRecoveryFor: sourceName });
  rows.set(copyName, { name: copyName, content: original.content });
  await assert.rejects(() => copy('source', signal), /Could not save audio/);
  assert.equal(rows.get(copyName).content, original.content);
  rows.delete(copyName);
  deleteBeforeSave = true;
  await assert.rejects(() => copy('source', signal), /Could not save audio/);
  assert.equal(rows.has(copyName), false);
});

test('Pro denial offers Free only before transfer on a fresh attempt', async () => {
  const component = await readFile(new URL('./Transcript.tsx', import.meta.url), 'utf8');
  const body = stripTypeScriptTypes(component.slice(component.indexOf('async function submitCurrent(controller: AbortController) {'), component.indexOf('\n  function confirmSetup() {')));
  const denied = new ProServiceError('Pro authorization is unavailable.', 'authorization');
  const cases = [
    { stage: 'identity' },
    { stage: 'identity', previous: 'FAILED' },
    { stage: 'missing-profile', previous: 'FAILED' },
    { stage: 'before-transfer' },
    { stage: 'after-transfer' },
    { stage: 'before-transfer', previous: 'RESERVED' },
    { stage: 'speaker-denied' }, { stage: 'speaker-write-failure' }, { stage: 'speaker-after-transfer' }, { stage: 'speaker-resumed', previous: 'RESERVED' },
    { stage: 'speaker-stale', previous: 'RESERVED' },
    { stage: 'speaker-first-authorization' }, { stage: 'speaker-auth-write-failure' },
    { stage: 'speaker-renewal-authorization' }, { stage: 'speaker-auth-cache' }, { stage: 'speaker-cache' },
    { stage: 'speaker-recovered-cache' }, { stage: 'speaker-auth-recovered-cache' },
  ];
  for (const { stage, previous } of cases) {
    const saved = [];
    let proDenied = stage === 'missing-profile';
    let statusUnknown;
    let job = previous ? { state: previous } : undefined;
    let message;
    const prior = previous ? { lane: 'pro', id: 'original-operation', identifySpeakers:stage==='speaker-stale' } : undefined;
    const dependencies = {
      android:true,service:'staging',
      keyDigest: () => 'b'.repeat(64), proUploadBinding: {accountScope:'a'.repeat(64),uploadKeyDigest:'b'.repeat(64)},
      connecting: false, publicStore: false, stagingInterviewBridge: false, supportsPro: true, usePro: true, serviceReady: true,
      canAccessRecording: () => true, assertRecordingAvailable() {},
      submission: { current: null }, busy: false, isOpenAI: false, statusUnknown: false,
      operation: prior?.id, paidOperation: prior, job, identifySpeakers: stage.startsWith('speaker-'),
      workspace: undefined, committedResult: async () => undefined, recording: { size: 1234 }, PRO_SOURCE_LIMIT,
      recordingDurationMillis: async () => 2_685_000,
      terminal: new Set(['FAILED', 'CANCELLED', 'CLEANED', 'EXPIRED']),
      proClient: {
        workerURL: 'https://worker.test',
        profile: async () => stage === 'missing-profile' ? undefined : { key: 'synthetic', accountScope:'a'.repeat(64) },
        prepareSpeakerOperation: async () => {},
        savedRefusal: async () => stage.includes('recovered') || ['speaker-denied','speaker-first-authorization'].includes(stage)
          ? stage.includes('auth') ? 'authorization' : 'speaker' : undefined,
        identity: async () => { if (stage === 'identity') throw denied; return 'a'.repeat(64); },
      },
      randomUUID: () => 'new-operation', operationKey: 'synthetic-operation-key',
      SecureStore: { getItemAsync: async () => JSON.stringify(saved.at(-1)),
        confirmSpeakerState: async () => !stage.endsWith('-cache'), setItemAsync: async (_key, value) => {
        if (stage.endsWith('write-failure') && saved.length) throw new Error('Storage full');
        saved.push(JSON.parse(value));
      } },
      request: async (_free, upload, _signal, paid, onTransfer) => {
        assert.equal(upload, dependencies.recording);
        assert.equal(paid.id, saved.at(-1).id);
        if (stage.endsWith('after-transfer')) onTransfer();
        if (stage === 'speaker-first-authorization' || stage === 'speaker-auth-write-failure' || stage === 'speaker-auth-cache' ||
            stage === 'speaker-auth-recovered-cache')
          throw new ProServiceError('Denied', 'first_reservation_denied');
        if (stage === 'speaker-renewal-authorization')
          throw new ProServiceError('Check status', 'recovery_unavailable');
        if (stage.startsWith('speaker-')) throw new SpeakerReservationDenied();
        throw denied;
      },
      setBusy() {}, setOperation() {}, setFreeOperation() {}, setPaidOperation() {}, setServiceReady() {},
      setJob: value => { job = value; },
      setProDenied: value => { proDenied = value; },
      setStatusUnknown: value => { statusUnknown = value; },
      setMessage: value => { message = value; },
      KnownServiceFailure, ProServiceError, NoTranscribedSpeech, deniedSpeakerSetup, SpeakerReservationDenied, forgetProNoSpeech: async () => {},
      speakerUnavailable: e => e instanceof SpeakerReservationDenied,
      assertSavedProBinding: async op => {
        if (stage === 'speaker-stale') throw new ProServiceError('Stale request', 'recovery_unavailable');
        assert.equal(op.id, saved.at(-1).id);
      },
    };
    const submit = new Function(...Object.keys(dependencies), 'return (' + body + ')')(...Object.values(dependencies));
    await submit(new AbortController());
    if (stage === 'speaker-denied') {
      assert.equal(proDenied, false);
      assert.equal(statusUnknown, false);
      assert.equal(job.state, 'FAILED');
      assert.deepEqual(saved[1], {...saved[0], speakerDeniedBeforeUpload:true});
      const restore = component.slice(component.indexOf('if (!committed && paid?.speakerDeniedBeforeUpload'),
        component.indexOf('if (!committed && paid?.authorizationDeniedBeforeUpload'));
      job = undefined;
      new Function('committed','paid','setJob','setMessage','setStatusUnknown',restore)(
        false,saved[1],dependencies.setJob,dependencies.setMessage, dependencies.setStatusUnknown);
      assert.equal(job.state,'FAILED');
      assert.match(message,/No audio was sent/);
    } else if (stage === 'speaker-first-authorization') {
      assert.equal(proDenied, true);
      assert.equal(statusUnknown, false);
      assert.equal(job.state, 'FAILED');
      assert.deepEqual(saved[1], {...saved[0], authorizationDeniedBeforeUpload:true});
    } else if (stage.endsWith('-recovered-cache')) {
      assert.equal(statusUnknown, false);
      assert.equal(proDenied, stage.includes('auth'));
      assert.equal(job.state, 'FAILED');
      assert.equal(saved.length, 2);
    } else if (stage.endsWith('-cache')) {
      assert.equal(statusUnknown,true);
      assert.equal(proDenied,false);
      assert.equal(saved.length,2);
      assert.notEqual(job.state,'FAILED');
    } else if (stage === 'speaker-auth-write-failure') {
      assert.equal(statusUnknown,true);
      assert.equal(proDenied,false);
      assert.equal(saved.length,1);
      assert.notEqual(job.state,'FAILED');
    } else if (stage === 'speaker-stale') {
      assert.equal(saved.length,0);
      assert.equal(statusUnknown,true);
      assert.notEqual(job.state,'FAILED');
    } else if (stage.startsWith('speaker-')) {
      assert.equal(statusUnknown,true);
      assert.equal(saved.length,1);
      assert.notEqual(job.state,'FAILED');
      assert.match(message,/unknown/);
    } else if (stage === 'identity') {
      assert.equal(proDenied, true);
      assert.equal(statusUnknown, false);
      assert.equal(saved.length, 0);
      assert.equal(job?.state, previous);
    } else if (stage === 'missing-profile') {
      assert.equal(proDenied, true);
      assert.equal(statusUnknown, false);
      assert.equal(saved.length, 0);
      assert.equal(job?.state, 'FAILED');
      assert.match(message, /Configure your InnoSage Pro API key/);
    } else if (!previous && stage === 'before-transfer') {
      assert.equal(proDenied, true);
      assert.equal(statusUnknown, false);
      assert.equal(saved.length, 2);
      assert.deepEqual(saved[1], { ...saved[0], authorizationDeniedBeforeUpload: true });
      assert.equal(job?.state, 'FAILED');
    } else {
      assert.equal(proDenied, false);
      assert.equal(statusUnknown, true);
      assert.equal(saved.length, 1);
      assert.equal(saved[0].authorizationDeniedBeforeUpload, undefined);
      if (previous) assert.equal(saved[0].id, prior.id);
      assert.match(message, /check the same operation before retrying/);
    }
  }
});

test('public mobile opens saved results offline and offers a fresh local copy for incompatible jobs', async () => {
  const component = await readFile(new URL('./Transcript.tsx', import.meta.url), 'utf8');
  const body = component.slice(component.indexOf('async function restore() {'), component.indexOf('\n    void restore().catch'));
  const id = '113e4567-e89b-42d3-a456-426614174000';
  for (const [committed, receipt] of [
    [{ state: 'COMPLETED', transcript: 'Synthetic transcript.' }, undefined],
    [undefined, id],
    [undefined, JSON.stringify({ lane: 'openai', id })],
    [undefined, JSON.stringify({ lane: 'pro', id })],
    [undefined, JSON.stringify({ lane: 'free', id, service: 'production', accountScope: 'a'.repeat(64), identifySpeakers: true })],
  ]) {
    const events = [];
    const dependencies = {
      active: true, lifetime: new AbortController(), canAccessRecording: () => true, publicStore: true, stagingInterviewBridge: false, recording: { name: 'sample.m4a' }, readSavedTranscriptEdit: async () => ({}),
      committedResult: async () => committed,
      showCompletion: async result => { assert.equal(result, committed); events.push('result'); },
      setServiceReady: () => events.push('ready'),
      setEarlierServiceJob: value => { assert.equal(value, true); events.push('offer-copy'); },
      setMessage: message => { assert.match(message, /earlier service or build/); events.push('blocked'); },
      operationKey: 'local-recording',
      SecureStore: { getItemAsync: () => {
        assert.equal(committed, undefined);
        events.push('read-job');
        return receipt;
      } },
      readFreeOperation,
    };
    const restore = new Function(...Object.keys(dependencies), 'return (' + stripTypeScriptTypes(body) + ')')(...Object.values(dependencies));
    await restore();
    assert.deepEqual(events, committed ? ['result', 'ready'] : ['read-job', 'offer-copy', 'blocked']);
  }
  const copyBranch = component.slice(component.indexOf(': earlierServiceJob ? ('), component.indexOf(') : isOpenAI ? (', component.indexOf(': earlierServiceJob ? (')));
  assert.match(copyBranch, /onCopyRecording \? <RetranscribeAction earlierService[^>]*onPress=\{\(\) => prepareCopy\(\)\} \/> : null/);
  const prepare = component.slice(component.indexOf('async function prepareCopy('), component.indexOf('  const canGoBack'));
  for (const allowed of [false, true]) {
    const copies = [];
    const dependencies = {
      onCopyRecording: allowed ? async revision => { copies.push(revision); } : undefined,
      copying: { current: false }, exportPending: { current: false }, workspace: undefined,
      busy: false, summaryLocked: false, dirty: false, editingReader: false, showOriginal: false, showSummaryTools: false,
      setPreparingCopy() {}, setMessage() {},
    };
    const openCopy = new Function(...Object.keys(dependencies), 'return (' + stripTypeScriptTypes(prepare) + ')')(...Object.values(dependencies));
    // No job/submit dependencies are available to the earlier-service action.
    await openCopy();
    assert.deepEqual(copies, allowed ? [undefined] : []);
    assert.equal(dependencies.copying.current, false);
  }
});

test('pending deletion leaves transcript restore and submission in local recovery', async () => {
  const component = await readFile(new URL('./Transcript.tsx', import.meta.url), 'utf8');
  const guard = component.slice(component.indexOf('function canAccessRecording()'), component.indexOf('  function assertRecordingAvailable()'));
  const restore = component.slice(component.indexOf('async function restore() {'), component.indexOf('\n    void restore().catch'));
  const submit = component.slice(component.indexOf('async function submit() {'), component.indexOf('\n  async function submitCurrent(controller: AbortController)'));
  let recoveries = 0;
  const dependencies = {
    recording: { name: 'pending.m4a' },
    recordingDeletionPending: () => true,
    onDeletionPending: () => { recoveries++; },
    committedResult: () => assert.fail('must not restore a pending recording'),
    runRecordingSubmit: () => assert.fail('must not submit a pending recording'),
  };
  const functions = stripTypeScriptTypes(guard + '\n' + restore + '\n' + submit);
  const actions = new Function(...Object.keys(dependencies), functions + '\nreturn { restore, submit };')(...Object.values(dependencies));
  await actions.restore();
  await actions.submit();
  assert.equal(recoveries, 2);
});

test('the plain transcript editor never overwrites a formatted Android revision or writes an unchanged edit', async () => {
  const component = await readFile(new URL('./Transcript.tsx', import.meta.url), 'utf8');
  const body = component.slice(component.indexOf('async function save() {'), component.indexOf('async function exportTranscript'));
  for (const [dirty, draft, revisionNumber, snapshot, shouldWrite] of [
    [false, 'before', 0, undefined, false],
    [true, 'before', 0, undefined, false],
    [true, 'after', 5, { revision: 5 }, false],
    [true, 'after', 0, { revision: 1 }, false],
    [true, 'after', 0, undefined, true],
  ]) {
    const writes = [];
    const deps = { busy: false, dirty, draft, draftRevision: revisionNumber, beforeEdit: { current: 'before' },
      draftDocument: { recover: async () => snapshot, commit: () => assert.fail('plain editor replaced a formatted document') },
      revision: 'selected.revision.txt', saveText: async (...args) => writes.push(args),
      setBusy() {}, setMessage() {}, setEditingReader() {}, setDirty() {},
    };
    await new Function(...Object.keys(deps), 'return (' + stripTypeScriptTypes(body) + ')')(...Object.values(deps))();
    assert.deepEqual(writes, shouldWrite ? [['selected.revision.txt', 'after']] : []);
  }
});

test('upgrade copies preserve the source and open either a local plain revision or a fresh upload-consent screen', async () => {
  const component = await readFile(new URL('./App.tsx', import.meta.url), 'utf8');
  const start = component.indexOf('async function copyForTranscript(');
  const body = component.slice(start, component.indexOf('\n  async function ', start));
  for (const [plainRevision, failCopy] of [[undefined, false], ['', false], ['edited text', false], ['edited text', true]]) {
    const initial = { 'one.m4a': 'audio', 'one.m4a.original.txt': 'original',
      'one.m4a.speakers.json': 'speakers', 'one.m4a.subtitle-offset-ms': '1979', 'one.m4a.rich-draft': 'formatted content', 'one.m4a.job': 'old job' };
    const files = new Map(Object.entries(initial));
    let route;
    let editCopy;
    class File {
      constructor(parentDirectory, name) { this.parentDirectory = parentDirectory; this.name = name; this.uri = name; }
      get size() { return files.get(this.name)?.length ?? 0; }
      get exists() { return files.has(this.name); }
      async write(text) { files.set(this.name, text); if (failCopy && this.name.endsWith('.revision.txt')) throw new Error('disk full'); }
      async copy(dst) { if (!this.exists) throw new Error('missing'); await dst.write(files.get(this.name)); }
      async move(dst) { await this.copy(dst); this.delete(); }
      delete() { files.delete(this.name); }
    }
    const deps = { File, recordings: {}, randomUUID: () => 'unique', recordingLabel: () => 'First',
      copySubtitleOffset: async (source, destination) => {
        const copy = new File(destination.parentDirectory, destination.name + '.subtitle-offset-ms');
        await new File(source.parentDirectory, source.name + '.subtitle-offset-ms').copy(copy);
        return copy;
      },
      setFiles() {}, listRecordings() {}, openRecording: (uri, file) => { route = { uri, file }; },
      setEditDetailCopy: value => { editCopy = value; } };
    const copy = new Function(...Object.keys(deps), 'return (' + stripTypeScriptTypes(body) + ')')(...Object.values(deps));
    const result = copy(new File(deps.recordings, 'one.m4a'), plainRevision);
    if (failCopy) {
      await assert.rejects(result, /disk full/);
      assert.equal(route, undefined);
      assert.deepEqual(Object.fromEntries(files), initial);
      continue;
    }
    await result;
    for (const [key, value] of Object.entries(initial)) assert.equal(files.get(key), value);
    assert.equal(editCopy, plainRevision !== undefined);
    assert.equal(route.uri, route.file.uri);
    const name = route.file.name;
    assert.equal(files.get(name), 'audio');
    assert.equal(files.get(name + '.revision.txt'), plainRevision);
    assert.equal(files.get(name + '.original.txt'), plainRevision === undefined ? undefined : 'original');
    assert.equal(files.get(name + '.speakers.json'), plainRevision === undefined ? undefined : 'speakers');
    assert.equal(files.has(name + '.job'), false);
    assert.equal(files.get(name + '.subtitle-offset-ms'), '1979');
  }
});

test('unconfirmed handoff has no stop handler and ignores stale callback props', async () => {
  const screen = await readFile(new URL('./Transcript.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(screen, /onConfirmStop|stopUnconfirmedSpeakerHandoff/);
  const source = await readFile(new URL('./ui/InnoSageTranscriptAction.tsx', import.meta.url), 'utf8');
  const host = new Proxy({Platform:{OS:'android'}, useTheme:()=>({palette:{},typography:{},spacing:{}})},
    {get:(obj,key)=>obj[key] ?? key});
  const element = (type, props, ...children) => ({type, props, children});
  const js = ts.transpileModule(source, {compilerOptions:{jsx:ts.JsxEmit.React, jsxFactory:'element',
    jsxFragmentFactory:'Fragment', target:ts.ScriptTarget.ES2022, module:ts.ModuleKind.CommonJS}}).outputText;
  const exported = {};
  new Function('require','exports','element','Fragment',js)(()=>host,exported,element,'Fragment');
  let checked = 0;
  const view = exported.InnoSageTranscriptAction({
    serviceReady:true, hasOperation:true, usePro:true, identifySpeakers:true, operationEnded:false,
    jobState:'Queued', operationPending:true, supportsPro:true, handoffUnconfirmed:true, statusOnlyHandoff:true,
    onCheckStatus:()=>checked++, onConfirmStop:()=>assert.fail('stop'), onTranscribe:()=>assert.fail('sent'),
  });
  const actions = new Map();
  function visit(node) {
    if (node?.props?.title && !node.props.disabled) actions.set(node.props.title,node.props.onPress);
    node?.children?.forEach(visit);
  }
  visit(view);
  assert.deepEqual([...actions.keys()],['Check status']);
  actions.get('Check status')();
  assert.equal(checked,1);
  assert.match(JSON.stringify(view),/Processing may already have started/);
});

test('retry recovery tolerates transient reads and recovers the original once', async () => {
  const { retrySavedHandoff } = await import('./operationRecovery.ts');
  const signal = new AbortController().signal;
  const sequence = [new Error('offline'), {state:'QUEUED',handoffUnconfirmed:true}, {state:'COMPLETED',transcript:'original'}];
  const pauses=[];
  const result = await retrySavedHandoff(async () => {
    const next = sequence.shift();
    if (next instanceof Error) throw next;
    return next;
  }, signal, async ms => { pauses.push(ms); });
  assert.deepEqual(result,{state:'COMPLETED',transcript:'original'});
  assert.equal(pauses.length,2);
  assert.equal(sequence.length,0);
});

test('retry recovery is bounded; permanent denial stops immediately; abort prevents another read', async () => {
  const { retrySavedHandoff } = await import('./operationRecovery.ts');
  let calls=0; const signal = new AbortController().signal;
  const unknown = {state:'QUEUED',handoffUnconfirmed:true};
  assert.equal(await retrySavedHandoff(async()=>{calls++;return unknown},signal,async()=>{}),unknown);
  assert.equal(calls,3);
  calls=0;
  await assert.rejects(retrySavedHandoff(async()=>{calls++;throw new ProServiceError('expired','control_expired')},signal,async()=>{}),{code:'control_expired'});
  assert.equal(calls,1);
  calls=0; const closed = new AbortController();
  await assert.rejects(retrySavedHandoff(async()=>{calls++;return unknown},closed.signal,async()=>closed.abort()),{name:'AbortError'});
  assert.equal(calls,1);
});

test('the UI retry button coalesces double taps, ignores a closing screen and never uploads', async () => {
  const { retrySavedHandoff } = await import('./operationRecovery.ts');
  const component = await readFile(new URL('./Transcript.tsx', import.meta.url), 'utf8');
  const handler = component.slice(component.indexOf('async function retryHandoff() {'),component.indexOf('\n  async function save() {'));
  for (const [closing,identifySpeakers] of [[false,true],[true,true],[false,false]]) {
    const lifetime = new AbortController(), stale = new AbortController(), result = Promise.withResolvers();
    const paid = {identifySpeakers,id:'synthetic-original'};
    const state = {reads:0, finished:0};
    const deps = {
      restoreLifetime:{current:lifetime}, sameOperationRecovery:true, paidOperation:paid,
      job:identifySpeakers ? {state:'QUEUED',handoffUnconfirmed:true} : undefined, statusUnknown:!identifySpeakers, retryBlocked:false, busy:false,
      submission:{current:null}, manualStatusCheck:{current:false}, recoveryInProgress:{current:false},
      canAccessRecording:()=>true,statusRead:{current:{controller:stale,result:Promise.resolve()}},
      setRetryingHandoff:value=>{state.retrying=value;},setMessage:()=>{},setRetryBlocked:()=>{},setStatusUnknown:()=>{},
      readOperationWithDeadline,retrySavedHandoff,committedResult:async()=>undefined,
      operationKey:'synthetic',runRecordingSubmit:async(_key,id,action)=>{assert.equal(id,paid.id);await action();return true;},
      assertSavedProBinding:async(op,signal)=>{assert.equal(op,paid);signal.throwIfAborted();},
      fetchJob:async(free,upload,signal,operation)=>{state.reads++;assert.equal(upload,undefined);assert.equal(operation,paid);return result.promise;},
      finishObservation:async job=>{state.finished++;return job;},
    };
    const retry = new Function(...Object.keys(deps),'return ('+stripTypeScriptTypes(handler)+')')(...Object.values(deps));
    const first=retry(), second=retry();
    for (let i=0;i<12 && !state.reads;i++) await Promise.resolve();
    assert.equal(state.reads,1);assert.equal(stale.signal.aborted,true);assert.equal(state.retrying,true);
    if (closing) lifetime.abort();
    result.resolve({state:'COMPLETED',transcript:'original'});
    await Promise.all([first,second]);
    assert.equal(state.finished,closing?0:1);
    assert.equal(deps.manualStatusCheck.current,false);
  }
});

test('Android setup confirmation rechecks storage, local size, lifetime and duplicate taps', async () => {
  const component = await readFile(new URL('./Transcript.tsx', import.meta.url), 'utf8');
  const body = component.slice(component.indexOf('function confirmSetup() {'), component.indexOf('\n  async function retryHandoff() {'));
  for (const condition of ['confirmed','closing','changed','stale','unavailable','denied']) {
    const lifetime = new AbortController();
    const paid = {id:'saved', identifySpeakers:true, sourceBytes:60_000_000};
    const calls = [];
    let confirm, unknown = true, missing = paid.id;
    const deps = {
      android:true, service:'staging', sameOperationRecovery:true, restoreLifetime:{current:lifetime},
      missingSetup:paid.id, paidOperation:paid, statusUnknown:true, busy:false, manualStatusCheck:{current:false},
      canAccessRecording:()=>true, submission:{current:null}, assertRecordingAvailable(){},
      recording:{name:'synthetic.m4a', size:condition === 'changed' ? 123 : paid.sourceBytes},
      confirmRecorderAction:(_title,body,_action,callback)=>{assert.match(body,/No audio/); confirm=callback;},
      setCheckingStatus(){},setMessage(){}, setRetryBlocked(){},setMissingSetup(value){missing=value;},
      setStatusUnknown:value=>{unknown=value;}, operationKey:'entry', readOperationWithDeadline,
      runRecordingSubmit:async (_key,id,action)=>{assert.equal(id,paid.id);await action();return true;},
      committedResult:async()=>undefined, assertSavedProBinding:async op=>{
        assert.equal(op,paid);
        if(condition === 'stale') throw new KnownServiceFailure('changed');
      },
      clientForOperation:()=>({resumeSetup:async op=>{
        assert.equal(op,paid);calls.push('setup');
        if(condition === 'unavailable') throw new TypeError();
        if(condition === 'denied') throw new SpeakerReservationDenied();
        return {state:'RESERVED'};
      }}), finishObservation:async result=>calls.push(result.state),
      KnownServiceFailure, statusRecoveryMessage,
    };
    const run = new Function(...Object.keys(deps),'return (' + stripTypeScriptTypes(body) + ')')(...Object.values(deps));
    run();
    assert.deepEqual(calls,[]);
    if(condition === 'closing') lifetime.abort();
    await Promise.all([confirm(), confirm()]);
    assert.deepEqual(calls, condition === 'confirmed' ? ['setup','RESERVED']
      : ['unavailable','denied'].includes(condition) ? ['setup'] : []);
    assert.equal(unknown, condition !== 'confirmed');
    if(condition === 'unavailable') assert.equal(missing,undefined,'return to check-only after interrupted setup');
  }
});

test('native remounts cannot overlap or submit stale operations', async () => {
  const source = await readFile(new URL('./recordingSubmit.ts',import.meta.url),'utf8');
  let saved = JSON.stringify({id:'first'});
  const store = {getItemAsync:async()=>saved};
  const run = new Function('SecureStore', stripTypeScriptTypes(source.replace(/^import .*$/gm,'')
    .replace('export async function', 'async function'))+';return runRecordingSubmit;')(store);
  let release, calls=0;
  const hold = new Promise(resolve=>{release=resolve;});
  const first = run('entry','first',async()=>{calls++;await hold;});
  assert.equal(await run('entry','first',async()=>{calls++;}),false);
  release();
  assert.equal(await first,true);
  saved=JSON.stringify({id:'next'});
  assert.equal(await run('entry','first',async()=>{calls++;}),false);
  assert.equal(await run('entry',undefined,async()=>{calls++;}),false);
  assert.equal(calls,1);
  await assert.rejects(run('entry','next',async()=>{throw Error('interrupted');}));
  assert.equal(await run('entry','next',async()=>{}),true);
});

test('a stale saved operation binding is rejected before a staging read or commit', async () => {
  const component=await readFile(new URL('./Transcript.tsx',import.meta.url),'utf8');
  const body=component.slice(component.indexOf('async function assertSavedProBinding('),component.indexOf('\n  async function fetchJob('));
  const original={lane:'pro',id:'original',workerURL:'https://staging.test',accountScope:'scope',identifySpeakers:true,sourceBytes:81};
  let current=original;
  const store={getItemAsync:async()=>JSON.stringify(current)};
  const assertBinding=new Function('SecureStore','operationKey','ProServiceError','return ('+stripTypeScriptTypes(body)+')')(store,'test-operation',ProServiceError);
  await assertBinding(original);
  for (const changed of [{id:'next'},{workerURL:'https://prod.test'},{accountScope:'other'},{lane:'free'},{sourceBytes:80},{identifySpeakers:false}]) {
    current={...original,...changed};
    await assert.rejects(assertBinding(original),{code:'recovery_unavailable'});
  }
});


test('Stage bridge restores only owned Staging audio and never provisions on opening', async () => {
  const component = await readFile(new URL('./Transcript.tsx', import.meta.url), 'utf8');
  const body = component.slice(component.indexOf('async function restore() {'), component.indexOf('\n    void restore().catch'));
  const id = '113e4567-e89b-42d3-a456-426614174000';
  const staging = { lane: 'free', id, service: 'staging', accountScope: 'a'.repeat(64), identifySpeakers: false };
  for (const [saved, allowed] of [
    [null, true], [staging, true], [{ ...staging, service: 'production' }, false],
    [{ ...staging, identifySpeakers: true }, false], [{ lane: 'openai', id }, false], [{ lane: 'pro', id }, false],
  ]) {
    const events = [];
    const dependencies = {
      active: true, lifetime: new AbortController(), canAccessRecording: () => true, committedResult: async () => undefined,
      recording: { name: 'synthetic-interview.m4a' }, readSavedTranscriptEdit: async () => ({}),
      android: false, publicStore: false, stagingInterviewBridge: true, supportsPro: false, operationKey: 'synthetic-audio',
      SecureStore: { getItemAsync: async () => saved === null ? null : JSON.stringify(saved) }, readFreeOperation,
      selectedService: () => assert.fail('must not select a different service'),
      clientForService: () => assert.fail('must not look up Pro'),
      connectGateway: () => assert.fail('must not provision'),
      openAIAccess: { profile: () => assert.fail('must not open OpenAI') },
      assertServiceAllowed: service => assert.equal(service, 'staging'),
      setService: value => events.push(value),
      setServiceReady: value => events.push(value),
      setMessage: value => { assert.match(value, /No audio was sent/); events.push('blocked'); },
      setIdentifySpeakers(value) { assert.equal(value, false); },
      setOperation(value) { assert.equal(value, id); },
      setPaidOperation(value) { assert.equal(value, undefined); },
      setFreeOperation(value) { assert.deepEqual(value, saved ?? undefined); },
      setUsePro(value) { assert.equal(value, false); },
      setProAvailable(value) { assert.equal(value, false); },
    };
    const restore = new Function(...Object.keys(dependencies), 'return (' + stripTypeScriptTypes(body) + ')')(...Object.values(dependencies));
    await restore();
    assert.deepEqual(events, allowed ? ['staging', true] : ['blocked']);
  }
});
