import { parseLocalMatchPlan, type LocalMatchPlan } from './deviceMatchPlan.ts';
export type SpeakerResult = { requested: boolean; status: string; transcript?: string; localMatch?: LocalMatchPlan };
export function parseSpeakerResult(value: unknown): SpeakerResult | undefined {
  if (!value || typeof value !== 'object') return;
  const { requested, status, transcript } = value as Partial<SpeakerResult>;
  if (typeof requested !== 'boolean' || typeof status !== 'string') return;
  if (!requested || status !== 'completed') return { requested, status };
  if (transcript !== undefined && typeof transcript !== 'string') return;
  const plan = parseLocalMatchPlan((value as SpeakerResult).localMatch);
  return { requested, status, ...(plan ? { localMatch: plan } : {}), ...(typeof transcript === 'string' ? { transcript } : {}) };
}

const numberedRow = /^\[\d+:[0-5]\d\.\d{3}\] Speaker [1-8]: \S/m;

/** Record the outcome against the immutable request, even when only ASR succeeded. */
export function completedSpeakerOutcome(requested: boolean, received: unknown): SpeakerResult | undefined {
  if (!requested) return;
  const result = parseSpeakerResult(received);
  if (!result?.requested) return { requested: true, status: 'unavailable' };
  if (result.status === 'completed' && !numberedRow.test(result.transcript ?? '')) return { requested: true, status: 'invalid' };
  return result;
}

export function identificationNotice(requested: boolean, result?: SpeakerResult): string | undefined {
  if (!requested && !result?.requested) return;
  switch (result?.requested && result.status) {
    case 'completed':
    case 'invalid': return result?.status === 'completed' && numberedRow.test(result.transcript ?? '')
      ? undefined : 'The saved speaker result contains no usable numbered labels.';
    case 'unusable': return 'The service could not reliably assign a numbered speaker to this audio.';
    case 'interrupted': return 'The service reported that speaker identification was interrupted.';
    case 'failed': return 'The service reported that speaker identification failed.';
    case 'unsupported': return 'The transcription service does not support speaker identification for this recording.';
    default: return 'Identify speakers was on, but a completed speaker result is unavailable for this transcript.';
  }
}

export class NoTranscribedSpeech extends Error {
  constructor() { super('No speech text was returned. Check that the recording contains clear speech.'); }
}

export type CompletedTranscript = { state: 'COMPLETED'; transcript: string; speakerLabeling?: SpeakerResult };

type ReadFiles = {
  readOriginal(): Promise<string | undefined>;
  readSpeakers(): Promise<SpeakerResult | undefined>;
};
type CompletionFiles = ReadFiles & {
  assertRecordingAvailable?(): void;
  writeOriginal(transcript: string): Promise<void>;
  writeSpeakers(speakerLabeling: SpeakerResult | undefined): Promise<void>;
};

const activeCompletions = new Map<string, Promise<unknown>>();

export function inCompletionLane<T>(key: string, action: () => Promise<T>) {
  const previous = activeCompletions.get(key) ?? Promise.resolve();
  const work = previous.then(action);
  const settled = work.catch(() => undefined);
  activeCompletions.set(key, settled);
  void settled.then(() => {
    if (activeCompletions.get(key) === settled) activeCompletions.delete(key);
  });
  return work;
}

function isTranscriptText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

async function readCommitted(files: ReadFiles): Promise<CompletedTranscript | undefined> {
  const original = await files.readOriginal();
  if (original === undefined) return;
  if (!isTranscriptText(original)) throw new Error('The original transcript needs recovery. It has not been changed.');
  return { state: 'COMPLETED', transcript: original, speakerLabeling: await files.readSpeakers() };
}

export function readCommittedTranscript(key: string, files: ReadFiles) {
  return inCompletionLane(key, () => readCommitted(files));
}

/**
 * The first completed result owns the original and the matching speaker metadata.
 * Serialize concurrent reads and callbacks, including across remounts, around
 * the durable original marker. A replay reads the committed result instead.
 */
export function persistTranscriptCompletion(
  key: string,
  files: CompletionFiles,
  result: { state: 'COMPLETED'; transcript: unknown; speakerLabeling?: unknown },
): Promise<CompletedTranscript> {
  return inCompletionLane(key, async () => {
    files.assertRecordingAvailable?.();
    const saved = await readCommitted(files);
    if (saved) return saved;
    const transcript = result.transcript;
    if (typeof transcript === 'string' && !transcript.trim()) throw new NoTranscribedSpeech();
    if (!isTranscriptText(transcript)) throw new Error('The service completed without a transcript.');
    const speakerLabeling = parseSpeakerResult(result.speakerLabeling);
    await files.writeSpeakers(speakerLabeling);
    // Write the completion marker last; metadata can be repaired after a failed write.
    await files.writeOriginal(transcript);
    return { state: 'COMPLETED', transcript, ...(speakerLabeling ? { speakerLabeling } : {}) };
  });
}
