import { requireOptionalNativeModule } from 'expo-modules-core';
import { Platform } from 'react-native';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { clientForService } from './ProAccess';
import { summarizeMatch } from './deviceMatchEvidence';
import { services } from './ServiceConfig';
import type { ProOperation } from './ProClient';

export type DeviceProfile = { id: string; name: string };
import type { VoiceWindow, LocalMatchPlan } from './deviceMatchPlan';
type VoiceModule = {
  available: boolean;
  profiles(scope: string): Promise<DeviceProfile[]>;
  enroll(scope: string, uri: string, name: string, consent: boolean): Promise<void>;
  addSample(scope: string, uri: string, id: string, consent: boolean): Promise<boolean>;
  excerptAudio(uri: string, hash: string, start: number, end: number): Promise<string>;
  addExcerpt(scope: string, uri: string, hash: string, start: number, end: number, id: string, consent: boolean): Promise<boolean>;
  createAndAssignExcerpt(scope: string, meeting: string, uri: string, hash: string, window: string,
    name: string, consent: boolean): Promise<string>;
  remove(scope: string, id: string): Promise<void>;
  assignments(scope: string, meeting: string): Promise<Record<string, string>>;
  assign(scope: string, meeting: string, speaker: string, id: string | null): Promise<void>;
  match(scope: string, uri: string, hash: string, plan: string, ids: string[]): Promise<string[]>;
};

const native = Platform.OS === 'android' && process.env.EXPO_PUBLIC_RECORDER_LOCAL_VOICE_PROFILES === '1'
  ? requireOptionalNativeModule<VoiceModule>('RecorderVoice') : null;
export const deviceProfilesEnabled = native?.available === true;

/** Reads only the locally cached identity of the user's configured ordinary Staging Pro account. */
export async function localProfileOwner() {
  if (!deviceProfilesEnabled) return;
  const account = (await clientForService('staging').profile())?.accountScope;
  return account && /^[a-f0-9]{64}$/.test(account) ? account : undefined;
}
async function owned(scope: string) {
  if (!native || await localProfileOwner() !== scope) throw new Error('Open the original Staging Pro account to use its local profiles.');
  return native;
}
function verifiedExcerpt(plan: LocalMatchPlan, selected: VoiceWindow) {
  if (!plan.windows.some(w => w.speaker === selected.speaker && w.startMs === selected.startMs && w.endMs === selected.endMs)) {
    throw new Error('This excerpt is unavailable.');
  }
  return plan.audioSha256;
}
export function localProfiles(scope: string) {
  return {
    list: async () => (await owned(scope)).profiles(scope),
    enroll: async (uri: string, name: string, consent: boolean) => (await owned(scope)).enroll(scope, uri, name, consent),
    addSample: async (uri: string, id: string, consent: boolean) => (await owned(scope)).addSample(scope, uri, id, consent),
    excerptAudio: async (uri: string, plan: LocalMatchPlan, w: VoiceWindow) => {
      const hash = verifiedExcerpt(plan, w);
      const audio = await (await owned(scope)).excerptAudio(uri, hash, w.startMs, w.endMs);
      await owned(scope);
      return audio;
    },
    addExcerpt: async (uri: string, plan: LocalMatchPlan, w: VoiceWindow, id: string, consent: boolean) => {
      const hash = verifiedExcerpt(plan, w);
      return (await owned(scope)).addExcerpt(scope, uri, hash, w.startMs, w.endMs, id, consent);
    },
    createAndAssign: async (meeting: string, uri: string, plan: LocalMatchPlan, w: VoiceWindow, name: string, consent: boolean) => {
      const hash = verifiedExcerpt(plan, w);
      const label = name.trim();
      const id = await (await owned(scope)).createAndAssignExcerpt(scope, meeting, uri, hash, JSON.stringify(w), label, consent);
      return { id, name: label };
    },
    remove: async (id: string) => (await owned(scope)).remove(scope, id),
    assignments: async (meeting: string) => (await owned(scope)).assignments(scope, meeting),
    assign: async (meeting: string, speaker: string, id: string | null) => (await owned(scope)).assign(scope, meeting, speaker, id),
    match: async (uri: string, plan: LocalMatchPlan, ids: readonly string[]) => {
      const result = await (await owned(scope)).match(scope, uri, plan.audioSha256, JSON.stringify(plan.windows), [...ids]);
      await owned(scope);
      return summarizeMatch(plan.windows, result, ids);
    },
  };
}
export function localMeetingKey(op: ProOperation, fileName: string, original: string, numbered: string) {
  if (op.workerURL !== services.staging.workerURL || !op.identifySpeakers || op.lane !== 'pro') return;
  return bytesToHex(sha256(utf8ToBytes(JSON.stringify([op.workerURL, op.accountScope, op.id, fileName, original, numbered]))));
}
