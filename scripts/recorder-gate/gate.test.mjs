import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, symlinkSync, existsSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { REPO, observe, changedPaths, recorderImpact, validatePlatform, artifact, writeJSON } from './core.mjs';
import { main, mergeArguments, reviewGate } from '../auto-merge-ci.mjs';
import { buildAndroidApk, captureRows, xmlControl, confirmAndroidMonitor, hasSavedRecordingFeedback } from './android.mjs';
import { aggregate } from './aggregate.mjs';
import { run, integrationRevision, sourceIdentity } from './host.mjs';
import { releaseConfig } from './web-release-config.mjs';
import { criticalHTTP } from './web.mjs';
import { platformGate } from './platform.mjs';
import { assertSimulatorDiskSpace, keepSimulatorOption, retireSimulator, simulatorJob, simulatorUUID } from './simulator.mjs';
import { iosStartups } from './ios.mjs';
import { releaseXcodeCaches, withCandidateWorktree } from './workspace.mjs';

const fixtureRoot = mkdtempSync(join(tmpdir(), 'recorder-gate-fixtures-'));
const fixtureDirectory = name => mkdtempSync(join(fixtureRoot, name));
after(() => rmSync(fixtureRoot, { recursive: true, force: true }));

const c = { repo: REPO, pr: 101, head: 'a'.repeat(40), base: 'b'.repeat(40), tested: 'c'.repeat(40), tree: 'd'.repeat(40) };
const review = { candidate: c, decision: 'PASS', role: 'independent-reviewer', model: 'gpt-6.1-sol', effort: 'high', catalog_sha256: 'e'.repeat(64), report_sha256: 'f'.repeat(64) };
const sample = { identity: 'pid/start', alive: true, foreground: true, ready: true, fatal: false };
const green = platform => ({
  libraryImport: {
    platform, candidate: c, artifact: '1'.repeat(64), outcome: 'library-import', id: 'Import-fixture.m4a',
    ...(platform === 'android' && { airplaneMode: true, noDefaultNetwork: true, coldLaunch: true }),
    ...(platform === 'web' && { autoplayDenied: true, cancelWithDetail: true }),
    sha256: '07b0d24a10e960aa9b45bfff066318cd946da98d521d39b2ad2e51f8575fecb7',
    cases: ['cancel', 'repeat', 'malformed', 'forged', 'damaged', 'save-failure', 'retry', 'offline-playback', 'mov', 'mp4'],
  },
  status: 'PASS', platform, candidate: c, monitor_started_before_launch: true, screenshots:Array.from({length:platform==='web'?2:1},()=>({bytes:100,sha256:'3'.repeat(64)})), artifact: { sha256: '1'.repeat(64), files: [{ path: 'embedded', bytes: 1, sha256: '2'.repeat(64) }] }, target: 'synthetic owned target', runtime: 'synthetic fixture', commands: ['fixture'], observation: { readiness_ms: 300, stable_ms: 5000, identity: sample.identity, responsive: true, samples: [{ ...sample, elapsed_ms: 300 }, { ...sample, elapsed_ms: 5300 }], final: sample } });

test('Recording rows retain distinct precise titles in the Android Play and Share probe', () => {
  const labels = ['10:06:28.870\u202fAM GMT+8', '10:06:28\u202fAM GMT+8 (210 ms)', '9:03\u202fPM'];
  const nodes = labels.map((label, i) =>
    `<node content-desc="${label}, 7 sec" bounds="[32,${100 * i}][740,${100 * i + 80}]"/>`);
  nodes.push('<node content-desc="Morning notes.m4a, 9:14 AM, 47 sec" bounds="[32,310][740,390]"/>');
  assert.deepEqual(captureRows(nodes.join('')).map(({ title }) => title), labels);
});

test('urgent Simulator preflight runs the bounded skill preview only below 40 GB', () => {
  const output = '/tmp/synthetic-evidence';
  const runtime = '/tmp/synthetic-skill/disk_watch.py';
  const report = [];
  const calls = [];
  const command = (...args) => { calls.push(args); return '# Synthetic urgent report'; };
  assertSimulatorDiskSpace(command, output, { free: () => 40_000_000_000n, runtime });
  assert.equal(calls.length, 0);
  assert.throws(() => assertSimulatorDiskSpace(command, output, { free: () => 39_999_999_999n,
    runtime, report: text => report.push(text) }), /creation paused.*Review urgent-disk-triage/);
  assert.deepEqual(calls, [['python3', ['-B', runtime, 'triage', '--timeout', '60'], {
    timeout: 60000, killSignal: 'SIGKILL', outputFile: join(output, 'urgent-disk-triage.md'),
  }]]);
  assert.deepEqual(report, ['# Synthetic urgent report']);
  assert.throws(() => assertSimulatorDiskSpace(() => { throw Error('missing'); }, output,
    { free: () => 30_000_000_000n, runtime }), /Update \$is-clean-my-mac/);
});

test('Simulator teardown deletes only the exact owned UUID and checks the live inventory', () => {
  const owned = 'AAAAAAAA-AAAA-4AAA-9AAA-AAAAAAAAAAAA';
  const other = 'BBBBBBBB-BBBB-4BBB-9BBB-BBBBBBBBBBBB';
  for (const [keep, stuck, expected] of [[false, false, 'deleted'], [true, false, 'kept'],
    [false, true, null]]) {
    const inventory = new Map([[owned, 'Booted'], [other, 'Booted']]);
    const mutations = [];
    const command = (bin, args) => {
      assert.equal(bin, 'xcrun');
      assert.equal(args[0], 'simctl');
      const [action, target] = args.slice(1);
      if (action === 'list') return JSON.stringify({ devices: {
        synthetic: [...inventory].map(([udid, state]) => ({ udid, state })),
      } });
      mutations.push([action, target]);
      if (action === 'shutdown') inventory.set(target, 'Shutdown');
      if (action === 'delete' && !stuck) inventory.delete(target);
    };
    const retire = () => retireSimulator(command, owned.toLowerCase(), { keep });
    if (stuck) assert.throws(retire, /deletion could not be verified/);
    else assert.equal(retire(), expected);
    assert.deepEqual(mutations, keep ? [['shutdown', owned]] : [['shutdown', owned], ['delete', owned]]);
    assert.equal(inventory.get(other), 'Booted');
    assert.equal(inventory.has(owned), keep || stuck);
    if (!inventory.has(owned)) assert.equal(retire(), 'already-absent');
  }
  const untouched = () => assert.fail('unsafe case invoked simctl');
  assert.throws(() => retireSimulator(untouched, owned, { testsStopped: false }), /exit was unverified/);
  assert.throws(() => retireSimulator(untouched, 'all'), /UUID missing/);
  assert.throws(() => simulatorUUID('-'.repeat(36)), /UUID missing/);
  assert.equal(keepSimulatorOption('true'), true);
  assert.equal(keepSimulatorOption(undefined), false);
  assert.throws(() => keepSimulatorOption('yes'), /keep-ios-simulator/);
});

test('Android staging verification recognizes legacy and current successful-save UI', () => {
  assert.ok(hasSavedRecordingFeedback('<node text="Saved on this device" bounds="[0,0][320,48]"/>'));
  assert.ok(hasSavedRecordingFeedback('<node text="Last recording saved" bounds="[0,0][320,48]"/>'));
  assert.ok(hasSavedRecordingFeedback('<node resource-id="last-recording-saved" content-desc="Last recording saved, 42 sec, View in Library" bounds="[0,0][320,48]"/>'));
  assert.equal(hasSavedRecordingFeedback('<node resource-id="last-recording-saved" displayed="false" bounds="[0,0][320,48]"/>'), false);
  assert.equal(hasSavedRecordingFeedback('<node resource-id="last-recording-saved" bounds="[3,3][3,3]"/>'), false);
  assert.equal(hasSavedRecordingFeedback('<node text="Last recording saved" displayed="false" bounds="[0,0][320,48]"/>'), false);
  assert.equal(hasSavedRecordingFeedback('<node text="Saving…" bounds="[0,0][320,48]"/>'), false);
});

test('Android pre-launch log handshake recovers a marker lost before the reader attaches', async () => {
  let clock = 0; let writes = 0; let text = ''; const deadlines = [];
  await confirmAndroidMonitor({ marker: 'own-marker', log: { text: () => text }, now: () => clock, sleep: async ms => { clock += ms; }, write: async remaining => { writes++; deadlines.push(remaining); if (clock >= 200) text += 'own-marker'; } });
  assert.equal(writes, 3); assert.equal(clock, 200); assert.deepEqual(deadlines, [5000,4900,4800]);
});
test('Android log handshake rejects a missing or exited monitor without reaching launch', async () => {
  let clock = 0; let writes = 0; let launched = false;
  await assert.rejects(async () => { await confirmAndroidMonitor({ marker: 'own-marker', log: { text: () => '' }, now: () => clock, sleep: async ms => { clock += ms; }, write: async () => { writes++; } }); launched = true; }, /monitor readiness timeout/);
  assert.equal(clock, 5000); assert.equal(writes, 50); assert.equal(launched, false);
  await assert.rejects(confirmAndroidMonitor({ marker: 'own-marker', log: { text: () => { throw Error('scoped monitor exited'); } }, write: async () => { throw Error('must not write'); } }), /scoped monitor exited/);
});
test('Android log handshake rejects an over-budget writer even if its late marker arrives', async () => {
  let clock = 0; let text = '';
  await assert.rejects(confirmAndroidMonitor({ marker: 'own-marker', log: { text: () => text }, now: () => clock, write: async () => { clock = 5001; text = 'own-marker'; } }), /monitor readiness timeout/);
});

test('AI Recorder changes require Recorder builds, including either side of a rename', () => {
  assert.deepEqual(changedPaths('R100\0examples/ai-recorder/App.tsx\0examples/studio-workspace/moved.tsx\0D\0package-lock.json\0'), ['examples/ai-recorder/App.tsx', 'examples/studio-workspace/moved.tsx', 'package-lock.json']);
  for (const paths of [[], ['README.md'], ['scripts/auto-merge-ci.mjs'], ['package-lock.json'], ['examples/unknown/file'], ['examples/README.md'], ['examples/studio-workspace/src/model.ts'], ['README.md', 'examples/is-clean-my-mac/disk_watch.py', 'scripts/recorder-gate/local-ci.mjs']]) {
    assert.equal(recorderImpact(paths).affected, false);
  }
  assert.equal(recorderImpact(['examples/studio-workspace/a', 'examples/ai-recorder/App.tsx']).affected, true);
  assert.equal(recorderImpact(changedPaths('R100\0examples/ai-recorder/App.tsx\0examples/mole-disk-watch/moved.tsx\0')).affected, true);
  assert.equal(recorderImpact(changedPaths('R100\0examples/mole-disk-watch/moved.tsx\0examples/ai-recorder/App.tsx\0')).affected, true);
  assert.equal(recorderImpact(changedPaths('D\0examples/ai-recorder/App.tsx\0')).affected, true);
  assert.throws(() => changedPaths('R100\0only-one\0'));
  assert.throws(() => changedPaths('UNKNOWN\0path\0'));
});

test('observation waits bounded readiness then a full five monotonic seconds and rechecks after response', async () => {
  let clock = 0; let responsive = 0;
  const result = await observe({ now: () => clock, sleep: async ms => { clock += ms; }, probe: async () => ({ ...sample, ready: clock >= 27000 }), responsive: async () => { responsive++; return true; } });
  assert.equal(result.readiness_ms, 27000); assert.equal(result.stable_ms, 5000); assert.equal(clock, 32000); assert.equal(responsive, 1);
});
for (const failure of ['dead', 'restart', 'fatal', 'background', 'control disappears', 'splash', 'unresponsive', 'final', 'clock', 'gap']) test(`observation blocks ${failure}`, async () => {
  let clock = 0; let calls = 0; let response = false;
  const probe = async () => {
    calls++; const s = { ...sample };
    if (clock >= 1000) {
      if (failure === 'dead') s.alive = false;
      if (failure === 'restart') s.identity = 'another';
      if (failure === 'fatal') s.fatal = true;
      if (failure === 'background') s.foreground = false;
      if (failure === 'control disappears') s.ready = false;
    }
    if (failure === 'splash') s.ready = false;
    if (failure === 'final' && response) s.ready = false;
    return s;
  };
  await assert.rejects(observe({ now: () => clock, sleep: async ms => { clock += failure === 'gap' ? 2000 : failure === 'clock' ? -1 : ms; }, probe, responsive: async () => { response = true; return failure !== 'unresponsive'; } }));
});

test('artifact digest covers content and names, rejects symlinks and empty files', () => {
  const dir = fixtureDirectory('gate-artifact-'); writeFileSync(join(dir, 'a'), 'bundle');
  const first = artifact(dir).sha256; writeFileSync(join(dir, 'a'), 'changed'); assert.notEqual(artifact(dir).sha256, first);
  symlinkSync('a', join(dir, 'link')); assert.throws(() => artifact(dir), /symlink/);
});
test('Android accessibility requires actual labelled control with positive visible bounds', () => {
  assert.deepEqual(xmlControl('<node content-desc="Start recording" bounds="[10,20][110,220]"/>', 'Start recording'), { x: 60, y: 120 });
  assert.equal(xmlControl('<node text="Start recording" bounds="[0,0][0,0]"/>', 'Start recording'), null);
  assert.equal(xmlControl('<node text="Splash" bounds="[0,0][20,20]"/>', 'Start recording'), null);
});

async function fixture(change = {}) {
  const dir = fixtureDirectory('labs-merge-spy-'); const output = join(dir, 'evidence'); mkdirSync(output);
  const cp = join(dir, 'candidate.json'), rp = join(dir, 'review.json'); writeJSON(cp, c); writeJSON(rp, review);
  const calls = []; const events = []; let snapshots = 0;
  const deps = {
    clean: () => {}, sourceIdentity: () => {}, head: () => c.head,
    snapshot: () => { snapshots++; return { ...c, draft:false, ...(snapshots > 1 ? change.drift : {}) }; },
    assertSnapshot: (a,b) => { assert.equal(a.head,b.head,'head drift'); assert.equal(a.base,b.base,'base drift'); },
    checkout: () => {}, paths: () => change.paths ?? ['examples/ai-recorder/App.tsx'],
    ci: async () => { events.push('ci'); if (change.ciThrows) throw new Error('failed CI command'); return { status: change.ci ?? 'PASS' }; },
    aggregate: async () => { events.push('platforms'); const platforms = Object.fromEntries(['android','ios','web'].map(p => [p,green(p)])); if (change.platform) platforms[change.platform] = change.result;
      return { status: change.aggregate ?? 'PASS', candidate: change.staleAggregate ? { ...c, head: '0'.repeat(40) } : c, platforms }; },
    merge: async candidate => { events.push('merge'); calls.push(mergeArguments(candidate)); return { merged: true, sha: '9'.repeat(40) }; },
    ...change.deps,
  };
  const args = ['--repo',REPO,'--pr',String(c.pr),'--head',c.head,'--base',c.base,'--candidate',cp,'--review',rp,'--output',output];
  let error; try { await main(args, deps); } catch (e) { error = e; }
  return { calls, events, error, receipt: existsSync(join(output,'merge-gate.json')) ? JSON.parse(readFileSync(join(output,'merge-gate.json'),'utf8')) : null };
}
test('actual CLI controller makes exactly one repository/head-guarded merge request after gates', async () => {
  const f = await fixture(); assert.ifError(f.error); assert.deepEqual(f.events,['ci','platforms','merge']); assert.deepEqual(f.calls,[['api','--method','PUT',`repos/${REPO}/pulls/101/merge`,'-f',`sha=${c.head}`,'-f','merge_method=squash']]);
  assert.equal(f.receipt.workspace.cleanup, 'removed');
  assert.equal(existsSync(dirname(f.receipt.workspace.source)), false);
});
for (const platform of ['android','ios','web']) for (const kind of ['failed','missing','stale','incomplete']) test(`merge spy: zero calls for ${platform} ${kind}`, async () => {
  let result = green(platform);
  if (kind === 'failed') result.status = 'FAIL';
  if (kind === 'missing') result = undefined;
  if (kind === 'stale') result.candidate = { ...c, base: '0'.repeat(40) };
  if (kind === 'incomplete') delete result.observation.final;
  const f = await fixture({ platform, result }); assert.ok(f.error); assert.deepEqual(f.calls,[]); assert.equal(f.receipt.merge_attempted,false);
});
for (const change of [{ ci:'FAIL' }, { ciThrows:true }, { aggregate:'FAIL' }, { aggregate:undefined, staleAggregate:true }, { drift:{ head:'0'.repeat(40) } }, { drift:{ base:'0'.repeat(40) } }]) test(`merge spy: zero calls for ${JSON.stringify(change)}`, async () => {
  const f = await fixture(change); assert.ok(f.error); assert.deepEqual(f.calls,[]);
  assert.equal(f.receipt.workspace.cleanup, 'removed');
  assert.equal(existsSync(dirname(f.receipt.workspace.source)), false);
});
test('unrelated change still runs applicable local CI and never bypasses a failing CI', async () => {
  const paths = ['examples/studio-workspace/src/model.ts'];
  const f = await fixture({ paths }); assert.ifError(f.error); assert.deepEqual(f.events,['ci','platforms','merge']);
  const red = await fixture({ paths, ci:'FAIL' }); assert.ok(red.error); assert.deepEqual(red.calls,[]); assert.deepEqual(red.events,['ci']);
});
test('draft PR and local-head drift are blocked before any CI or merge request',async()=>{
  for(const deps of [{snapshot:()=>({...c,draft:true})},{head:()=> '0'.repeat(40)}]) {
    const result=await fixture({deps});assert.ok(result.error);assert.deepEqual(result.events,[]);assert.deepEqual(result.calls,[]);
  }
});
test('review receipts and platform receipts fail on stale head, wrong role and incomplete evidence', () => {
  assert.throws(() => validatePlatform({ ...green('web'), observation: { ...green('web').observation, stable_ms:4999 } }, c, 'web'));
  for(const delta of [{candidate:{...c,tested:'0'.repeat(40)}},{role:'implementer'},{effort:'medium'},{decision:'REQUEST_CHANGES'},{catalog_sha256:null}]) assert.throws(()=>reviewGate({...review,...delta},c));
});

function repository() {
  const source = fixtureDirectory('labs-git-fixture-');
  const g = (...args) => run('git',['-c','user.name=Synthetic','-c','user.email=synthetic@example.invalid',...args],{cwd:source,env:{GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'}}).trim();
  g('init','-b','main');writeFileSync(join(source,'base'),'base');g('add','.');g('commit','-m','synthetic base');
  return { source,g };
}

test('candidate worktree cleanup removes ignored builds and preserves evidence and other worktrees', async () => {
  const { source: repositoryPath, g } = repository();
  writeFileSync(join(repositoryPath, '.gitignore'), 'build/\n');
  g('add', '.gitignore'); g('commit', '-m', 'ignore fixture builds');
  const output = fixtureDirectory('cleanup-evidence-');
  const receipt = {};
  await withCandidateWorktree({ output, receipt }, async ({ source }) => {
    g('worktree', 'add', '--detach', source, 'HEAD');
    mkdirSync(join(source, 'build'));
    writeFileSync(join(source, 'build', 'object'), 'generated object');
    writeFileSync(join(output, 'observation.json'), 'fixture evidence');
  });
  assert.equal(receipt.workspace.cleanup, 'removed');
  assert.equal(existsSync(dirname(receipt.workspace.source)), false);
  assert.equal(JSON.parse(readFileSync(join(output, 'workspace.json'), 'utf8')).cleanup, 'removed');
  assert.equal(readFileSync(join(repositoryPath, 'base'), 'utf8'), 'base');
  assert.equal(readFileSync(join(output, 'observation.json'), 'utf8'), 'fixture evidence');
  assert.equal(g('worktree', 'list', '--porcelain').split('\n').filter(line => line.startsWith('worktree ')).length, 1);
});

test('candidate worktree cleanup preserves unexpected local files for review', async t => {
  const { g } = repository();
  const output = fixtureDirectory('dirty-workspace-evidence-');
  const receipt = {};
  await withCandidateWorktree({ output, receipt }, async ({ source }) => {
    g('worktree', 'add', '--detach', source, 'HEAD');
    t.after(() => {
      g('worktree', 'remove', '--force', source);
      rmSync(dirname(source), { recursive: true, force: true });
    });
    writeFileSync(join(source, 'unexpected.txt'), 'local work');
  });
  assert.equal(receipt.workspace.cleanup, 'failed');
  assert.equal(readFileSync(join(receipt.workspace.source, 'unexpected.txt'), 'utf8'), 'local work');
});

test('a partial checkout with unexpected files is retained', async t => {
  const output = fixtureDirectory('partial-workspace-evidence-');
  const receipt = {};
  await assert.rejects(withCandidateWorktree({ output, receipt }, async ({ source }) => {
    t.after(() => rmSync(dirname(source), { recursive: true, force: true }));
    mkdirSync(source);
    writeFileSync(join(source, 'diagnostic.log'), 'partial checkout diagnostic');
    throw new Error('checkout failed');
  }), /checkout failed/);
  assert.equal(receipt.workspace.cleanup, 'failed');
  assert.equal(readFileSync(join(receipt.workspace.source, 'diagnostic.log'), 'utf8'), 'partial checkout diagnostic');
});

test('retains Android APK bytes after cleanup on both completed and failed builds', async () => {
  const { source: repositoryPath, g } = repository();
  writeFileSync(join(repositoryPath, '.gitignore'), '*.apk\n');
  g('add', '.gitignore'); g('commit', '-m', 'ignore fixture APKs');
  const bytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff]);
  for (const failure of [null, new Error('Gradle reported failure after packaging')]) {
    const output = fixtureDirectory('apk-evidence-');
    const receipt = {};
    const action = withCandidateWorktree({ output, receipt }, async ({ source, deferSourceCleanup }) => {
      g('worktree', 'add', '--detach', source, 'HEAD');
      const packaged = join(source, 'generated.apk');
      buildAndroidApk({ packaged, output, deferSourceCleanup, build: () => {
        writeFileSync(packaged, bytes);
        if (failure) throw failure;
      } });
    });
    if (failure) await assert.rejects(action, error => error === failure);
    else await action;
    assert.equal(receipt.workspace.cleanup, 'removed');
    assert.equal(existsSync(receipt.workspace.source), false);
    assert.deepEqual(readFileSync(join(output, 'app-release.apk')), bytes);
  }
});

test('a failed Android APK copy keeps both the original APK and existing evidence', () => {
  const source = fixtureDirectory('android-package-');
  const output = fixtureDirectory('existing-apk-evidence-');
  const packaged = join(source, 'generated.apk');
  const retained = join(output, 'app-release.apk');
  writeFileSync(retained, 'existing evidence');
  const reasons = [];
  assert.throws(() => buildAndroidApk({
    packaged, output, deferSourceCleanup: reason => reasons.push(reason),
    build: () => writeFileSync(packaged, 'generated APK'),
  }), { code: 'EEXIST' });
  assert.match(reasons.join('\n'), /Could not retain the Android APK/);
  assert.equal(readFileSync(packaged, 'utf8'), 'generated APK');
  assert.equal(readFileSync(retained, 'utf8'), 'existing evidence');
});

test('only the Android APK produced by a failed retry goes into its evidence', () => {
  const source = fixtureDirectory('apk-retry-');
  const output = fixtureDirectory('apk-retry-evidence-');
  const packaged = join(source, 'generated.apk');
  const retained = join(output, 'app-release.apk');
  const buildFailure = new Error('Gradle reported failure');
  const deferSourceCleanup = reason => assert.fail(reason);
  writeFileSync(packaged, 'earlier APK');

  assert.throws(() => buildAndroidApk({
    packaged, output, deferSourceCleanup, build: () => { throw buildFailure; },
  }), error => error === buildFailure);
  assert.equal(existsSync(retained), false);
  assert.equal(readFileSync(packaged, 'utf8'), 'earlier APK');

  assert.throws(() => buildAndroidApk({
    packaged, output, deferSourceCleanup, build: () => {
      writeFileSync(packaged, 'new APK bytes');
      throw buildFailure;
    },
  }), error => error === buildFailure);
  assert.equal(readFileSync(retained, 'utf8'), 'new APK bytes');
});

test('explicit retention and interrupted CI keep candidate diagnostics available', async t => {
  for (const keep of [true, false]) {
    const output = fixtureDirectory('retained-workspace-');
    const receipt = {};
    const result = withCandidateWorktree({ output, receipt, keep }, async ({ source }) => {
      t.after(() => rmSync(dirname(source), { recursive: true, force: true }));
      mkdirSync(source);
      if (!keep) throw Object.assign(new Error('interrupted'), { ciReceipt: { commands: [{ signal: 'SIGTERM' }] } });
    });
    if (keep) await result;
    else await assert.rejects(result, /interrupted/);
    assert.equal(receipt.workspace.cleanup, keep ? 'kept' : 'deferred');
    assert.ok(existsSync(receipt.workspace.source));
  }
});

test('Xcode cleanup keeps built apps, test products, and logs and leaves linked caches alone', () => {
  const derived = fixtureDirectory('derived-');
  const cache = join(derived, 'Build/Intermediates.noindex');
  const cache2 = join(derived, 'SDKExplicitPrecompiledModules');
  const products = join(derived, 'Build/Products');
  const logs = join(derived, 'Logs');
  for (const directory of [cache, cache2, products, logs]) mkdirSync(directory, { recursive: true });
  writeFileSync(join(products, 'gate.xctestrun'), 'retained test product');
  writeFileSync(join(logs, 'test.log'), 'retained test log');
  releaseXcodeCaches(derived);
  assert.equal(existsSync(cache), false);
  assert.equal(existsSync(cache2), false);
  assert.equal(readFileSync(join(products, 'gate.xctestrun'), 'utf8'), 'retained test product');
  assert.equal(readFileSync(join(logs, 'test.log'), 'utf8'), 'retained test log');
  symlinkSync(products, join(derived, 'ModuleCache.noindex'));
  assert.throws(() => releaseXcodeCaches(derived), /Unexpected link in Xcode cache/);
  assert.ok(existsSync(join(products, 'gate.xctestrun')));
});
test('exact integration commit combines base/head trees deterministically; clean wrong revision fails identity', () => {
  const {source,g}=repository();const initial=g('rev-parse','HEAD');
  g('switch','-c','topic');writeFileSync(join(source,'topic'),'topic');g('add','.');g('commit','-m','topic');const head=g('rev-parse','HEAD');
  g('switch','main');writeFileSync(join(source,'main-only'),'main advanced');g('add','.');g('commit','-m','main advances');const base=g('rev-parse','HEAD');
  const first=integrationRevision(base,head,source);assert.deepEqual(first,integrationRevision(base,head,source));
  assert.equal(g('show','-s','--format=%P',first.tested),`${base} ${head}`);
  assert.match(g('ls-tree','--name-only',first.tested),/main-only/);assert.match(g('ls-tree','--name-only',first.tested),/topic/);
  assert.throws(()=>sourceIdentity(source,{tested:initial,tree:first.tree}),/revision/);
});
test('actual aggregator runs all three, collects failures and never accepts missing results; unrelated skip is explicit', async () => {
  const {source}=repository();
  for(const failing of [null,'android','ios','web']) {
    const output=fixtureDirectory('labs-aggregate-');const called=[];
    const action=aggregate({source,candidate:c,paths:['examples/ai-recorder/App.tsx'],output,targets:{}},async({platform})=>{called.push(platform);if(platform===failing)return undefined;return green(platform);});
    if(failing)await assert.rejects(action);else assert.equal((await action).status,'PASS');
    assert.deepEqual(called,['android','ios','web']);
    assert.equal(JSON.parse(readFileSync(join(output,'startup-gate.json'),'utf8')).status,failing?'FAIL':'PASS');
  }
  const output=fixtureDirectory('labs-aggregate-');
  const result=await aggregate({source,candidate:c,paths:['examples/is-clean-my-mac/disk_watch.py','scripts/recorder-gate/core.mjs'],output},()=>{throw new Error('must skip');});
  assert.equal(result.status,'PASS');assert.equal(result.impact.affected,false);assert.match(result.impact.reason,/local CI/);
});
test('readiness budget includes time spent in the normal launcher before probes begin', async()=>{
  let clock=31000;
  await assert.rejects(observe({launchedAt:0,now:()=>clock,probe:async()=>sample,responsive:async()=>true,sleep:async()=>{clock+=100;}}),/timeout/);
});
test('hung runtime probes are bounded and cannot create an incomplete green receipt',async()=>{
  await assert.rejects(observe({probe:()=>new Promise(()=>{}),responsive:async()=>true,maxGap:10}),/probe timeout/);
});
test('HTTP 200 index alone cannot mask a missing critical entry; only optional favicon is exempt',()=>{
  assert.equal(criticalHTTP(200,'/','document'),false);
  for(const type of ['script','stylesheet','image','font','fetch'])assert.equal(criticalHTTP(404,'/missing',type),true);
  assert.equal(criticalHTTP(404,'/favicon.ico','other'),false);
  assert.equal(criticalHTTP(404,'/favicon.ico','script'),true);
});
test('actual platform entry points fail closed for absent native targets and unavailable Web build tool',async()=>{
  const {source,g}=repository();const app=join(source,'examples/ai-recorder');mkdirSync(app,{recursive:true});
  for(const name of ['app.json','package.json','package-lock.json'])writeFileSync(join(app,name),'{}');
  g('add','.');g('commit','-m','synthetic build inputs');const candidate={...c,tested:g('rev-parse','HEAD'),tree:g('rev-parse','HEAD^{tree}')};
  for(const platform of ['android','ios','web']) {
    const output=fixtureDirectory('labs-platform-missing-');
    await assert.rejects(platformGate({platform,source,candidate,output,targets:{}}));
    const result=JSON.parse(readFileSync(join(output,'result.json'),'utf8'));
    assert.equal(result.status,'FAIL');assert.equal(result.stage,platform==='web'?'build':'preflight');
    if(platform!=='web')assert.deepEqual(result.commands,[]);
  }
});

test('synchronous callbacks cannot beat a delayed timeout timer; final probe is also bounded', async()=>{
  const { bounded }=await import('./core.mjs');
  const stall=()=>{const until=performance.now()+25;while(performance.now()<until){};return true;};
  for(const label of ['runtime probe','responsiveness','final runtime probe'])await assert.rejects(bounded(stall,5,label),new RegExp(`${label} timeout`));
  let clock=0,responded=false;
  await assert.rejects(observe({now:()=>clock,sleep:async()=>{clock+=1;},window:10,maxGap:5,probe:()=>{if(responded)stall();return sample;},responsive:()=>{responded=true;return true;}}),/final runtime probe timeout/);
});
test('asynchronous observation subprocess is cancelled by its enclosing deadline',async()=>{
  const { bounded }=await import('./core.mjs');const { runAsync }=await import('./host.mjs');let result;
  await assert.rejects(bounded(signal=>runAsync(process.execPath,['-e','setTimeout(()=>{},10000)'],{signal,onResult:r=>{result=r;}}),50,'fixture subprocess'),/timeout/);
  for(let i=0;i<100&&!result;i++)await new Promise(r=>setTimeout(r,10));
  assert.ok(result);assert.equal(result.signal,'SIGKILL');
});
test('compiled iOS sampling contract rejects runner pause, stalled query, disappearance, background and clock regressions',async()=>{
  const { parseAccessibility }=await import('./ios.mjs');
  const root=new URL('.',import.meta.url).pathname;const dir=fixtureDirectory('labs-swift-fixture-');const exe=join(dir,'samples');
  run('xcrun',['swiftc','-module-cache-path',join(dir,'cache'),join(root,'StabilityWindow.swift'),join(root,'StabilityWindowFixture.swift'),'-o',exe]);
  assert.match(run(exe,['healthy']),/PASS healthy/);
  const healthy={ready_ms:100,stable_ms:5000,max_gap_ms:1500,observed_max_gap_ms:1000,samples_ms:[100,1100,2100,3100,4100,5100]};
  assert.equal(parseAccessibility(`LABS85_OBSERVATION_JSON ${JSON.stringify(healthy)}`).stable_ms,5000);
  for(const mode of ['runner-pause','query-stall','disappeared','background','clock']) {
    assert.match(run(exe,[mode]),new RegExp(`REJECT ${mode}`));
    const f=await fixture({deps:{aggregate:()=>{assert.match(run(exe,[mode]),new RegExp(`REJECT ${mode}`));throw new Error('controlled iOS observation rejected');}}});assert.deepEqual(f.calls,[]);
  }
  assert.throws(()=>parseAccessibility(`LABS85_OBSERVATION_JSON ${JSON.stringify({...healthy,samples_ms:[100,200,6200],stable_ms:6100})}`),/coverage gap/);
});
test('current and legacy Clean My Mac paths require the same suite and preserve failure evidence',async()=>{
  const { localCI }=await import('./local-ci.mjs');
  for(const path of ['examples/is-clean-my-mac/disk_watch.py','examples/mole-disk-watch/llms.txt']) {
    let output;
    const f=await fixture({paths:[path],deps:{ci:(source,paths,dir)=>{
      output=dir;return localCI(source,paths,dir,{clean:()=>{},run:(command,args,opts)=>{
        if(args.includes('test_disk_watch')) {
          assert.equal(command,'python3');assert.equal(opts.cwd,join(source,'examples','is-clean-my-mac'));
          return run(process.execPath,['-e','console.log("fixture stdout");console.error("fixture stderr");process.exit(7)'],{onResult:opts.onResult});
        }
        opts.onResult({status:0,signal:null,stdout:'synthetic prerequisite',stderr:''});return '';
      }});
    }}});
    assert.ok(f.error,path);assert.deepEqual(f.calls,[]);assert.equal(f.receipt.ci.status,'FAIL');
    const ci=JSON.parse(readFileSync(join(output,'applicable-ci.json'),'utf8'));assert.deepEqual(f.receipt.ci,ci);
    const last=ci.commands.at(-1);assert.equal(last.exit_code,7);assert.equal(last.signal,null);assert.ok(last.duration_ms>=0);
    assert.match(readFileSync(join(output,`ci-${ci.commands.length}.log`),'utf8'),/fixture stdout\n\nfixture stderr/);
  }
});
test('local CI runs changed examples and gate tests independently of Recorder builds', async () => {
  const { localCI } = await import('./local-ci.mjs');
  const source = '/fixture-source';
  const check = paths => {
    const output = fixtureDirectory('labs-example-scope-');
    return localCI(source, paths, output, {
      clean: () => {},
      run: (_command, _args, { onResult }) => {
        onResult({ status: 0, signal: null, stdout: '', stderr: '' });
      },
    });
  };
  const counts = {
    'agent-workbench': 2, 'ai-cmo-workbench': 1, 'is-clean-my-mac': 1, 'is-penpot-studio': 1, 'is-photo-curator': 1, 'is-photo-curator-v2': 1, 'is-photo-curator-v2.1': 2,
    'photo-curator-mobile': 1, 'studio-workspace': 3, 'tibo-reset-post-generator': 1, 'x-monitor-budget': 1,
  };
  for (const [owner, count] of Object.entries(counts)) {
    const ci = check(['examples/README.md', `examples/${owner}/source`]);
    assert.equal(ci.recorder.affected, false, owner);
    assert.deepEqual(ci.commands.map(entry => entry.cwd),
      ['.', ...Array(count).fill(`examples/${owner}`)], owner);
  }
  assert.equal(check(['examples/README.md']).commands.length, 1);
  assert.equal(check(['README.md']).commands.length, 1);
  const studio = check(['examples/is-penpot-studio/skill/is-penpot-studio/scripts/app-snapshot.mjs']);
  assert.equal(studio.commands[1].command, process.execPath);
  assert.deepEqual(studio.commands[1].args, ['--test', 'connections.test.mjs', 'ios-snapshot.test.mjs', 'setup.test.mjs']);
  const workbench = check(['examples/agent-workbench/fixtures/thread.json']);
  assert.deepEqual(workbench.commands.slice(1).map(({command, args}) => [command, ...args]), [
    ['npm', 'ci', '--offline', '--ignore-scripts', '--no-audit', '--no-fund'], ['npm', 'test'],
  ]);
  const curator = check(['examples/is-photo-curator/README.md']);
  assert.equal(curator.commands[1].command, 'python3');
  assert.deepEqual(curator.commands[1].args, ['-B', '-m', 'unittest', 'discover', '-s', 'tests', '-v']);
  const curatorV2 = check(['examples/is-photo-curator-v2/README.md']);
  assert.equal(curatorV2.commands[1].command, 'python3');
  assert.deepEqual(curatorV2.commands[1].args, ['-B', '-m', 'unittest', 'discover', '-s', 'tests', '-v']);
  const curatorV21 = check(['examples/is-photo-curator-v2.1/README.md']);
  assert.equal(curatorV21.commands[1].command, 'python3');
  assert.deepEqual(curatorV21.commands[1].args, ['-B', '-m', 'unittest', 'discover', '-s', 'tests', '-v']);
  assert.equal(curatorV21.commands[2].command, 'python3');
  assert.deepEqual(curatorV21.commands[2].args, ['-B', 'scripts/run_promise_health.py', '--include-ui']);
  const mobile = check(['examples/photo-curator-mobile/ios/App/WeekendApp.swift']);
  const shared = check(['scripts/ios_boot.py']);
  assert.equal(shared.recorder.affected, true);
  assert.ok(shared.commands.some(c => c.args.includes('scripts/recorder-gate/gate.test.mjs')));
  assert.ok(shared.commands.some(c => c.args.includes('test:ios-device')));
  assert.ok(shared.commands.some(c => c.args.includes('scripts/accept.sh')));
  assert.equal(mobile.commands[1].command, 'bash');
  assert.deepEqual(mobile.commands[1].args, ['scripts/accept.sh']);
  const alias = check(['examples/mole-disk-watch/llms.txt', 'examples/is-clean-my-mac/disk_watch.py']);
  assert.equal(alias.recorder.affected, false);
  assert.deepEqual(alias.commands.map(entry => entry.cwd), ['.', 'examples/is-clean-my-mac']);
  const mixed = check(['examples/mole-disk-watch/llms.txt', 'examples/studio-workspace/code']);
  assert.deepEqual(new Set(mixed.commands.map(entry => entry.cwd)),
    new Set(['.', 'examples/is-clean-my-mac', 'examples/studio-workspace']));
  const gateAndExample = check(['README.md', 'scripts/auto-merge-ci.mjs', 'scripts/recorder-gate/core.mjs', 'examples/is-clean-my-mac/disk_watch.py']);
  assert.equal(gateAndExample.recorder.affected, false);
  assert.deepEqual(gateAndExample.commands.map(entry => entry.cwd), ['.', '.', 'examples/is-clean-my-mac']);
  assert.ok(gateAndExample.commands[1].args.includes('scripts/recorder-gate/gate.test.mjs'));
  const monitor = check(['scripts/recorder-gate/local-ci.mjs', 'examples/x-monitor-budget/monitor.py', 'examples/x-monitor-budget/test_monitor.py']);
  assert.equal(monitor.recorder.affected, false);
  assert.deepEqual(monitor.commands.map(entry => entry.cwd), ['.', '.', 'examples/x-monitor-budget']);
  assert.deepEqual(monitor.commands[1].args, ['--test', 'scripts/recorder-gate/gate.test.mjs']);
  assert.equal(monitor.commands[2].command, 'python3');
  assert.deepEqual(monitor.commands[2].args, ['-B', '-m', 'unittest', '-v', 'test_monitor']);
  assert.throws(() => check(['examples/x-monitor-budget/source', 'examples/unregistered/source']), /unknown example/);
  const recorderAndExample = check(['examples/ai-recorder/App.tsx', 'examples/is-clean-my-mac/disk_watch.py']);
  assert.equal(recorderAndExample.recorder.affected, true);
  assert.ok(recorderAndExample.commands.some(entry => entry.cwd === 'examples/ai-recorder'));
  assert.ok(recorderAndExample.commands.some(entry => entry.args.includes('scripts/recorder-gate/gate.test.mjs')));
  assert.ok(recorderAndExample.commands.some(entry => entry.cwd === 'examples/is-clean-my-mac'));
  assert.throws(() => check(['examples/unregistered/source']), /unknown example/);
});
test('signal-terminated local CI preserves signal/stdout/stderr and blocks merge',async()=>{
  const { localCI }=await import('./local-ci.mjs');let output;
  const f=await fixture({deps:{ci:(source,paths,dir)=>{output=dir;return localCI(source,paths,dir,{clean:()=>{},run:(command,args,opts)=>run(process.execPath,['-e','console.log("before signal");console.error("signal diagnostic");process.kill(process.pid,"SIGTERM")'],{onResult:opts.onResult})});}}});
  assert.deepEqual(f.calls,[]);assert.ok(f.error);assert.equal(f.receipt.ci.status,'FAIL');
  const last=f.receipt.ci.commands.at(-1);assert.equal(last.signal,'SIGTERM');assert.equal(last.exit_code,null);
  assert.match(readFileSync(join(output,'ci-1.log'),'utf8'),/before signal\n\nsignal diagnostic/);
});

test('over-budget synchronous probes and slow final probes make zero controller merge calls',async()=>{
  for(const finalOnly of [false,true]) {
    let clock=0,responded=false;
    const f=await fixture({deps:{aggregate:()=>observe({now:()=>clock,sleep:async()=>{clock+=1;},window:10,maxGap:5,
      probe:()=>{if(!finalOnly||responded){const until=performance.now()+25;while(performance.now()<until){}}return sample;},responsive:()=>{responded=true;return true;}})}});
    assert.match(f.error.message,finalOnly?/final runtime probe timeout/:/runtime probe timeout/);assert.deepEqual(f.calls,[]);
  }
});

test('generated XCTest project has named products, startup and Settings Swift sources, application dependency and shared test scheme',()=>{
  const dir=fixtureDirectory('labs-xcode-fixture-');const project=join(dir,'AIRecorder.xcodeproj');const ruby=process.env.LABS85_RUBY??'ruby';
  run(ruby,['-rxcodeproj','-e','p=Xcodeproj::Project.new(ARGV[0]);a=p.new_target(:application,"AIRecorder",:ios,"16.4");p.save;s=Xcodeproj::XCScheme.new;s.add_build_target(a);s.save_as(ARGV[0],"AIRecorder",true)',project]);
  run(ruby,[new URL('add-ios-test.rb',import.meta.url).pathname,project,new URL('StartupGateTests.swift',import.meta.url).pathname]);
  const inspected=JSON.parse(run(ruby,['-rxcodeproj','-rjson','-e','p=Xcodeproj::Project.open(ARGV[0]);t=p.targets.find{|x|x.name=="StartupGateUITests"};puts JSON.generate({products:t.build_configurations.map{|c|c.build_settings["PRODUCT_NAME"]},sources:t.source_build_phase.files_references.map(&:display_name).sort,dependencies:t.dependencies.size,scheme:File.read(File.join(ARGV[0],"xcshareddata/xcschemes/AIRecorder.xcscheme")).include?(t.uuid)})',project]));
  assert.deepEqual(inspected,{products:['$(TARGET_NAME)','$(TARGET_NAME)'],sources:['LibraryImportTests.swift','SettingsPreferenceTests.swift','StabilityWindow.swift','StartupGateTests.swift'],dependencies:1,scheme:true});
});


test('iOS readiness origin is a shared kernel uptime and refuses invalid data', async () => {
  const { iosLaunchUptime } = await import('./ios.mjs');
  assert.throws(() => iosLaunchUptime(() => ''), /uptime unavailable/);
  assert.throws(() => iosLaunchUptime(() => 'NaN'), /uptime unavailable/);
  if (process.platform === 'darwin') {
    const clock = () => iosLaunchUptime((program, args) => run(program, args));
    const first = clock();
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.ok(clock() - first >= 0.03, 'a different Python process must share the boot clock');
  }
});


test('a selected Staging archive promotes to its own Production Worker by commit and digest', t => {
  const archive = fixtureDirectory('recorder-web-release-');
  t.after(() => rmSync(archive, { recursive: true, force: true }));
  const site = join(archive, 'site');
  mkdirSync(site);
  const index = join(site, 'index.html');
  writeFileSync(index, 'previously approved build');
  const release = { commit: c.head, ...artifact(site) };
  writeJSON(join(archive, 'manifest.json'), release);
  const config = target => releaseConfig(target, archive, release.commit, release.sha256);
  const staging = config('staging'), production = config('production');
  assert.equal(staging.name, 'recorder-web-staging');
  assert.equal(production.name, 'recorder-web-production');
  assert.equal(staging.routes[0].pattern, 'recorder-staging.innosage.co');
  assert.equal(production.routes[0].pattern, 'recorder.innosage.co');
  assert.deepEqual(staging.assets, production.assets);
  assert.equal(production.workers_dev, false);
  assert.equal(production.preview_urls, false);
  assert.throws(() => config('prod-preview'));
  assert.throws(() => releaseConfig('production', archive, c.base, release.sha256), /commit differs/);
  assert.throws(() => releaseConfig('production', archive, c.head, '1'.repeat(64)), /digest differs/);
  writeFileSync(index, 'a newer Staging build');
  assert.throws(() => config('production'), /site bytes changed/);
});

test('Labs and standalone Recorder routes resolve to one guide', () => {
  const root = new URL('../../', import.meta.url);
  const child = 'examples/ai-recorder/AGENTS.md';
  const guide = 'docs/platform-parity.md';
  assert.ok(readFileSync(new URL('AGENTS.md', root), 'utf8').includes('](' + child + ')'));
  const recorder = new URL(child, root);
  assert.ok(readFileSync(recorder, 'utf8').includes('](' + guide + ')'));
  const doc = new URL(guide, recorder);
  const text = readFileSync(doc, 'utf8');
  for (const [, target] of text.matchAll(/\]\((\.\.?\/[^#)]+)/g)) {
    assert.ok(existsSync(new URL(target, doc)), 'stale Recorder guide link ' + target);
  }
});

test('focus the Import journey on its entry points, policy, adapters and tests', () => {
  const scope = files => recorderImpact(files.map(file => 'examples/ai-recorder/' + file)).libraryImport;
  for (const name of ['App.web.tsx', 'libraryImport.ios.ts', 'ui/RootShell.ios.tsx', 'ui/library-workspace.web.tsx',
    'meetingLibrary.web.ts', 'nativeSubtitleMedia.ts', 'modules/recorder-media-probe/ios/Example.swift',
    'scripts/fixtures/recorder-test-tone.m4a', 'subtitleVideo.ts']) assert.equal(scope([name]), true, name);
  assert.equal(scope(['AGENTS.md', 'docs/platform-parity.md', 'speakerTranscript.ts']), false);
  assert.equal(recorderImpact(['examples/studio-workspace/App.tsx']).libraryImport, false);
});

test('Import drivers alone require startup and Library journeys', () => {
  for (const path of ['import-test/android.py','import-test/observe.mjs','LibraryImportTests.swift','add-ios-test.rb']) {
    const impact = recorderImpact(['scripts/recorder-gate/' + path]);
    assert.ok(impact.affected && impact.libraryImport, path);
  }
});

test('iOS runtime inputs select the normal startup matrix and block merge on a missing iOS result', async () => {
  const drivers = ['scripts/ios_boot.py', 'scripts/recorder-gate/platform.mjs',
    'scripts/recorder-gate/simulator.mjs', 'scripts/recorder-gate/ios.mjs'];
  const other = ['examples/photo-curator-mobile/ios/verify.py', 'examples/photo-curator-mobile/ios/README.md',
    'examples/photo-curator-mobile/tests/test_simulator.py', 'scripts/recorder-gate/README.md',
    'scripts/recorder-gate/gate.test.mjs', 'scripts/recorder-gate/boot-report-fixture.py',
    'scripts/recorder-gate/local-ci.mjs', 'docs/sessions/check/task.md'];
  const swift = ['StartupGateTests', 'SettingsPreferenceTests', 'StabilityWindow']
    .map(name => 'scripts/recorder-gate/' + name + '.swift');
  const { source } = repository();
  const inputs = [...drivers, ...swift].map(path => [path]);
  inputs.push([...drivers, ...other, 'scripts/recorder-gate/core.mjs']);
  for (const paths of inputs) {
    const impact = recorderImpact(paths);
    assert.ok(impact.affected && !impact.libraryImport, paths.join(', '));
    const calls = [];
    const result = await aggregate({ source, paths, candidate: c, output: fixtureDirectory('ios-impact-') },
      async ({ platform }) => { calls.push(platform); return green(platform); });
    assert.equal(result.status, 'PASS');
    assert.deepEqual(calls, ['android', 'ios', 'web']);
    const blocked = await fixture({ paths, platform: 'ios', result: undefined });
    assert.match(blocked.error.message, /ios: missing/);
    assert.deepEqual(blocked.calls, []);
  }
  for (const path of other) assert.equal(recorderImpact([path]).affected, false, path);
  assert.equal(recorderImpact(other).affected, false);
});

test('incomplete offline or browser control evidence blocks integration', async () => {
  for (const [platform, fields] of [['android',['airplaneMode','noDefaultNetwork','coldLaunch']], ['web',['autoplayDenied','cancelWithDetail']]]) {
    for (const field of fields) {
      const result = green(platform);
      delete result.libraryImport[field];
      const check = await fixture({platform, result});
      assert.match(check.error.message, /Library Import evidence/);
      assert.deepEqual(check.calls, []);
    }
  }
});

test('merge controller refuses absent, stale, partial and wrong-byte Import results', async () => {
  for (const mutate of [
    r => { delete r.libraryImport; },
    r => { r.libraryImport.candidate = { ...c, head: '0'.repeat(40) }; },
    r => { r.libraryImport.artifact = '0'.repeat(64); },
    r => { r.libraryImport.platform = 'android'; },
    r => { r.libraryImport.cases.pop(); },
    r => { r.libraryImport.sha256 = '0'.repeat(64); },
  ]) {
    const result = green('ios');
    mutate(result);
    const check = await fixture({ platform: 'ios', result });
    assert.match(check.error.message, /Library Import evidence/);
    assert.deepEqual(check.calls, []);
  }
  const startupOnly = green('web');
  delete startupOnly.libraryImport;
  const docs = await fixture({ paths: ['examples/ai-recorder/AGENTS.md'], platform: 'web', result: startupOnly });
  assert.ifError(docs.error);
});

function iosJobFixture(statuses, keep = false, faults = {}) {
  const output = fixtureDirectory('ios-boot-');
  const first = 'AAAAAAAA-AAAA-4AAA-9AAA-AAAAAAAAAAAA';
  const second = 'BBBBBBBB-BBBB-4BBB-9BBB-BBBBBBBBBBBB';
  const issued = [first, second];
  const inventory = new Map();
  const events = [];
  const runtime = 'com.apple.CoreSimulator.SimRuntime.iOS-27-2';
  const command = (cmd, args, options) => {
    if (cmd === 'python3') {
      assert.ok(inventory.has(args[2]));
      assert.equal(options.timeout, 70000);
      assert.equal(args[4], '--elapsed');
      assert.ok(Number(args[5]) >= 0);
      if (args.includes('--reports-only')) {
        events.push('reports');
        if (faults.report) return run('python3', ['-IB', 'scripts/recorder-gate/boot-report-fixture.py',
          faults.report, ...args.slice(1)], { timeout: 5000 });
      } else assert.equal(inventory.get(args[2]), 'Booted');
      return JSON.stringify({ status: statuses.shift() });
    }
    assert.equal(cmd, 'xcrun');
    const [, action, uuid] = args;
    if (action === 'list') return JSON.stringify({ devices: {
      [runtime]: [...inventory].map(([udid, state]) => ({ udid, state })),
    } });
    events.push(action);
    if (action === 'create') {
      assert.deepEqual(args.slice(3), ['com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro', runtime]);
      const id = issued.shift();
      assert.ok(id);
      inventory.set(id, 'Shutdown');
      return id;
    }
    assert.ok(inventory.has(uuid));
    if (action === 'bootstatus' && faults.boot && uuid === first) {
      if (faults.stopped) inventory.set(uuid, 'Shutdown');
      throw Error('bootstatus failed (55)');
    }
    if (action === 'shutdown' && faults.shutdown) throw Error('shutdown failed (37)');
    if (action === 'boot') inventory.set(uuid, 'Booted');
    else if (action === 'shutdown') inventory.set(uuid, 'Shutdown');
    else if (action === 'delete') inventory.delete(uuid);
    else assert.equal(action, 'bootstatus');
  };
  const job = simulatorJob({ command, output, runtime, keep, job: output }, () => events.push('disk'));
  return { job, output, events, first, second, inventory, runtime };
}

test('Recorder runs independent startup samples and Settings on one healthy job-owned boot', async () => {
  const { job, output, events, first, inventory } = iosJobFixture(['ready', 'ready', 'ready']);
  const seen = [];
  try {
    job.boot();
    await iosStartups({ samples: 2, simulator: job, uuid: job.beforeInstall(), output }, async options => {
      seen.push([options.uuid, options.output, !!options.installed]);
      return { observation: {} };
    });
    job.reuse('settings-preference');
  } finally { job.close(); }
  assert.deepEqual(seen, [[first, output, false], [first, join(output, 'startup-2'), true]]);
  assert.deepEqual(events, ['disk', 'create', 'boot', 'bootstatus', 'shutdown', 'delete']);
  assert.equal(inventory.size, 0);
});

test('Recorder only replaces a confirmed unhealthy disposable before install and records both attempts', () => {
  for (const repeat of [false, true]) {
    const { job, second, events, output, inventory } = iosJobFixture(['crash', repeat ? 'crash' : 'ready']);
    try {
      job.boot();
      if (repeat) assert.throws(() => job.beforeInstall(), /PosterBoard.*attempt 2/);
      else assert.equal(job.beforeInstall(), second);
    } finally { job.close(); }
    const attempt = ['disk', 'create', 'boot', 'bootstatus', 'shutdown', 'delete'];
    assert.deepEqual(events, [...attempt, ...attempt]);
    const { attempts } = JSON.parse(readFileSync(join(output, 'simulator.json')));
    assert.deepEqual(attempts.map(a => a.cleanup), ['deleted', 'deleted']);
    assert.equal(inventory.size, 0);
  }
});

test('Recorder never retries an app failure, late crash, inconclusive probe or retained target', async () => {
  for (const [health, keep, error] of [
    [['ready', 'ready'], false, /XCTest failed/], [['ready', 'crash'], false, /PosterBoard/],
    [['unavailable'], false, /not ready/], [['crash'], true, /PosterBoard/],
  ]) {
    const { job, output, events, inventory } = iosJobFixture(health, keep);
    let runs = 0;
    await assert.rejects(async () => {
      try {
        job.boot();
        await iosStartups({ samples: 3, simulator: job, uuid: job.beforeInstall(), output }, async () => {
          if (++runs === 2) throw Error('XCTest failed');
          return { observation: {} };
        });
      } finally { job.close(); }
    }, error);
    assert.equal(events.filter(e => e === 'boot').length, 1);
    assert.deepEqual([...inventory.values()], keep ? ['Shutdown'] : []);
  }
});

test('Recorder platform entry preserves boot, final-check, XCTest and teardown failures', async () => {
  const { source, g } = repository();
  const app = join(source, 'examples/ai-recorder');
  mkdirSync(app, { recursive: true });
  for (const name of ['app.json', 'package.json', 'package-lock.json']) writeFileSync(join(app, name), '{}');
  g('add', '.'); g('commit', '-m', 'app manifest fixture');
  const candidate = { ...c, tested: g('rev-parse', 'HEAD') };
  for (const [health, faults, error, boots, runs] of [
    [['ready', 'ready', 'ready'], { duringBuild:true }, null, 2, 1],
    [['crash'], { duringBuild:true }, /PosterBoard.*attempt 2/, 2, 0],
    [[], { build:true }, /genuine compiler failure/, 1, 0],
    [[], { linkage:true }, /does not embed/, 1, 0],
    [['ready', 'ready', 'ready'], { boot:true, stopped:true, report:'delayed' }, null, 2, 1],
    ...['expired', 'missing', 'foreign', 'stale'].map(report => [[], { boot:true, report }, /bootstatus failed/, 1, 0]),
    [['crash', 'ready', 'ready', 'ready'], { boot:true }, null, 2, 1],
    [['unavailable'], { boot:true }, /bootstatus failed/, 1, 0],
    [['ready'], { boot:true }, /bootstatus failed/, 1, 0],
    [['crash'], { boot:true, shutdown:true }, /bootstatus failed.*PosterBoard.*shutdown failed/, 1, 0],
    [['crash'], { spent:true }, /job budget used/, 1, 0],
    [['ready', 'ready', 'crash'], {}, /PosterBoard crash at complete/, 1, 1],
    [['ready'], { test:true, shutdown:true }, /XCTest failed.*shutdown failed/, 1, 1],
    [['ready','ready','ready'], { shutdown:true }, /shutdown failed/, 1, 1],
  ]) {
    const { job, output, events, runtime, first, second } = iosJobFixture(health, false, faults);
    const admitted = boots === 2 ? second : first;
    if (faults.spent) writeFileSync(join(output, '.ios-boot-replacement'), '');
    const action = platformGate({ source, candidate, output, platform: 'ios', targets: { iosRuntime: runtime } }, {
      scratch: null, createSimulator: () => job,
      execute(cmd, args, { env }) {
        if (cmd === 'pod') {
          assert.equal(env.EXPO_USE_PRECOMPILED_MODULES, '0');
          assert.equal(env.RCT_USE_PREBUILT_RNCORE, '0');
        }
        if (args[0] === 'otool') {
          events.push('linkage');
          return faults.linkage ? '@rpath/React.framework/React' : '';
        }
        if (cmd === 'xcrun') return JSON.stringify({ runtimes:[{ identifier: runtime, isAvailable: true }] });
        if (args[0] === 'build-for-testing') {
          events.push('build');
          if (faults.duringBuild) {
            health.unshift('crash');
            if (args.includes(`id=${first}`)) throw Error('destination failed during build');
          }
          assert.equal(args[args.indexOf('-destination') + 1], 'generic/platform=iOS Simulator');
          if (faults.build) throw Error('genuine compiler failure');
          const built = join(output, 'derived/Build/Products/Release-iphonesimulator/AIRecorder.app');
          mkdirSync(built, { recursive: true });
          writeFileSync(join(built, 'main.jsbundle'), 'fixture');
        }
        if (args[0] === 'test-without-building') assert.equal(args[args.indexOf('-destination') + 1], `id=${admitted}`);
        return 'testDefaultSurvivesRelaunch passed';
      },
      async start({ uuid }) {
        assert.equal(uuid, admitted);
        events.push('startup');
        if (faults.test) throw Error('XCTest failed');
        writeFileSync(join(output, 'screen.png'), Buffer.from([137,80,78,71,13,10,26,10,1]));
        return {};
      },
    });
    if (error) await assert.rejects(action, error);
    else assert.equal((await action).status, 'PASS');
    assert.equal(events.filter(e => e === 'boot').length, boots);
    assert.equal(events.filter(e => e === 'startup').length, runs);
    if (faults.duringBuild || faults.build) {
      assert.equal(events.filter(e => e === 'build').length, 1);
      assert.ok(events.indexOf('bootstatus') < events.indexOf('build'));
      if (faults.duringBuild) assert.ok(events.indexOf('build') < events.lastIndexOf('boot'));
    }
    if (runs) assert.ok(events.includes('linkage') && events.indexOf('linkage') < events.indexOf('startup'));
    if (faults.boot) assert.ok(events.includes('reports'));
    if (faults.stopped) assert.equal(events.filter(e => e === 'shutdown').length, 1);
    const receipt = JSON.parse(readFileSync(join(output, 'result.json')));
    if (faults.report) {
      const [check] = receipt.simulator.attempts[0].checks;
      assert.equal(check.status, faults.report === 'delayed' ? 'crash' : 'unavailable');
      assert.equal(check.elapsed, faults.report === 'expired' ? 49 : 45);
    }
    assert.equal(receipt.status, error ? 'FAIL' : 'PASS');
    if (faults.boot) assert.match(receipt.simulator.attempts[0].bootError, /bootstatus failed/);
  }
});
