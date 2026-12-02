import { transaction } from './browserDatabase.web';
import { webServiceEnvironment } from './browserEnvironment.web';
import type { DeviceProfile } from './deviceVoiceContract';

type Sample = { key: string; values: number[] };
type Learning = { token: string; added?: number };
type Profile = DeviceProfile & {
  model: string;
  baseline: { mean: number[]; keys: string[] };
  corrections: Record<string, Sample[]>;
  requests: Record<string, Learning>;
};
type Vault = { profiles: Record<string, Profile>; labels: Record<string, Record<string, string>> };
type SealedVault = { key: CryptoKey; iv: Uint8Array<ArrayBuffer>; ciphertext: ArrayBuffer };
export const modelDigest = 'e6af4d4c444f3dab01d991bb9b7d5af98eb979e329f6c8880a19d5553561ed25';

export async function requireVoiceOwner(scope: string) {
  const realm = webServiceEnvironment();
  const { selectedService, clientForService } = await import('./ProAccess');
  if (!realm || !/^(?:staging|production):[a-f0-9]{64}$/.test(scope) || await selectedService() !== realm ||
      scope !== realm + ':' + (await clientForService(realm).profile())?.accountScope) {
    throw new Error('Open the original Pro account to use its local profiles.');
  }
}

// Each origin/account has its own non-extractable key. Web Locks serialize read/modify/write across tabs.
// Key and ciphertext are committed or destroyed together in a single IndexedDB record.
export async function withVault<T>(scope: string, write: boolean, action: (data: Vault) => T): Promise<T> {
  await requireVoiceOwner(scope);
  const id = 'voice.v1.' + scope;
  const aad = new TextEncoder().encode(id);
  return navigator.locks.request(id, { mode: write ? 'exclusive' : 'shared' }, async () => {
    await requireVoiceOwner(scope);
    const sealed: SealedVault | undefined = await transaction('settings', 'readonly', store => store.get(id));
    let data: Vault = { profiles: {}, labels: {} };
    if (sealed) {
      const bytes = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: sealed.iv, additionalData: aad }, sealed.key, sealed.ciphertext);
      const clear = new Uint8Array(bytes);
      try { data = JSON.parse(new TextDecoder().decode(clear)) as Vault; }
      finally { clear.fill(0); }
    }
    const result = action(data);
    if (write) {
      if (Object.keys(data.profiles).length) {
        const key = sealed?.key ?? await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const clear = new TextEncoder().encode(JSON.stringify(data));
        let ciphertext: ArrayBuffer;
        try { ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, clear); }
        finally { clear.fill(0); }
        await requireVoiceOwner(scope);
        await transaction('settings', 'readwrite', store => store.put({ key, iv, ciphertext } satisfies SealedVault, id));
      } else if (sealed) {
        await requireVoiceOwner(scope);
        await transaction('settings', 'readwrite', store => store.delete(id));
      }
    }
    await requireVoiceOwner(scope);
    return result;
  });
}

export async function makeSample(vector: Float32Array<ArrayBuffer>): Promise<Sample> {
  if (vector.length !== 192) throw new Error('Unexpected voice model dimensions.');
  const length = Math.hypot(...vector);
  if (!Number.isFinite(length) || length === 0) throw new Error('Invalid voice features.');
  // The digest identifies the original embedding, while the mean uses its unit vector.
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', vector));
  return { key: Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join(''), values: Array.from(vector, n => n / length) };
}

export function profileById(data: Vault, id: string) {
  if (!Object.hasOwn(data.profiles, id)) throw new Error('The selected local profile is unavailable.');
  return data.profiles[id];
}

export function insertProfile(data: Vault, text: string, sample: Sample) {
  const name = text.trim();
  if (!name || name.length > 100 || /[\u0000-\u001F\u007F-\u009F]/u.test(name)) throw new Error('Choose a participant name of 1–100 characters.');
  if (Object.values(data.profiles).some(p => p.name.toLowerCase() === name.toLowerCase())) throw new Error('Choose a distinct profile name.');
  if (Object.keys(data.profiles).length >= 64) throw new Error('This account already has 64 profiles.');
  const id = crypto.randomUUID();
  data.profiles[id] = { id, name, model: modelDigest, baseline: { mean: sample.values, keys: [sample.key] }, corrections: {}, requests: {} };
  return id;
}

function requireCurrentModel(profile: Profile) {
  if (profile.model !== modelDigest) throw new Error('This profile needs enrollment with the current local voice model.');
}

export function baselineSample(data: Vault, id: string, sample: Sample) {
  const profile = profileById(data, id);
  requireCurrentModel(profile);
  const { mean, keys } = profile.baseline;
  if (keys.includes(sample.key)) return false;
  const count = keys.length;
  profile.baseline.mean = mean.map((n, i) => (count * n + sample.values[i]) / (count + 1));
  keys.push(sample.key);
  return true;
}

export function publicProfiles(data: Vault): DeviceProfile[] {
  return Object.values(data.profiles).map(({ id, name, learningConsent }) => ({ id, name, learningConsent }));
}

export function meetingLabels(data: Vault, meeting: string) {
  if (!/^[a-f0-9]{64}$/.test(meeting)) throw new Error('This meeting cannot be identified.');
  return data.labels[meeting] ?? {};
}

function checkSource(meeting: string, speaker: string) {
  if (!/^[a-f0-9]{64}$/.test(meeting) || !/^SPEAKER_0[1-8]$/.test(speaker)) throw new Error('The speaker or meeting is unavailable.');
  return meeting + ':' + speaker;
}

export function assignLabel(data: Vault, meeting: string, speaker: string, id: string | null) {
  const source = checkSource(meeting, speaker);
  if (id !== null) profileById(data, id);
  const labels = meetingLabels(data, meeting);
  const prior = data.profiles[labels[speaker]];
  if (prior) {
    delete prior.requests[source];
    if (prior.id !== id) delete prior.corrections[source];
  }
  if (id === null) delete labels[speaker];
  else labels[speaker] = id;
  if (Object.keys(labels).length) data.labels[meeting] = labels;
  else delete data.labels[meeting];
}

export function removeProfile(data: Vault, id: string) {
  profileById(data, id);
  delete data.profiles[id];
  for (const [meeting, labels] of Object.entries(data.labels)) {
    for (const [speaker, selected] of Object.entries(labels)) if (selected === id) delete labels[speaker];
    if (!Object.keys(labels).length) delete data.labels[meeting];
  }
}

function reference(profile: Profile) {
  requireCurrentModel(profile);
  const keys = new Set(profile.baseline.keys);
  const sum = profile.baseline.mean.map(value => value * keys.size);
  for (const samples of Object.values(profile.corrections)) {
    for (const sample of samples) {
      if (keys.has(sample.key)) continue;
      keys.add(sample.key);
      for (let i = 0; i < sum.length; i++) sum[i] += sample.values[i];
    }
  }
  const norm = Math.hypot(...sum);
  if (!norm || !Number.isFinite(norm)) throw new Error('The saved voice reference cannot be used.');
  const unit = sum.map(value => value / norm);
  return { id: profile.id, keys, unit };
}

export function selectedReferences(data: Vault, ids: string[]) {
  if (!ids.length || ids.length > 64 || new Set(ids).size !== ids.length) throw new Error('Select profiles to match.');
  return ids.map(id => reference(profileById(data, id)));
}

export function scoreSample(references: ReturnType<typeof selectedReferences>, sample: Sample, minimumCosine: number, minimumLead: number) {
  const exact = references.filter(ref => ref.keys.has(sample.key));
  if (exact.length) return exact.length === 1 ? exact[0].id : 'needs_review';
  const scores = references.map(ref => {
    const dot = sample.values.reduce((sum, value, index) => sum + value * ref.unit[index], 0);
    return { id: ref.id, score: Math.max(-1, Math.min(1, dot)) };
  }).sort((a, b) => b.score - a.score);
  if (scores[0].score < minimumCosine) {
    return JSON.stringify({ outcome: 'unknown', scores: Object.fromEntries(scores.map(({ id, score }) => [id, score])) });
  }
  return scores.length > 1 && scores[0].score - scores[1].score < minimumLead ? 'needs_review' : scores[0].id;
}

export function startLearning(data: Vault, meeting: string, speaker: string, id: string) {
  assignLabel(data, meeting, speaker, id);
  const profile = profileById(data, id);
  requireCurrentModel(profile);
  const token = crypto.randomUUID();
  profile.learningConsent = true;
  profile.requests[checkSource(meeting, speaker)] = { token };
  return token;
}

export function finishLearning(data: Vault, meeting: string, speaker: string, id: string, token: string, samples: Sample[]) {
  const source = checkSource(meeting, speaker);
  const profile = data.profiles[id];
  const request = profile?.requests[source];
  if (!request || request.token !== token || request.added !== undefined || meetingLabels(data, meeting)[speaker] !== id) return 0;
  const known = reference(profile).keys;
  const additions = samples.filter(sample => {
    if (known.has(sample.key)) return false;
    known.add(sample.key);
    return true;
  });
  if (additions.length) (profile.corrections[source] ??= []).push(...additions);
  request.added = additions.length;
  return additions.length;
}

export function undoLearning(data: Vault, meeting: string, speaker: string, id: string, token: string) {
  const source = checkSource(meeting, speaker);
  const profile = profileById(data, id);
  const request = profile.requests[source];
  if (request?.token !== token || request.added === undefined) throw new Error('There is no current learning action to undo.');
  if (request.added) profile.corrections[source].splice(-request.added);
  delete profile.requests[source];
  return request.added;
}
