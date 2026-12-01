import { File, Directory, Paths } from 'expo-file-system';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { clientForService, selectedService } from './ProAccess';
import { matchPolicy, summarizeMatch } from './deviceMatchEvidence';
import { services } from './ServiceConfig';
import type { ProOperation } from './ProClient';
import { voiceModule as native, voiceService, supportsVoiceRealm } from './DeviceVoiceNative';
import type { VoiceWindow, LocalMatchPlan } from './deviceMatchPlan';
export type { DeviceProfile } from './DeviceVoiceNative';
export const deviceProfilesEnabled = voiceService !== undefined;

/** Reads only the locally cached identity of the user's configured ordinary Pro account for this build. */
export async function localProfileOwner() {
  if (!voiceService) return;
  const realm = await selectedService();
  if (realm === 'openai' || !supportsVoiceRealm(realm)) return;
  const account = (await clientForService(realm).profile())?.accountScope;
  return account && /^[a-f0-9]{64}$/.test(account) ? { realm, account, scope: realm + ":" + account } : { realm };
}
async function owned(scope: string) {
  if (!native || (await localProfileOwner())?.scope !== scope) throw new Error('Open the original Pro account to use its local profiles.');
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
      try { await owned(scope); return audio; }
      catch (error) { discardExcerpt(audio); throw error; }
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
    undoSamples: async (meeting: string, speaker: string, id: string, token: string) => (await owned(scope)).undoSamples(scope, meeting, speaker, id, token),
    beginLearning: async (meeting: string, speaker: string, id: string) => (await owned(scope)).beginLearning(scope, meeting, speaker, id, true),
    learn: async (meeting: string, speaker: string, id: string, uri: string, plan: LocalMatchPlan, token: string) => {
      const windows = plan.windows.filter(w => w.speaker === speaker);
      return (await owned(scope)).learnAssignment(scope, meeting, speaker, id, uri, plan.audioSha256, JSON.stringify(windows), token);
    },
    assignments: async (meeting: string) => (await owned(scope)).assignments(scope, meeting),
    assign: async (meeting: string, speaker: string, id: string | null) => (await owned(scope)).assign(scope, meeting, speaker, id),
    match: async (uri: string, plan: LocalMatchPlan, ids: readonly string[]) => {
      const result = await (await owned(scope)).match(scope, uri, plan.audioSha256, JSON.stringify(plan.windows), [...ids],
        matchPolicy.minimumCosine, matchPolicy.minimumLead);
      await owned(scope);
      return summarizeMatch(plan.windows, result, ids);
    },
  };
}
export function localMeetingKey(op: ProOperation, fileName: string, original: string, numbered: string) {
  if (!voiceService || ![services.staging.workerURL, services.production.workerURL].some(url => url === op.workerURL) || !op.identifySpeakers || op.lane !== 'pro') return;
  return bytesToHex(sha256(utf8ToBytes(JSON.stringify([op.workerURL, op.accountScope, op.id, fileName, original, numbered]))));
}

export function discardExcerpt(uri: string) {
  const directory = new Directory(Paths.cache, 'RecorderVoicePreviews');
  if (uri.startsWith(directory.uri.replace(/\/$/, '') + '/') && /^[a-f0-9-]{36}\.wav$/i.test(uri.split('/').at(-1) ?? '')) {
    const file = new File(uri);
    if (file.parentDirectory.uri === directory.uri && file.exists) file.delete();
  }
}
