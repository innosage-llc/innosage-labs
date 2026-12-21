import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { services } from './ServiceConfig.ts';
import { ProClient } from './ProClient.ts';
import { diagnosticApplies, snapshotHandoff, diagnosticFromObservation } from './handoffDiagnostic.ts';

const recording = 'fixture.only';
const staged = services.staging;
const saved = { lane: 'pro', id: 'fixture-operation', workerURL: staged.workerURL, accountScope: 'fixture-account',
  identifySpeakers: false, sourceBytes: 32 };
const selection = { recording, operation: saved, service: 'staging' };
const at = Date.UTC(2026,11,21,2,11,1);
const sessionId = 'tx_' + 'Abcd0123'.repeat(4);
const session = { sessionId, routerBaseUrl: staged.routerURL, operation: saved.id, scope: saved.accountScope,
  uploadCapability: 'SECRET_UPLOAD_FIXTURE', controlCapability: 'SECRET_CONTROL_FIXTURE',
  controlExpiresAt: Math.floor(Date.now()/1000)+10000 };
const warning = {state:'QUEUED',failureCode:'edge_submit_uncertain'};
const reference = 'RH1-' + createHash('sha256').update('innosage:recorder:staging-pro-handoff:v1\0'+sessionId).digest('hex');
const expected = {environment:'Staging Pro',status:'Upload handoff unconfirmed',
  observedAt:'2026-12-21T02:11:01.000Z',source:'Last observed on this device',reference};
const capture = () => diagnosticFromObservation(saved,session,warning,at);

test('device observation exposes only five exact fields, with a cross-language stable support reference', () => {
  const actual = capture();
  assert.deepEqual(actual, expected);
  const shown=JSON.stringify(actual);
  for(const secret of [recording, saved.id, saved.accountScope, staged.routerURL, sessionId, session.uploadCapability, session.controlCapability])
    assert.ok(!shown.includes(secret));
});

test('queued without the marker, completion, unrelated failure, and invalid local clock have no diagnostic', () => {
  for(const status of [{state:'QUEUED'},{state:'COMPLETED'}, {state:'FAILED',failureCode:warning.failureCode},
    {state:'PROCESSING',failureCode:warning.failureCode}])
    assert.equal(diagnosticFromObservation(saved,session,status,at),undefined);
  for(const stamp of [0,Infinity,1.2,Number.MAX_SAFE_INTEGER])
    assert.equal(diagnosticFromObservation(saved,session,warning,stamp),undefined);
});

test('reference requires matching operation/account, exact Staging binding and Router session format', () => {
  for(const changes of [{scope:'wrong'},{operation:'different'},{routerBaseUrl:services.production.routerURL},
    {sessionId:'tx_123'}, {sessionId:session.controlCapability}])
    assert.equal(diagnosticFromObservation(saved,{...session,...changes},warning,at),undefined);
  assert.equal(diagnosticFromObservation({...saved,workerURL:services.production.workerURL},session,warning,at),undefined);
  assert.equal(diagnosticFromObservation({...saved,lane:'free'}, session,warning,at),undefined);
});

test('selection binds the last observation across recording, operation, service and option switches', () => {
  const entry=snapshotHandoff(selection,capture());
  assert.equal(diagnosticApplies(entry,selection),true);
  assert.equal(diagnosticApplies(entry,{...selection,recording:'another fixture'}),false);
  assert.equal(diagnosticApplies(entry,{...selection,service:'production'}),false);
  assert.equal(diagnosticApplies(undefined,selection),false);
  for(const operation of [{...saved,id:'other'},{...saved,accountScope:'other'},{...saved,identifySpeakers:true},
    {...saved,sourceBytes:33},{...saved,workerURL:services.production.workerURL},{...saved,lane:'free'}])
    assert.equal(diagnosticApplies(entry,{...selection,operation}),false);
});

test('ordinary bound status observation can prepare a receipt without another request or storage operation', async () => {
  let reads=0, requests=0;
  const impossible=()=>{throw new Error('Diagnostic must not write, upload, retire, or fetch content');};
  const client = new ProClient(staged.workerURL,staged.routerURL,async (url,init) => {
    requests++;
    assert.equal(url,staged.routerURL+'/v1/sessions/'+sessionId);
    assert.equal(init?.method ?? 'GET','GET');
    return Response.json(warning);
  }, {getItemAsync: async key => { reads++; if (key==='pro.session.'+recording+'.'+saved.id+'.confirmed-stop') return null;
      assert.equal(key,'pro.session.'+recording+'.'+saved.id); return JSON.stringify(session); },
    setItemAsync:impossible,deleteItemAsync:impossible},impossible);
  const result=await client.readExistingOperation(saved,recording);
  assert.equal(result.handoffUnconfirmed,true);
  assert.equal(result.localHandoffDiagnostic?.reference,reference);
  const entry=snapshotHandoff(selection,result.localHandoffDiagnostic);
  assert.equal(diagnosticApplies(entry,selection),true);
  assert.equal(reads,2); // existing confirmed-stop guard and the original saved session
  assert.equal(requests,1);
  assert.deepEqual(Object.keys(result.localHandoffDiagnostic).sort(),Object.keys(expected).sort());
  assert.ok(!JSON.stringify(result).includes(session.controlCapability));
});
