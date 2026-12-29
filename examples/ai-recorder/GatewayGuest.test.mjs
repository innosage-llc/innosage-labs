import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { createGatewayGuests, provisionedGuestToken, recorderFreeTargets, freeRecordingLimit, readFreeOperation, readGuestErasureState } from './GatewayGuest.ts';

const require = createRequire(import.meta.url);
const configureApp = require('./app.config.js');
const approved = require('./recorder-free-targets.json');
const staging = 'https://staging.example.test/recorder';
const production = 'https://production.example.test/recorder';
const id = '113e4567-e89b-42d3-a456-426614174000';
const oldToken = 'legacy-token'.repeat(4);
const fingerprint = async token => createHash('sha256').update(token).digest('hex');

test('Free provisioning checks its owner and original operation after reading storage', async () => {
  for (const change of ['dismiss', 'replace', 'during check', 'none']) {
    const owner = new AbortController();
    let requests = 0;
    const guests = createGatewayGuests({
      targets: { staging, production }, fingerprint,
      store: {
        getItemAsync: async () => {
          if (change === 'dismiss') owner.abort();
          return null;
        },
        setItemAsync: async () => {},
      },
      provision: async (_, signal) => {
        requests++;
        assert.equal(signal, owner.signal);
        return oldToken;
      },
    });
    const setup = guests.connect('staging', owner.signal, async () => {
      if (change === 'during check') owner.abort();
      return change !== 'replace';
    });
    if (change === 'none') await setup;
    else await assert.rejects(setup);
    assert.equal(requests, Number(change === 'none'));
  }
});

function fixture(targets = { staging, production }) {
  const calls = [];
  const storage = new Map();
  const guests = createGatewayGuests({
    targets, fingerprint,
    store: {
      getItemAsync: async key => storage.get(key) ?? null,
      setItemAsync: async (key, value) => { storage.set(key, value); },
    },
    provision: async url => {
      calls.push(url);
      return `synthetic-token-${new URL(url).hostname}`;
    },
  });
  return { ...guests, calls, storage };
}

test('distinct environments provision once each even with overlapping requests', async () => {
  const { connect, calls, storage } = fixture();
  const a = connect('staging');
  const b = connect('production');
  assert.equal(a, connect('staging'));
  assert.equal(b, connect('production'));
  const [staged, prod] = await Promise.all([a, b]);
  assert.notEqual(staged.accountScope, prod.accountScope);
  assert.deepEqual(calls.sort(), [production, staging]);
  assert.equal((await connect('staging')).accountScope, staged.accountScope);
  assert.equal(storage.size, 2);
  assert.equal(calls.length, 2);
});

test('legacy UUID and two JSON shapes recover only against their approved Staging identity', async () => {
  const { restore, connect, calls, storage } = fixture();
  const legacy = readFreeOperation(id);
  assert.deepEqual(legacy, { lane: 'free', service: 'staging', id, identifySpeakers: false });
  for (const shape of [{ id, identifySpeakers: true }, { id, identifySpeakers: true, lane: 'free', service: 'staging' }]) {
    assert.deepEqual(readFreeOperation(shape), { ...legacy, identifySpeakers: true });
  }
  await assert.rejects(restore(legacy), /original operation/);
  storage.set('recorder.gateway', JSON.stringify({ url: production, token: oldToken }));
  await assert.rejects(restore(legacy), /original operation/);
  storage.set('recorder.gateway', JSON.stringify({ url: 'https://unverified.example.test', token: oldToken }));
  await assert.rejects(restore(legacy), /original operation/);
  const existing = JSON.stringify({ url: `${staging}/`, token: oldToken });
  storage.set('recorder.gateway', existing);
  assert.equal((await restore(legacy)).url, staging);
  assert.equal((await connect('staging')).token, oldToken);
  assert.deepEqual(calls, []);
  assert.equal(storage.get('recorder.gateway'), existing);
});

test('bound recovery refuses missing, changed, and wrong-environment credentials without provisioning', async () => {
  const { connect, restore, calls, storage } = fixture();
  const guest = await connect('staging');
  const operation = readFreeOperation({ lane: 'free', service: 'staging', id, identifySpeakers: true, accountScope: guest.accountScope });
  assert.deepEqual(await restore(operation), guest);
  await assert.rejects(restore({ ...operation, service: 'production' }), /original operation/);
  await assert.rejects(restore({ ...operation, accountScope: 'a'.repeat(64) }), /original operation/);
  storage.set('recorder.gateway.production', storage.get('recorder.gateway.staging'));
  await assert.rejects(connect('production'), /different service/);
  await assert.rejects(restore({ ...operation, service: 'production' }), /different service/);
  assert.deepEqual(calls, [staging]);
  assert.throws(() => readFreeOperation({ ...operation, id: '../unknown' }));
  assert.throws(() => readFreeOperation({ lane: 'free', service: 'production', id, identifySpeakers: false }));
});

test('unconfigured services fail closed and a staging release rejects invalid build inputs', async () => {
  const { connect, restore, calls } = fixture({});
  await assert.rejects(connect('staging'), /unavailable/);
  await assert.rejects(restore(readFreeOperation(id)), /unavailable/);
  assert.deepEqual(calls, []);

  const stagingFlag = 'RECORDER_STAGING_ANDROID_RELEASE';
  const parityFlag = 'RECORDER_PARITY_ANDROID_RELEASE';
  const stagingInput = 'EXPO_PUBLIC_RECORDER_GATEWAY_URL';
  const productionInput = 'EXPO_PUBLIC_RECORDER_PRODUCTION_GATEWAY_URL';
  const voiceFlag = 'EXPO_PUBLIC_RECORDER_LOCAL_VOICE_PROFILES';
  const variables = [stagingFlag, parityFlag, stagingInput, productionInput, voiceFlag];
  const prior = variables.map(variable => process.env[variable]);
  const config = require('./app.json').expo;
  try {
    for (const variable of variables) delete process.env[variable];
    assert.equal(configureApp({ config }), config);
    process.env[stagingFlag] = '1';
    assert.throws(() => configureApp({ config }), /approved Staging Free gateway/);
    process.env[stagingInput] = production;
    assert.throws(() => configureApp({ config }), /approved Staging Free gateway/);
    process.env[stagingInput] = approved.staging;
    assert.equal(configureApp({ config }), config);
    process.env[voiceFlag] = '1';
    assert.equal(configureApp({ config }).android.versionCode, config.android.versionCode);
    process.env[productionInput] = approved.production;
    assert.throws(() => configureApp({ config }), /must exclude the Production Free gateway/);
    delete process.env[stagingFlag];
    process.env[parityFlag] = '1';
    assert.equal(configureApp({ config }).android.versionCode, config.android.versionCode);
    delete process.env[productionInput];
    assert.throws(() => configureApp({ config }), /approved Production Free gateway/);
    process.env[productionInput] = approved.staging;
    assert.throws(() => configureApp({ config }), /approved Production Free gateway/);
    process.env[stagingInput] = approved.production;
    assert.throws(() => configureApp({ config }), /approved Staging Free gateway/);
  } finally {
    for (const [index, variable] of variables.entries()) {
      if (prior[index] === undefined) delete process.env[variable];
      else process.env[variable] = prior[index];
    }
  }
});

test('the same Free limits apply with exact inclusive decimal byte and duration boundaries', () => {
  assert.equal(freeRecordingLimit(50_000_000, 900_000), undefined);
  assert.match(freeRecordingLimit(50_000_001), /50 MB/);
  assert.match(freeRecordingLimit(50_000_000, 900_001), /15 minutes/);
  assert.match(freeRecordingLimit(0), /empty/);
  assert.equal(freeRecordingLimit(1), undefined);
});


test('Production provisioning requires an explicit matching environment', () => {
  const token = 'x'.repeat(43);
  assert.equal(provisionedGuestToken({ token }, 'staging'), token);
  assert.equal(provisionedGuestToken({ token }, 'production'), undefined);
  assert.equal(provisionedGuestToken({ token, environment: 'staging' }, 'production'), undefined);
  assert.equal(provisionedGuestToken({ token, environment: 'production' }, 'staging'), undefined);
  assert.equal(provisionedGuestToken({ token, environment: 'production' }, 'production'), token);
});

test('both store builds permit only the exact Production Free endpoint', () => {
  assert.deepEqual(recorderFreeTargets(approved, approved, 'public-store'), {
    staging: undefined, production: approved.production,
  });
  assert.deepEqual(recorderFreeTargets(approved, { ...approved, production: staging }, 'public-store'), {
    staging: undefined, production: undefined,
  });
  assert.deepEqual(recorderFreeTargets(approved, approved, 'other'), {
    staging: approved.staging, production: undefined,
  });
  assert.deepEqual(recorderFreeTargets(approved, approved, 'android'), approved);
});

test('the public iPhone build rejects missing routes and mixed internal build inputs', () => {
  const names = ['EXPO_PUBLIC_RECORDER_IOS_APP_STORE', 'EXPO_PUBLIC_RECORDER_PRODUCTION_GATEWAY_URL',
    'EXPO_PUBLIC_RECORDER_GATEWAY_URL', 'EXPO_PUBLIC_RECORDER_LOCAL_VOICE_PROFILES',
    'RECORDER_IOS_VOICE_ENVIRONMENT', 'RECORDER_PARITY_ANDROID_RELEASE', 'RECORDER_STAGING_ANDROID_RELEASE'];
  const previous = names.map(name => process.env[name]);
  try {
    for (const name of names) delete process.env[name];
    const config = { platforms: ['android', 'ios', 'web'], plugins: ['expo-audio'],
      ios: { buildNumber: '10', infoPlist: { NSMicrophoneUsageDescription: 'Record audio' } } };
    process.env[names[0]] = '1';
    assert.throws(() => configureApp({ config }), /requires Production Free only/);
    process.env[names[1]] = approved.production;
    assert.deepEqual(configureApp({ config }), {
      ...config, platforms: ['ios'],
      ios: { ...config.ios, infoPlist: { ...config.ios.infoPlist, ITSAppUsesNonExemptEncryption: false } },
      plugins: ['expo-audio', './plugins/withRecorderArchiveSymbols'],
    });
    for (const name of names.slice(2)) {
      process.env[name] = name === names[2] ? approved.staging : '1';
      assert.throws(() => configureApp({ config }), /requires Production Free only/);
      delete process.env[name];
    }
  } finally {
    names.forEach((name, index) => {
      if (previous[index] === undefined) delete process.env[name];
      else process.env[name] = previous[index];
    });
  }
});

test('Android store profile is production-only and independent of the internal APK', () => {
  const profile = JSON.parse(readFileSync(new URL('./eas.json', import.meta.url), 'utf8')).build.playstore;
  const config = { platforms: ['android', 'ios', 'web'], android: { versionCode: 35 } };
  const inputs = ['EXPO_PUBLIC_RECORDER_ANDROID_STORE', 'EXPO_PUBLIC_RECORDER_PRODUCTION_GATEWAY_URL',
    'EXPO_PUBLIC_RECORDER_GATEWAY_URL', 'EXPO_PUBLIC_RECORDER_IOS_APP_STORE', 'EXPO_PUBLIC_RECORDER_LOCAL_VOICE_PROFILES',
    'RECORDER_IOS_VOICE_ENVIRONMENT', 'RECORDER_STAGING_ANDROID_RELEASE', 'RECORDER_PARITY_ANDROID_RELEASE'];
  const saved = Object.fromEntries(inputs.map(name => [name, process.env[name]]));
  try {
    for (const name of inputs) delete process.env[name];
    assert.deepEqual(configureApp({ config }), config);
    Object.assign(process.env, profile.env);
    assert.deepEqual(configureApp({ config }), {
      ...config, platforms: ['android'], plugins: ['./plugins/withGitHubCameraGate'],
    });
    for (const name of inputs.slice(2)) {
      process.env[name] = '1';
      assert.throws(() => configureApp({ config }), /requires Production Free only/);
      delete process.env[name];
    }
    delete process.env.EXPO_PUBLIC_RECORDER_PRODUCTION_GATEWAY_URL;
    assert.throws(() => configureApp({ config }), /requires Production Free only/);
  } finally {
    for (const name of inputs) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  }
});

test('the internal TestFlight archive requires local voice and stays separate from both public store profiles', () => {
  const inputs = {
    RECORDER_IOS_INTERNAL_TESTFLIGHT: '1', RECORDER_IOS_VOICE_ENVIRONMENT: 'production',
    EXPO_PUBLIC_RECORDER_LOCAL_VOICE_PROFILES: '1', EXPO_PUBLIC_RECORDER_GATEWAY_URL: approved.staging,
    EXPO_PUBLIC_RECORDER_PRODUCTION_GATEWAY_URL: approved.production,
  };
  const forbidden = ['EXPO_PUBLIC_RECORDER_IOS_APP_STORE', 'EXPO_PUBLIC_RECORDER_ANDROID_STORE',
    'RECORDER_PARITY_ANDROID_RELEASE', 'RECORDER_STAGING_ANDROID_RELEASE'];
  const names = [...Object.keys(inputs), ...forbidden];
  const saved = Object.fromEntries(names.map(name => [name, process.env[name]]));
  try {
    for (const name of forbidden) delete process.env[name];
    Object.assign(process.env, inputs);
    const config = { ios: { infoPlist: { NSMicrophoneUsageDescription: 'Record' } } };
    const result = configureApp({ config });
    assert.deepEqual(result.platforms, ['ios']);
    assert.equal(result.ios.infoPlist.ITSAppUsesNonExemptEncryption, false);
    assert.equal(result.ios.infoPlist.RecorderInternalTestFlight, true);
    assert.match(result.ios.infoPlist.NSCameraUsageDescription, /Add camera/);
    assert.equal(config.ios.infoPlist.NSCameraUsageDescription, undefined);
    assert.equal(result.ios.infoPlist.RecorderVoiceEnvironment, 'production');
    assert.ok(result.plugins.includes('./plugins/withRecorderArchiveSymbols'));
    for (const name of forbidden) {
      process.env[name] = '1';
      assert.throws(() => configureApp({ config }), /Internal TestFlight/);
      delete process.env[name];
    }
    for (const name of Object.keys(inputs).filter(name => name !== 'RECORDER_IOS_INTERNAL_TESTFLIGHT')) {
      delete process.env[name];
      assert.throws(() => configureApp({ config }), /Internal TestFlight/);
      process.env[name] = inputs[name];
    }
    process.env.RECORDER_IOS_VOICE_ENVIRONMENT = 'staging';
    assert.throws(() => configureApp({ config }), /Internal TestFlight/);
  } finally {
    for (const name of names) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  }
});

test('guest erasure never provisions and retains the original credential until confirmed', async () => {
  const storage = new Map();
  let provisionCount = 0;
  let attempts = 0;
  const guestDependencies = {
    targets: { production },
    fingerprint,
    store: {
      getItemAsync: async key => storage.get(key) ?? null,
      setItemAsync: async (key, value) => { storage.set(key, value); },
      deleteItemAsync: async key => { storage.delete(key); },
    },
    provision: async () => { ++provisionCount; return 'g'.repeat(43); },
    eraseAccess: async guest => {
      assert.equal(guest.token, 'g'.repeat(43));
      return ++attempts === 1 ? 'pending' : 'erased';
    },
  };
  const initial = createGatewayGuests(guestDependencies);
  assert.equal(await initial.erase('production'), 'none');
  assert.equal(provisionCount, 0);
  const guest = await initial.connect('production');
  assert.equal(await initial.erase('production'), 'pending');
  assert.ok(storage.has('recorder.gateway.production'));
  const restarted = createGatewayGuests(guestDependencies);
  assert.equal(await restarted.erasurePending('production'), true);
  await assert.rejects(restarted.connect('production'), /account deletion/);
  await assert.rejects(restarted.restore({
    lane: 'free', id, identifySpeakers: false, service: 'production', accountScope: guest.accountScope,
  }), /account deletion/);
  assert.equal(await restarted.erase('production'), 'erased');
  assert.equal(await restarted.erasurePending('production'), false);
  assert.equal(storage.has('recorder.gateway.production'), false);
  assert.equal(provisionCount, 1);
});

test('a lost erasure response can expire and recover across another restart during local cleanup', async () => {
  const storage = new Map();
  const key = 'recorder.gateway.production';
  let provisions = 0;
  let erasures = 0;
  let failMarkerCleanup = true;
  const dependencies = {
    targets: { production },
    fingerprint,
    store: {
      getItemAsync: async key => storage.get(key) ?? null,
      setItemAsync: async (key, value) => { storage.set(key, value); },
      deleteItemAsync: async item => {
        if (item === key + '.erasure' && failMarkerCleanup) throw new Error('SecureStore unavailable');
        storage.delete(item);
      },
    },
    provision: async () => String(++provisions).repeat(43),
    eraseAccess: async () => {
      if (++erasures === 1) throw new Error('Response lost');
      return 'no-active-guest';
    },
  };
  const initial = createGatewayGuests(dependencies);
  const guest = await initial.connect('production');
  await assert.rejects(initial.erase('production'), /Response lost/);
  const restarted = createGatewayGuests(dependencies);
  assert.equal(await restarted.erasurePending('production'), true);
  assert.equal(storage.get(key + '.erasure'), guest.accountScope);
  await assert.rejects(restarted.erase('production'), /SecureStore unavailable/);
  assert.equal(storage.has(key), false);
  failMarkerCleanup = false;
  const resumed = createGatewayGuests(dependencies);
  assert.equal(await resumed.erase('production'), 'none');
  assert.equal(await resumed.erasurePending('production'), false);
  assert.equal(erasures, 2);
  assert.equal(provisions, 1);
  assert.notEqual((await resumed.connect('production')).accountScope, guest.accountScope);
});

test('only the exact erasure API status and body can retire a missing guest', () => {
  assert.equal(readGuestErasureState(410, { state: 'no-active-guest' }), 'no-active-guest');
  assert.equal(readGuestErasureState(401, { state: 'no-active-guest' }), undefined);
  assert.equal(readGuestErasureState(410, { state: 'erased' }), undefined);
  assert.equal(readGuestErasureState(410, { detail: 'Gone' }), undefined);
});
