import type { InnoSageServiceId } from './ServiceConfig';

export type Gateway = { url: string; token: string };
export type GatewayGuest = Gateway & { service: InnoSageServiceId; accountScope: string };
export type FreeOperation = {
  lane: 'free'; id: string; identifySpeakers: boolean;
  service: InnoSageServiceId; accountScope: string;
};
export type LegacyFreeOperation = Omit<FreeOperation, 'accountScope' | 'service'> & {
  service: 'staging'; accountScope?: undefined;
};

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const scope = /^[a-f0-9]{64}$/;
const bearer = /^[\x21-\x7e]{32,249}$/;
const legacyKey = 'recorder.gateway';

function readObject(value: string | null): Record<string, unknown> | undefined {
  if (!value) return;
  let parsed: unknown;
  try { parsed = JSON.parse(value); }
  catch { throw new Error('Could not recover the saved Free access.'); }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  throw new Error('Could not recover the saved Free access.');
}

/** Only the original UUID and Staging JSON formats may lack a bound identity. */
export function readFreeOperation(saved: unknown): FreeOperation | LegacyFreeOperation {
  const operation = typeof saved === 'string' ? { id: saved, identifySpeakers: false } : saved;
  if (!operation || typeof operation !== 'object' || Array.isArray(operation)) throw new Error('Could not recover this transcription.');
  const { id, identifySpeakers, lane, service, accountScope } = operation as Record<string, unknown>;
  if (typeof id !== 'string' || !uuid.test(id) || typeof identifySpeakers !== 'boolean' || (lane !== undefined && lane !== 'free')) {
    throw new Error('Could not recover this transcription.');
  }
  if ((service === 'staging' || service === 'production') && lane === 'free' && typeof accountScope === 'string' && scope.test(accountScope)) {
    return { lane, id, identifySpeakers, service, accountScope };
  }
  if (accountScope === undefined && ((lane === undefined && service === undefined) || (lane === 'free' && service === 'staging'))) {
    return { lane: 'free', id, identifySpeakers, service: 'staging' };
  }
  throw new Error('Could not recover this transcription’s original service and identity.');
}

type FreeTargets = Readonly<Partial<Record<InnoSageServiceId, string>>>;
type ErasureState = 'pending' | 'erased' | 'no-active-guest';

export function readGuestErasureState(status: number, payload: unknown): ErasureState | undefined {
  if (!payload || typeof payload !== 'object' || !('state' in payload)) return;
  if (status === 202 && payload.state === 'pending') return 'pending';
  if (status === 200 && payload.state === 'erased') return 'erased';
  if (status === 410 && payload.state === 'no-active-guest') return 'no-active-guest';
}

export function recorderFreeTargets(
  allowed: Readonly<Record<InnoSageServiceId, string>>,
  inputs: FreeTargets,
  mode: 'public-store' | 'android' | 'other',
): FreeTargets {
  const staging = inputs.staging?.replace(/\/$/, '');
  const production = inputs.production?.replace(/\/$/, '');
  return {
    staging: mode !== 'public-store' && staging === allowed.staging ? allowed.staging : undefined,
    production: (mode === 'public-store' || mode === 'android') && production === allowed.production
      ? allowed.production : undefined,
  };
}

type Dependencies = {
  targets: FreeTargets;
  store: {
    getItemAsync(key: string): Promise<string | null>;
    setItemAsync(key: string, value: string): Promise<void>;
    deleteItemAsync?(key: string): Promise<void>;
  };
  fingerprint(token: string): Promise<string>;
  provision(url: string, signal?: AbortSignal): Promise<unknown>;
  eraseAccess?(guest: GatewayGuest): Promise<ErasureState>;
};

export function provisionedGuestToken(payload: unknown, expected: InnoSageServiceId) {
  if (!payload || typeof payload !== 'object') return;
  const { token, environment } = payload as Record<string, unknown>;
  // Older Staging Gateway deployments predate the response environment field.
  if (environment !== expected && !(expected === 'staging' && environment === undefined)) return;
  return token;
}

export function createGatewayGuests({ targets, store, fingerprint, provision, eraseAccess }: Dependencies) {
  const pending = new Map<InnoSageServiceId, Promise<GatewayGuest>>();
  const erasures = new Map<InnoSageServiceId, Promise<'none' | 'pending' | 'erased'>>();
  const key = (service: InnoSageServiceId) => `${legacyKey}.${service}`;
  const erasureKey = (service: InnoSageServiceId) => key(service) + '.erasure';

  async function erasurePending(service: InnoSageServiceId) {
    return erasures.has(service) || (await store.getItemAsync(erasureKey(service))) !== null;
  }

  async function requireActive(service: InnoSageServiceId) {
    if (await erasurePending(service)) throw new Error('Finish the transcription account deletion before starting new work.');
  }

  function erase(service: InnoSageServiceId) {
    const existing = erasures.get(service);
    if (existing) return existing;
    const work = eraseExisting(service).finally(() => { erasures.delete(service); });
    erasures.set(service, work);
    return work;
  }

  async function eraseExisting(service: InnoSageServiceId): Promise<'none' | 'pending' | 'erased'> {
    const remove = store.deleteItemAsync?.bind(store);
    if (service !== 'production' || !eraseAccess || !remove) throw new Error('Account deletion is unavailable.');
    await pending.get(service);
    let marker = await store.getItemAsync(erasureKey(service));
    if (marker !== 'erased' && marker !== 'no-active-guest') {
      const guest = await scopedGuest(service, targetFor(service));
      if (!guest) {
        if (marker) throw new Error('Could not restore this account deletion.');
        return 'none';
      }
      if (marker && marker !== guest.accountScope) throw new Error('Could not restore this account deletion.');
      if (!marker) await store.setItemAsync(erasureKey(service), guest.accountScope);
      const state = await eraseAccess(guest);
      if (state === 'pending') return 'pending';
      marker = state;
      await store.setItemAsync(erasureKey(service), state);
    }
    await remove(key(service));
    await remove(erasureKey(service));
    return marker === 'erased' ? 'erased' : 'none';
  }

  function targetFor(service: InnoSageServiceId) {
    const url = targets[service];
    if (!url) throw new Error('Free transcription is unavailable for this environment in this build.');
    return url;
  }

  async function scopedGuest(service: InnoSageServiceId, url: string) {
    const saved = readObject(await store.getItemAsync(key(service)));
    if (!saved) return;
    if (saved.url !== url || saved.service !== service || typeof saved.token !== 'string' || !bearer.test(saved.token)) {
      throw new Error('The saved Free access belongs to a different service.');
    }
    const accountScope = await fingerprint(saved.token);
    if (saved.accountScope !== accountScope) throw new Error('Could not recover the saved Free access.');
    return { service, url, token: saved.token, accountScope };
  }

  async function legacyGuest(url: string) {
    const saved = readObject(await store.getItemAsync(legacyKey));
    if (typeof saved?.url !== 'string' || typeof saved.token !== 'string' || !bearer.test(saved.token)) return;
    if (saved.url.replace(/\/$/, '') !== url) return;
    return { service: 'staging' as const, url, token: saved.token, accountScope: await fingerprint(saved.token) };
  }

  async function connectNew(service: InnoSageServiceId, signal?: AbortSignal,
    stillCurrent?: () => Promise<boolean>): Promise<GatewayGuest> {
    await requireActive(service);
    const url = targetFor(service);
    const saved = await scopedGuest(service, url);
    if (saved) return saved;
    let guest: GatewayGuest | undefined = service === 'staging' ? await legacyGuest(url) : undefined;
    if (!guest) {
      // Local lookups can outlive the confirmation that started them.
      signal?.throwIfAborted();
      if (stillCurrent && !await stillCurrent()) throw new Error('Reopen this recording to check the saved request.');
      signal?.throwIfAborted();
      const token = await provision(url, signal);
      if (typeof token !== 'string' || !bearer.test(token)) throw new Error('Could not activate Free access. Try again.');
      guest = { service, url, token, accountScope: await fingerprint(token) };
    }
    await store.setItemAsync(key(service), JSON.stringify(guest));
    return guest;
  }

  function connect(service: InnoSageServiceId, signal?: AbortSignal, stillCurrent?: () => Promise<boolean>) {
    if (erasures.has(service)) return Promise.reject(new Error('Account deletion is in progress.'));
    let access = pending.get(service);
    if (!access) {
      access = connectNew(service, signal, stillCurrent).finally(() => { pending.delete(service); });
      pending.set(service, access);
    }
    return access;
  }

  async function restore(operation: FreeOperation | LegacyFreeOperation): Promise<GatewayGuest> {
    const { service, accountScope } = operation;
    await requireActive(service);
    const url = targetFor(service);
    const saved = accountScope ? await scopedGuest(service, url) : undefined;
    if (saved && saved.accountScope === accountScope) return saved;
    // Keep the old key intact for older builds and for Staging jobs created before binding.
    const legacy = service === 'staging' ? await legacyGuest(url) : undefined;
    if (legacy && (!accountScope || legacy.accountScope === accountScope)) return legacy;
    throw new Error('Free access for this recording’s original operation is unavailable.');
  }

  return { connect, restore, erasurePending, erase };
}

export function freeRecordingLimit(bytes: number, durationMillis?: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return 'This recording is empty or unavailable.';
  if (bytes > 50_000_000) return 'This recording is larger than the Free limit of 50 MB.';
  if (durationMillis !== undefined && Number.isFinite(durationMillis) && durationMillis > 15 * 60_000) {
    return 'This recording is longer than the Free limit of 15 minutes.';
  }
}
