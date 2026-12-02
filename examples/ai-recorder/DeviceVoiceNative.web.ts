import type { VoiceModule } from './deviceVoiceContract';
import { webServiceEnvironment } from './browserEnvironment.web';
import {
  createExcerptPreview, decodeVoice, embedding, enrollmentBlob, InsufficientVoice, verifiedRecording, verifiedWindows,
} from './browserVoiceAudio.web';
import {
  withVault, publicProfiles, makeSample, baselineSample, insertProfile, assignLabel, removeProfile, meetingLabels,
  startLearning, finishLearning, undoLearning, selectedReferences, scoreSample, requireVoiceOwner,
} from './browserVoiceVault.web';
import { validVoiceBounds, type VoiceWindow } from './deviceMatchPlan';
export type { DeviceProfile } from './deviceVoiceContract';

const realm = webServiceEnvironment();
const supported = process.env.EXPO_PUBLIC_RECORDER_BROWSER_VOICE_PROFILES === '1' && !!realm &&
  globalThis.isSecureContext && !!globalThis.crypto?.subtle && typeof Worker === 'function' &&
  typeof indexedDB !== 'undefined' && !!globalThis.navigator?.locks &&
  typeof globalThis.AudioDecoder === 'function';
export const voiceService = supported ? realm : undefined;
export function supportsVoiceRealm(id: string) { return !!voiceService && realm === id; }

function requireConsent(consent: boolean) {
  if (consent !== true) throw new Error('Participant consent is required before learning a voice.');
}
async function sample(blob: Blob, window?: Pick<VoiceWindow, 'startMs' | 'endMs'>) {
  const vector = await embedding(await decodeVoice(blob, window));
  try { return await makeSample(vector); }
  finally { vector.fill(0); }
}
function checkedBounds(startMs: number, endMs: number) {
  if (!validVoiceBounds(startMs, endMs)) throw new Error('The excerpt has no verified time range.');
  return { startMs, endMs };
}
export const voiceModule: VoiceModule | null = !voiceService ? null : {
  available: true,
  environment: voiceService,
  profiles: scope => withVault(scope, false, publicProfiles),
  assignments: (scope, meeting) => withVault(scope, false, data => meetingLabels(data, meeting)),
  async enroll(scope, uri, name, consent) {
    requireConsent(consent);
    await requireVoiceOwner(scope);
    const value = await sample(await enrollmentBlob(uri));
    await withVault(scope, true, data => { insertProfile(data, name, value); });
  },
  async addSample(scope, uri, id, consent) {
    requireConsent(consent);
    await requireVoiceOwner(scope);
    const value = await sample(await enrollmentBlob(uri));
    return withVault(scope, true, data => baselineSample(data, id, value));
  },
  async excerptAudio(uri, hash, start, end) {
    const bounds = checkedBounds(start, end);
    const pcm = await decodeVoice(await verifiedRecording(uri, hash), bounds);
    try { return createExcerptPreview(pcm); }
    finally { pcm.samples.fill(0); }
  },
  async addExcerpt(scope, uri, hash, start, end, id, consent) {
    requireConsent(consent);
    await requireVoiceOwner(scope);
    const bounds = checkedBounds(start, end);
    const value = await sample(await verifiedRecording(uri, hash), bounds);
    return withVault(scope, true, data => baselineSample(data, id, value));
  },
  async createAndAssignExcerpt(scope, meeting, uri, hash, window, name, consent) {
    requireConsent(consent);
    await requireVoiceOwner(scope);
    const [w] = verifiedWindows(hash, JSON.stringify([JSON.parse(window)]));
    const value = await sample(await verifiedRecording(uri, hash), w);
    return withVault(scope, true, data => {
      const id = insertProfile(data, name, value);
      assignLabel(data, meeting, w.speaker, id);
      return id;
    });
  },
  remove: (scope, id) => withVault(scope, true, data => removeProfile(data, id)),
  assign: (scope, meeting, speaker, id) => withVault(scope, true, data => assignLabel(data, meeting, speaker, id)),
  beginLearning(scope, meeting, speaker, id, consent) {
    requireConsent(consent);
    return withVault(scope, true, data => startLearning(data, meeting, speaker, id));
  },
  async learnAssignment(scope, meeting, speaker, id, uri, hash, plan, token) {
    await requireVoiceOwner(scope);
    const windows = verifiedWindows(hash, plan);
    if (windows.some(w => w.speaker !== speaker)) throw new Error('The excerpt belongs to a different speaker.');
    const blob = await verifiedRecording(uri, hash);
    const samples: Awaited<ReturnType<typeof sample>>[] = [];
    for (const w of windows) {
      try { samples.push(await sample(blob, w)); }
      catch (error) { if (!(error instanceof InsufficientVoice)) throw error; }
    }
    return withVault(scope, true, data => finishLearning(data, meeting, speaker, id, token, samples));
  },
  undoSamples: (scope, meeting, speaker, id, token) => withVault(scope, true, data => undoLearning(data, meeting, speaker, id, token)),
  async match(scope, uri, hash, plan, ids, minimumCosine, minimumLead) {
    const windows = verifiedWindows(hash, plan);
    const refs = await withVault(scope, false, data => selectedReferences(data, ids));
    const blob = await verifiedRecording(uri, hash);
    const outcomes: string[] = [];
    for (const w of windows) {
      try { outcomes.push(scoreSample(refs, await sample(blob, w), minimumCosine, minimumLead)); }
      catch (error) {
        if (!(error instanceof InsufficientVoice)) throw error;
        outcomes.push('insufficient');
      }
    }
    await requireVoiceOwner(scope);
    return outcomes;
  },
};
