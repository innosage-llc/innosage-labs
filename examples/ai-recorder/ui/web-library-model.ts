import { libraryRecordingMetadata, recordingDate, type RecordingSummary } from './recording-display';

export type WebLibraryItem =
  | { kind: 'day'; key: string; date: Date | undefined; first: boolean }
  | { kind: 'recording'; key: string; recording: RecordingSummary };

export function webLibraryItems(recordings: readonly RecordingSummary[]): WebLibraryItem[] {
  const sorted = recordings.map(recording => ({ recording, date: recordingDate(recording.createdAt) }))
    .sort((a, b) => (b.date?.getTime() ?? -Infinity) - (a.date?.getTime() ?? -Infinity)
      || (a.recording.uri < b.recording.uri ? -1 : a.recording.uri > b.recording.uri ? 1 : 0));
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
