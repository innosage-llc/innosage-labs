import { structuredSpeakerTranscript } from './speakerTranscript.ts';
import type { ProOperation } from './ProClient';
import type { SpeakerResult } from './transcriptCompletion';
import { services, type InnoSageServiceId } from './ServiceConfig.ts';

export type DeviceTurn = { timestamp?: string; endTimestamp?: string; text: string; speakerId?: string };

/** Only the service's numbered timeline can supply a speaker identity. Keep the user's edited text separate. */
export function deviceSpeakerMeeting(original: string, attributed: string) {
  const result = structuredSpeakerTranscript(original, attributed);
  if (!result) return;
  const turns: DeviceTurn[] = result.turns.map(({ timestamp, speaker, text }) => ({
    timestamp, text, ...(speaker !== 'Unknown speaker' ? { speakerId: 'SPEAKER_0' + speaker.slice(-1) } : {}),
  }));
  if (!turns.some(turn => turn.speakerId)) return;
  return { readable: result.readable, turns };
}

/** Reader text can contain speaker names typed by the user. Only the saved job and its service attribution establish identity. */
export function deviceReaderAccess(operation: ProOperation | undefined, environment: InnoSageServiceId | undefined, owner: string | null | undefined,
  restoring: boolean, original: string, speakers?: SpeakerResult, buildRealm: InnoSageServiceId | undefined = environment) {
  if (restoring) return { message: 'Checking the saved transcription…' } as const;
  const originalRealm = (['staging', 'production'] as const).find(id => services[id].workerURL === operation?.workerURL);
  if (originalRealm && operation?.lane === 'pro' && /^[a-f0-9]{64}$/.test(operation.accountScope)) {
    if (!buildRealm || (originalRealm === 'production' && buildRealm !== 'production')) {
      return { message: `This build does not support voice profiles for ${services[originalRealm].label} meetings.` } as const;
    }
    if (originalRealm !== environment) {
      return { message: `This meeting belongs to ${services[originalRealm].label}. Select that service and its original Pro account in Settings, then reopen this transcript.` } as const;
    }
  }
  if (!environment) return { message: 'Choose a supported InnoSage Pro service in Settings to use local voice profiles.' } as const;
  const service = services[environment];
  const realm = environment === 'staging' ? 'Staging' : 'Production';
  if (operation?.lane !== 'pro' || operation.workerURL !== service.workerURL || !/^[a-f0-9]{64}$/.test(operation.accountScope)) {
    return { message: `This transcript has no verified ${realm} Pro origin. For a new transcription, choose ${service.label} in Settings, use Pro, and turn on Identify speakers.` } as const;
  }
  if (owner === undefined) return { message: `Checking the ${realm} Pro account…` } as const;
  if (!owner || owner !== operation.accountScope) {
    return { message: `Open Settings and restore the ${realm} Pro account used for this recording, then reopen the transcript.` } as const;
  }
  if (operation.identifySpeakers !== true) {
    return { message: `This recording has no completed speaker identification. For a new transcription, use ${realm} Pro with Identify speakers on.` } as const;
  }
  if (speakers?.requested !== true || speakers.status !== 'completed' || !speakers.transcript) {
    return { message: 'This recording has no completed speaker identification. Matching needs numbered speaker turns.' } as const;
  }
  const meeting = deviceSpeakerMeeting(original, speakers.transcript);
  if (!meeting) return { message: 'The saved speaker result has no usable numbered labels. You can still edit the transcript text.' } as const;
  return { meeting, scope: owner, operation, numbered: speakers.transcript } as const;
}
