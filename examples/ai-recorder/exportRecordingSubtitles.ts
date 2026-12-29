import type { File } from './recorderFiles';
import type { SubtitleRange } from './subtitles';
import { recordingSubtitles } from './recordingSubtitles';
import { recordingSubtitleTiming } from './recordingSubtitleTiming';
import { inCompletionLane } from './transcriptCompletion';
import { File as RecordingFile } from './recorderFiles';
import { recordingDeletionPending } from './recordingDeletion';
import { readTranscriptSidecar, transferTranscript } from './transcriptTransfer';

export async function exportRecordingSubtitles(recording: File, title: string, original: string, session?: SubtitleRange, durationMs?: number,
  handoff?: import('./ui/reader-controls').MediaHandoff) {
  const source = new RecordingFile(recording.parentDirectory, recording.name + '.original.txt');
  const srt = await inCompletionLane(source.uri, async () => {
    if (!recording.exists || recordingDeletionPending(recording)) throw new Error('The recording is unavailable.');
    const committed = await readTranscriptSidecar(source);
    if (!committed || committed !== original) throw new Error('The original transcript is unavailable.');
    const timing = await recordingSubtitleTiming(recording);
    return recordingSubtitles(committed, session
      ? { offsetMs: session.startMs + (timing?.offsetMs ?? 0), durationMs } : timing, session);
  });
  const stem = Array.from(title.replace(/[\p{Cc}\p{Cf}/\\:*?"<>|]/gu, ' ').trim()).slice(0, 52).join('').replace(/[. ]+$/g, '');
  const start = () => transferTranscript((stem || 'Subtitles') + '.srt', srt, true, recording.name);
  return handoff ? handoff(start) : start();
}
