import { clearMeetingShares } from './meetingTransfer';
import { Directory, File, Paths } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import { interviewAudioFilename } from './ui/interviewLibraryModel';
import { inCompletionLane } from './transcriptCompletion';
import { savedSummaryFiles } from './savedRecordingDocuments';
import { forgetLocalProSession } from './ProClient';
import { forgetLocalAudioShares } from './recordingShare';
import { forgetLocalTranscriptShares } from './transcriptTransfer';
import { forgetDraftDocuments } from './draftDocumentStore';
import { forgetLocalCapture } from './finalizedCapture';
import { recordingMarkerSuffix } from './recordingMarkers';

type RemoveSessions = ((owner: string) => Promise<void>) & {
  recoverChild?: (id: string) => Promise<boolean>;
};
const markerSuffix = '.delete-pending';
const sidecars = ['.name', '.subtitle-offset-ms', '.capture.json', '.original.txt', '.revision.txt', '.speakers.json', '.summary.json', recordingMarkerSuffix];

function verifiedName(name: string) {
  return /^[^/\\]+\.m4a$/i.test(name);
}

function markerFor(recording: File) {
  return new File(recording.parentDirectory, recording.name + markerSuffix);
}

export function recordingDeletionPending(recording: File) {
  return markerFor(recording).exists;
}

async function removeOperation(recording: File) {
  const key = 'transcription.' + recording.name;
  const saved = await SecureStore.getItemAsync(key);
  if (saved?.startsWith('{')) {
    let operation: { lane?: string; id?: string } | undefined;
    try { operation = JSON.parse(saved); } catch { /* Remove the unreadable recovery receipt below. */ }
    if (operation?.lane === 'pro' && typeof operation.id === 'string' && /^[a-zA-Z0-9-]+$/.test(operation.id)) {
      await forgetLocalProSession(SecureStore, recording.name, operation.id);
    }
  }
  await SecureStore.deleteItemAsync(key);
}

export async function deleteLocalRecording(recording: File, recordings: Directory, label?: string, removeSessions?: RemoveSessions) {
  const canonical = new Directory(Paths.document, 'recordings');
  if (recordings.uri !== canonical.uri || !verifiedName(recording.name) ||
      new File(recordings, recording.name).uri !== recording.uri) {
    throw new Error('Recording does not belong to the Library.');
  }
  await removeOwnedData(recording, recordings, label, false, removeSessions);
}

// Only a validated saved-video ID can address this separate private directory.
// Leave the original MP4 intact until the derivative and all associated data are gone.
export async function deleteLocalVideoData(id: string) {
  const name = interviewAudioFilename(id);
  const directory = new Directory(Paths.document, 'recorder-interview-audio');
  if (!directory.exists) return clearMeetingShares(name);
  await removeOwnedData(new File(directory, name), directory, 'Camera video', true);
}

async function removeOwnedData(recording: File, recordings: Directory, label: string | undefined,
  derivative: boolean, removeSessions?: RemoveSessions) {
  const marker = markerFor(recording);
  const original = new File(recordings, recording.name + '.original.txt');
  await inCompletionLane(original.uri, async () => {
    if (!marker.exists) {
      if (!derivative && !recording.exists) return;
      await marker.write(label ?? recording.name);
    }
    // Journal the owner before touching its children. Cold start replays the same cleanup.
    await removeSessions?.(recording.name);
    await forgetLocalAudioShares(recording, (await marker.text()) || recording.name);
    await forgetLocalTranscriptShares(recording.name);
    await clearMeetingShares(recording.name);
    await forgetDraftDocuments(recording);
    await removeOperation(recording);
    const summary = new File(recordings, recording.name + '.summary.json');
    const pendingSummaries = recordings.list().filter(file => file instanceof File &&
      file.name.startsWith(summary.name + '.') && file.name.endsWith('.json.pending'));
    for (const file of [
      ...(derivative ? [
        new File(recordings, recording.name + '.pending'),
        new File(recordings, '.' + recording.name),
      ] : []),
      ...sidecars.flatMap(suffix => [
        new File(recordings, recording.name + suffix),
        new File(recordings, recording.name + suffix + '.pending'),
      ]),
      ...savedSummaryFiles(summary),
      ...pendingSummaries,
    ]) {
      if (file.exists) file.delete();
    }
    // Keep the original available until the associated local data is removed.
    // The marker makes an interrupted operation retryable.
    forgetLocalCapture(recording.name);
    if (recording.exists) recording.delete();
    if (marker.exists) marker.delete();
  });
}

export async function recoverRecordingDeletions(recordings: Directory, removeSessions?: RemoveSessions) {
  if (!recordings.exists) return;
  let failed = false;
  for (const marker of recordings.list()) {
    if (!(marker instanceof File) || !marker.exists || !marker.name.endsWith(markerSuffix)) continue;
    const filename = marker.name.slice(0, -markerSuffix.length);
    if (!verifiedName(filename)) continue;
    try {
      if (await removeSessions?.recoverChild?.(filename)) continue;
      // A caller without the continuation adapter cannot decide whether a
      // child cleanup marker conflicts with a newer published timeline.
      const joins = new Directory(Paths.document, 'recorder-joins');
      if (['.intent', '.published'].some(ext => new File(joins, filename + ext).exists)) {
        throw new Error('Session cleanup requires its recording owner.');
      }
      await deleteLocalRecording(new File(recordings, filename), recordings, undefined, removeSessions);
    } catch { failed = true; }
  }
  if (failed) throw new Error('Could not finish a recording deletion.');
}
