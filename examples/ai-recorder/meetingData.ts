import { File } from './recorderFiles';
import { readSavedRecordingSummary, readSavedTranscriptEdit } from './savedRecordingDocuments';
import { readCommittedTranscript } from './transcriptCompletion';
import { readTranscriptSidecar } from './transcriptTransfer';
import { recordingSubtitleTiming } from './recordingSubtitleTiming';
import { recordingDeletionPending } from './recordingDeletion';
import { addSubtitles, documentAsset, type Meeting, type Source } from './meetingPackage';
import { openMedia } from './meetingTransfer';
import { publicStore } from './ReleaseMode';

export async function loadMeeting(source: Source) {
  const { owner, recording, assets } = await openMedia(source);
  const data: Meeting = { owner, duration: source.duration, assets, warnings: [] };
  if (!recording?.exists) return data;
  if (recordingDeletionPending(recording)) throw Error();
  const original = new File(recording.parentDirectory, recording.name + '.original.txt');
  try {
    data.original = await readCommittedTranscript(original.uri, {
      readOriginal: () => readTranscriptSidecar(original), readSpeakers: async () => undefined,
    }).then(value => value?.transcript);
  } catch { data.warnings.push('Could not read the original transcript.'); }
  if (data.original) {
    try { data.timing = await recordingSubtitleTiming(recording); }
    catch { data.timingUnavailable = true; }
    addSubtitles(data);
  }
  try {
    const edit = await readSavedTranscriptEdit(recording);
    if (edit.text && edit.text !== data.original) assets.push(documentAsset('revision.txt', 'Saved revision', 'edit', edit.text));
  } catch { data.warnings.push('Could not read the saved revision.'); }
  if (!publicStore) {
    try {
      const summary = await readSavedRecordingSummary(recording);
      if (summary?.text) assets.push(documentAsset('summary.txt', 'Saved summary', 'summary', summary.text));
    } catch { data.warnings.push('Could not read the saved summary.'); }
  }
  return data;
}
