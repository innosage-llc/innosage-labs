const assert = require('node:assert/strict');
const test = require('node:test');
const appConfig = require('./app.config');
const base = require('./app.json').expo;
const { staging, production } = require('./recorder-free-targets.json');
const stageFlag = 'EXPO_PUBLIC_RECORDER_INTERVIEW_STAGING_BRIDGE';

function checkConfig(env, action) {
  const keys = [
    stageFlag, 'RECORDER_ANDROID_INTERVIEW_VERIFICATION',
    'RECORDER_ANDROID_MAIN_CAMERA_STAGING', 'RECORDER_ANDROID_MAIN_COMMIT', 'RECORDER_STAGING_ANDROID_RELEASE',
    'RECORDER_PARITY_ANDROID_RELEASE', 'EXPO_PUBLIC_RECORDER_ANDROID_STORE',
    'EXPO_PUBLIC_RECORDER_IOS_APP_STORE', 'EXPO_PUBLIC_RECORDER_LOCAL_VOICE_PROFILES',
    'RECORDER_IOS_VOICE_ENVIRONMENT', 'RECORDER_IOS_INTERNAL_TESTFLIGHT',
    'EXPO_PUBLIC_RECORDER_GATEWAY_URL', 'EXPO_PUBLIC_RECORDER_PRODUCTION_GATEWAY_URL',
  ];
  const snapshot = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  for (const key of keys) delete process.env[key];
  Object.assign(process.env, env);
  try { return action(); }
  finally {
    for (const key of keys) {
      if (snapshot[key] === undefined) delete process.env[key];
      else process.env[key] = snapshot[key];
    }
  }
}

test('ordinary builds keep the Recorder identity, platforms and Android permissions unchanged', () => {
  checkConfig({}, () => assert.deepEqual(appConfig({ config: base }), base));
});

test('explicit camera verification is Android-only and cannot replace normal Recorder', () => {
  checkConfig({ RECORDER_ANDROID_INTERVIEW_VERIFICATION: '1' }, () => {
    const config = appConfig({ config: base });
    assert.deepEqual(config.platforms, ['android']);
    assert.notEqual(config.android.package, base.android.package);
    assert.equal(config.android.allowBackup, false);
    assert.match(config.name, /Camera Preview/);
    assert.deepEqual(base.platforms, ['android', 'ios', 'web']);
  });
});

test('camera verification rejects public-store, staged or service-configured builds', () => {
  for (const [key, value] of [
    ['RECORDER_STAGING_ANDROID_RELEASE', '1'],
    ['RECORDER_PARITY_ANDROID_RELEASE', '1'],
    ['EXPO_PUBLIC_RECORDER_ANDROID_STORE', '1'],
    ['EXPO_PUBLIC_RECORDER_IOS_APP_STORE', '1'],
    ['EXPO_PUBLIC_RECORDER_LOCAL_VOICE_PROFILES', '1'],
    ['RECORDER_IOS_VOICE_ENVIRONMENT', 'staging'],
    ['RECORDER_IOS_INTERNAL_TESTFLIGHT', '1'],
    ['EXPO_PUBLIC_RECORDER_GATEWAY_URL', 'https://example.invalid'],
    ['EXPO_PUBLIC_RECORDER_PRODUCTION_GATEWAY_URL', 'https://example.invalid'],
  ]) {
    checkConfig({ RECORDER_ANDROID_INTERVIEW_VERIFICATION: '1', [key]: value }, () =>
      assert.throws(() => appConfig({ config: base }), /isolated local Android verification/));
  }
});


test('temporary Stage bridge upgrades v68 in-place with exact Staging only', () => {
  const bridge = {
    RECORDER_ANDROID_INTERVIEW_VERIFICATION: '1',
    [stageFlag]: '1',
    EXPO_PUBLIC_RECORDER_GATEWAY_URL: staging,
  };
  checkConfig(bridge, () => {
    const result = appConfig({ config: base });
    assert.equal(result.android.package, 'co.innosage.labs.airecorder.cameraverify');
    assert.equal(result.android.versionCode, 69);
    assert.equal(result.android.allowBackup, false);
    assert.deepEqual(result.platforms, ['android']);
  });
  for (const [key, value] of [
    ['RECORDER_ANDROID_INTERVIEW_VERIFICATION', '0'],
    ['EXPO_PUBLIC_RECORDER_GATEWAY_URL', ''],
    ['EXPO_PUBLIC_RECORDER_GATEWAY_URL', staging.replace(':8443', '')],
    ['EXPO_PUBLIC_RECORDER_GATEWAY_URL', staging + '/'],
    ['EXPO_PUBLIC_RECORDER_PRODUCTION_GATEWAY_URL', production],
    ['EXPO_PUBLIC_RECORDER_ANDROID_STORE', '1'],
    ['EXPO_PUBLIC_RECORDER_IOS_APP_STORE', '1'],
    ['RECORDER_STAGING_ANDROID_RELEASE', '1'],
    ['RECORDER_PARITY_ANDROID_RELEASE', '1'],
    ['EXPO_PUBLIC_RECORDER_LOCAL_VOICE_PROFILES', '1'],
  ]) {
    checkConfig({ ...bridge, [key]: value }, () =>
      assert.throws(() => appConfig({ config: base }), /camera|Camera|Staging|Production/));
  }
});


test('only an explicit, commit-bound internal main Android build can enable the Staging camera lane', () => {
  const sha = '1234567890abcdef1234567890abcdef12345678';
  const env = {
    RECORDER_ANDROID_MAIN_CAMERA_STAGING: '1',
    RECORDER_ANDROID_MAIN_COMMIT: sha,
    [stageFlag]: '1',
    EXPO_PUBLIC_RECORDER_GATEWAY_URL: staging,
  };
  checkConfig(env, () => {
    const cfg = appConfig({ config: base });
    assert.deepEqual(cfg.platforms, ['android']);
    assert.equal(cfg.android.package, 'co.innosage.labs.airecorder.main.c1234567890ab');
    assert.equal(cfg.android.allowBackup, false);
    assert.equal(cfg.version, '0.1.9-main-1234567890ab');
  });
  for (const [key, value] of [
    ['RECORDER_ANDROID_MAIN_CAMERA_STAGING', '0'],
    ['RECORDER_ANDROID_MAIN_COMMIT', sha.slice(0, 12)],
    ['RECORDER_ANDROID_MAIN_COMMIT', sha.toUpperCase()],
    ['RECORDER_ANDROID_MAIN_COMMIT', sha + '\n'],
    ['RECORDER_ANDROID_MAIN_COMMIT', 'refs/heads/main'],
    ['RECORDER_ANDROID_INTERVIEW_VERIFICATION', '1'],
    [stageFlag, '0'],
    ['EXPO_PUBLIC_RECORDER_GATEWAY_URL', ''],
    ['EXPO_PUBLIC_RECORDER_GATEWAY_URL', staging.replace(':8443', '')],
    ['EXPO_PUBLIC_RECORDER_PRODUCTION_GATEWAY_URL', production],
    ['EXPO_PUBLIC_RECORDER_ANDROID_STORE', '1'],
    ['EXPO_PUBLIC_RECORDER_IOS_APP_STORE', '1'],
    ['RECORDER_STAGING_ANDROID_RELEASE', '1'],
    ['RECORDER_PARITY_ANDROID_RELEASE', '1'],
    ['EXPO_PUBLIC_RECORDER_LOCAL_VOICE_PROFILES', '1'],
  ]) {
    checkConfig({ ...env, [key]: value }, () =>
      assert.throws(() => appConfig({ config: base }), /camera|Camera|Staging/));
  }
  checkConfig({ RECORDER_ANDROID_MAIN_COMMIT: sha }, () =>
    assert.throws(() => appConfig({ config: base }), /camera|Camera/));
});

test('the app installs its GitHub APK check even when the camera library is not linked', async () => {
  const config = checkConfig({
    EXPO_PUBLIC_RECORDER_ANDROID_STORE: '1',
    EXPO_PUBLIC_RECORDER_PRODUCTION_GATEWAY_URL: production,
  }, () => appConfig({ config: base }));
  const path = './plugins/withGitHubCameraGate';
  assert.ok(config.plugins.includes(path));
  // Exercise the actual app mod on a Gradle file with no camera dependency.
  const mod = require(path)({ name: 'Fixture', slug: 'fixture' }).mods.android.appBuildGradle;
  const apply = (contents, language = 'groovy') => mod({
    modRequest: { platform: 'android', modName: 'appBuildGradle' }, modResults: { language, contents },
  });
  const blank = 'android { defaultConfig { applicationId "co.innosage.labs.airecorder" } }';
  const { modResults: { contents } } = await apply(blank);
  assert.match(contents, /android\.defaultConfig\.applicationId in \['co\.innosage\.labs\.airecorder\.preview', 'co\.innosage\.labs\.airecorder\.github'\]/);
  assert.match(contents, /apply from: rootProject\.file\('.*recorder-gate\/github-camera\.gradle'\)/);
  assert.equal((await apply(contents)).modResults.contents, contents);
  await assert.rejects(apply(blank, 'kotlin'), /requires a Groovy app/);
});
