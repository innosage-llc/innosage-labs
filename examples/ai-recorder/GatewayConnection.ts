import { fetch } from 'expo/fetch';
import { Platform } from 'react-native';
import { CryptoDigestAlgorithm, digestStringAsync } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { createGatewayGuests, provisionedGuestToken, recorderFreeTargets, type FreeOperation, type GatewayGuest } from './GatewayGuest';
import type { File } from 'expo-file-system';
import { KnownServiceFailure } from './operationRecovery';
import type { SpeakerResult } from './transcriptCompletion';
import type { InnoSageServiceId } from './ServiceConfig';
import allowedTargets from './recorder-free-targets.json';

import { iosAppStore } from './ReleaseMode';

const targets = recorderFreeTargets(allowedTargets, {
  staging: process.env.EXPO_PUBLIC_RECORDER_GATEWAY_URL,
  production: process.env.EXPO_PUBLIC_RECORDER_PRODUCTION_GATEWAY_URL,
}, iosAppStore ? 'ios-store' : Platform.OS === 'android' ? 'android' : 'other');

export const gatewayAvailable = (service: InnoSageServiceId) => !!targets[service];

const guests = createGatewayGuests({
  targets,
  store: SecureStore,
  fingerprint: token => digestStringAsync(CryptoDigestAlgorithm.SHA256, token),
  eraseAccess: async guest => {
    try {
      const response = await fetch(`${guest.url}/v1/guests/erase`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${guest.token}` },
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
      });
      const result = await response.json();
      if (response.status === 202 && result?.state === 'pending') return 'pending';
      if (response.status === 200 && result?.state === 'erased') return 'erased';
    } catch { /* Preserve the durable pending request and retry from Settings. */ }
    throw new KnownServiceFailure('Could not confirm account deletion. Check your connection and retry.');
  },
  provision: async url => {
    try {
      const response = await fetch(`${url}/v1/guests`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
      });
      const expected = url === allowedTargets.production ? 'production' : 'staging';
      if (response.ok) return provisionedGuestToken(await response.json(), expected);
    } catch { /* Keep transport details private. */ }
    throw new KnownServiceFailure('Could not activate Free access. Check your connection and retry.');
  },
});

export const connectGateway = guests.connect;
export const restoreGateway = guests.restore;
export const productionGuestErasurePending = () => guests.erasurePending('production');
export const eraseProductionGuest = () => guests.erase('production');

type GuestJob = { state: string; transcript?: string; speakerLabeling?: SpeakerResult };

export async function requestGuestJob(
  guest: GatewayGuest, operation: FreeOperation, upload: File | undefined, signal?: AbortSignal,
): Promise<GuestJob> {
  if (operation.service !== guest.service || operation.accountScope !== guest.accountScope ||
      targets[guest.service] !== guest.url) {
    throw new KnownServiceFailure('Free access for this recording’s original operation is unavailable.');
  }
  const response = await fetch(`${guest.url}/v1/jobs/${operation.id}`, {
    method: upload ? 'PUT' : 'GET',
    headers: {
      Authorization: `Bearer ${guest.token}`,
      ...(upload ? { 'Content-Type': 'audio/mp4', 'X-Identify-Speakers': String(operation.identifySpeakers) } : {}),
    },
    body: upload,
    redirect: 'error',
    signal,
  });
  if (response.status === 401 || response.status === 403) {
    throw new KnownServiceFailure('This environment could not verify your saved Free access. Retry with the same recording.');
  }
  if (response.status === 413) throw new KnownServiceFailure('This recording is larger than the Free limit of 50 MB.');
  if (response.status === 422) {
    const failure = await response.json().catch(() => ({}));
    if (failure.detail?.code === 'SPEAKER_UNAVAILABLE') {
      throw new GuestSpeakerUnavailable('Speaker identification is unavailable. You can turn it off and start a new transcription.');
    }
    throw new KnownServiceFailure('The service could not use this audio. Choose an M4A within the 15-minute Free limit.');
  }
  if (!response.ok) throw new Error('Free transcription is temporarily unavailable. Check your connection and retry.');
  return response.json();
}

export class GuestSpeakerUnavailable extends KnownServiceFailure {}
