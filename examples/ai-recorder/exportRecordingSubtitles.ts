import type { File } from './recorderFiles';
import { recordingSubtitles } from './recordingSubtitles';
import { recordingSubtitleOffset } from './recordingSubtitleOffset';
import { transferTranscript } from './transcriptTransfer';

export async function exportRecordingSubtitles(recording: File, title: string, original: string) {
  const offset = await recordingSubtitleOffset(recording);
  const srt = recordingSubtitles(original, offset);
  const stem = Array.from(title.replace(/[\p{Cc}\p{Cf}/\\:*?"<>|]/gu, ' ').trim()).slice(0, 52).join('').replace(/[. ]+$/g, '');
  return transferTranscript((stem || 'Subtitles') + '.srt', srt, true, recording.name);
}
