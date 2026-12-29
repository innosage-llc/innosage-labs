import { transaction } from './browserDatabase.web';
import type { File } from './recorderFiles.web';
import { readRecordingMarkers, recordingMarkerSuffix, type RecordingMarker } from './recordingMarkers';
import type { RecordingRow } from './meetingLibrary.web';

const channelName = 'recorder-marker-commits';
const key = (recording: File) => recording.name + recordingMarkerSuffix;

function markers(row?: RecordingRow) {
  if (!row) return [];
  if (typeof row.content !== 'string') throw new Error('Invalid marker document.');
  return readRecordingMarkers(row.content);
}

export async function loadMarkers(recording: File) {
  const name = key(recording);
  const row = await transaction<RecordingRow | undefined>('files', 'readonly', store => store.get(name));
  return markers(row);
}

export async function appendMarker(recording: File, marker: RecordingMarker) {
  const name = key(recording);
  let result: RecordingMarker[] = [];
  // IndexedDB orders these requests in one readwrite transaction across tabs.
  // A cached directory may predate both the first mark and a Library deletion.
  await transaction('files', 'readwrite', store => {
    const owner = store.get(recording.name);
    const current = store.get(name);
    current.onsuccess = () => {
      try {
        const item: RecordingRow | undefined = owner.result;
        if (!item || item.name !== recording.name || !(item.content instanceof Blob) || item.parent) {
          throw new Error('Recording unavailable.');
        }
        result = markers(current.result);
        if (result.some(existing => existing.id === marker.id)) return;
        result.push(marker);
        result.sort((a, b) => a.seconds - b.seconds || a.id.localeCompare(b.id));
        store.put({ name, content: JSON.stringify(result) }, name);
      } catch { store.transaction.abort(); }
    };
    return current;
  });
  recording.parentDirectory.entries.set(name, { name, content: JSON.stringify(result) });
  try {
    const channel = new BroadcastChannel(channelName);
    channel.postMessage(name);
    channel.close();
  } catch { /* The committed data also loads on the next visit. */ }
  return result;
}

export function watchMarkers(recording: File, refresh: () => void) {
  try {
    const channel = new BroadcastChannel(channelName);
    channel.onmessage = ({ data }) => { if (data === key(recording)) refresh(); };
    return () => channel.close();
  } catch { return () => {}; }
}
