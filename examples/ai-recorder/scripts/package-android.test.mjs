import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import policy from '../android-packaging.cjs';
import appConfig from '../app.config.js';

const app = fileURLToPath(new URL('../app.json', import.meta.url));
const appDir = dirname(app);
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const config = json(app).expo;
const eas = json(join(appDir, 'eas.json'));
const targets = json(join(appDir, 'recorder-free-targets.json'));
const commit = '034567890abc1234'.padEnd(40, 'a');
const branchFor = lane => lane === 'main' ? 'main' : 'dot/recorder-test';
const storeFlags = {
  EXPO_PUBLIC_RECORDER_ANDROID_STORE: '1',
  EXPO_PUBLIC_RECORDER_PRODUCTION_GATEWAY_URL: targets.production,
};
const cleanEnvironment = { ...process.env };

function evaluate(env) {
  try { process.env = env; return appConfig({ config }); }
  finally { process.env = { ...cleanEnvironment }; }
}

test('launcher/file/version identity is deterministic; preview packages coexist with the existing store app', () => {
  const names = new Set();
  for (const lane of ['pr', 'main']) {
    const id = policy.previewIdentity(lane, commit, branchFor(lane));
    assert.equal(id.short, '034567890abc');
    if (lane === 'main') assert.equal(id.applicationId, config.android.package + '.main');
    else assert.match(id.applicationId, /\.pr\.b_dot_recorder_test_[a-f0-9]{16}$/);
    assert.equal(id.versionCode, 1);
    assert.match(id.applicationId, /^(?:[A-Za-z][A-Za-z0-9_]*\.)+[A-Za-z][A-Za-z0-9_]*$/);
    assert.equal(id.filename, lane + '-034567890abc.apk');
    assert.equal(id.versionName, config.version + '-' + lane + '-034567890abc');
    assert.equal(id.service, 'staging');
    const update = policy.previewIdentity(lane, 'abcd'.padEnd(40, '0'), branchFor(lane));
    assert.equal(id.applicationId, update.applicationId);
    assert.equal(id.versionCode, update.versionCode);
    assert.notEqual(id.filename, update.filename);
    assert.notEqual(id.versionName, update.versionName);
    names.add(id.applicationId);
  }
  assert.equal(names.size, 2);
  assert.ok(!names.has(policy.productionId));
  for (const sha of ['abc', commit.toUpperCase(), 'main', 'a'.repeat(39) + '-']) {
    assert.throws(() => policy.previewIdentity('pr', sha), /full, lowercase/);
  }
  assert.throws(() => policy.previewIdentity('release', commit), /pr or main/);
});

test('branch identity prevents collisions from punctuation, case, length or invalid Android characters', () => {
  const branches = ['abc/x', 'ABC/x', 'abc-x', 'abc_x', '测试', '123', 'a'.repeat(90), 'a'.repeat(91)];
  const ids = branches.map(branch => policy.previewIdentity('pr', commit, branch).applicationId);
  assert.equal(new Set(ids).size, branches.length);
  for (const id of ids) assert.match(id, /^co\.innosage\.labs\.airecorder\.pr\.b_[a-z0-9_]{1,26}_[0-9a-f]{16}$/);
  for (const [lane, branch] of [['pr', ''], ['pr', 'main'], ['pr', 'release'], ['main', 'release'], ['main', 'test']]) {
    assert.throws(() => policy.previewIdentity(lane, commit, branch), /branch/);
  }
});

test('only the packaged PR/main lane gets Android-only config, Staging inputs and the embedded Debug plugin', () => {
  const overrides = {
    ...storeFlags, RECORDER_IOS_VOICE_ENVIRONMENT: 'production', RECORDER_STAGING_ANDROID_RELEASE: '1',
    EXPO_PUBLIC_RECORDER_LOCAL_VOICE_PROFILES: '1', EXPO_PUBLIC_RECORDER_DRAFT_SHARE_ENV: 'production',
    EXPO_NO_CLIENT_ENV_VARS: '1',
  };
  for (const lane of ['pr', 'main']) {
    const id = policy.previewIdentity(lane, commit, branchFor(lane));
    const env = policy.previewEnvironment(id, overrides);
    assert.equal(env.EXPO_NO_DOTENV, '1');
    assert.equal(env.EXPO_NO_CLIENT_ENV_VARS, undefined);
    assert.equal(env.EXPO_PUBLIC_RECORDER_GATEWAY_URL, targets.staging);
    assert.equal(env.EXPO_PUBLIC_RECORDER_DRAFT_SHARE_ENV, 'staging');
    assert.equal(env.EXPO_PUBLIC_RECORDER_ANDROID_PACKAGING_LANE, lane);
    // The caller's prod/voice settings must not change the packaged app's target.
    for (const key of Object.keys(overrides).filter(k => k !== 'EXPO_PUBLIC_RECORDER_DRAFT_SHARE_ENV')) {
      assert.equal(env[key], undefined);
    }
    const got = evaluate(env);
    assert.deepEqual(got.platforms, ['android']);
    assert.equal(got.android.package, id.applicationId);
    assert.equal(got.version, id.versionName);
    assert.equal(got.android.versionCode, id.versionCode);
    assert.equal(got.android.allowBackup, false);
    assert.equal(env.RECORDER_ANDROID_MAIN_COMMIT, lane === 'main' ? commit : undefined);
    assert.equal(env.EXPO_PUBLIC_RECORDER_INTERVIEW_STAGING_BRIDGE, lane === 'main' ? '1' : undefined);
    assert.ok(got.plugins.includes('./plugins/withRecorderPackagedAndroidDebug'));
    for (const bad of [
      { EXPO_PUBLIC_RECORDER_GATEWAY_URL: targets.production },
      { EXPO_PUBLIC_RECORDER_DRAFT_SHARE_ENV: 'production' },
      { EXPO_PUBLIC_RECORDER_ANDROID_PACKAGING_LANE: 'oops' },
      storeFlags, { EXPO_PUBLIC_RECORDER_LOCAL_VOICE_PROFILES: '1' },
      { RECORDER_ANDROID_MAIN_COMMIT: 'f'.repeat(40) }, { RECORDER_ANDROID_INTERVIEW_VERIFICATION: '1' },
      { EXPO_PUBLIC_RECORDER_INTERVIEW_STAGING_BRIDGE: lane === 'pr' ? '1' : '0' },
    ]) assert.throws(() => evaluate({ ...env, ...bad }), /previews/);
  }
  assert.equal(evaluate({}), config);
});

test('detached QA tools use isolated bundled debug apps with no store or camera inputs', () => {
  for (const qa of ['startup', 'interruption']) {
    const flags = { RECORDER_ANDROID_QA_DEBUG: qa };
    const cfg = evaluate(flags);
    assert.equal(cfg.android.package, policy.productionId + '.qa.' + qa);
    assert.ok(cfg.plugins.includes('./plugins/withRecorderPackagedAndroidDebug'));
    for (const other of [storeFlags, { RECORDER_ANDROID_INTERVIEW_VERIFICATION: '1' },
      { RECORDER_ANDROID_PACKAGING_BRANCH: 'main' }, { EAS_BUILD_PROFILE: 'playstore' }]) {
      assert.throws(() => evaluate({ ...flags, ...other }), /isolated Android QA/);
    }
  }
  assert.throws(() => evaluate({ RECORDER_ANDROID_QA_DEBUG: 'release' }), /isolated Android QA/);
});

test('existing storefront profile stays Production Free; only Playstore EAS builds get the release stamp', () => {
  assert.equal(policy.verifyExistingReleaseProfile(eas), 'playstore');
  const cloud = { ...storeFlags, EAS_BUILD: 'true', EAS_BUILD_PLATFORM: 'android',
    EAS_BUILD_PROFILE: 'playstore', EAS_BUILD_GIT_COMMIT_HASH: commit };
  for (const bad of [{ EAS_BUILD_PROFILE: 'dev' }, { EAS_BUILD_PLATFORM: 'ios' }, { EAS_BUILD_GIT_COMMIT_HASH: 'short' }]) {
    assert.throws(() => evaluate({ ...cloud, ...bad }), /playstore build/);
  }
  const cloudRelease = evaluate(cloud);
  assert.equal(cloudRelease.android.package, policy.productionId);
  assert.deepEqual(cloudRelease.platforms, ['android']);
  assert.deepEqual(cloudRelease.plugins.at(-1), ['./plugins/withRecorderAndroidReleaseStamp', { commit }]);
  for (const change of [
    { developmentClient: true }, { distribution: 'internal' }, { credentialsSource: 'local' }, { android: { buildType: 'apk' } },
    { android: { buildType: 'app-bundle', gradleCommand: ':app:assembleDebug' } },
    { env: { ...eas.build.playstore.env, EXPO_PUBLIC_RECORDER_GATEWAY_URL: targets.staging } },
  ]) {
    assert.throws(() => policy.verifyExistingReleaseProfile({ ...eas, build: { playstore: { ...eas.build.playstore, ...change } } }), /approved Production/);
  }
});

const apkSha = 'e'.repeat(64);
const uploadSigner = 'b'.repeat(64);
const manifest = (applicationAttrs = '', commitValue = commit) =>
  '<manifest xmlns:android="http://schemas.android.com/apk/res/android" android:versionCode="701" ' +
  'android:versionName="0.1.9" package="' + policy.productionId + '"><application ' + applicationAttrs + '>' +
  '<meta-data android:name="' + policy.releaseCommitMetadata + '" android:value="git:' + commitValue + '"/>' +
  '<meta-data android:name="' + policy.releaseServiceMetadata + '" android:value="production-free"/></application></manifest>';
const build = { gitCommitHash: commit, status: 'FINISHED', platform: 'ANDROID', distribution: 'STORE',
  appIdentifier: policy.productionId, buildProfile: 'playstore', id: 'example-build-id', appBuildVersion: '701', appVersion: '0.1.9' };
const fact = { commit, build, manifest: policy.parseBundleManifest(manifest()), previous: 700,
  sha256: apkSha, signer: uploadSigner, expectedSigner: uploadSigner, bytes: 3200 };

test('release seal binds the signed store AAB to clean main/EAS metadata and a higher version', () => {
  const sealed = policy.releaseReceipt(fact);
  assert.equal(sealed.commit, commit);
  assert.equal(sealed.versionCode, 701);
  assert.equal(sealed.uploadSignerSha256, uploadSigner);
  assert.equal(sealed.debuggable, false);
  assert.throws(() => policy.parseBundleManifest(manifest('android:debuggable="true"')), /not be debuggable/);
  assert.throws(() => policy.parseBundleManifest(manifest('android:testOnly="true"')), /not be debuggable/);
  assert.throws(() => policy.parseBundleManifest(manifest().replace(policy.releaseCommitMetadata, 'unknown')), /provenance/);
  const another = 'a'.repeat(40);
  for (const altered of [
    { build: { ...build, gitCommitHash: another } },
    { build: { ...build, distribution: 'INTERNAL' } },
    { build: { ...build, appIdentifier: policy.productionId + '.debug' } },
    { build: { ...build, appBuildVersion: '2048' } },
    { manifest: policy.parseBundleManifest(manifest('', another)) },
    { manifest: { ...fact.manifest, applicationId: policy.productionId + '.pr.c123' } },
    { previous: 701 }, { signer: 'c'.repeat(64) }, { bytes: 0 },
  ]) assert.throws(() => policy.releaseReceipt({ ...fact, ...altered }));
});

test('promotion refuses different bytes, version or signer-lane receipt', () => {
  const actual = { sha256: apkSha, bytes: 3200 };
  const tested = { sha256: apkSha, versionCode: 701 };
  const sealed = policy.releaseReceipt(fact);
  assert.deepEqual(policy.verifyPromotion(sealed, actual, tested), { commit, versionCode: 701, sha256: apkSha });
  assert.throws(() => policy.verifyPromotion(sealed, { ...actual, bytes: 3201 }, tested), /exact sealed AAB/);
  assert.throws(() => policy.verifyPromotion(sealed, actual, { ...tested, versionCode: 702 }), /exact sealed AAB/);
  assert.throws(() => policy.verifyPromotion(sealed, actual, { ...tested, sha256: uploadSigner }), /exact sealed AAB/);
  assert.throws(() => policy.verifyPromotion({ ...sealed, lane: 'pr' }, actual, tested), /exact sealed AAB/);
});

test('debug signer verification recognizes SDK 35/36 and SDK 37, but not mixed signers', () => {
  const signed = (prefix, fingerprint, subject = 'CN=Android Debug, O=Android') =>
    prefix + ' certificate DN: ' + subject + '\n' + prefix + ' certificate SHA-256 digest: ' + fingerprint + '\n';
  assert.equal(policy.parsePreviewSigner(signed('Signer #1', apkSha)), apkSha);
  assert.equal(policy.parsePreviewSigner(signed('V2 Signer:', apkSha) + signed('V3.1 Signer:', apkSha)), apkSha);
  assert.throws(() => policy.parsePreviewSigner(signed('V2 Signer:', apkSha) + signed('V3 Signer:', uploadSigner)), /debug signer/);
  assert.throws(() => policy.parsePreviewSigner(signed('V2 Signer:', uploadSigner, 'CN=Release')), /debug signer/);
});

test('actual CLI refuses dirty state and false main claims; release planning invokes no build or publish', t => {
  const repo = mkdtempSync(join(tmpdir(), 'recorder-packaging-cli-'));
  const bin = mkdtempSync(join(tmpdir(), 'recorder-packaging-fake-eas-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  const subdir = join(repo, 'examples/ai-recorder');
  mkdirSync(join(subdir, 'scripts'), { recursive: true });
  for (const name of ['scripts/package-android.mjs', 'android-packaging.cjs', 'app.config.js', 'eas.json', 'app.json', 'recorder-free-targets.json']) {
    copyFileSync(join(appDir, name), join(subdir, name));
  }
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  git('init', '--quiet', '-b', 'working');
  git('remote', 'add', 'origin', 'https://github.com/innosage-llc/innosage-labs.git');
  git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false',
    'commit', '-m', 'synthetic');
  const head = git('rev-parse', 'HEAD');
  const fake = '#!/bin/sh\nprintf "FAKE_EAS %s\\n" "$*"\n' +
    'test -z "$EXPO_PUBLIC_RECORDER_GATEWAY_URL$EAS_NO_VCS" && test "$EXPO_NO_DOTENV" = 1\n';
  writeFileSync(join(bin, 'eas'), fake, { mode: 0o700 });
  const cli = (...flags) => spawnSync(process.execPath, [join(subdir, 'scripts/package-android.mjs'), ...flags],
    { cwd: subdir, encoding: 'utf8', env: { ...process.env, PATH: bin + delimiter + process.env.PATH,
      EXPO_PUBLIC_RECORDER_GATEWAY_URL: targets.staging, EAS_NO_VCS: '1' } });
  assert.equal(cli('pr', '--commit', head, '--plan').status, 0);
  assert.notEqual(cli('main', '--commit', head, '--plan').status, 0);
  assert.notEqual(cli('release-plan', '--commit', head).status, 0);
  git('update-ref', 'refs/remotes/origin/main', head); // synthetic, no network
  const plan = lane => cli(lane, '--commit', head, '--plan');
  const configResult = () => spawnSync(process.execPath, ['-e',
    "require('./app.config.js')({config: require('./app.json').expo})"], {
    cwd: subdir, encoding: 'utf8', env: { PATH: process.env.PATH, ...storeFlags },
  });
  assert.notEqual(configResult().status, 0);
  assert.equal(JSON.parse(plan('pr').stdout).branch, 'working');
  assert.notEqual(plan('main').status, 0); // A PR can point to the same commit as main.
  git('switch', '-c', 'main');
  assert.equal(JSON.parse(plan('main').stdout).applicationId, policy.productionId + '.main');
  assert.notEqual(plan('pr').status, 0);
  assert.notEqual(plan('release-plan').status, 0);
  git('switch', '-c', 'release');
  assert.notEqual(plan('release-plan').status, 0);
  git('update-ref', 'refs/remotes/origin/release', head);
  assert.notEqual(plan('pr').status, 0);
  assert.notEqual(plan('main').status, 0);
  git('switch', '--detach', head);
  for (const lane of ['pr', 'main', 'release-plan']) assert.notEqual(plan(lane).status, 0);
  git('switch', 'working');
  const outside = cli('release-build', '--commit', head, '--execute-existing-eas');
  assert.notEqual(outside.status, 0);
  assert.doesNotMatch(outside.stdout, /FAKE_EAS/);
  git('switch', 'release');
  assert.equal(configResult().status, 0);
  const planned = cli('release-plan', '--commit', head);
  assert.equal(planned.status, 0, planned.stderr);
  assert.equal(JSON.parse(planned.stdout).buildCommand, 'npm run android:package -- release-build --commit ' + head + ' --execute-existing-eas');
  assert.doesNotMatch(planned.stdout, /FAKE_EAS/);
  assert.match(cli('release-build', '--commit', head).stderr, /authorized release operator/);
  const run = cli('release-build', '--commit', head, '--execute-existing-eas');
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /FAKE_EAS build --platform android --profile playstore --non-interactive/);
  assert.doesNotMatch(run.stdout, /--auto-submit/);
  git('remote', 'set-url', 'origin', 'https://example.invalid/fork');
  assert.notEqual(plan('release-plan').status, 0);
  git('remote', 'set-url', 'origin', 'https://github.com/innosage-llc/innosage-labs.git');
  assert.match(cli('pr', '--commit', commit, '--plan').stderr, /exact approved full commit/);
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false',
    'commit', '--allow-empty', '-m', 'not an accepted main commit');
  const next = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/remotes/origin/release', next);
  assert.notEqual(cli('release-plan', '--commit', next).status, 0);
  git('update-ref', 'refs/remotes/origin/main', next);
  git('update-ref', 'refs/remotes/origin/release', head);
  assert.notEqual(cli('release-plan', '--commit', next).status, 0);
  git('switch', '--detach', head);
  git('switch', '-C', 'release', head);
  writeFileSync(join(subdir, 'unsafe-local-file'), 'uncommitted');
  assert.match(cli('release-plan', '--commit', head).stderr, /clean isolated worktree/);
  const rejected = cli('release-build', '--commit', head, '--execute-existing-eas');
  assert.match(rejected.stderr, /clean isolated worktree/);
  assert.doesNotMatch(rejected.stdout, /FAKE_EAS/);
});
