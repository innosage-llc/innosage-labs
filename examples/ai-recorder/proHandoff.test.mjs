import assert from 'node:assert/strict';
import test from 'node:test';
import { ProClient } from './ProClient.ts';
import { services } from './ServiceConfig.ts';
import { classifyProStatus, canPollFresh, withProAction } from './proHandoff.ts';

const name = 'synthetic.m4a';
const environment = services.staging;
const scope = 'a'.repeat(64);
const id = 'recorder-transcription-v2-1900086400-11111111-2222-3333-4444-555555555555';
const operation = { id, accountScope: scope, workerURL: environment.workerURL,
  identifySpeakers: false, lane: 'pro', sourceBytes: 32 };
const key = 'pro.session.' + name + '.' + id;
const sid = 'tx_' + 'X'.repeat(32);
const sessionPath = environment.routerURL + '/v1/sessions/' + sid;
const now = () => Math.floor(Date.now() / 1000);

function fixture() {
  const calls = [];
  const writes = [];
  const values = new Map();
  const session = { routerBaseUrl: environment.routerURL, sessionId: sid, operation: id, scope,
    state: 'RESERVED', decision: 'created', controlExpiresAt: now()+86400, uploadExpiresAt: now()+600,
    maxBytes: 1024, allowedContentTypes: ['audio/mp4'], controlCapability: 'c'.repeat(32), uploadCapability: 'u'.repeat(32) };
  const storage = {
    async getItemAsync(k) { return values.get(k) ?? null; },
    async setItemAsync(k, value) { writes.push(k); values.set(k,value); },
    async deleteItemAsync(k) { writes.push(k); values.delete(k); },
  };
  const f = { calls, writes, values, session, status: { state: 'RESERVED' }, staged: false, saved: false };
  async function http(url, init) {
    calls.push([init.method || 'GET', url]);
    if (url===environment.workerURL+'/api/transcriptions/identity') return Response.json({ success: true, accountScope: scope });
    if (url===environment.workerURL+'/api/transcriptions/reserve') {
      assert.equal(init.method,'POST');
      return f.denied ?? Response.json(session);
    }
    assert.equal(init.cache,'no-store');
    assert.equal(init.redirect,'error');
    assert.equal(init.headers.Authorization,'Bearer '+session.controlCapability);
    if (url===sessionPath+'/transcript') {
      f.onRead?.();
      return new Response('Synthetic fixture');
    }
    if (url===sessionPath+'/cleanup') {
      assert.ok(f.saved);
      return Response.json({state:'CLEANED'});
    }
    assert.equal(url,sessionPath);
    f.onStatus?.();
    return Response.json(f.status,{status:f.code ?? 200});
  }
  async function upload(url, file, headers) {
    calls.push(['PUT',url]);
    assert.equal(url,sessionPath+'/upload');
    assert.equal(file.size,operation.sourceBytes);
    assert.ok(f.staged);
    assert.equal(headers.Authorization,'Bearer '+session.uploadCapability);
    f.status={state:'QUEUED',stagedBytes:file.size,failureCode:'edge_submit_uncertain'};
    if (f.lost) throw new TypeError('reply unavailable');
  }
  function reopen() { return new ProClient(environment.workerURL,environment.routerURL,http,storage,upload); }
  f.client=reopen();
  f.seed=()=>values.set(key,JSON.stringify(session));
  f.check=(mode='status')=>reopen().readExistingOperation(operation,name,undefined,mode);
  f.submit=()=>f.client.sendNewRecording(operation,name,{size:32},async()=>'b'.repeat(64),undefined,async()=>{
    assert.ok(values.has(key));
    f.staged=true;
  });
  return f;
}

test('cold build 89 intent with saved control can only check the original operation',async()=>{
  const f=fixture();
  f.seed();
  const cases=[
    ['RESERVED',undefined,'reserved'], ['UPLOADING',undefined,'uploading'],
    ['STAGED',undefined,'staged'],['QUEUED',undefined,'staged'],['QUEUED','staged','staged'],
    ['QUEUED','unconfirmed','unconfirmed'],['QUEUED','protected','protected'],
    ['QUEUED','accepted','accepted'],['PROCESSING','accepted','processing'],
    ['COMPLETED','accepted','ready'], ['COMPLETED','protected','protected'],
    ['FAILED','failed','failed'],['CANCELLED',undefined,'cancelled'],
    ['FAILED','protected','protected'],['CANCELLED','protected','protected'],
  ];
  for (const [state,handoff,phase] of cases) {
    f.status={state,handoff,...(!['RESERVED','UPLOADING'].includes(state)?{stagedBytes:32,receivedBytes:32}:{})};
    const result=await f.check();
    assert.equal(result.proPhase,phase);
    assert.notEqual(result.state,'COMPLETED');
    assert.equal(result.transcript,undefined);
    assert.equal(canPollFresh(phase),['uploading','staged','accepted','processing'].includes(phase));
  }
  assert.deepEqual(f.calls,cases.map(()=>['GET',sessionPath]));
  assert.deepEqual(f.writes,[]);
});

test('missing or expired control, scope or session drift cannot reserve, authorize upload or clean up',async()=>{
  for (const change of [null,{sessionId:'tx_wrong'},{scope:'b'.repeat(64)},{operation:'another'},
    {controlExpiresAt:now()+1},{controlCapability:'lost'},{routerBaseUrl:services.production.routerURL}]) {
    const f=fixture();
    if (change) { Object.assign(f.session,change); f.seed(); }
    await assert.rejects(f.check());
    assert.deepEqual(f.calls,[]);
    assert.deepEqual(f.writes,[]);
  }
  for(const code of [401,403,409,422,503]){
    const f=fixture();f.seed();f.code=code;f.status={error:'speaker_unavailable'};
    await assert.rejects(f.check());
    assert.deepEqual(f.calls,[['GET',sessionPath]]);
    assert.deepEqual(f.writes,[]);
  }
});

test('a stale or contradictory response cannot imply acceptance or enable resubmission',async()=>{
  for (const state of [{state:'QUEUED',stagedBytes:31},{state:'PROCESSING',handoff:'staged',stagedBytes:32},
    {state:'COMPLETED',handoff:'unconfirmed',stagedBytes:32},{state:'QUEUED',handoff:'accepted',stagedBytes:32,failureCode:'edge_submit_uncertain'},
    {state:'FAILED',handoff:'accepted'},{state:'UNRECOGNIZED'},{state:'COMPLETED'}]) {
    assert.equal(classifyProStatus(state,32),undefined);
  }
  const f=fixture();f.seed();f.onStatus=()=>f.values.delete(key);
  await assert.rejects(f.check(),{code:'recovery_unavailable'});
  assert.deepEqual(f.calls,[['GET',sessionPath]]);
});

test('lost transfer, retap and cold reopen never issue a second reservation or upload',async()=>{
  const f=fixture();f.lost=true;
  await f.client.configure('synthetic-key');
  await assert.rejects(f.submit(),/reply unavailable/);
  await assert.rejects(f.submit(),{code:'recovery_unavailable'});
  const check=await f.check();
  assert.equal(check.proPhase,'unconfirmed');
  assert.ok(check.localHandoffDiagnostic?.reference.startsWith('RH1-'));
  assert.equal((await f.check('save')).proPhase,'unconfirmed');
  assert.equal(f.calls.filter(([verb])=>verb==='PUT').length,1);
  assert.equal(f.calls.filter(([verb])=>verb==='POST').length,1);
  assert.ok(f.calls.slice(-2).every(([verb,url])=>verb==='GET' && url===sessionPath));
});

test('only an explicit save rechecks completion, reads the result and permits subsequent confirmed cleanup',async()=>{
  const f=fixture(); await f.client.configure('synthetic-key');
  assert.equal((await f.submit()).proPhase,'unconfirmed');
  f.calls.length=0;f.status={state:'COMPLETED',handoff:'accepted',stagedBytes:32};
  assert.equal((await f.check()).state,'RESULT_READY');
  assert.deepEqual(f.calls,[['GET',sessionPath]]);
  assert.equal((await f.check('save')).transcript,'Synthetic fixture');
  assert.deepEqual(f.calls.slice(1),[['GET',sessionPath],['GET',sessionPath+'/transcript']]);
  f.saved=true;
  await f.client.cleanup(operation,name,true);
  assert.deepEqual(f.calls.at(-1),['POST',sessionPath+'/cleanup']);
  assert.equal(f.values.has(key),false);
});

test('a late result for a superseded operation cannot be returned or cleaned',async()=>{
  const f=fixture();f.seed();
  f.status={state:'COMPLETED',stagedBytes:32};
  f.onRead=()=>f.values.delete(key);
  await assert.rejects(f.check('save'),{code:'recovery_unavailable'});
  assert.equal(f.calls.length,2);
  assert.deepEqual(f.writes,[]);
});

test('an existing key and an ambiguous upstream failure never grant another transfer',async()=>{
  const f=fixture();f.session.decision='idempotent';
  await f.client.configure('synthetic-key');
  assert.equal((await f.submit()).proPhase,'reserved');
  assert.equal(f.staged,false);
  for(const [status,value,code] of [[409,{decision:'busy'},'reservation_refused'],
      [422,{success:false,error:'speaker_unavailable'},'reservation_refused'],
      [503,{success:false,error:'transcription_capacity_unavailable'},'reservation_refused'],
      [503,{success:false,error:'upstream_unavailable'},'recovery_unavailable'],
      [503,{error:'upstream_malformed'},'recovery_unavailable']]){
    const g=fixture();await g.client.configure('synthetic-key');
    g.denied=Response.json(value,{status});
    await assert.rejects(g.submit(),{code});
    assert.equal(g.staged,false);
    assert.equal(g.calls.some(([method])=>method==='PUT'),false);
  }
});

test('same recording is serialized across remounts while other recordings can progress',async()=>{
  const pending=Promise.withResolvers();
  const task=withProAction(key,()=>pending.promise);
  assert.equal(await withProAction(key,async()=>assert.fail('duplicate')),false);
  assert.equal(await withProAction(key+'2',async()=>{}),true);
  pending.resolve();assert.equal(await task,true);
  assert.equal(await withProAction(key,async()=>{}),true);
});

test('a failed job still awaiting retirement stays protected even without staged byte details',async()=>{
  const f=fixture(); f.seed();
  for(const failureCode of ['pro_accepted_expired','pro_retirement_pending','pro_result_conflict']){
    f.status={state:'FAILED',handoff:'protected',failureCode};
    const result=await f.check('save');
    assert.equal(result.state,'PROTECTED');
    assert.equal(result.proPhase,'protected');
    assert.equal(result.transcript,undefined);
  }
  assert.deepEqual(f.calls,Array.from({length:3},()=>['GET',sessionPath]));
  assert.deepEqual(f.writes,[]);
});
