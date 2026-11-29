import { checkBundleInputs } from './check-ios-bundle.mjs';
import test from 'node:test';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { changedOutcomes, requiredOutcomes, verifyOutcome, verifyMountedFile, verifyXcodeEnvironment } from './prd-outcomes.mjs';
const matrix = row => '## Candidate outcomes\n' + row + '\n## Exceptions\n';
const row = '| <!-- outcome:library-import --> import | Android | iOS | Web |';
test('changed PRD outcomes require mapped entries on all three platforms', () => {
  assert.deepEqual(changedOutcomes(matrix(''),matrix(row),true), ['library-import']);
  assert.throws(() => changedOutcomes(matrix(''),matrix(row.replace('iOS','')),true), /lacks a platform/);
  assert.throws(() => changedOutcomes(matrix(''),matrix(row.replace('library-import','orphan')),true), /shared policy/);
  assert.throws(() => changedOutcomes(matrix(row),matrix(row),true), /revised outcome/);
});
test('Library gate rejects absent, stale, incomplete, wrong-platform and wrong-artifact evidence', () => {
  const candidate = {head:'h',base:'b',tree:'t',tested:'s',pr:147,repo:'labs'};
  const artifact = {sha256:'a'.repeat(64)};
  const receipt = {platform:'web',outcome:'library-import',id:'Import-123-abcd.m4a',candidate,artifact:artifact.sha256,
    sha256:'07b0d24a10e960aa9b45bfff066318cd946da98d521d39b2ad2e51f8575fecb7',
    cases:['cancel','repeat','forged','damaged','save-failure','retry','offline-playback']};
  assert.doesNotThrow(() => verifyOutcome(receipt,'web',candidate,artifact));
  for (const changed of [undefined,{...receipt,platform:'ios'},{...receipt,cases:['retry']},
    {...receipt,candidate:{...candidate,tested:'x'}},{...receipt,artifact:'b'.repeat(64)}]) {
    assert.throws(() => verifyOutcome(changed,'web',candidate,artifact));
  }
});

test('observer installation and gate wiring alone require the three-platform Library evidence', () => {
  const candidate = { base: 'HEAD', head: 'HEAD' };
  const source = fileURLToPath(new URL('../../', import.meta.url));
  for (const path of ['scripts/recorder-gate/add-ios-test.rb', 'scripts/recorder-gate/platform.mjs',
    'scripts/recorder-gate/aggregate.mjs', 'scripts/auto-merge-ci.mjs']) {
    assert.deepEqual(requiredOutcomes(source, candidate, [path]), ['library-import'], path);
  }
  assert.deepEqual(requiredOutcomes(source, candidate, ['examples/ai-cmo-workbench/README.md']), []);
});

test('an unregistered App.ts shadowing the mounted Recorder entry is rejected', t => {
  const root = mkdtempSync(join(tmpdir(), 'library-entry-'));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  writeFileSync(join(root,'App.tsx'),'');
  assert.doesNotThrow(() => verifyMountedFile(root,'ios','App.tsx'));
  writeFileSync(join(root,'App.ts'),'');
  assert.throws(() => verifyMountedFile(root,'ios','App.tsx'),/ambiguous entry/);
});

test('a custom Metro resolver cannot redirect the registered Recorder entry', t => {
  const root = mkdtempSync(join(tmpdir(), 'library-resolver-'));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  mkdirSync(join(root,'metro.config'));
  writeFileSync(join(root,'metro.config/index.js'),'module.exports = {};');
  assert.throws(() => requiredOutcomes(root,{},['metro.config.js']), /unregistered Recorder Metro/);
});

test('inherited Expo resolver overrides fail before running a custom resolver', () => {
  const previous = process.env.EXPO_OVERRIDE_METRO_CONFIG;
  process.env.EXPO_OVERRIDE_METRO_CONFIG = '/test-only/unused.cjs';
  try { assert.throws(() => requiredOutcomes('.',{},[]),/config override/); }
  finally {
    if (previous === undefined) delete process.env.EXPO_OVERRIDE_METRO_CONFIG;
    else process.env.EXPO_OVERRIDE_METRO_CONFIG = previous;
  }
});

test('Metro cannot load a parent workspace config or redirect the app through its package', t => {
  const parent = mkdtempSync(join(tmpdir(), 'library-workspace-'));
  t.after(() => rmSync(parent,{recursive:true,force:true}));
  const checkout = join(parent,'checkout');
  const project = join(checkout,'examples/ai-recorder');
  mkdirSync(project,{recursive:true});
  writeFileSync(join(parent,'metro.config.js'),'');
  assert.throws(() => requiredOutcomes(checkout,{},[]), /unregistered Recorder Metro/);
  rmSync(join(parent,'metro.config.js'));
  writeFileSync(join(project,'package.json'), JSON.stringify({browser:{'./App.tsx':'./other.tsx'}}));
  assert.throws(() => requiredOutcomes(checkout,{},[]), /unregistered Recorder package redirect/);
});

test('Expo can source its selected Node path while Xcode resolver overrides fail', t => {
  const ios = mkdtempSync(join(tmpdir(), 'library-xcode-'));
  t.after(() => rmSync(ios,{recursive:true,force:true}));
  writeFileSync(join(ios,'.xcode.env.local'),'export NODE_BINARY='+process.execPath);
  verifyXcodeEnvironment(ios);
  writeFileSync(join(ios,'.xcode.env.local'),'export EXPO_OVERRIDE_METRO_CONFIG=other');
  assert.throws(() => verifyXcodeEnvironment(ios),/Xcode bundle environment/);
});

test('the effective Xcode invocation rejects a changed entry after environment sourcing', t => {
  const root = mkdtempSync(join(tmpdir(), 'library-effective-xcode-'));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  writeFileSync(join(root,'other.ts'),'');
  assert.throws(() => checkBundleInputs(root,{PROJECT_ROOT:root,ENTRY_FILE:'other.ts'}), /unexpected effective/);
  writeFileSync(join(root,'.xcode.env.updates'),'export ENTRY_FILE=other.ts');
  assert.throws(() => verifyXcodeEnvironment(root), /Xcode bundle environment/);
});
