import type { File } from './recorderFiles';
import { recordingSubtitles } from './recordingSubtitles';
import { recordingSubtitleOffset } from './recordingSubtitleOffset';
import { inCompletionLane } from './transcriptCompletion';
import { File as RecordingFile } from './recorderFiles';
import { recordingDeletionPending } from './recordingDeletion';
import { readTranscriptSidecar, transferTranscript } from './transcriptTransfer';

export async function exportRecordingSubtitles(recording: File, title: string, original: string) {
  const source = new RecordingFile(recording.parentDirectory, recording.name + '.original.txt');
  const srt = await inCompletionLane(source.uri, async () => {
    if (!recording.exists || recordingDeletionPending(recording)) throw new Error('The recording is unavailable.');
    const committed = await readTranscriptSidecar(source);
    if (!committed || committed !== original) throw new Error('The original transcript is unavailable.');
    return recordingSubtitles(committed, await recordingSubtitleOffset(recording));
  });
  const stem = Array.from(title.replace(/[\p{Cc}\p{Cf}/\\:*?"<>|]/gu, ' ').trim()).slice(0, 52).join('').replace(/[. ]+$/g, '');
  return transferTranscript((stem || 'Subtitles') + '.srt', srt, true, recording.name);
}
