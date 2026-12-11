import test from 'node:test';
import assert from 'node:assert/strict';
import { services, serviceId, serviceForWorker } from './ServiceConfig.ts';
import { browserServicesForHost } from './browserEnvironment.web.ts';
import { ProClient } from './ProClient.ts';

test('new-job default preserves staging; saved jobs resolve their own environment', () => {
  assert.equal(serviceId(null), 'staging');
  assert.equal(serviceId('production'), 'production');
  assert.equal(serviceId('openai'), 'openai');
  assert.throws(() => serviceId('unknown'));
  assert.equal(serviceForWorker(services.staging.workerURL), 'staging');
  assert.equal(serviceForWorker(services.production.workerURL), 'production');
  assert.throws(() => serviceForWorker('https://untrusted.test'));
});

test('Recorder web hosts offer both InnoSage environments with the matching default first', () => {
  assert.deepEqual(browserServicesForHost('recorder-staging.innosage.co'), ['staging', 'production', 'openai']);
  assert.deepEqual(browserServicesForHost('recorder.innosage.co'), ['production', 'staging', 'openai']);
  assert.deepEqual(browserServicesForHost('localhost'), ['staging', 'production', 'openai']);
  assert.deepEqual(browserServicesForHost('untrusted.example'), ['openai']);
});

test('service profiles remain isolated through save, wrong-environment validation and removal', async () => {
  const values = new Map();
  const store = { getItemAsync: async key => values.get(key) ?? null,
    setItemAsync: async (key, value) => { values.set(key, value); },
    deleteItemAsync: async key => { values.delete(key); } };
  const calls = [];
  const clients = Object.fromEntries(Object.entries({ staging: services.staging, production: services.production }).map(([id, config]) => [id,
    new ProClient(config.workerURL, config.routerURL, async (url, init) => {
      calls.push({ id, url });
      assert.equal(url, config.workerURL + '/api/transcriptions/identity');
      return init.headers.Authorization === `Bearer synthetic-${id}-key`
        ? Response.json({ success: true, accountScope: (id === 'staging' ? 'a' : 'b').repeat(64) })
        : Response.json({}, { status: 401 });
    }, store, async () => { throw new Error('No uploads in this test'); })]));
  await clients.staging.configure('synthetic-staging-key');
  assert.equal(await clients.production.profile(), undefined);
  await assert.rejects(clients.production.configure('synthetic-staging-key'));
  assert.equal(await clients.production.profile(), undefined);
  await clients.production.configure('synthetic-production-key');
  assert.equal((await clients.staging.profile()).key, 'synthetic-staging-key');
  await clients.production.remove();
  assert.equal(await clients.production.profile(), undefined);
  assert.equal((await clients.staging.profile()).key, 'synthetic-staging-key');
  assert.equal(calls.length, 3); // No automatic retry or other-environment fallback.
});

test('preferences use installed capabilities independently of service provisioning', async () => {
  const { settingsCapabilities } = await import('./SettingsCapabilities.ts');
  assert.deepEqual(settingsCapabilities('openai', false, false),
    { selectable: true, canManageKey: true, freeRoute: false });
  assert.deepEqual(settingsCapabilities('staging', false, false),
    { selectable: true, canManageKey: false, freeRoute: false });
  assert.deepEqual(settingsCapabilities('production', false, false),
    { selectable: false, canManageKey: false, freeRoute: false });
  assert.deepEqual(settingsCapabilities('staging', false, true),
    { selectable: true, canManageKey: false, freeRoute: true });
  assert.deepEqual(settingsCapabilities('production', true, false),
    { selectable: true, canManageKey: true, freeRoute: false });
});

test('Settings names the installed route and limits without inferring provisioning', async () => {
  const { settingsAvailability, settingsCapabilities } = await import('./SettingsCapabilities.ts');
  const status = (id, pro, free) => settingsAvailability(id, settingsCapabilities(id, pro, free));
  assert.match(status('staging', false, false), /Staging Free is unavailable in this build/);
  assert.match(status('staging', false, true), /15 minutes and 50 MB.*first explicit submission/);
  assert.match(status('production', true, false), /Production Free is unavailable.*verified key.*4 hours and 512 MiB/);
  assert.match(status('openai', false, false), /project key.*under 25 MB/);
});

test('same-operation recovery is confined to matching Web origins and internal Android Staging', async () => {
  const { permitsSavedProRecovery } = await import('./ServiceConfig.ts');
  for (const [platform, host, service, store, expected] of [
    ['web','production','production',false,true],
    ['web','staging','staging',false,true],
    ['web','production','staging',false,false],
    ['web','staging','production',false,false],
    ['web','openai','production',false,false],
    ['web','production','openai',false,false],
    ['web','production','production',true,false],
    ['android','production','staging',false,true],
    ['android','staging','production',false,false],
    ['android','staging','staging',true,false],
    ['ios','production','production',false,false],
  ]) assert.equal(permitsSavedProRecovery(platform, host, service, store),expected,[platform,host,service,store].join('/'));
});
