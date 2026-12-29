import { transaction } from './browserDatabase.web';
import { MissingSessionSource, canUseSavedAudio, effectiveRecording, fileNameFromURI, privateRecordingKey, readRecordingRows,
  recordingName, recordingPrefix, type RecordingRow } from './meetingLibrary.web';
import { browserUploadAudio } from './browserUploadAudio.web';

type Entry = RecordingRow;

class RecordingDirectory {
  constructor(readonly name: string, readonly entries: Map<string, Entry>, readonly storageKey = name) {}
  key(file: string) { return this.storageKey + file.slice(this.name.length); }
  list() { return Array.from(this.entries.keys(), name => new File(this, name)); }
}

export async function openRecordingFile(uri: string, owner?: string) {
  return (await openRecordingSource(uri, owner)).recording;
}

// Resolve original media and its document directory from one scoped read.
// Joined playback derivatives are kept separately from transfer sources.
export async function openRecordingSource(uri: string, owner?: string) {
  const name = fileNameFromURI(uri);
  const rows = new Map((await readRecordingRows(name, owner)).map(row => [row.name, row]));
  const entry = effectiveRecording(rows, name);
  if (owner && owner !== name && !rows.has(name)) throw new MissingSessionSource();
  if (!entry) throw new Error('The recording is no longer in Library.');
  if (owner && (entry.name === owner ? entry.parent !== undefined : entry.parent !== owner)) {
    throw new Error('This session does not belong to the recording.');
  }
  const entries = new Map([...rows].filter(([key]) => !privateRecordingKey(name, key)
    && (key === name || key.startsWith(name + '.'))));
  const localAudio = canUseSavedAudio(entry) ? entry.content : new Blob([], { type: entry.content.type });
  entries.set(name, { ...entry, content: localAudio });
  const directory = new RecordingDirectory(name, entries, entry.storageKey);
  const bytes = await browserUploadAudio(localAudio).catch(error => {
    // A failed audio remux must not hide this video's saved documents.
    // A zero-length payload cannot be submitted as an audio recording.
    if (!entry?.videos) throw error;
    return new Blob();
  });
  return { recording: new File(directory, name, bytes), entry };
}

export class File extends Blob {
  readonly uri: string;
  constructor(readonly parentDirectory: RecordingDirectory, readonly name: string, bytes?: Blob) {
    const parent = parentDirectory.name;
    if (privateRecordingKey(parent, name) || recordingName(name) !== parent ||
      name.includes('/') || (name !== parent && !name.startsWith(parent + '.'))) {
      throw new Error('Unknown local recording.');
    }
    const entry = bytes ?? parentDirectory.entries.get(name)?.content;
    super(entry === undefined ? [] : [entry], { type: entry instanceof Blob ? entry.type : 'text/plain' });
    this.uri = recordingPrefix + name;
  }
  get exists() { return this.parentDirectory.entries.has(this.name); }
  async textIfPresent() {
    const row = this.name === this.parentDirectory.name
      ? effectiveRecording(new Map((await readRecordingRows(this.name)).map(row => [row.name, row])), this.name)
      : await transaction<Entry | undefined>('files', 'readonly', store => store.get(this.parentDirectory.key(this.name)));
    if (!row) return undefined;
    if (row.content instanceof Blob && !canUseSavedAudio({ ...row, content: row.content })) return '';
    return typeof row.content === 'string' ? row.content : row.content.text();
  }
  async text() {
    const text = await this.textIfPresent();
    if (text === undefined) throw new Error('The saved file is no longer available.');
    return text;
  }
  async write(text: string) {
    const key = this.parentDirectory.key(this.name);
    const entry = { name: key, content: text };
    if (this.name === this.parentDirectory.name) throw new Error('Select a recording document to save.');
    await transaction('files', 'readwrite', store => {
      const exists = store.getKey(this.parentDirectory.storageKey);
      exists.onsuccess = () => {
        if (!exists.result) { store.transaction.abort(); return; }
        try { store.put(entry, key); }
        catch { store.transaction.abort(); }
      };
      return exists;
    });
    this.parentDirectory.entries.set(this.name, { name: this.name, content: text });
  }
  async delete() {
    if (this.name === this.parentDirectory.name) throw new Error('Delete recordings from Library.');
    await transaction('files', 'readwrite', store => store.delete(this.parentDirectory.key(this.name)));
    this.parentDirectory.entries.delete(this.name);
  }
}
