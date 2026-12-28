import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { ProClient, deniedSpeakerSetup, SpeakerReservationDenied, MissingSpeakerSession, ProServiceError, PRO_SOURCE_LIMIT, keyDigest, proNoSpeechKey } from './ProClient.ts';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { NoTranscribedSpeech } from './transcriptCompletion.ts';
import { KnownServiceFailure, readOperationWithDeadline } from './operationRecovery.ts';
import { canLeaveTranscript } from './ui/navigation.ts';
import { confirmRecoveryCopyUpload } from './localAudioRecoveryPolicy.ts';

function fixture(deviceVoice = false, androidStaging = false) {
  const values = new Map();
  const attempts = new Map();
  const turns = new Set();
  const store = { getItemAsync: async key => values.get(key) ?? null,
    speakerTurn: async (digest, acquire) => {
      if (!acquire) return turns.delete(digest);
      if (turns.has(digest)) return false;
      turns.add(digest);
      return true;
    },
    confirmSpeakerState: async keys => keys.every(key => values.has(key)),
    speakerAttempt: async (digest, action) => {
      if (action === 'begin') {
        if (attempts.has(digest)) return false;
        attempts.set(digest, 'ready');
      }
      if (action === 'decide' && attempts.get(digest) === 'ready') { attempts.set(digest,'deciding'); return true; }
      if (action === 'deciding') return attempts.get(digest) === 'deciding';
      if (action === 'continue' && attempts.get(digest) === 'deciding') { attempts.set(digest,'ready'); return true; }
      if (action.startsWith('compatible-')) {
        const marker = action.replace('compatible-', 'deny-');
        if (attempts.get(digest) === 'ready') attempts.set(digest, marker);
        return ['deciding', marker].includes(attempts.get(digest));
      }
      if (action.startsWith('denied-')) return attempts.get(digest) === action.replace('denied-', 'deny-');
      if (attempts.get(digest) !== 'ready' && !(action.startsWith('deny-') && attempts.get(digest) === 'deciding')) return false;
      if (action === 'claim' || action.startsWith('deny-')) attempts.set(digest, action);
      return true;
    },
    setItemAsync: async (key, value) => { values.set(key, value); },
    deleteItemAsync: async key => { values.delete(key); } };
  const state = { scope: 'a'.repeat(64), authorized: true, reservations: 0, uploads: 0,
    cleanup: 0, phase: 'RESERVED', loseUploadResponse: false, wrongRouter: false, mode: false, rejectStatusOnce: false };
  const worker = 'https://worker.test';
  const router = 'https://router.test';
  const calls = [];
  async function http(url, init = {}) {
    calls.push({ url, auth: init.headers?.Authorization });
    if (url.startsWith(worker)) {
      assert.equal(init.headers.Authorization, 'Bearer ' + (state.currentKey ?? 'synthetic-pro-key'));
      if (state.reject && url.endsWith('/' + state.reject.endpoint))
        return Response.json({error: 'unauthorized'}, {status: state.reject.code});
      if (!state.authorized) return Response.json({ error: 'unauthorized' }, { status: 401 });
      if (url.endsWith('/identity')) {
        await state.onIdentity?.();
        return Response.json({ success: true, accountScope: state.scope });
      }
      state.reservations++;
      state.mode = JSON.parse(init.body).diarization.enabled;
      state.requestKey = JSON.parse(init.body).idempotencyKey;
      if (state.denySpeakers)
        return Response.json({success: false, error: 'speaker_unavailable'}, {status: 422});
      const decision = state.acceptedKey === state.requestKey ? 'idempotent' : 'created';
      if (decision === 'created') state.created = (state.created ?? 0) + 1;
      state.acceptedKey = state.requestKey;
      if (state.rotate) {
        state.control = ('control-' + state.reservations).padEnd(32, 'c');
        state.grant = ('upload-' + state.reservations).padEnd(32, 'u');
      }
      if (state.loseReserveResponse) throw new TypeError('Lost reserve reply');
      await state.onReserve?.();
      return Response.json({ decision, sessionId: state.sessionId ?? 'tx_synthetic', state: state.phase,
        routerBaseUrl: state.wrongRouter ? 'https://other.test' : router,
        uploadCapability: state.grant ?? 'u'.repeat(32), controlCapability: state.control ?? 'c'.repeat(32),
        uploadExpiresAt: Math.floor(Date.now() / 1000) + 900,
        controlExpiresAt: Math.floor(Date.now() / 1000) + 86400, maxBytes: 4 * 1024 ** 3,
        allowedContentTypes: ['audio/mp4'],
        ...(state.mode ? { diarization: { enabled: true }, speakerResultContract: 'draft-speaker-attribution/v1' } : {}),
      });
    }
    assert.ok(url.startsWith(router));
    assert.notEqual(init.headers.Authorization, 'Bearer synthetic-pro-key');
    if (url.endsWith('/upload')) {
      assert.equal(init.headers.Authorization, 'Bearer ' + (state.grant ?? 'u'.repeat(32)));
      assert.equal(init.headers['X-Content-SHA256'], 'b'.repeat(64));
      state.uploads++; state.phase = 'PROCESSING';
      if (state.loseUploadResponse) throw new Error('Synthetic lost response');
      return Response.json({ state: state.phase });
    }
    if (state.rotate && init.headers.Authorization !== 'Bearer ' + state.control)
      return Response.json({error:'invalid_capability'},{status:403});
    assert.equal(init.headers.Authorization, 'Bearer ' + (state.control ?? 'c'.repeat(32)));
    if (url.endsWith('/cancel')) {
      assert.equal(init.method, 'POST');
      state.stops = (state.stops ?? 0) + 1;
      if (state.stopFailure) return Response.json({ error: 'cancel_unavailable' }, { status: 503 });
      if (state.stopPending) return Response.json({ state: 'QUEUED' });
      state.phase = 'CANCELLED';
      if (state.lostStopResponse) throw new Error('Synthetic lost stop reply');
      return Response.json({ state: 'CANCELLED' });
    }
    if (url.endsWith('/speakers')) {
      if (state.speakerError) return Response.json({ error: state.speakerError.code }, { status: state.speakerError.http });
      if (state.loseSpeakers) throw new TypeError('Temporary transfer failure');
      return Response.json(state.speakerData);
    }
    if (url.endsWith('/transcript')) return new Response('[00:00.000 - 00:01.000] Synthetic original.');
    if (url.endsWith('/cleanup')) { state.cleanup++; return state.cleanupReply ?? Response.json({ state: 'CLEANED' }); }
    if (state.rejectStatusOnce) { state.rejectStatusOnce = false; return Response.json({ error: 'capability_denied' }, { status: 401 }); }
    if (state.speakerDeniedWhileReading) return Response.json({error:'speaker_unavailable'},{status:422});
    await state.onStatus?.();
    return Response.json({ state: state.phase, failureCode: state.failureCode, speakerLabeling: state.summary ?? (state.speakerData ? { requested: true, status: 'completed' } : undefined) });
  }
  const client = new ProClient(worker, router, http, store, async (url, file, headers, signal) => { await http(url, { headers, signal, body: file }); }, deviceVoice, androidStaging);
  const operation = { id: `recorder-transcription-v2-${Math.floor(Date.now() / 1000) + 86400}-${randomUUID()}`, lane: 'pro',
    workerURL: worker, accountScope: state.scope, sourceBytes: 60_000_000, identifySpeakers: false };
  const file = { size: operation.sourceBytes };
  return { client, store, values, state, calls, operation, file, attempts };
}

const entry = 'synthetic.m4a';
const originalDigest = createHash('sha256').update('synthetic-pro-key').digest('hex');
function initialSpeaker(f, hash) {
  f.operation.uploadKeyDigest = originalDigest;
  f.values.set('transcription.'+entry, JSON.stringify(f.operation));
  return f.client.upload(f.operation,entry,f.file,hash,undefined,undefined,{key:'synthetic-pro-key'});
}
async function readySpeaker() {
  const f = fixture(false, true);
  f.operation.identifySpeakers = true;
  await f.client.configure('synthetic-pro-key');
  f.operation.uploadKeyDigest = originalDigest;
  f.values.set('transcription.' + entry, JSON.stringify(f.operation));
  const key = 'pro.session.' + entry + '.' + f.operation.id;
  const profile = [...f.values.keys()].find(k => k.startsWith('recorder.pro.'));
  const setup = () => f.client.resumeSetup(f.operation, entry, new AbortController().signal);
  await assert.rejects(initialSpeaker(f, async () => { throw new Error('paused before transfer'); }), /paused/);
  const receipt = JSON.parse(f.values.get(key));
  const change = patch => f.values.set(key, JSON.stringify({...receipt, ...patch}));
  const status = () => f.client.readExistingOperation(f.operation, entry);
  let attempts = 0;
  const upload = beforeHash => f.client.upload(f.operation, entry, f.file, async () => {
    await beforeHash?.();
    return 'b'.repeat(64);
  }, undefined, () => { attempts++; });
  const zero = () => assert.deepEqual([attempts, f.state.uploads], [0, 0]);
  return {...f, key, profile, receipt, change, status, setup, upload, zero};
}

for (const phase of ['PROCESSING', 'COMPLETED']) {
  for (const during of ['hash', 'renewal']) {
    test('no transfer when a reserved speaker job advances to ' + phase + ' during ' + during, async () => {
      const f = await readySpeaker();
      const advance = () => { f.state.phase = phase; };
      if (during === 'renewal') {
        f.change({uploadExpiresAt: 1});
        f.state.onReserve = advance;
      }
      const result = await f.upload(during === 'hash' ? advance : undefined);
      f.zero();
      assert.equal(result.state, phase);
      if (phase === 'COMPLETED') assert.match(result.transcript, /Synthetic original/);
      assert.equal(f.state.created, 1);
    });
  }
}

for (const phase of ['PROCESSING', 'COMPLETED']) {
  test('the Router advances to ' + phase + ' during the last Worker identity check', async () => {
    for (const renewal of [false, true]) {
      const f = await readySpeaker();
      if (renewal) f.change({uploadExpiresAt: 1});
      let reads = 0;
      const held = Promise.withResolvers(), release = Promise.withResolvers();
      f.state.onStatus = () => {
        if (++reads === 2) f.state.onIdentity = () => { held.resolve(); return release.promise; };
      };
      const pending = f.upload();
      await held.promise;
      f.zero();
      f.state.phase = phase;
      release.resolve();
      const result = await pending;
      f.zero();
      assert.equal(result.state, phase);
      assert.equal(f.state.created, 1);
    }
  });
}

function restart(f) {
  return new ProClient(f.client.workerURL, 'https://router.test', f.client.http,
    f.store, f.client.uploadFile, false, true);
}

test('cold first decision distinguishes preparation, uncertain POST, accepted reply and spent permit', async () => {
  for (const stop of ['checkpoint', 'identity', 'before intent', 'after intent', 'request', 'reply', 'claimed']) {
    const f = fixture(false, true);
    await f.client.configure('synthetic-pro-key');
    f.operation.identifySpeakers = true;
    const digest = keyDigest(f.operation.id);
    const { speakerAttempt, confirmSpeakerState, setItemAsync } = f.store;
    let snapshot;
    function interrupt(at) {
      if (at !== stop || snapshot) return;
      // Restore the bytes present at interruption, excluding all finally work.
      snapshot = {values:new Map(f.values), marker:f.attempts.get(digest)};
      throw Error('synthetic process death');
    }
    f.store.speakerAttempt = async (id, action) => {
      if (action === 'decide') interrupt('before intent');
      const ok = await speakerAttempt(id,action);
      if (action === 'decide') interrupt('after intent');
      if (action === 'claim') interrupt('claimed');
      return ok;
    };
    f.store.confirmSpeakerState = async keys => {
      if (keys.length === 2) interrupt('checkpoint');
      return confirmSpeakerState(keys);
    };
    f.store.setItemAsync = async (key, value) => {
      await setItemAsync(key, value);
      if (key.startsWith('pro.session.')) interrupt('reply');
    };
    f.state.onIdentity = () => interrupt('identity');
    f.state.onReserve = () => interrupt('request');
    await assert.rejects(initialSpeaker(f, async () => 'b'.repeat(64)));
    assert.ok(snapshot, stop);
    f.values.clear();
    snapshot.values.forEach((v,k) => f.values.set(k,v));
    f.attempts.set(digest,snapshot.marker);
    const client = restart(f), prior = f.state.reservations;
    const read = await client.readExistingOperation(f.operation,entry).catch(e => e);
    assert.equal(f.state.reservations,prior);
    if (['checkpoint','identity','before intent'].includes(stop)) {
      assert.ok(read instanceof MissingSpeakerSession);
      const setup = await client.resumeSetup(f.operation,entry,new AbortController().signal);
      assert.equal(setup.state,'RESERVED');
      assert.equal(f.state.reservations,1);
    } else if (stop === 'reply') {
      assert.deepEqual(read,{state:'RESERVED'});
      assert.equal(f.state.reservations,1);
    } else {
      if (stop === 'claimed') assert.deepEqual(read,{state:'RESERVED',uploadBlocked:true});
      else assert.equal(read.code,'recovery_unavailable');
      await assert.rejects(client.resumeSetup(f.operation,entry,new AbortController().signal));
      assert.equal(f.state.reservations,prior);
    }
    assert.deepEqual([f.state.uploads,f.state.cleanup],[0,0]);
  }
});

test('a competing runtime cannot rotate past an active turn or a spent claim', async () => {
  const other = await import('./ProClient.ts?separateRuntime');
  const f = await readySpeaker();
  f.state.rotate = true;
  f.state.control = f.receipt.controlCapability;
  const stale = new Map(f.values);
  const worker = new other.ProClient(f.client.workerURL,'https://router.test',f.client.http,
    {...f.store, getItemAsync:async k=>stale.get(k) ?? null, setItemAsync:async(k,v)=>{stale.set(k,v);}},
    f.client.uploadFile, false, true);
  const compete = () => worker.upload(f.operation,entry,f.file,async ()=>'b'.repeat(64));
  const pause=Promise.withResolvers(), resume=Promise.withResolvers();
  f.state.onReserve=()=>{pause.resolve();return resume.promise;};
  const sending=f.upload();
  await pause.promise;
  try {
    await assert.rejects(compete(),{code:'recovery_unavailable'});
  } finally { resume.resolve(); }
  await sending;
  f.state.loseReserveResponse=true;
  await assert.rejects(compete());
  assert.deepEqual([f.state.uploads,f.state.reservations],[1,2]);
});

test('leaving while ordinary Pro cleanup reads a receipt prevents renewal, POST and deletion', async () => {
  for (const expired of [true,false]) for (const close of [true,false]) {
    const f=fixture();
    await f.client.configure('synthetic-pro-key');
    await f.client.upload(f.operation,entry,f.file,async ()=>'b'.repeat(64));
    const receipt='pro.session.'+entry+'.'+f.operation.id;
    if (expired) f.values.set(receipt, JSON.stringify({...JSON.parse(f.values.get(receipt)),controlExpiresAt:1}));
    const owner=new AbortController(), get=f.store.getItemAsync, calls=f.calls.length;
    f.store.getItemAsync=async k=>{
      const value=await get(k);
      if (k===receipt && close) owner.abort();
      return value;
    };
    const result=f.client.cleanup(f.operation,entry,false,owner.signal);
    if (close) {
      await assert.rejects(result);
      assert.equal(f.calls.length,calls);
    } else await result;
    assert.equal(f.values.has(receipt),close);
    assert.equal(f.state.cleanup,Number(!close));
  }
});

test('Android requires durable operation and latest control before dispatch, including a cold reopen', async () => {
  for (const fault of ['bridge missing', 'operation', 'reservation', 'rotation', 'rotation threw', 'success']) {
    const f = fixture(false, true);
    await f.client.configure('synthetic-pro-key');
    f.operation.identifySpeakers = f.state.rotate = f.state.loseUploadResponse = true;
    const pointer = 'transcription.' + entry;
    const permit = 'pro.speaker-send.' + entry + '.' + f.operation.id;
    const receipt = 'pro.session.' + entry + '.' + f.operation.id;
    // Model Expo's successful in-memory write and failed disk commit. Only
    // a successful checked commit can publish the complete map to disk.
    let disk = new Map(f.values);
    const commits = [];
    f.store.confirmSpeakerState = async keys => {
      const phase = ['operation', 'reservation', 'rotation'][f.state.reservations];
      assert.deepEqual(keys, phase === 'operation' ? [pointer, permit] : [pointer, permit, receipt]);
      assert.ok(keys.every(k => f.values.has(k)));
      if (phase === 'rotation' && fault === 'rotation threw') throw new Error('disk unavailable');
      if (phase === fault) return false;
      disk = new Map(f.values);
      commits.push(phase);
      return true;
    };
    if (fault === 'bridge missing') delete f.store.confirmSpeakerState;
    await assert.rejects(initialSpeaker(f, async () => 'b'.repeat(64)));
    const accepted = fault === 'success';
    assert.equal(f.state.uploads, accepted ? 1 : 0, fault);
    assert.equal(f.state.reservations, ['bridge missing','operation'].includes(fault) ? 0 : fault === 'reservation' ? 1 : 2);
    if (!f.state.reservations) {
      await assert.rejects(restart(f).resumeSetup(f.operation, entry, new AbortController().signal));
      assert.equal(f.state.reservations, 0);
    }
    f.values.clear();
    for (const [key, value] of disk) f.values.set(key, value);
    if (accepted) {
      assert.deepEqual(commits, ['operation','reservation','reservation','reservation','reservation','rotation','rotation']);
      assert.equal(JSON.parse(disk.get(receipt)).controlCapability, f.state.control);
      const cold = restart(f);
      const op = JSON.parse(disk.get(pointer));
      assert.deepEqual(await cold.readExistingOperation(op, entry), {state:'PROCESSING'});
      assert.equal((await restartedUpload(cold, f)).state, 'PROCESSING');
      assert.deepEqual([f.state.created, f.state.uploads, f.state.reservations], [1, 1, 2]);
    }
  }
});

test('failed storage checks prevent warm, final and reconnect rotations without sacrificing cold control access', async () => {
  for (const stage of ['status','before final POST','expiring','reconnect']) for (const throws of [false, true]) {
    const f = await readySpeaker();
    f.state.rotate = true;
    f.state.control = f.receipt.controlCapability;
    if (stage === 'expiring') f.change({uploadExpiresAt:1});
    if (stage === 'reconnect') {
      f.state.control = 'rotated elsewhere'.repeat(2);
      await assert.rejects(f.status(), MissingSpeakerSession);
    }
    const disk = new Map(f.values);
    const keys = ['transcription.' + entry, 'pro.speaker-send.' + entry + '.' + f.operation.id, f.key];
    let failed = stage === 'status' || stage === 'reconnect';
    const checkpoint = f.store.confirmSpeakerState;
    f.store.confirmSpeakerState = async slots => {
      assert.deepEqual(slots, keys);
      if (failed && throws) throw Error('disk');
      return !failed;
    };
    const http = f.client.http;
    f.client.http = async (url, ...args) => {
      const result = await http(url, ...args);
      if (stage === 'before final POST' && url.endsWith('/identity') && ++identities === 2) failed = true;
      return result;
    };
    let identities = 0;
    if (stage === 'reconnect') await assert.rejects(f.setup());
    else {
      await assert.rejects(f.upload(() => { if (stage === 'expiring') failed = true; }));
      assert.equal(failed,true);
      assert.deepEqual(await f.status(), {state:'RESERVED',uploadBlocked:true});
      await assert.rejects(f.upload());
    }
    assert.equal(f.state.reservations, 1);
    f.zero();
    f.values.clear();
    for (const [key, value] of disk) f.values.set(key,value);
    f.store.confirmSpeakerState = checkpoint;
    f.values.delete(f.profile);
    const cold = restart(f);
    if (stage === 'reconnect') await assert.rejects(cold.read(f.operation, entry), {code:'recovery_authorization'});
    else {
      assert.deepEqual(await cold.read(f.operation, entry), {state:'RESERVED',uploadBlocked:true});
      f.state.phase = 'COMPLETED';
      assert.equal((await cold.read(f.operation, entry)).state,'COMPLETED');
    }
    assert.equal(f.state.reservations, 1);
    f.zero();
  }
});

test('a successful preferences commit alone cannot authorize a send after rotation', async () => {
  for (const fault of ['file sync','directory sync','archive','none']) {
    const f = await readySpeaker();
    const phases = [];
    f.store.confirmSpeakerState = async (keys, phase) => {
      assert.ok(keys.every(k=>f.values.has(k)));
      if (phase === 'rotation' || phase === 'publish') phases.push(phase);
      if (phase !== 'publish') return true;
      if (fault === 'archive') throw Error('lost publication');
      return fault === 'none';
    };
    if (fault === 'none') await f.upload();
    else await assert.rejects(f.upload());
    assert.deepEqual(phases,['rotation','publish']);
    const reopened = restart(f);
    const result = await reopened.readExistingOperation(f.operation,entry);
    if (fault === 'none') assert.equal(result.state,'PROCESSING');
    else assert.deepEqual(result,{state:'RESERVED',uploadBlocked:true});
    await assert.rejects(reopened.resumeSetup(f.operation,entry,new AbortController().signal));
    assert.equal(f.state.uploads, Number(fault === 'none'));
    assert.equal(f.state.reservations,2);
  }
});

test('no-speech cleanup stays pending on missing control and finishes once the original receipt returns', async () => {
  const f = await readySpeaker();
  const src = readFileSync(new URL('./Transcript.tsx', import.meta.url), 'utf8');
  const functions = src.slice(src.indexOf('async function readNoSpeech('), src.indexOf('async function finishObservation('));
  let retry;
  const deps = {
    android:true, operationKey:'transcription.' + entry, recording:{name:entry, exists:true}, SecureStore:f.store,
    assertRecordingAvailable(){}, canAccessRecording:()=>true, requireOriginalProSession:()=>true, proNoSpeechKey,
    setCleanupRetryNeeded:value=>{retry=value;}, clientForOperation:()=>restart(f),
  };
  const screen = () => new Function(...Object.keys(deps), stripTypeScriptTypes(functions) +
    ';return {readNoSpeech, saveNoSpeech, cleanupNoSpeech};')(...Object.values(deps));
  await screen().saveNoSpeech(f.operation, 'pending');
  f.values.delete(f.key);
  await screen().cleanupNoSpeech(f.operation);
  assert.equal(retry, true);
  assert.equal(await screen().readNoSpeech(f.operation), 'pending');
  assert.equal(f.state.cleanup, 0);
  f.values.set(f.key, JSON.stringify(f.receipt));
  await screen().cleanupNoSpeech(f.operation);
  assert.equal(retry, false);
  assert.equal(await screen().readNoSpeech(f.operation), 'cleaned');
  assert.deepEqual([f.state.cleanup, f.state.reservations, f.state.uploads], [1, 1, 0]);
});

for (const version of [67, 68]) {
  test('v' + version + ' requires durable no-speech before cleanup and a checked cancellation before unlock', async () => {
    const f = await readySpeaker();
    const operationKey = 'transcription.' + entry;
    if (version === 67) {
      delete f.operation.uploadKeyDigest;
      f.values.set(operationKey, JSON.stringify(f.operation));
      f.change({uploadKeyDigest:undefined});
    }
    const src = readFileSync(new URL('./Transcript.tsx', import.meta.url), 'utf8');
    const handlers = src.slice(src.indexOf('async function readNoSpeech('), src.indexOf('async function request('));
    let cleaned = 0, published = 0;
    const deps = {android:true, operationKey, recording:{name:entry, exists:true}, SecureStore:f.store,
      assertRecordingAvailable(){}, canAccessRecording:()=>true, requireOriginalProSession:()=>true, proNoSpeechKey,
      restoreLifetime:{current:new AbortController()}, assertSavedProBinding:async()=>{}, service:'staging',
      setHandoffSnapshot(){}, snapshotHandoff(){}, setMessage(){}, NoTranscribedSpeech,
      persistResult:async job=>{ published++; return job; }, setCleanupRetryNeeded(){},
      clientForOperation:()=>({cleanup:async()=>{cleaned++;}})};
    const screen = () => new Function(...Object.keys(deps), stripTypeScriptTypes(handlers) +
      ';return {readNoSpeech,finishObservation};')(...Object.values(deps));
    const pending = proNoSpeechKey(entry, f.operation.id, 'pending');
    const proof = f.key + '.confirmed-stop';
    const disk = new Map(f.values);
    let allow = false;
    f.store.confirmSpeakerState = async keys => {
      if (!allow || !keys.every(k => f.values.has(k))) return false;
      for (const key of keys) disk.set(key, f.values.get(key));
      return true;
    };
    const observe = () => screen().finishObservation({state:'NO_SPEECH'}, undefined, f.operation);
    await assert.rejects(observe());
    assert.equal(await screen().readNoSpeech(f.operation), 'read-only');
    assert.deepEqual([cleaned,published,disk.has(pending)], [0,0,false]);
    f.values.delete(pending);
    assert.equal(await screen().readNoSpeech(f.operation), undefined);
    allow = true;
    await observe();
    assert.deepEqual([cleaned,published,disk.get(pending)], [1,1,'1']);
    // Discard anything saved after the pending outcome, including a cleanup acknowledgment.
    f.values.delete(proNoSpeechKey(entry, f.operation.id, 'cleaned'));
    assert.equal(await screen().readNoSpeech(f.operation), 'pending');

    allow = false;
    f.state.phase = 'QUEUED';
    f.state.failureCode = 'edge_submit_uncertain';
    await assert.rejects(f.client.stopUnconfirmedSpeakerHandoff(f.operation, entry, new AbortController().signal), {code:'stop_unavailable'});
    f.state.phase = 'CANCELLED'; // Observed from the original session.
    await assert.rejects(f.status());
    assert.equal(disk.has(proof), false);
    f.values.delete(proof);
    allow = true;
    assert.deepEqual(await restart(f).read(f.operation, entry), {state:'CANCELLED'});
    assert.equal(disk.get(proof), f.operation.accountScope);
    f.change({controlExpiresAt:1});
    const before = f.calls.length;
    assert.deepEqual(await restart(f).read(f.operation, entry), {state:'CANCELLED'});
    assert.deepEqual([f.calls.length,f.state.stops,f.state.uploads], [before,undefined,0]);
    for (const failure of [() => false, () => { throw Error('sync'); }, undefined]) {
      f.store.confirmSpeakerState = failure;
      const cold = restart(f);
      for (const stage of ['pending', 'cleaned']) {
        f.values.set(proNoSpeechKey(entry, f.operation.id, stage), '1');
        assert.equal(await screen().readNoSpeech(f.operation), 'read-only');
        await assert.rejects(cold.assertSpeakerRestart(f.operation, entry, 'NO_SPEECH', undefined, new AbortController().signal));
      }
      f.values.delete(proNoSpeechKey(entry, f.operation.id,'cleaned'));
      assert.deepEqual(await cold.readExistingOperation(f.operation, entry), {state:'CANCELLED', outcomeReadOnly:true});
      await assert.rejects(cold.assertSpeakerRestart(f.operation, entry, 'CANCELLED', undefined, new AbortController().signal));
      assert.deepEqual([cleaned,f.calls.length,f.state.stops,f.state.uploads], [1,before,undefined,0]);
    }
  });
}

test('a refusal locks setup before retirement even if a competing process retains an unused permit', async () => {
  for (const endpoint of ['identity', 'reserve', 'speaker']) for (const point of ['before fallback', 'cache loss', 'durable']) {
    const f = fixture(false,true);
    await f.client.configure('synthetic-pro-key');
    f.operation.identifySpeakers = true;
    const reason = endpoint === 'speaker' ? 'speaker' : 'authorization';
    if (endpoint === 'speaker') f.state.denySpeakers = true;
    else f.state.reject = {endpoint, code:403};
    const {speakerAttempt, setItemAsync} = f.store;
    const digest = keyDigest(f.operation.id);
    const permit = 'pro.speaker-send.' + entry + '.' + f.operation.id;
    let prior;
    f.store.speakerAttempt = async (hash, action) => {
      if (action.startsWith('deny-') || action.startsWith('compatible-')) throw Error('before creation');
      return speakerAttempt(hash, action);
    };
    f.store.setItemAsync = async (key, value) => {
      if (key === permit && value.startsWith(reason + ':')) {
        prior = f.values.get(key);
        assert.equal(await speakerAttempt(digest, 'claim'), false);
        if (point === 'before fallback') throw Error('lost write');
      }
      await setItemAsync(key,value);
    };
    await assert.rejects(initialSpeaker(f,async () => assert.fail()), {
      code: reason === 'speaker' ? 'speaker_unavailable' : 'first_reservation_denied',
    });
    assert.ok(prior);
    const calls = f.calls.length;
    const durable = f.values.get(permit);
    f.values.set(permit, prior); // stale cache or death before the typed marker
    const stale = restart(f);
    await assert.rejects(stale.readExistingOperation(f.operation,entry), e => !(e instanceof MissingSpeakerSession));
    await assert.rejects(stale.resumeSetup(f.operation,entry,new AbortController().signal));
    assert.equal(await speakerAttempt(digest,'claim'), false);
    if (point === 'durable') f.values.set(permit,durable);
    assert.equal(await restart(f).savedRefusal(f.operation,entry), point === 'durable' ? reason : undefined);
    assert.deepEqual([f.calls.length, f.state.uploads], [calls,0]);
  }
});

test('manual completion cannot publish status or spinner changes after Back during the cleanup proof read', async () => {
  const source = readFileSync(new URL('./Transcript.tsx', import.meta.url),'utf8');
  const section = (a,b) => source.slice(source.indexOf(a), source.indexOf(b,source.indexOf(a)));
  const handlers = stripTypeScriptTypes([
    section('async function assertSavedProBinding(', 'async function fetchJob('),
    section('function cleanupCompleted(', 'async function readNoSpeech('),
    section('async function checkOperationStatus()', 'async function submit() {'),
    section('const canGoBack =', '// Web can switch an inspector'),
  ].join('\n')) + ';return {checkOperationStatus,requestClose};';
  for (const change of ['Back','replacement','active']) {
    const f = await readySpeaker();
    const operationKey = 'transcription.' + entry;
    const owner = new AbortController(), controller = new AbortController();
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    const read = f.store.getItemAsync;
    f.store.getItemAsync = async key => {
      if (key === f.key + '.confirmed-cleanup') { entered.resolve(); await release.promise; }
      return read(key);
    };
    const updates = [];
    const deps = {
      freeOperation:undefined, paidOperation:f.operation, busy:false, job:{state:'PROCESSING'},
      restoreLifetime:{current:owner}, statusRead:{current:null}, manualStatusCheck:{current:false},
      submission:{current:null}, copying:{current:false}, exportPending:{current:false},
      preparingCopy:false, summaryLocked:false, showInfo:false, showSummaryTools:false, showOriginal:false,
      editingReader:false, dirty:false, workspace:undefined, canLeaveTranscript, unsavedOpenAI:undefined,
      onClose(){}, operationKey, SecureStore:f.store, recording:{name:entry}, ProServiceError,
      canAccessRecording:()=>true, requireOriginalProSession:()=>true, clientForOperation:()=>f.client,
      setMessage(){}, setCheckingStatus:v=>updates.push(['spinner',v]),
      setStatusUnknown:v=>updates.push(['unknown',v]), setCleanupRetryNeeded:v=>updates.push(['retry',v]),
    };
    // Model the controller already unregistered when the read promise settles.
    const finished = Promise.withResolvers();
    const ui = new Function(...Object.keys(deps),'controller','finished',
      'function readStatus(){cleanupCompleted(paidOperation,restoreLifetime.current.signal);' +
      'return {controller,result:finished.then(()=>({state:"COMPLETED"}))};}\n' + handlers
    )(...Object.values(deps),controller,finished.promise);
    const checking = ui.checkOperationStatus();
    await entered.promise;
    assert.deepEqual(updates,[['spinner',true]]);
    if (change === 'Back') ui.requestClose();
    if (change === 'replacement') f.values.set(operationKey,JSON.stringify({...f.operation,id:'new'}));
    release.resolve();
    finished.resolve();
    await checking;
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(controller.signal.aborted,false);
    assert.equal(owner.signal.aborted,change === 'Back');
    assert.deepEqual(updates,change === 'active'
      ? [['spinner',true],['unknown',false],['spinner',false]] : [['spinner',true]]);
    assert.deepEqual([f.state.cleanup,f.state.stops,f.state.uploads,f.values.has(f.key)],
      [Number(change === 'active'),undefined,0,change !== 'active']);
  }
});

test('in-flight cleanup rechecks screen lifetime and the full saved binding before posting or deleting', async () => {
  for (const stage of ['before POST', 'before delete']) for (const change of ['Back', 'replacement', 'same ID', 'none']) {
    const f = await readySpeaker();
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    const owner = new AbortController();
    const read = f.store.getItemAsync;
    let proofReads = 0;
    f.store.getItemAsync = async key => {
      const value = await read(key);
      if (key === f.key + '.confirmed-cleanup' && ++proofReads === (stage === 'before POST' ? 1 : 2)) {
        entered.resolve();
        await release.promise;
      }
      return value;
    };
    const cleanup = f.client.cleanup(f.operation,entry,true,owner.signal);
    await entered.promise;
    await assert.rejects(restart(f).cleanup(f.operation,entry,true));
    if (change === 'Back') owner.abort();
    if (change === 'replacement' || change === 'same ID') f.values.set('transcription.' + entry, JSON.stringify({
      ...f.operation,...(change === 'same ID' ? {accountScope:'b'.repeat(64)} : {id:'new'}),
    }));
    release.resolve();
    if (change === 'none') await cleanup;
    else await assert.rejects(cleanup);
    assert.equal(f.values.has(f.key),change !== 'none');
    assert.equal(f.state.cleanup, change === 'none' || stage === 'before delete' ? 1 : 0);
    f.zero();
  }
});

test('speaker cleanup needs CLEANED or a bound checked receipt and never renews permission', async () => {
  for (const fault of ['missing', 'foreign proof', 'wrong worker', 'expired', 'forbidden', 'pending',
    'invalid response', 'failed checkpoint', 'lost deletion', 'normal']) {
    const f = await readySpeaker();
    const proof = f.key + '.confirmed-cleanup';
    const cleanup = () => restart(f).cleanup(f.operation, entry, true);
    if (fault === 'missing' || fault === 'foreign proof') f.values.delete(f.key);
    if (fault === 'foreign proof') f.values.set(proof, JSON.stringify(['other']));
    if (fault === 'wrong worker') f.operation.workerURL = 'https://other.test';
    if (fault === 'expired') f.change({controlExpiresAt: 1});
    if (fault === 'forbidden') f.state.cleanupReply = Response.json({}, {status:403});
    if (fault === 'pending') f.state.cleanupReply = Response.json({state:'CLEANING'});
    if (fault === 'invalid response') f.state.cleanupReply = new Response(null, {status:204});
    if (fault === 'failed checkpoint') f.store.confirmSpeakerState = async () => false;
    const remove = f.store.deleteItemAsync;
    if (fault === 'lost deletion') f.store.deleteItemAsync = async () => { throw new Error('interrupted'); };
    if (fault === 'normal') await cleanup();
    else await assert.rejects(cleanup(), undefined, fault);
    if (['missing','foreign proof','wrong worker','expired'].includes(fault)) assert.equal(f.state.cleanup, 0);
    else assert.equal(f.state.cleanup, 1);
    if (fault === 'failed checkpoint') {
      assert.ok(f.values.has(f.key));
      f.values.delete(proof);
      f.values.delete(f.key);
      await assert.rejects(cleanup());
    } else if (fault === 'normal' || fault === 'lost deletion') {
      f.store.deleteItemAsync = remove;
      await cleanup();
      assert.ok(!f.values.has(f.key));
      await cleanup();
      assert.equal(f.state.cleanup, 1);
      f.operation.accountScope = 'd'.repeat(64);
      await assert.rejects(cleanup());
    } else if (!['missing','foreign proof'].includes(fault)) {
      assert.ok(f.values.has(f.key));
      assert.ok(!f.values.has(proof));
    }
    assert.equal(f.state.reservations, 1);
    f.zero();
  }
});

for (const path of ['new', 'resume', 'expired']) {
  for (const loss of ['reply', 'unmount', 'write', 'cache rollback']) {
    test('explicit reconnect after rotating both grants and losing ' + loss + ' on ' + path, async () => {
      const f = path === 'new' ? fixture(false, true) : await readySpeaker();
      const id = 'pro.session.' + entry + '.' + f.operation.id;
      if (path === 'new') {
        f.operation.identifySpeakers = true;
        f.operation.uploadKeyDigest = originalDigest;
        await f.client.configure('synthetic-pro-key');
        f.values.set('transcription.' + entry, JSON.stringify(f.operation));
      }
      if (path === 'expired') f.change({uploadExpiresAt: 1});
      const cancel = new AbortController();
      const write = f.store.setItemAsync;
      let old;
      f.state.rotate = true;
      f.state.control = 'c'.repeat(32);
      f.state.onReserve = () => {
        if (f.state.reservations !== 2) return;
        old = f.values.get(id);
        if (loss === 'reply') throw new TypeError('reply lost');
        if (loss === 'unmount') cancel.abort();
      };
      f.store.setItemAsync = async (key, value) => {
        if (key === id && f.state.reservations === 2) {
          if (loss === 'write') throw new Error('write failed');
          if (loss === 'cache rollback') {
            await write(key, value);
            cancel.abort();
            return;
          }
        }
        await write(key, value);
      };
      await assert.rejects(f.client.upload(f.operation, entry, f.file, async () => 'b'.repeat(64),
        cancel.signal, undefined, path === 'new' ? {key:'synthetic-pro-key'} : undefined));
      f.store.setItemAsync = write;
      if (loss === 'cache rollback') f.values.set(id, old);
      const reopened = restart(f);
      const setup = () => reopened.resumeSetup(f.operation, entry, new AbortController().signal);
      const check = () => reopened.readExistingOperation(f.operation, entry);
      await assert.rejects(setup());
      if (loss === 'unmount') {
        assert.equal(JSON.parse(f.values.get(id)).controlCapability, f.state.control);
        assert.equal((await check()).state, 'RESERVED');
        assert.deepEqual([f.state.reservations, f.state.created, f.state.uploads], [2,1,0]);
        return;
      }
      assert.equal(f.values.get(id), old);
      for (let i=0; i<2; i++)
        await assert.rejects(check(), e => e instanceof MissingSpeakerSession && e.code === 'recovery_authorization');
      assert.deepEqual([f.state.reservations, f.state.created, f.state.uploads], [2,1,0]);
      const reconnected = await Promise.all([setup(), setup()]);
      assert(reconnected.every(r => r.state === 'RESERVED'));
      assert.equal((await check()).state, 'RESERVED');
      await assert.rejects(setup());
      assert.deepEqual([f.state.reservations, f.state.created, f.state.uploads], [3,1,0]);
      assert.equal((await restartedUpload(restart(f), f)).state, 'PROCESSING');
      assert.deepEqual([f.state.reservations, f.state.created, f.state.uploads], [4,1,1]);
    });
  }
}

function restartedUpload(client, f) {
  return client.upload(f.operation, entry, f.file, async () => 'b'.repeat(64));
}

test('reconnect binds the rejected receipt, refuses concurrent changes and preserves completed results', async () => {
  for (const scenario of ['valid again', 'changed receipt', 'different session', 'completed', 'changed key']) {
    const f = await readySpeaker();
    f.state.rotate = true;
    f.state.control = 'stale'.repeat(7);
    await assert.rejects(f.status(), MissingSpeakerSession);
    const before = f.values.get(f.key);
    if (scenario === 'valid again') f.state.control = f.receipt.controlCapability;
    if (scenario === 'different session') f.state.sessionId = 'tx_other';
    const replacement = JSON.stringify({...f.receipt, controlCapability: 'newer'.repeat(7)});
    f.state.onReserve = async () => {
      if (scenario === 'changed receipt') f.values.set(f.key, replacement);
      if (scenario === 'completed') f.state.phase = 'COMPLETED';
      if (scenario === 'changed key') await f.client.remove();
    };
    if (scenario === 'completed') {
      const result = await f.setup();
      assert.match(result.transcript, /Synthetic original/);
      await f.client.remove();
      assert.equal((await restart(f).read(f.operation,entry)).state,'COMPLETED');
      await restart(f).cleanup(f.operation,entry);
      assert.equal(f.state.cleanup, 1);
    } else if (scenario === 'changed key') {
      assert.deepEqual(await f.setup(), { state:'RESERVED', uploadBlocked:true });
      assert.equal(JSON.parse(f.values.get(f.key)).controlCapability, f.state.control);
    } else {
      await assert.rejects(f.setup());
      assert.equal(f.values.get(f.key), scenario === 'changed receipt' ? replacement : before);
    }
    assert.equal(f.state.reservations, scenario === 'valid again' ? 1 : 2);
    f.zero();
  }
});

test('a parsed rotation survives Back or key replacement without authorizing audio', async () => {
  for (const change of ['Back', 'removed', 'same account', 'other account', 'spent', 'changed operation',
    'confirmed-stop', 'confirmed-cleanup', 'no-speech-pending', 'no-speech-cleaned']) {
    const f = await readySpeaker();
    const lifetime = new AbortController();
    f.state.rotate = true;
    f.state.control = 'rejected'.repeat(4);
    await assert.rejects(f.status(), MissingSpeakerSession);
    const read = f.store.getItemAsync;
    const pointer = 'transcription.' + entry;
    let parsed = false;
    const http = f.client.http;
    f.client.http = async (...args) => {
      const response = await http(...args);
      if (args[0].endsWith('/reserve')) {
        const json = response.json.bind(response);
        response.json = async () => { const value = await json(); parsed = true; return value; };
      }
      return response;
    };
    let interrupted = false;
    f.store.getItemAsync = async key => {
      if (parsed && !interrupted) {
        interrupted = true;
        if (change === 'Back') lifetime.abort();
        if (change === 'removed') f.values.delete(f.profile);
        if (change.endsWith('account')) f.values.set(f.profile, JSON.stringify({
          key:'replacement', accountScope:change === 'other account' ? 'd'.repeat(64) : f.state.scope,
        }));
        if (change === 'spent') await f.store.speakerAttempt(keyDigest(f.operation.id), 'claim');
        if (change.startsWith('confirmed-') || change.startsWith('no-speech-')) f.values.set(f.key + '.' + change, '1');
        if (change === 'changed operation') f.values.set(pointer, JSON.stringify({...f.operation, id:'newer'}));
      }
      return read(key);
    };
    const reconnect = f.client.resumeSetup(f.operation, entry, lifetime.signal);
    const superseded = change === 'changed operation' || change.startsWith('confirmed-') || change.startsWith('no-speech-');
    if (change === 'Back' || superseded) await assert.rejects(reconnect);
    else assert.deepEqual(await reconnect, {state:'RESERVED', uploadBlocked:true});
    assert.ok(interrupted);
    assert.deepEqual([f.state.reservations, f.state.created, f.state.uploads], [2, 1, 0]);
    if (superseded) {
      assert.deepEqual(JSON.parse(f.values.get(f.key)), f.receipt);
      continue;
    }
    assert.equal(JSON.parse(f.values.get(f.key)).controlCapability, f.state.control);
    const reopened = restart(f);
    assert.equal((await reopened.read(f.operation, entry)).state, 'RESERVED');
    f.state.phase = 'COMPLETED';
    assert.match((await reopened.read(f.operation, entry)).transcript, /Synthetic original/);
    await reopened.cleanup(f.operation, entry);
    assert.deepEqual([f.state.reservations, f.state.cleanup, f.state.uploads], [2, 1, 0]);
  }
});

test('missing and synchronous Android bridge failures leave verified status visible', async () => {
  const source = readFileSync(new URL('./credentialStore.android.ts', import.meta.url), 'utf8');
  const body = stripTypeScriptTypes(source.slice(source.indexOf('export async function')).replaceAll('export ', ''));
  for (const resolve of [() => { throw new Error('missing module'); }, () => ({}),
    () => ({ speakerAttempt() { throw new Error('invoke'); }, confirmSpeakerState() { throw new Error('invoke'); } })]) {
    const bridge = new Function('requireNativeModule', body + ';return {speakerAttempt,confirmSpeakerState};')(resolve);
    await assert.rejects(bridge.speakerAttempt('a'.repeat(64), 'check'));
    await assert.rejects(bridge.confirmSpeakerState(['transcription.' + entry]));
    const f = await readySpeaker();
    Object.assign(f.store, bridge);
    assert.deepEqual(await f.status(), { state:'RESERVED', uploadBlocked:true });
    await assert.rejects(f.upload());
    f.store.speakerAttempt = () => { throw new Error('synchronous failure'); };
    assert.deepEqual(await f.status(), { state:'RESERVED', uploadBlocked:true });
    assert.equal(f.state.reservations, 1);
    f.zero();
  }
});

test('a native claim outlives cached marker loss and blocks setup, grant rotation and dispatch after restart', async () => {
  for (const fault of ['volatile attempt', 'uncertain claim', 'missing native', 'missing proof']) {
    const f = await readySpeaker();
    const marker = 'pro.speaker-send.' + entry + '.' + f.operation.id;
    const original = f.values.get(marker);
    const native = f.store.speakerAttempt;
    let calls = 0;
    f.client.uploadFile = async () => { calls++; throw new Error('uncertain'); };
    if (fault === 'uncertain claim') f.store.speakerAttempt = async (...args) => {
      const result = await native(...args);
      if (args[1] === 'claim') throw new Error('sync failed');
      return result;
    };
    if (fault === 'missing native') delete f.store.speakerAttempt;
    if (fault === 'missing proof') f.values.delete(marker);
    await assert.rejects(f.upload());
    if (fault === 'volatile attempt') f.values.set(marker,original);
    const before = f.state.reservations;
    for (let i=0; i<2; i++) {
      const c = restart(f);
      assert.deepEqual(await c.read(f.operation,entry),{state:'RESERVED',uploadBlocked:true});
      await assert.rejects(restartedUpload(c,f));
      await assert.rejects(c.resumeSetup(f.operation,entry,new AbortController().signal));
    }
    f.state.rotate = true;
    f.state.control = 'changed'.repeat(5);
    await assert.rejects(restart(f).read(f.operation,entry), e =>
      e.code === 'recovery_authorization' && !(e instanceof MissingSpeakerSession));
    await assert.rejects(restart(f).cleanup(f.operation,entry));
    f.values.delete(f.key);
    await assert.rejects(restart(f).resumeSetup(f.operation, entry, new AbortController().signal));
    assert.deepEqual([calls,f.state.reservations],[fault === 'volatile attempt' ? 1 : 0,before]);
  }
});

test('a lost upload reply stays status-only even while RESERVED across restart and expiry', async () => {
  const f = await readySpeaker();
  let transfers = 0;
  const lost = async () => { transfers++; throw new TypeError('lost upload reply'); };
  f.client.uploadFile = lost;
  await assert.rejects(f.upload(), /lost upload reply/);
  const before = f.state.reservations;
  const reopened = new ProClient(f.client.workerURL,'https://router.test',f.client.http,f.store,lost,false,true);
  for (const expired of [false, true]) {
    if (expired) f.values.set(f.key, JSON.stringify({...JSON.parse(f.values.get(f.key)),uploadExpiresAt:1}));
    assert.deepEqual(await reopened.read(f.operation,entry), {state:'RESERVED',uploadBlocked:true});
    await reopened.upload(f.operation,entry,f.file,async()=>assert.fail('hash')).catch(()=>{});
    assert.deepEqual([transfers,f.state.created,f.state.reservations],[1,1,before]);
  }
  f.state.phase = 'COMPLETED';
  assert.match((await reopened.read(f.operation,entry)).transcript,/Synthetic original/);
});

test('first setup identity or reserve may classify an authorization refusal before upload', async () => {
  for (const endpoint of ['identity', 'reserve']) for (const code of [401, 403]) {
    const f = fixture(false, true);
    f.operation.identifySpeakers = true;
    await f.client.configure('synthetic-pro-key');
    f.state.reject = {endpoint, code};
    await assert.rejects(initialSpeaker(f, async () => assert.fail('hash')),
      {code: 'first_reservation_denied'});
    // Drop the entire final screen write. Even an unmarked operation with
    // its original key restored must not offer setup after a first denial.
    await assert.rejects(restart(f).readExistingOperation(f.operation, entry),
      error => error.code === 'recovery_unavailable' && !(error instanceof MissingSpeakerSession));
    await assert.rejects(restart(f).resumeSetup(f.operation, entry, new AbortController().signal));
    assert.equal(f.state.uploads, 0);
    assert.equal(f.values.has('pro.session.' + entry + '.' + f.operation.id), false);
  }
});

test('a typed retirement survives loss of the native reply and screen marker before reopen', async () => {
  const source = readFileSync(new URL('./Transcript.tsx', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('async function restore() {'), source.indexOf('\n    void restore().catch'));
  for (const reason of ['speaker', 'authorization']) for (const loss of [
    'reply', 'write', 'checkpoint', 'file-open', 'parent-open', 'file-sync', 'parent-sync',
    'denied-read', 'spent', 'opposite', 'both flags', 'unverified screen',
  ]) {
    const f = fixture(false, true);
    f.operation.identifySpeakers = true;
    f.file.size = f.operation.sourceBytes = 1_000_000;
    await f.client.configure('synthetic-pro-key');
    if (reason === 'speaker') f.state.denySpeakers = true;
    else f.state.reject = {endpoint:'reserve', code:403};
    const attempt = f.store.speakerAttempt;
    f.store.speakerAttempt = async (digest, action) => {
      if (action === 'deny-' + reason && loss.endsWith('-open')) throw new Error(loss);
      if (action.startsWith('denied-') && (loss.endsWith('-sync') || loss === 'denied-read')) throw new Error(loss);
      const result = await attempt(digest, action);
      if ((loss === 'reply' || loss.endsWith('-sync')) && action === 'deny-' + reason) throw new Error(loss);
      return result;
    };
    await assert.rejects(initialSpeaker(f, async () => assert.fail('hash')),
      {code:reason === 'speaker' ? 'speaker_unavailable' : 'first_reservation_denied'});
    const operationKey = 'transcription.' + entry;
    const durable = f.values.get(operationKey);
    const calls = f.calls.length;
    for (const key of f.values.keys()) if (key.startsWith('recorder.pro.')) f.values.set(key, '{');
    const locked = ['spent','opposite','both flags','unverified screen'].includes(loss);
    const checked = f.store.confirmSpeakerState;
    f.store.confirmSpeakerState = async keys => !['reply','write','checkpoint','unverified screen'].includes(loss) && checked(keys);
    if (loss === 'spent') f.attempts.set(keyDigest(f.operation.id),'claim');
    if (loss === 'opposite') f.attempts.set(keyDigest(f.operation.id), reason === 'speaker' ? 'deny-authorization' : 'deny-speaker');
    if (loss === 'unverified screen') f.attempts.set(keyDigest(f.operation.id),'ready');
    for (const cold of [false, true]) {
      const marker = reason === 'speaker' ? 'speakerDeniedBeforeUpload' : 'authorizationDeniedBeforeUpload';
      f.values.set(operationKey, loss === 'both flags' ? JSON.stringify({...f.operation,
        speakerDeniedBeforeUpload:true,authorizationDeniedBeforeUpload:true})
        : locked || loss === 'denied-read' || (!cold && loss === 'checkpoint')
          ? JSON.stringify({...f.operation, [marker]:true}) : durable);
      const client = cold ? restart(f) : f.client;
      const restored = {};
      const deps = {
        active:true, lifetime:new AbortController(), android:true, canAccessRecording:()=>true, committedResult:async()=>undefined,
        readSavedTranscriptEdit:async()=>({}), operationKey, recording:{name:entry}, SecureStore:f.store,
        publicStore:false, stagingInterviewBridge:false, supportsPro:true, serviceForWorker:()=>'staging',
        clientForService:()=>client, readNoSpeech:async()=>undefined, assertServiceAllowed(){},
        setIdentifySpeakers(){}, setOperation(){}, setPaidOperation(){}, setFreeOperation(){}, setUsePro(){},
        setService(){}, setMessage(){}, setProUploadBinding(){}, setProAvailable(){},
        setStatusUnknown(value){restored.unknown=value;}, setJob(job){restored.state=job.state;},
        setProDenied(value){restored.free=value;}, setServiceReady(value){restored.ready=value;},
      };
      const run = new Function(...Object.keys(deps), 'return (' + stripTypeScriptTypes(body) + ')()')(...Object.values(deps));
      if (loss === 'unverified screen') await assert.rejects(run);
      else await run;
      assert.equal(restored.state, locked ? undefined : 'FAILED', loss);
      if (!locked) assert.equal(restored.unknown, false);
      assert.equal(!!restored.free && !!restored.ready, !locked && reason === 'authorization', loss);
      assert.equal(await client.savedRefusal({...f.operation,sourceBytes:1}, entry), undefined);
      // Even after the original key returns, stale setup cannot reuse a retired operation.
      if (cold) await f.client.configure('synthetic-pro-key');
      const before = f.calls.length;
      await assert.rejects(client.resumeSetup(f.operation, entry, new AbortController().signal));
      assert.equal(f.calls.length, before);
    }
    assert.equal(f.calls.length, calls + 1);
    assert.equal(f.state.uploads, 0);
  }
});

test('missing, unreadable or uncommitted first-send proof cannot dispatch a speaker upload', async () => {
  for (const fault of ['missing', 'malformed', 'unreadable', 'lost write', 'after write']) {
    const f = await readySpeaker();
    const proof = 'pro.speaker-send.' + entry + '.' + f.operation.id;
    const read = f.store.getItemAsync, write = f.store.setItemAsync;
    if (fault === 'missing') f.values.delete(proof);
    if (fault === 'malformed') f.values.set(proof, '{}');
    f.store.getItemAsync = async key => {
      if (key === proof && fault === 'unreadable') throw new Error('locked');
      return read(key);
    };
    f.store.setItemAsync = async (key, value) => {
      if (key === proof && fault === 'lost write') return;
      await write(key, value);
      if (key === proof && fault === 'after write') throw new Error('interrupted');
    };
    await assert.rejects(f.upload());
    f.zero();
    assert.equal((await f.status()).uploadBlocked, true);
    f.state.phase = 'COMPLETED';
    assert.equal((await f.status()).state, 'COMPLETED');
  }
});

for (const endpoint of ['identity', 'reserve']) for (const code of [401, 403]) {
  test(endpoint + ' ' + code + ' during renewal preserves the original status-only receipt', async () => {
    const f = await readySpeaker();
    f.change({uploadExpiresAt: 1});
    const receipt = f.values.get(f.key);
    await assert.rejects(f.upload(()=>{f.state.reject={endpoint,code};}), {code:'recovery_unavailable'});
    assert.equal(f.values.get(f.key),receipt);
    const reopened = new ProClient(f.client.workerURL,'https://router.test',f.client.http,f.store,async()=>assert.fail(),false,true);
    assert.equal((await reopened.read(f.operation,entry)).state,'RESERVED');
    assert.equal(f.state.created,1);
    f.zero();
  });
}

test('an interrupted first transfer keeps the original receipt when final authorization fails', async () => {
  const f = fixture(true, true);
  f.operation.identifySpeakers = true;
  await f.client.configure('synthetic-pro-key');
  let count = 0;
  f.state.onStatus = () => { if (++count === 2) f.state.authorized = false; };
  await assert.rejects(initialSpeaker(f, async () => 'b'.repeat(64)), { code: 'recovery_unavailable' });
  const saved = JSON.parse(f.values.get('transcription.' + entry));
  assert.deepEqual(saved, f.operation);
  f.state.phase = 'PROCESSING';
  assert.equal((await f.client.readExistingOperation(saved, entry)).state, 'PROCESSING');
  assert.deepEqual([f.state.created, f.state.reservations, f.state.uploads], [1, 1, 0]);
});

for (const renewal of [false, true]) {
  test('a deferred final status cannot authorize transfer after Worker revocation' + (renewal ? ' with renewal' : ''), async () => {
    for (const change of ['revoked', 'unreachable', 'different scope', 'local removal during identity']) {
      const f = await readySpeaker();
      if (renewal) f.change({ uploadExpiresAt: 1 });
      const original = f.values.get(f.profile);
      const held = Promise.withResolvers(), release = Promise.withResolvers();
      let reads = 0;
      f.state.onStatus = async () => {
        if (++reads === 2) {
          held.resolve();
          await release.promise;
        }
      };
      const transfer = f.upload();
      await held.promise;
      f.zero();
      const boundary = f.calls.length;
      if (change === 'revoked') f.state.authorized = false;
      if (change === 'different scope') f.state.scope = 'd'.repeat(64);
      if (change === 'unreachable') f.state.onIdentity = () => { throw new TypeError('offline'); };
      if (change === 'local removal during identity') f.state.onIdentity = () => f.client.remove();
      release.resolve();
      await assert.rejects(transfer, { code: 'recovery_unavailable' });
      f.zero();
      assert.ok(f.calls.slice(boundary).some(c => c.url.endsWith('/identity')));
      if (change !== 'local removal during identity') assert.equal(f.values.get(f.profile), original);
      f.state.phase = 'COMPLETED';
      const beforeRead = f.calls.length;
      assert.equal((await f.status()).state, 'COMPLETED');
      assert.ok(f.calls.slice(beforeRead).every(c => c.url.startsWith('https://router.test/')));
      assert.deepEqual([f.state.created, f.state.reservations], [1, renewal ? 2 : 1]);
    }
  });
}

for (const when of ['before', 'hash', 'renewal', 'status']) {
  test('removed or replaced Pro key cannot use retained authority ' + when, async () => {
    for (const mode of ['remove', 'other-account', 'same-account']) {
      const f = await readySpeaker();
      const replace = () => mode === 'remove' ? f.client.remove() : f.values.set(f.profile, JSON.stringify({
        key:'other-synthetic-key', accountScope: mode === 'same-account' ? f.operation.accountScope : 'b'.repeat(64),
      }));
      if (when === 'before') await replace();
      if (when === 'renewal') { f.change({uploadExpiresAt:1}); f.state.onReserve = replace; }
      if (when === 'status') {
        let count=0;
        f.state.onStatus = () => { if (++count === 2) return replace(); };
      }
      const result = await f.upload(when === 'hash' ? replace : undefined).catch(error=>error);
      f.zero();
      assert.ok(result instanceof Error);
      f.state.phase='COMPLETED';
      assert.equal((await f.status()).state,'COMPLETED');
    }
  });
}

for (const failure of ['read failure', 'malformed JSON', 'invalid profile']) {
  test('saved speaker outcomes and control access survive profile errors: ' + failure, async () => {
    const source = readFileSync(new URL('./Transcript.tsx', import.meta.url), 'utf8');
    const body = source.slice(source.indexOf('async function restore() {'), source.indexOf('\n    void restore().catch'));
    for (const marker of ['pending', 'cleaned', 'speakerDeniedBeforeUpload', 'authorizationDeniedBeforeUpload', 'active']) {
      const f = await readySpeaker();
      if (marker.endsWith('BeforeUpload')) {
        f.values.delete(f.key);
        f.values.set('transcription.' + entry, JSON.stringify({ ...f.operation, [marker]: true }));
      }
      const read = f.store.getItemAsync;
      f.store.getItemAsync = async key => {
        if (key !== f.profile) return read(key);
        if (failure === 'read failure') throw new Error('unreadable profile');
        return failure === 'malformed JSON' ? '{' : JSON.stringify({ key: 42, accountScope: f.state.scope });
      };
      const restored = { cleanups: 0 };
      const deps = {
        active: true, android: true, lifetime: new AbortController(), canAccessRecording: () => true,
        committedResult: async () => undefined, readSavedTranscriptEdit: async () => ({}),
        operationKey: 'transcription.' + entry, recording: { name: entry }, SecureStore: f.store,
        publicStore: false, stagingInterviewBridge: false, supportsPro: true, NoTranscribedSpeech, keyDigest,
        serviceForWorker: () => 'staging', assertServiceAllowed() {}, clientForService: () => f.client,
        readNoSpeech: async () => ['pending', 'cleaned'].includes(marker) ? marker : undefined,
        cleanupNoSpeech(paid, signal) { assert.equal(paid.id, f.operation.id); assert.ok(!signal.aborted); restored.cleanups++; },
        setIdentifySpeakers() {}, setOperation() {}, setPaidOperation() {}, setFreeOperation() {}, setUsePro() {},
        setService() {}, setStatusUnknown(value) { assert.equal(value, false); },
        setProDenied(value) { restored.denied = value; }, setMessage(value) { restored.message = value; },
        setServiceReady(value) { restored.ready = value; }, setJob(job) { restored.job = job.state; },
        setProAvailable(value) { assert.equal(value, false); }, setProUploadBinding(value) { assert.equal(value, undefined); },
      };
      const restore = new Function(...Object.keys(deps), 'return (' + stripTypeScriptTypes(body) + ')')(...Object.values(deps));
      const saved = [...f.values];
      const before = f.calls.length;
      await restore();
      assert.equal(restored.cleanups, marker === 'pending' ? 1 : 0);
      assert.deepEqual([...f.values], saved);
      assert.equal(f.calls.length, before);
      if (marker === 'active') {
        assert.equal(restored.ready, true);
        assert.deepEqual(await f.status(), { state: 'RESERVED', uploadBlocked: true });
        await assert.rejects(f.upload());
        f.state.phase = 'PROCESSING';
        assert.equal((await f.status()).state, 'PROCESSING');
        f.state.phase = 'COMPLETED';
        assert.equal((await f.status()).state, 'COMPLETED');
        assert.ok(f.calls.slice(before).every(c => c.url.startsWith('https://router.test/')));
      } else {
        assert.equal(restored.job, marker.endsWith('BeforeUpload') ? 'FAILED' : 'NO_SPEECH');
        assert.ok(restored.message);
        assert.equal(restored.ready, marker === 'authorizationDeniedBeforeUpload');
        assert.equal(!!restored.denied, marker === 'authorizationDeniedBeforeUpload');
      }
      f.zero();
    }
  });
}

test('receipt loss, damaged authority, stale operation and expired deadline never authorize a replacement', async () => {
  for (const problem of ['lost','invalid','expired','stale','swapped','expiredControl','replacedAfterHash','stopped']) {
    const f=await readySpeaker();
    if(problem==='lost') f.values.delete(f.key);
    if(problem==='invalid') f.values.set(f.key,'{');
    if(problem==='expiredControl') f.change({controlExpiresAt:1});
    if(problem==='expired') f.operation.id='recorder-transcription-v2-1700000000-'+randomUUID();
    if(problem==='stale') f.values.set('transcription.'+entry,JSON.stringify({...f.operation,sourceBytes:1}));
    if(problem==='swapped') { f.change({uploadExpiresAt:1}); f.state.sessionId='tx_replaced'; }
    if(problem==='stopped') f.values.set(f.key+'.confirmed-stop',f.operation.accountScope);
    const result = await f.upload(()=>{if(problem==='replacedAfterHash') f.change({sessionId:'tx_other'});}).catch(error=>error);
    f.zero();
    assert.ok(result instanceof Error || result.state==='CANCELLED', problem);
    assert.equal(f.state.reservations,problem==='swapped'?2:1);
    if(problem==='swapped') assert.equal(JSON.parse(f.values.get(f.key)).sessionId,f.receipt.sessionId);
  }
});

test('only complete original authority can expose Ready to upload, accepted jobs need only control', async () => {
  const f=await readySpeaker();
  for (const field of ['maxBytes','uploadCapability','uploadExpiresAt','diarization','allowedContentTypes','speakerResultContract']) {
    f.change({[field]:undefined});
    assert.deepEqual(await f.status(), {state:'RESERVED',uploadBlocked:true});
    await assert.rejects(f.upload());
    f.zero();
    f.state.phase='PROCESSING';
    assert.equal((await f.status()).state,'PROCESSING');
    f.state.phase='RESERVED';
  }
  f.values.set(f.key,'{');
  await assert.rejects(f.status(), {code:'recovery_unavailable'});
  await assert.rejects(f.setup());
  assert.equal(f.values.get(f.key),'{');
});

test('valid same-session renewal uploads once, repeated confirmation reads processing only', async () => {
  const f=await readySpeaker();
  f.change({uploadExpiresAt:1});
  assert.equal((await f.upload()).state,'PROCESSING');
  assert.equal((await f.upload()).state,'PROCESSING');
  assert.deepEqual([f.state.created,f.state.reservations,f.state.uploads],[1,3,1]);
});

test('two Android clients cannot race through the same recording or upload after interruption', async () => {
  const f=await readySpeaker();
  const other=new ProClient(f.client.workerURL,'https://router.test',f.client.http,f.store,f.client.uploadFile,false,true);
  const results=await Promise.allSettled([f.upload(),other.upload(f.operation,entry,f.file,async()=>'b'.repeat(64))]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.deepEqual([f.state.created,f.state.reservations,f.state.uploads],[1,2,1]);
});

test('revoked verification, expired service state, changed receipt or binding during renewal cannot send', async () => {
  for(const problem of ['revoked','EXPIRED','CLEANED','changed-mode','binding','lost','different-scope','abort']) {
    const f=await readySpeaker();
    const signal=new AbortController();
    f.change({uploadExpiresAt:1});
    if(problem==='revoked') f.state.authorized=false;
    if(problem==='EXPIRED' || problem==='CLEANED') f.state.phase=problem;
    if(problem==='changed-mode') f.change({diarization:{enabled:false}});
    f.state.onReserve=()=>{
      if(problem==='binding') f.values.set('transcription.'+entry,JSON.stringify({...f.operation,id:'later'}));
      if(problem==='lost') f.values.delete(f.key);
      if(problem==='different-scope') f.state.scope='c'.repeat(64);
      if(problem==='abort') signal.abort();
    };
    await assert.rejects(f.client.upload(f.operation,entry,f.file,async()=>'b'.repeat(64),signal.signal,()=>assert.fail()));
    f.zero();
  }
});

test('interrupted first status keeps a readable session and only an absent receipt permits setup',async()=>{
  const f=await readySpeaker();
  f.values.delete(f.key);
  f.state.onStatus=()=>{throw new TypeError('Lost status');};
  await assert.rejects(f.setup(),TypeError);
  assert.ok(f.values.has(f.key));
  delete f.state.onStatus;
  await assert.rejects(f.setup());
  assert.equal((await f.status()).state,'RESERVED');
  assert.equal(f.state.created,1);
  f.zero();
});

test('plain-mode Android never converts a speaker error to a proven first speaker denial',async()=>{
  const f=fixture(false,true);
  await f.client.configure('synthetic-pro-key');
  f.state.denySpeakers=true;
  await assert.rejects(f.client.upload(f.operation,entry,f.file,async()=>assert.fail()), {code:'recovery_unavailable'});
  assert.equal(f.state.uploads,0);
});

test('Android speaker refusal before upload survives reopen without checking a nonexistent session', async () => {
  const f = fixture(false, true);
  await f.client.configure('synthetic-pro-key');
  f.operation.identifySpeakers = f.state.denySpeakers = true;
  const name = 'synthetic.m4a';
  // The duration is below four hours, the audio is above Free limits.
  const submit = () => initialSpeaker(f, async () => assert.fail('hash'));
  const refusal = await submit().catch(error => error);
  assert.ok(refusal instanceof SpeakerReservationDenied);
  const before = f.calls.length;
  const denied = deniedSpeakerSetup(f.operation, false, refusal);
  assert.equal(deniedSpeakerSetup(undefined, false, refusal), undefined);
  assert.equal(deniedSpeakerSetup(f.operation, true, refusal), undefined);
  assert.equal(deniedSpeakerSetup(f.operation, false, new TypeError()), undefined);
  assert.equal(denied.speakerDeniedBeforeUpload, true);
  assert.equal(JSON.parse(JSON.stringify(denied)).id, f.operation.id);
  for (let n = 0; n < 2; n++) {
    const reopened = restart(f);
    await assert.rejects(reopened.readExistingOperation(f.operation, name), e =>
      e.code === 'recovery_unavailable' && !(e instanceof MissingSpeakerSession));
    await assert.rejects(reopened.resumeSetup(f.operation, name, new AbortController().signal));
  }
  assert.equal(f.calls.length, before);
  assert.deepEqual([f.state.reservations,f.state.uploads], [1,0]);
});

test('missing speaker receipt needs separate confirmed setup with the same key, then explicit upload', async () => {
  const f = fixture(false, true), name = 'synthetic.m4a';
  await f.client.configure('synthetic-pro-key');
  f.operation.identifySpeakers = true;
  f.state.loseReserveResponse = true;
  await assert.rejects(initialSpeaker(f, async () => assert.fail()), TypeError);
  const savedKey = f.state.requestKey;
  const before = f.calls.length;
  await assert.rejects(f.client.readExistingOperation(f.operation, name), MissingSpeakerSession);
  assert.equal(f.calls.length, before);
  f.state.loseReserveResponse = false;
  const client = new ProClient(f.client.workerURL,'https://router.test',f.client.http,f.store,f.client.uploadFile,false,true);
  const setup = () => client.resumeSetup(f.operation, name, new AbortController().signal);
  assert.equal((await setup()).state, 'RESERVED');
  assert.equal(f.state.requestKey, savedKey);
  assert.equal(f.state.mode, true);
  assert.equal(f.state.uploads, 0);
  await assert.rejects(setup());
  f.state.loseUploadResponse = true;
  await assert.rejects(client.upload(f.operation, name, f.file, async () => 'b'.repeat(64)), /lost response/);
  assert.equal((await client.readExistingOperation(f.operation,name)).state, 'PROCESSING');
  await assert.rejects(setup());
  assert.deepEqual([f.state.reservations,f.state.created,f.state.uploads], [3,1,1]);
});

test('a missing receipt after possible dispatch never rotates permissions, even on explicit setup', async () => {
  for (const phase of ['PROCESSING', 'COMPLETED']) {
    const f = fixture(false, true), name = 'synthetic.m4a';
    await f.client.configure('synthetic-pro-key');
    f.operation.identifySpeakers = true;
    await initialSpeaker(f, async () => 'b'.repeat(64));
    f.values.delete('pro.session.' + name + '.' + f.operation.id);
    f.state.phase = phase;
    const setup = () => f.client.resumeSetup(f.operation, name, new AbortController().signal);
    const before = f.calls.length;
    await Promise.all([assert.rejects(setup()), assert.rejects(setup())]);
    await assert.rejects(f.client.readExistingOperation(f.operation, name), error =>
      error.code === 'recovery_unavailable' && !(error instanceof MissingSpeakerSession));
    assert.equal(f.calls.length, before);
    assert.deepEqual([f.state.reservations, f.state.created, f.state.uploads], [2, 1, 1]);
    assert.equal(f.state.requestKey, f.operation.id);
  }
});

test('a 422 during status or renewal cannot become a pre-upload refusal', async () => {
  const f = fixture(false, true), name = 'synthetic.m4a';
  await f.client.configure('synthetic-pro-key');
  f.operation.identifySpeakers = true;
  f.state.speakerDeniedWhileReading = true;
  await assert.rejects(initialSpeaker(f, async () => assert.fail('hash')), {code:'recovery_unavailable'});
  f.state.speakerDeniedWhileReading = false;
  f.state.rejectStatusOnce = f.state.denySpeakers = true;
  const submit = () => f.client.upload(f.operation, name, f.file, async () => 'b'.repeat(64));
  await assert.rejects(submit(), {code:'recovery_authorization'});
  const key = 'pro.session.' + name + '.' + f.operation.id;
  f.values.set(key,JSON.stringify({...JSON.parse(f.values.get(key)),uploadExpiresAt:1}));
  await assert.rejects(submit(), {code:'recovery_unavailable'});
  assert.deepEqual([f.state.created, f.state.uploads], [1, 0]);
});

test('resume setup refuses expired, changed, malformed, stopped and non-opted-in attempts', async () => {
  const f = fixture(false, true), name = 'synthetic.m4a';
  await f.client.configure('synthetic-pro-key');
  const op = {...f.operation, identifySpeakers:true};
  const key = 'pro.session.' + name + '.' + op.id;
  const resume = (update = {}, client=f.client) => client.resumeSetup({...op,...update},name,new AbortController().signal);
  for (const patch of [{id:'invalid'}, {id:'recorder-transcription-v2-1700000000-'+randomUUID()},
      {workerURL:'https://other.test'}, {identifySpeakers:false}, {accountScope:'b'.repeat(64)}, {sourceBytes:0},
      {speakerDeniedBeforeUpload:true}, {authorizationDeniedBeforeUpload:true}])
    await assert.rejects(resume(patch));
  f.state.scope = 'b'.repeat(64);
  await assert.rejects(resume());
  f.state.scope = op.accountScope;
  await assert.rejects(resume({}, fixture().client));
  f.values.set(key,'{}');
  await assert.rejects(resume());
  f.values.delete(key);
  f.values.set(key+'.confirmed-stop',op.accountScope);
  await assert.rejects(resume());
  assert.deepEqual([f.state.reservations,f.state.uploads], [0,0]);
});

test('canonical validation retains a saved key when a candidate is rejected', async () => {
  const f = fixture();
  await assert.rejects(f.client.configure('sk-proj-synthetic-key'), /Choose OpenAI/);
  assert.equal(f.calls.length, 0);
  await f.client.configure('synthetic-pro-key');
  f.state.authorized = false;
  await assert.rejects(f.client.configure('synthetic-pro-key'));
  assert.equal((await f.client.profile()).key, 'synthetic-pro-key');
  assert.equal(f.state.reservations, 0);
  await f.client.remove();
  assert.equal(await f.client.profile(), undefined);
});

test('paid file larger than Free limit uploads directly, and ambiguous retry does not resubmit', async () => {
  const f = fixture();
  await f.client.configure('synthetic-pro-key');
  let transferAttempts = 0;
  const onTransfer = () => { transferAttempts++; assert.equal(f.state.uploads, 0); };
  f.state.loseUploadResponse = true;
  await assert.rejects(f.client.upload(f.operation, 'synthetic.m4a', f.file, async () => 'b'.repeat(64), undefined, onTransfer));
  assert.equal(f.state.uploads, 1);
  const recovered = await f.client.upload(f.operation, 'synthetic.m4a', f.file, async () => { throw new Error('Must not hash/upload accepted work again'); }, undefined, onTransfer);
  assert.equal(recovered.state, 'PROCESSING');
  assert.equal(transferAttempts, 1);
  assert.equal(f.state.reservations, 1);
  assert.equal(f.state.uploads, 1);
  assert.equal(f.state.cleanup, 0);
  f.state.phase = 'COMPLETED';
  const completed = await f.client.read(f.operation, 'synthetic.m4a');
  assert.match(completed.transcript, /Synthetic original/);
  assert.equal(f.state.cleanup, 0, 'Reading must not clean up before the caller persists');
  await f.client.cleanup(f.operation, 'synthetic.m4a');
  assert.equal(f.state.cleanup, 1);
});

test('a Pro status read distinguishes an unconfirmed handoff without resubmitting', async () => {
  const f = fixture();
  await f.client.configure('synthetic-pro-key');
  f.operation.identifySpeakers = true;
  await f.client.upload(f.operation, 'synthetic.m4a', f.file, async () => 'b'.repeat(64));

  f.state.phase = 'QUEUED';
  assert.deepEqual(await f.client.read(f.operation, 'synthetic.m4a'), { state: 'QUEUED' });
  f.state.failureCode = 'edge_submit_uncertain';
  const originalCalls = f.calls.length;
  assert.deepEqual(await f.client.read(f.operation, 'synthetic.m4a'), { state: 'QUEUED', handoffUnconfirmed: true });
  assert.deepEqual(f.calls.slice(originalCalls).map(({ url }) => new URL(url).pathname), ['/v1/sessions/tx_synthetic']);

  f.state.phase = 'PROCESSING';
  assert.deepEqual(await f.client.read(f.operation, 'synthetic.m4a'), { state: 'PROCESSING' });
  assert.equal(f.state.reservations, 1);
  assert.equal(f.state.uploads, 1);
});

test('revoked access and different account deny admission before reserving a job', async () => {
  const f = fixture();
  await f.client.configure('synthetic-pro-key');
  f.state.authorized = false;
  await assert.rejects(f.client.upload(f.operation, 'synthetic.m4a', f.file, async () => 'b'.repeat(64), undefined,
    () => { throw new Error('Unauthorized attempt reached transfer'); }), { code: 'authorization' });
  assert.equal(f.state.reservations, 0);
  f.state.authorized = true; f.state.scope = 'd'.repeat(64);
  await assert.rejects(f.client.read(f.operation, 'synthetic.m4a'));
  assert.equal(f.state.reservations, 0);
});

test('untrusted Router response and environment mismatch never receive the Pro key', async () => {
  const f = fixture();
  await f.client.configure('synthetic-pro-key');
  f.state.wrongRouter = true;
  await assert.rejects(f.client.read(f.operation, 'synthetic.m4a'));
  assert.ok(f.calls.every(call => call.url.startsWith('https://worker.test')));
  await assert.rejects(f.client.read({ ...f.operation, workerURL: 'https://other.test' }, 'synthetic.m4a'));
});


test('confirmed terminal restart uses a separate operation session', async () => {
  const f = fixture();
  await f.client.configure('synthetic-pro-key');
  await f.client.read(f.operation, 'synthetic.m4a');
  const next = { ...f.operation, id: f.operation.id.slice(0, -36) + randomUUID() };
  await f.client.read(next, 'synthetic.m4a');
  assert.equal(f.state.reservations, 2);
  assert.equal([...f.values.keys()].filter(key => key.startsWith('pro.session.')).length, 2);
});

test('expired operation becomes terminal without a new reservation', async () => {
  const f = fixture();
  await f.client.configure('synthetic-pro-key');
  const old = { ...f.operation, id: `recorder-transcription-v2-1700000000-${randomUUID()}` };
  assert.deepEqual(await f.client.read(old, 'synthetic.m4a'), { state: 'EXPIRED' });
  assert.equal(f.state.reservations, 0);
});

test('cleanup retains intent on failed authorization and renews the same operation when restored', async () => {
  const f = fixture();
  await f.client.configure('synthetic-pro-key');
  await f.client.read(f.operation, 'synthetic.m4a');
  const key = [...f.values.keys()].find(key => key.startsWith('pro.session.'));
  const old = JSON.parse(f.values.get(key));
  old.controlExpiresAt = 1;
  old.controlCapability = 'stale'.repeat(8);
  old.uploadCapability = 'old'.repeat(12);
  f.values.set(key, JSON.stringify(old));
  f.state.authorized = false;
  await assert.rejects(f.client.cleanup(f.operation, 'synthetic.m4a'));
  assert.ok(f.values.has(key));
  f.state.authorized = true;
  await f.client.cleanup(f.operation, 'synthetic.m4a');
  assert.equal(f.state.reservations, 2);
  assert.equal(f.state.cleanup, 1);
  assert.equal(f.state.uploads, 0);
  assert.equal(f.values.has(key), false);
});


test('early Router capability rejection renews the same operation and surfaces terminal receipt', async () => {
  const f = fixture();
  await f.client.configure('synthetic-pro-key');
  await f.client.read(f.operation, 'synthetic.m4a');
  f.state.phase = 'CLEANED';
  f.state.rejectStatusOnce = true;
  const result = await f.client.read(f.operation, 'synthetic.m4a');
  assert.equal(result.state, 'CLEANED');
  assert.equal(f.state.reservations, 2);
  assert.equal(f.state.uploads, 0);
});


test('a completed numbered upload persists match bounds only for its original account, session and audio', async () => {
  const f = fixture(true);
  await f.client.configure('synthetic-pro-key');
  f.operation.identifySpeakers = true;
  const hash = 'b'.repeat(64);
  await f.client.upload(f.operation, 'meeting.m4a', f.file, async () => hash);
  f.state.phase = 'COMPLETED';
  f.state.speakerData = {
    schema_version: 'draft-speaker-attribution/v1', requested: true, status: 'completed', duration_ms: 4400,
    segments: [{ start_ms: 200, end_ms: 4400, text: 'Saved meeting.' }],
    annotations: [{ index: 0, speaker: 'SPEAKER_01', reason: 'unique_full_coverage' }],
  };
  const result = await f.client.read(f.operation, 'meeting.m4a');
  assert.deepEqual(result.speakerLabeling.localMatch, { audioSha256: hash, windows: [{ speaker: 'SPEAKER_01', startMs: 200, endMs: 4400 }] });
  const proofKey = [...f.values.keys()].find(key => key.endsWith('.voice-source'));
  assert.ok(proofKey);
  for (const proof of ['different/tx_synthetic/' + hash, f.operation.accountScope + '/different/' + hash]) {
    f.values.set(proofKey, proof);
    const other = await f.client.read(f.operation, 'meeting.m4a');
    assert.equal(other.speakerLabeling.localMatch, undefined);
    assert.match(other.speakerLabeling.transcript, /Speaker 1: Saved meeting/);
  }
  await f.client.cleanup(f.operation, 'meeting.m4a');
  assert.equal(f.values.has(proofKey), false);
});


test('a single speaker, two speakers and identification off keep their distinct service results', async () => {
  for (const [enabled, ids] of [[true, ['SPEAKER_01']], [true, ['SPEAKER_01', 'SPEAKER_02']], [false, ['SPEAKER_01']]]) {
    const f = fixture();
    await f.client.configure('synthetic-pro-key');
    f.operation.identifySpeakers = enabled;
    f.state.phase = 'COMPLETED';
    f.state.speakerData = {
      schema_version: 'draft-speaker-attribution/v1', requested: true, status: 'completed', duration_ms: 2000,
      segments: ids.map((_, i) => ({ start_ms: i * 1000, end_ms: (i + 1) * 1000, text: 'Spoken.' })),
      annotations: ids.map((speaker, index) => ({ index, speaker, reason: 'unique_full_coverage' })),
    };
    const result = await f.client.read(f.operation, 'test.m4a');
    assert.equal(f.state.mode, enabled);
    assert.match(result.transcript, /Synthetic original/);
    assert.equal(f.calls.filter(x => x.url.endsWith('/speakers')).length, enabled ? 1 : 0);
    if (enabled) {
      const rows = result.speakerLabeling.transcript.split('\n');
      assert.equal(rows.length, ids.length);
      rows.forEach((row, i) => assert.match(row, new RegExp('Speaker ' + (i + 1) + ': Spoken')));
      assert.equal(result.speakerLabeling.localMatch, undefined);
    } else assert.equal(result.speakerLabeling, undefined);
  }
});

test('unfinished or contradictory speaker results retain ASR without assigning a voice; a lost transfer remains retryable', async () => {
  const f = fixture(true);
  await f.client.configure('synthetic-pro-key');
  f.operation.identifySpeakers = true;
  f.state.phase = 'COMPLETED';
  for (const status of ['failed', 'unusable', 'interrupted', undefined]) {
    f.state.summary = status && { requested: true, status };
    const result = await f.client.read(f.operation, 'test.m4a');
    assert.match(result.transcript, /Synthetic original/);
    assert.deepEqual(result.speakerLabeling, { requested: true, status: status ?? 'unavailable' });
  }
  assert.equal(f.calls.filter(x => x.url.endsWith('/speakers')).length, 0);
  f.state.summary = { requested: true, status: 'completed' };
  f.state.speakerData = { requested: false, status: 'failed', segments: [], annotations: [] };
  assert.deepEqual((await f.client.read(f.operation, 'test.m4a')).speakerLabeling, { requested: true, status: 'invalid' });
  for (const [http, code] of [[409,'speaker_result_unavailable'],[404,'session_not_found']]) {
    f.state.speakerError = { http, code };
    const result = await f.client.read(f.operation, 'test.m4a');
    assert.match(result.transcript, /Synthetic original/);
    assert.deepEqual(result.speakerLabeling, { requested: true, status: 'unavailable' });
  }
  for (const [http, code] of [[409,'transcript_not_ready'],[503,'temporarily_unavailable'],[401,'authorization']]) {
    f.state.speakerError = { http, code };
    await assert.rejects(f.client.read(f.operation, 'test.m4a'));
  }
  delete f.state.speakerError;
  f.state.loseSpeakers = true;
  await assert.rejects(f.client.read(f.operation, 'test.m4a'), /Temporary transfer failure/);
  assert.equal(f.state.cleanup, 0);
});

async function legacyUnconfirmed() {
  const f = fixture(false, true);
  f.operation.identifySpeakers = true;
  await f.client.configure('synthetic-pro-key');
  await initialSpeaker(f, async () => 'b'.repeat(64));
  assert.deepEqual([f.state.created, f.state.reservations, f.state.uploads], [1, 2, 1]);
  f.state.phase = 'QUEUED'; f.state.failureCode = 'edge_submit_uncertain';
  const restart = () => new ProClient(f.client.workerURL, 'https://router.test', f.client.http, f.store,
    async () => { throw new Error('Recovery must never send the file'); }, false, true);
  return { ...f, restart };
}

test('unconfirmed handoff stays read-only before and after advancement even for a stale stop action', async () => {
  for (const phase of ['QUEUED', 'PROCESSING', 'COMPLETED', 'CANCELLED']) {
    const f = await legacyUnconfirmed();
    const client = f.restart(), signal = new AbortController().signal;
    assert.equal((await client.read(f.operation, entry)).handoffUnconfirmed, true);
    const staleStop = client.stopUnconfirmedSpeakerHandoff.bind(client, f.operation, entry, signal);
    const saved = [...f.values], before = f.calls.length;
    f.state.phase = phase;
    await assert.rejects(staleStop(), {code:'stop_unavailable'});
    await assert.rejects(staleStop(), {code:'stop_unavailable'});
    assert.deepEqual([...f.values], saved);
    assert.equal(f.calls.length, before);
    const result = await f.restart().read(f.operation, entry);
    assert.equal(result.state, phase);
    if (phase === 'COMPLETED') assert.match(result.transcript, /Synthetic original/);
    if (phase === 'CANCELLED') {
      const calls = f.calls.length;
      assert.deepEqual(await f.restart().read(f.operation, entry), {state:phase});
      assert.equal(f.calls.length, calls);
    }
    assert.deepEqual([f.state.stops, f.state.cleanup, f.state.reservations, f.state.uploads], [undefined, 0, 2, 1]);
  }
});

test('wrong mode, missing session, different environment/scope and expired controls never cancel or reserve', async () => {
  const f=await legacyUnconfirmed(), signal=new AbortController().signal, before=f.calls.length;
  for (const [operation,recording] of [[{...f.operation,identifySpeakers:false},'synthetic.m4a'],
      [f.operation,'other.m4a'], [{...f.operation,workerURL:'https://other.test'},'synthetic.m4a'],
      [{...f.operation,accountScope:'c'.repeat(64)},'synthetic.m4a']]) {
    await assert.rejects(f.client.stopUnconfirmedSpeakerHandoff(operation,recording,signal));
  }
  const sessionKey=[...f.values.keys()].find(k=>k.startsWith('pro.session.'));
  const saved=JSON.parse(f.values.get(sessionKey));saved.controlExpiresAt=1;f.values.set(sessionKey,JSON.stringify(saved));
  await assert.rejects(f.client.stopUnconfirmedSpeakerHandoff(f.operation,'synthetic.m4a',signal));
  assert.equal(f.calls.length,before);
  const expired={...f.operation,id:'recorder-transcription-v2-1700000000-'+randomUUID()};
  f.values.set('pro.session.synthetic.m4a.'+expired.id,JSON.stringify({...saved,operation:expired.id}));
  await assert.rejects(f.client.read(expired,'synthetic.m4a'),{code:'control_expired'});
  assert.equal(f.calls.length,before);
});

test('failed local cancellation receipt is uncertain until the same session can be checked again', async () => {
  const f = await legacyUnconfirmed(), client=f.restart(), write=f.store.setItemAsync;
  f.store.setItemAsync=async(key,value)=>{if(key.endsWith('.confirmed-stop'))throw Error('storage unavailable');return write(key,value)};
  f.state.phase = 'CANCELLED';
  await assert.rejects(client.read(f.operation,entry));
  assert.equal(f.state.stops, undefined);
  assert.ok(![...f.values.keys()].some(k=>k.endsWith('.confirmed-stop')));
  f.store.setItemAsync=write;
  assert.deepEqual(await f.restart().read(f.operation,'synthetic.m4a'),{state:'CANCELLED'});
  assert.equal(f.state.uploads,1);assert.equal(f.state.reservations,2);assert.equal(f.state.stops,undefined);
});

test('non-opted-in clients preserve prior saved-speaker expiry and cannot stop an operation', async () => {
  const f=await legacyUnconfirmed(), ordinary=new ProClient(f.client.workerURL,'https://router.test',f.client.http,f.store,async()=>assert.fail());
  const before=f.calls.length;
  await assert.rejects(ordinary.stopUnconfirmedSpeakerHandoff(f.operation,'synthetic.m4a',new AbortController().signal));
  const expired={...f.operation,id:'recorder-transcription-v2-1700000000-'+randomUUID()};
  const sessionKey=[...f.values.keys()].find(k=>k.startsWith('pro.session.'));
  const saved=JSON.parse(f.values.get(sessionKey));
  f.values.set('pro.session.synthetic.m4a.'+expired.id,JSON.stringify({...saved,operation:expired.id,controlExpiresAt:1}));
  assert.deepEqual(await ordinary.read(expired,'synthetic.m4a'),{state:'EXPIRED'});
  assert.equal(f.calls.length,before);
});

test('original speaker status recovery reuses the saved Router, never reserves a replacement', async () => {
  const f = await legacyUnconfirmed(), before=f.calls.length;
  const client=f.restart(), signal=new AbortController().signal, recording='synthetic.m4a';
  assert.deepEqual(await client.readExistingOperation(f.operation,recording,signal),{state:'QUEUED',handoffUnconfirmed:true});
  f.state.rejectStatusOnce=true;
  await assert.rejects(client.readExistingOperation(f.operation,recording,signal),{code:'recovery_authorization'});
  const key=[...f.values.keys()].find(k=>k.startsWith('pro.session.'));
  const saved=JSON.parse(f.values.get(key));
  f.values.set(key,JSON.stringify({...saved,controlExpiresAt:1}));
  await assert.rejects(client.readExistingOperation(f.operation,recording,signal),{code:'control_expired'});
  f.values.set(key,JSON.stringify({...saved,scope:'different-scope'}));
  await assert.rejects(client.readExistingOperation(f.operation,recording,signal),{code:'recovery_unavailable'});
  await assert.rejects(client.readExistingOperation(f.operation,'different.m4a',signal),{code:'recovery_unavailable'});
  assert.deepEqual(f.calls.slice(before).map(c=>new URL(c.url).pathname),['/v1/sessions/tx_synthetic','/v1/sessions/tx_synthetic']);
  assert.deepEqual([f.state.reservations,f.state.uploads],[2,1]);
});

test('a saved ordinary Pro operation can recover after a transient status failure without new audio', async () => {
  const f=fixture(), recording='synthetic.m4a';
  await f.client.configure('synthetic-pro-key');
  await f.client.upload(f.operation,recording,f.file,async()=>'b'.repeat(64));
  const before=f.calls.length;
  f.state.phase='COMPLETED';
  const recovered=await f.client.readExistingOperation(f.operation,recording);
  assert.equal(recovered.state,'COMPLETED');assert.match(recovered.transcript,/Synthetic original/);
  assert.deepEqual(f.calls.slice(before).map(c=>new URL(c.url).pathname), ['/v1/sessions/tx_synthetic','/v1/sessions/tx_synthetic/transcript']);
  assert.deepEqual([f.state.reservations,f.state.uploads],[1,1]);
});

test('an admission-shaped 422 cannot make the original recoverable session terminal', async () => {
  const f=await legacyUnconfirmed(), client=f.restart();
  f.state.speakerDeniedWhileReading=true;
  await assert.rejects(client.readExistingOperation(f.operation,'synthetic.m4a'),{code:'recovery_unavailable'});
  assert.equal(f.state.phase,'QUEUED');assert.equal(f.state.reservations,2);assert.equal(f.state.uploads,1);
  f.state.speakerDeniedWhileReading=false;
  assert.deepEqual(await client.readExistingOperation(f.operation,'synthetic.m4a'),{state:'QUEUED',handoffUnconfirmed:true});
});

test('a cleaned or expired status does not license replacement of the saved original', async () => {
  const f=await legacyUnconfirmed(), client=f.restart();
  for(const state of ['EXPIRED','CLEANED']) {
    f.state.phase=state;
    await assert.rejects(client.readExistingOperation(f.operation,'synthetic.m4a'),{code:'recovery_unavailable'});
  }
  assert.deepEqual([f.state.reservations,f.state.uploads],[2,1]);
});

for (const receipt of ['current', 'expired', 'missing']) {
  for (const version of [67, 68]) {
    test('v' + version + ' speaker request with ' + receipt + ' receipt rejects a second valid key for the same account', async () => {
      const f = await readySpeaker();
      if (version === 67) {
        delete f.operation.uploadKeyDigest;
        f.values.set('transcription.' + entry, JSON.stringify(f.operation));
      }
      if (receipt === 'missing') f.values.delete(f.key);
      else f.change({
        uploadKeyDigest: version === 67 ? undefined : originalDigest,
        uploadExpiresAt: receipt === 'expired' ? 1 : f.receipt.uploadExpiresAt,
      });
      const saved = new Map(f.values);
      f.state.currentKey = 'synthetic-second-key';
      await f.client.configure(f.state.currentKey);
      if (receipt === 'missing') await f.setup().catch(() => {});
      await f.upload().catch(() => {});
      f.zero();
      assert.equal(f.state.reservations, 1);
      assert.equal(f.values.get(f.key), saved.get(f.key));
      assert.equal(f.values.get('transcription.' + entry), saved.get('transcription.' + entry));
      if (receipt === 'missing') {
        const error = await f.status().catch(e => e);
        assert.equal(error instanceof MissingSpeakerSession, false);
      } else {
        assert.deepEqual(await f.status(), { state: 'RESERVED', uploadBlocked: true });
        f.state.phase = 'COMPLETED';
        assert.match((await f.status()).transcript, /Synthetic original/);
      }
    });
  }
}

test('a missing key binding cannot be reconstructed from the profile, request or receipt', async () => {
  for (const source of ['request', 'receipt', 'both', 'unbound request without receipt']) {
    const f = await readySpeaker();
    if (source !== 'receipt') {
      delete f.operation.uploadKeyDigest;
      f.values.set('transcription.' + entry, JSON.stringify(f.operation));
    }
    if (source !== 'request') f.change({ uploadKeyDigest: undefined });
    if (source === 'unbound request without receipt') {
      f.values.delete(f.key);
      await f.client.read(f.operation, entry).catch(() => {});
      await f.setup().catch(() => {});
      assert.equal(f.values.has(f.key), false);
    }
    await f.upload().catch(() => {});
    f.zero();
    assert.equal(f.state.reservations, 1);
  }
});

test('a changed saved key binding during setup or renewal cannot be overwritten', async () => {
  for (const kind of ['setup', 'renewal']) {
    const f = await readySpeaker();
    if (kind === 'setup') f.values.delete(f.key);
    else f.change({uploadExpiresAt: 1});
    const receipt = f.values.get(f.key);
    const wait = Promise.withResolvers(), started = Promise.withResolvers();
    f.state.onReserve = () => { started.resolve(); return wait.promise; };
    const result = kind === 'setup' ? f.setup() : f.upload();
    await started.promise;
    f.values.set('transcription.' + entry, JSON.stringify({...f.operation, uploadKeyDigest: 'c'.repeat(64)}));
    wait.resolve();
    await result.catch(() => {});
    f.zero();
    assert.equal(f.values.get(f.key), receipt);
  }
});

test('closing confirmed setup cancels the last pre-reservation wait before React cleanup', async () => {
  const src = readFileSync(new URL('./Transcript.tsx', import.meta.url), 'utf8');
  const section = (start, end) => stripTypeScriptTypes(src.slice(src.indexOf(start), src.indexOf(end, src.indexOf(start))));
  const handlers = [
    section('function confirmSetup() {', 'async function retryHandoff() {'),
    section('const canGoBack =', '// Web can switch an inspector'),
    'return {confirmSetup, requestClose};',
  ].join('\n');
  for (const previous of ['missing','rejected']) for (const order of ['before teardown','after teardown','stay open']) {
    const f = await readySpeaker();
    const lifetime = new AbortController();
    const blocked = Promise.withResolvers(), resume = Promise.withResolvers();
    if (previous === 'missing') f.values.delete(f.key);
    else {
      f.state.rotate = true;
      f.state.control = 'new'.repeat(10);
    }
    await assert.rejects(f.status(), MissingSpeakerSession);
    f.state.onIdentity = () => {
      const read = f.store.getItemAsync;
      f.store.getItemAsync = async key => {
        if (key === f.profile) { blocked.resolve(); await resume.promise; }
        return read(key);
      };
    };
    let confirm, closed = false;
    const deps = {
      lifetime, android:true, service:'staging', restoreLifetime:{current:lifetime}, sameOperationRecovery:true,
      paidOperation:f.operation, missingSetup:f.operation.id, statusUnknown:true, recording:{name:entry, ...f.file},
      operationKey:'transcription.' + entry, submission:{current:null}, manualStatusCheck:{current:false},
      statusRead:{current:null}, copying:{current:false}, exportPending:{current:false}, unsavedOpenAI:undefined,
      busy:false, preparingCopy:false, summaryLocked:false, showInfo:false, showSummaryTools:false,
      showOriginal:false, editingReader:false, dirty:false, workspace:undefined, canLeaveTranscript,
      canAccessRecording:()=>true, assertRecordingAvailable(){}, assertSavedProBinding:async()=>{},
      committedResult:async()=>undefined, clientForOperation:()=>f.client, readOperationWithDeadline,
      runRecordingSubmit:async (_key,_id,action)=>{await action(); return true;},
      confirmRecorderAction:(_title,_body,_label,action)=>{confirm=action;}, onClose:()=>{closed=true;},
      finishObservation:async()=>{}, setMessage(){}, setCheckingStatus(){}, setRetryBlocked(){},
      setMissingSetup(){}, setStatusUnknown(){},
    };
    const screen = new Function(...Object.keys(deps), handlers)(...Object.values(deps));
    screen.confirmSetup();
    const pending = confirm();
    await blocked.promise;
    if (order !== 'stay open') {
      screen.requestClose();
      assert.ok(closed && lifetime.signal.aborted);
      if (order === 'after teardown') lifetime.abort();
    }
    resume.resolve();
    await pending;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.state.reservations, order === 'stay open' ? 2 : 1);
    assert.equal(f.values.has(f.key), previous === 'rejected' || order === 'stay open');
    f.zero();
  }
});

function submitHandler() {
  const source = readFileSync(new URL('./Transcript.tsx', import.meta.url),'utf8');
  const submit = source.slice(source.indexOf('async function submit() {'), source.indexOf('function confirmSetup() {'));
  const lock = readFileSync(new URL('./recordingSubmit.ts', import.meta.url),'utf8')
    .replace(/^import .*$/gm,'').replace('export async function','async function');
  return stripTypeScriptTypes(lock + '\n' + submit) + ';return submit;';
}

test('v67 cancellation and cleaned no-speech require a checked successor before ordinary Pro or Free', async () => {
  const handler = submitHandler();
  for (const state of ['CANCELLED','NO_SPEECH']) for (const usePro of [true,false]) {
    for (const durable of [true,false]) {
      const f=fixture(false,true);
      await f.client.configure('synthetic-pro-key');
      const paid={...f.operation,identifySpeakers:true, sourceBytes:1_000_000};
      const pointer='transcription.'+entry;
      const proof='pro.session.'+entry+'.'+paid.id+(state==='CANCELLED'?'.confirmed-stop':'.no-speech-cleaned');
      f.values.set(pointer,JSON.stringify(paid));
      f.values.set(proof,state==='CANCELLED'?paid.accountScope:'1');
      let disk=new Map(f.values), transfers=0;
      f.store.confirmSpeakerState=async keys=>{
        if (keys.length===1 && keys[0]===pointer && !durable) return false;
        if (!keys.every(k=>f.values.has(k))) return false;
        disk=new Map(f.values);
        return true;
      };
      const deps={
        service:'staging',android:true,usePro,supportsPro:true,publicStore:false,stagingInterviewBridge:false,
        serviceReady:true,connecting:false,busy:false,isOpenAI:false,operationEnded:true,unsavedOpenAI:undefined,
        canAccessRecording:()=>true,assertRecordingAvailable(){},workspace:undefined,recordingSummary:undefined,
        recording:{name:entry,size:paid.sourceBytes,exists:true}, recordingDurationMillis:async()=>60_000,
        operationKey:pointer,operation:paid.id,paidOperation:paid,freeOperation:undefined,identifySpeakers:false,
        audioSubmissionBlocked:false,job:{state},statusUnknown:false,cleanupRetryNeeded:false,restoreLifetime:{current:new AbortController()},
        submission:{current:null},manualStatusCheck:{current:false},confirmRecoveryCopyUpload,
        SecureStore:f.store,deniedSpeakerSetup,NoTranscribedSpeech,KnownServiceFailure,ProServiceError,
        SpeakerReservationDenied,PRO_SOURCE_LIMIT,randomUUID,terminal:new Set([state]),committedResult:async()=>{},
        proClient:f.client,keyDigest,proUploadBinding:{accountScope:paid.accountScope,uploadKeyDigest:originalDigest},
        gatewayAvailable:()=>true,freeRecordingLimit:()=>undefined,
        connectGateway:async()=>({service:'staging',accountScope:paid.accountScope}),
        request:async(free,_,signal,pro)=>{
          assert.deepEqual(JSON.parse(disk.get(pointer)),free??pro);
          transfers++;
        },
        forgetProNoSpeech:async()=>{assert.ok(durable);},
        setServiceReady(){},setMessage(){},setJob(){},setBusy(){},setRestoreAttempt(){},setStatusUnknown(){},
        setOperation(){},setPaidOperation(){},setFreeOperation(){},setProDenied(){},speakerUnavailable:()=>false,
      };
      await new Function(...Object.keys(deps),handler)(...Object.values(deps))();
      assert.equal(transfers,Number(durable),[state,usePro,durable].join(' '));
      f.values.clear();
      disk.forEach((v,k)=>f.values.set(k,v));
      const recovered=JSON.parse(f.values.get(pointer));
      assert.equal(recovered.id!==paid.id,durable);
      if (!durable) await restart(f).assertSpeakerRestart(paid,entry,state,undefined,new AbortController().signal);
      else assert.equal(recovered.lane,usePro?'pro':'free');
    }
  }
});

test('a held restart rechecks the old refusal on both sides of suspended Pro and Free preparation', async () => {
  const handler=submitHandler();
  for (const usePro of [false,true]) for (const identifySpeakers of [false,true]) {
    for (const conflict of ['spent','opposite','scope','size','worker','digest','receipt','read','Back','after lock','during preparation','none']) {
      const f = fixture(false,true);
      await f.client.configure('synthetic-pro-key');
      f.operation.identifySpeakers = true;
      f.operation.sourceBytes = f.file.size = 1_000_000;
      f.state.reject = {endpoint:'reserve', code:403};
      const attempt = f.store.speakerAttempt;
      f.store.speakerAttempt = async (digest, action) => {
        if (action === 'deny-authorization') throw Error('file open');
        return attempt(digest,action);
      };
      await assert.rejects(initialSpeaker(f,async()=>assert.fail()), {code:'first_reservation_denied'});
      f.state.reject = undefined;
      const operationKey = 'transcription.' + entry;
      const paid = {...f.operation,authorizationDeniedBeforeUpload:true};
      const receipt = 'pro.session.' + entry + '.' + paid.id;
      const change = () => f.values.set(receipt, 'another receipt');
      const client = restart(f);
      assert.equal(await client.savedRefusal(paid,entry),'authorization');
      const owner = new AbortController();
      let transfers = 0, guests = 0, warning;
      const deps = {
        service:'staging', android:true, usePro, supportsPro:true, publicStore:false, stagingInterviewBridge:false,
        serviceReady:true, connecting:false, busy:false, isOpenAI:false, operationEnded:true, unsavedOpenAI:undefined,
        canAccessRecording:()=>true, assertRecordingAvailable(){}, workspace:undefined, recordingSummary:undefined,
        recording:{name:entry,...f.file,exists:true}, recordingDurationMillis:async()=>{
          if (conflict === 'during preparation') change();
          return 60_000;
        },
        operationKey, operation:paid.id, paidOperation:paid, freeOperation:undefined, identifySpeakers,
        audioSubmissionBlocked:false, job:{state:'FAILED'}, statusUnknown:false, restoreLifetime:{current:owner},
        submission:{current:null}, manualStatusCheck:{current:false}, confirmRecoveryCopyUpload,
        SecureStore:f.store, deniedSpeakerSetup, NoTranscribedSpeech, KnownServiceFailure, ProServiceError,
        SpeakerReservationDenied, PRO_SOURCE_LIMIT, randomUUID, terminal:new Set(['FAILED']),
        committedResult:async()=>{ if (conflict === 'after lock') change(); },
        proClient:client, keyDigest, proUploadBinding:{accountScope:f.state.scope,uploadKeyDigest:originalDigest},
        gatewayAvailable:()=>true,freeRecordingLimit:()=>undefined,
        connectGateway:async()=>{ guests++; return {service:'staging',accountScope:f.state.scope}; },
        request:async()=>{ transfers++; }, setServiceReady(){}, setMessage(value){warning=value;},
        setJob(){}, setBusy(){}, setRestoreAttempt(){}, setStatusUnknown(){}, setOperation(){},
        setPaidOperation(){}, setFreeOperation(){}, setProDenied(){}, speakerUnavailable:()=>false,
      };
      const confirm = new Function(...Object.keys(deps),handler)(...Object.values(deps));
      const patch = {scope:{accountScope:'b'.repeat(64)}, size:{sourceBytes:1},
        worker:{workerURL:'https://different.test'}, digest:{uploadKeyDigest:'d'.repeat(64)}}[conflict];
      if (patch) f.values.set(operationKey,JSON.stringify({...paid,...patch}));
      if (conflict === 'spent' || conflict === 'opposite')
        f.attempts.set(keyDigest(paid.id),conflict === 'spent' ? 'claim' : 'deny-speaker');
      if (conflict === 'receipt') change();
      if (conflict === 'Back') owner.abort();
      const read = f.store.getItemAsync;
      if (conflict === 'read') f.store.getItemAsync = async key => {
        if (key === receipt) throw Error('storage');
        return read(key);
      };
      const before = f.values.get(operationKey);
      const calls = f.calls.length;
      await confirm();
      const valid = conflict === 'none';
      assert.equal(transfers,Number(valid),[usePro, identifySpeakers, conflict, warning].join(' '));
      assert.equal(f.values.get(operationKey) === before,!valid);
      if (!valid) assert.deepEqual([guests,f.calls.length], [0,calls]);
      if (!valid) {
        const cold = restart(f);
        if (conflict === 'read') await assert.rejects(cold.savedRefusal(paid,entry));
        else assert.equal(await cold.savedRefusal(paid,entry), conflict === 'Back' ? 'authorization' : undefined);
        await assert.rejects(cold.resumeSetup(f.operation,entry,new AbortController().signal));
      }
      assert.deepEqual([f.state.cleanup,f.state.stops,f.state.uploads,f.state.reservations], [0,undefined,0,0]);
    }
  }
});

test('native Back, remount and credential changes while awaiting the submission lock', async t => {
  const src = readFileSync(new URL('./Transcript.tsx', import.meta.url), 'utf8');
  function section(start, end) {
    const i = src.indexOf(start), j = src.indexOf(end, i+1);
    assert.ok(i >= 0 && j > i, start);
    return stripTypeScriptTypes(src.slice(i,j));
  }
  const handlers = [
    section('async function assertSavedProBinding(', 'function cleanupCompleted('),
    section('async function request(free:', 'async function persistResult('),
    section('async function submit() {', 'function confirmSetup() {'),
    section('const canGoBack =', '// Web can switch an inspector'),
    'let active = true; function unmount() {',
    section('active = false;\n      lifetime.abort();', '};\n  }, [operationKey, restoreAttempt]'),
    '} return {submit,requestClose,unmount};',
  ].join('\n');
  const lock = readFileSync(new URL('./recordingSubmit.ts', import.meta.url),'utf8').replace(/^import .*$/gm,'').replace('export async function','async function');
  const deaths = ['ready', 'permit cache', 'permit', 'pointer cache', 'pointer', 'before reserve'];
  for (const fresh of [true,false]) for (const action of ['dismiss', 'dismiss and switch', 'change account', 'change key',
    'stale operation', 'remount', 'late dismissal', 'intended', ...(fresh ? deaths : [])]) {
    await t.test((fresh ? 'new ' : 'resume ') + action, async () => {
      const f = fresh ? fixture(false,true) : await readySpeaker();
      if (fresh) await f.client.configure('synthetic-pro-key');
      const runRecordingSubmit = new Function('SecureStore',stripTypeScriptTypes(lock)+';return runRecordingSubmit;')(f.store);
      const operationKey = 'transcription.' + entry;
      const before = f.values.get(operationKey);
      let cold;
      if (deaths.includes(action)) {
        // Stop in the real submit path after each initialization write,
        // including Expo returning success for an in-memory change only.
        let disk = new Map(f.values);
        const interrupt = point => {
          if (cold || action !== point) return;
          cold = disk;
          throw new Error('Synthetic interruption');
        };
        const {speakerAttempt, setItemAsync, confirmSpeakerState} = f.store;
        f.store.speakerAttempt = async (digest, kind) => {
          const ok = await speakerAttempt(digest,kind);
          if (kind === 'begin') interrupt('ready');
          return ok;
        };
        f.store.setItemAsync = async (key,value) => {
          await setItemAsync(key,value);
          const name = key === operationKey ? 'pointer' : 'permit';
          interrupt(name + ' cache');
          disk = new Map(f.values);
          interrupt(name);
        };
        f.store.confirmSpeakerState = async slots => {
          const ok = await confirmSpeakerState(slots);
          if (ok) disk = new Map(f.values);
          if (slots.includes(operationKey)) interrupt('before reserve');
          return ok;
        };
      }
      const wait = Promise.withResolvers(), entered = Promise.withResolvers();
      const read = f.store.getItemAsync;
      f.store.getItemAsync = async key => {
        if (key === operationKey) { entered.resolve(); await wait.promise; }
        return read(key);
      };
      const lifetime = new AbortController(), submission = {current:null};
      let closed = false;
      const deps = {
        service:'staging', android:true, usePro:true, supportsPro:true, publicStore:false, stagingInterviewBridge:false,
        serviceReady:true, connecting:false, busy:false, isOpenAI:false, operationEnded:false, unsavedOpenAI:undefined,
        canAccessRecording:()=>true, assertRecordingAvailable(){}, workspace:undefined, recordingSummary:undefined,
        recording:{name:entry,...f.file,exists:true}, recordingDurationMillis:async()=>2_685_000,
        operationKey, operation:fresh ? undefined : f.operation.id, paidOperation:fresh ? undefined : f.operation,
        identifySpeakers:true, audioSubmissionBlocked:false, job:fresh ? undefined : {state:'RESERVED'},
        statusUnknown:false, restoreLifetime:{current:lifetime}, lifetime, submission, statusRead:{current:null},
        manualStatusCheck:{current:false}, copying:{current:false}, exportPending:{current:false},
        preparingCopy:false, summaryLocked:false, showInfo:false, showSummaryTools:false, showOriginal:false,
        editingReader:false, dirty:false, onClose:()=>{closed=true;}, canLeaveTranscript, confirmRecoveryCopyUpload,
        runRecordingSubmit, SecureStore:f.store, deniedSpeakerSetup, NoTranscribedSpeech, KnownServiceFailure,
        ProServiceError, SpeakerReservationDenied, MissingSpeakerSession, PRO_SOURCE_LIMIT, randomUUID,
        terminal:new Set(['FAILED','CANCELLED','CLEANED','EXPIRED']), committedResult:async()=>undefined,
        proClient:f.client, clientForOperation:()=>f.client, hashRecording:async()=>'b'.repeat(64),
        proUploadBinding:{accountScope:f.state.scope,uploadKeyDigest:originalDigest},
        keyDigest:key=>createHash('sha256').update(key).digest('hex'),
        finishObservation:async obs=>obs, setMessage(){}, setJob(){}, setBusy(){}, setRestoreAttempt(){},
        setStatusUnknown(){}, setOperation(){}, setPaidOperation(){}, setFreeOperation(){}, setProDenied(){},
      };
      const screen = new Function(...Object.keys(deps),handlers)(...Object.values(deps));
      const observed = Promise.withResolvers(), releaseStatus = Promise.withResolvers();
      if (action === 'late dismissal') {
        f.state.onStatus = () => { observed.resolve(); return releaseStatus.promise; };
      }
      const pending = screen.submit();
      const guarded = !!submission.current;
      await entered.promise;
      screen.requestClose();
      if (action.startsWith('dismiss')) screen.unmount();
      if (action === 'remount') deps.restoreLifetime.current = new AbortController();
      if (action === 'change account' || action === 'change key' || action === 'dismiss and switch') {
        if (action !== 'change key') f.state.scope = 'c'.repeat(64);
        f.state.currentKey = 'synthetic-second-key';
        await f.client.configure(f.state.currentKey);
      }
      if (action === 'stale operation') f.values.set(operationKey, JSON.stringify({id:'replacement'}));
      if (action === 'intended') await screen.submit();
      wait.resolve();
      if (action === 'late dismissal') {
        await observed.promise;
        screen.unmount();
        releaseStatus.resolve();
      }
      await pending;
      const intended = action === 'intended';
      assert.equal(f.state.uploads, intended ? 1 : 0);
      assert.equal(f.state.reservations, intended ? 2 : fresh && action !== 'late dismissal' ? 0 : 1);
      assert.ok(guarded);
      assert.equal(closed,false);
      assert.equal(submission.current,null);
      if (deaths.includes(action)) {
        assert.ok(cold);
        f.values.clear();
        for (const [key,value] of cold) f.values.set(key,value);
        const visible = JSON.parse(f.values.get(operationKey) ?? 'null');
        if (['pointer','before reserve'].includes(action)) {
          assert.ok(visible);
          const reopened = restart(f);
          await assert.rejects(reopened.read(visible, entry), MissingSpeakerSession);
          assert.equal(f.state.reservations, 0);
          const result = await reopened.resumeSetup(visible, entry, new AbortController().signal);
          assert.deepEqual(result, {state:'RESERVED'});
          assert.equal(f.state.requestKey, visible.id);
          assert.equal(f.state.created, 1);
        } else {
          assert.equal(visible,null);
          assert.equal(await runRecordingSubmit(operationKey,undefined,async()=>{}),true);
        }
        assert.equal(f.state.uploads, 0);
        return;
      }
      if (intended) {
        assert.equal(JSON.parse(f.values.get(operationKey)).uploadKeyDigest,originalDigest);
        assert.equal(f.values.get(operationKey).includes('synthetic-pro-key'),false);
      } else if (action === 'late dismissal') assert.ok(f.values.has(operationKey));
      else if (action !== 'stale operation') assert.equal(f.values.get(operationKey),before);
      const shown = JSON.parse(f.values.get(operationKey) ?? 'null')?.id;
      assert.equal(await runRecordingSubmit(operationKey,shown,async()=>{}),true);
    });
  }
});
