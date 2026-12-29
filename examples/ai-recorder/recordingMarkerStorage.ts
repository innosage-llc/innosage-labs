import { File } from './recorderFiles';
import { readRecordingMarkers, recordingMarkerSuffix, type RecordingMarker } from './recordingMarkers';
import { saveRecordingText } from './saveRecordingText';

const sidecar = (recording: File) => new File(recording.parentDirectory, recording.name + recordingMarkerSuffix);

export async function loadMarkers(recording: File) {
  const file = sidecar(recording);
  return file.exists ? readRecordingMarkers(await file.text()) : [];
}

// The caller serializes native saves with the owner's existing completion lane.
export async function appendMarker(recording: File, marker: RecordingMarker) {
  const current = await loadMarkers(recording);
  const result = [...current, marker].sort((a, b) => a.seconds - b.seconds);
  if (!recording.parentDirectory.exists) recording.parentDirectory.create({ intermediates: true, idempotent: true });
  await saveRecordingText(sidecar(recording), JSON.stringify(result));
  return result;
}

export function watchMarkers(_recording: File, _refresh: () => void) {
  return () => {};
}
