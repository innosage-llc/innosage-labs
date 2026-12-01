import { transaction } from './browserDatabase.web';
import type { RecordingSummary } from './ui/recording-display';

// Use the same origin, file keys and Blob record shape as Recorder's browser file adapter.
type AudioEntry = { name: string; content: Blob; durationMillis?: number };
const prefix = 'recorder-local:/recordings/';
export function meetingFilename(blob: Blob, createdAt: number) {
  const extension = blob.type.startsWith('audio/mp4') ? 'm4a' : 'webm';
  return 'Recording-' + createdAt + '-' + crypto.randomUUID() + '.' + extension;
}
export async function saveMeeting(name: string, content: Blob, durationMillis: number) {
  if (!content.size) throw new Error('The browser returned empty audio.');
  const entry: AudioEntry = { name, content, durationMillis };
  await transaction('files', 'readwrite', files => files.add(entry, name));
  return prefix + name;
}
export async function listMeetings(): Promise<RecordingSummary[]> {
  const entries: AudioEntry[] = await transaction('files', 'readonly', files => files.getAll());
  return entries.filter(entry => entry.content instanceof Blob && /^Recording-\d+-.+\.(m4a|webm|ogg)$/.test(entry.name))
    .map(({ name, durationMillis }) => {
      const createdAt = Number(name.split('-')[1]);
      return { uri: prefix + name, label: new Date(createdAt).toLocaleString(), createdAt,
        durationSeconds: durationMillis === undefined ? undefined : durationMillis / 1000 };
    })
    .sort((a, b) => b.createdAt - a.createdAt);
}
export async function readMeetingAudio(uri: string): Promise<Blob> {
  if (!uri.startsWith(prefix)) throw new Error('Unknown recording.');
  const entry: AudioEntry | undefined = await transaction('files', 'readonly', files => files.get(uri.slice(prefix.length)));
  if (!(entry?.content instanceof Blob) || !entry.content.size) throw new Error('This recording is unavailable in this browser.');
  return entry.content;
}
