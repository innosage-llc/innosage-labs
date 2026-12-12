import { libraryRecordingMetadata, orderedLibraryRows, type RecordingSummary } from './recording-display';

export type WebLibraryItem =
  | { kind: 'day'; key: string; date: Date | undefined; first: boolean }
  | { kind: 'recording'; key: string; recording: RecordingSummary };

export function webLibraryItems(recordings: readonly RecordingSummary[]): WebLibraryItem[] {
  const sorted = orderedLibraryRows(recordings);
  const items: WebLibraryItem[] = [];
  let previousDay: string | undefined;

  for (const { recording, date } of sorted) {
    const day = date?.toDateString() ?? 'unknown';
    if (previousDay !== day) {
      items.push({ kind: 'day', key: 'day:' + day, date, first: items.length === 0 });
      previousDay = day;
    }
    items.push({ kind: 'recording', key: recording.uri, recording });
  }

  return items;
}

export function webLibraryMetadata(recording: RecordingSummary) {
  const { title, time, duration } = libraryRecordingMetadata(recording);
  const imported = !time && recording.uri.startsWith('recorder-local:/recordings/Import-');
  return { title, time, duration, imported };
}
