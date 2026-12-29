import { randomUUID } from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import type { AudioRecorder } from 'expo-audio';
import { requireNativeModule } from 'expo';
import type { CapturePersistence } from './finalizedCapture';

const journalSuffix = '.stop-requested';
const namePattern = /^Recording-\d{13}-[a-f0-9-]{36}\.m4a$/i;

/** Forget the capture source and its Stop marker when the matching Library item is deleted. */
export function forgetLocalCapture(recordingName: string) {
  if (!namePattern.test(recordingName)) return;
  const pending = new Directory(Paths.document, 'ExpoAudio');
  const source = new File(pending, recordingName);
  const journal = new File(pending, recordingName + journalSuffix);
  if (source.exists) source.delete();
  if (journal.exists) journal.delete();
}

export function hasStoppedCapture(name: string) {
  if (!namePattern.test(name)) return false;
  const pending = new Directory(Paths.document, 'ExpoAudio');
  return new File(pending, name).exists && new File(pending, name + journalSuffix).exists;
}

export async function restoreStoppedCapture(name: string) {
  if (!hasStoppedCapture(name)) throw new Error('Recording changed.');
  const pending = new Directory(Paths.document, 'ExpoAudio');
  await publish(new File(pending, name));
}

async function publish(source: File) {
  const native = requireNativeModule<{ pendingRecordingDurationMillis(uri: string): Promise<number | null> }>('RecorderUpload');
  const pending = new Directory(Paths.document, 'ExpoAudio');
  const library = new Directory(Paths.document, 'recordings');

  if (!source.exists || !source.size || !((await native.pendingRecordingDurationMillis(source.uri) ?? 0) > 0)) {
    throw new Error('Recording was not finalized.');
  }
  library.create({ idempotent: true });
  const destination = new File(library, source.name);
  const journal = new File(pending, source.name + journalSuffix);
  // Move without overwrite. The destination filename is stable across recovery.
  if (destination.exists) throw new Error('Recording already exists.');
  await source.move(destination);
  try { if (journal.exists) journal.delete(); } catch { /* Recovery can remove a spent marker. */ }
  return destination.uri;
}

export function getFinalizedCapture(
  recorder: AudioRecorder, options: Parameters<AudioRecorder['prepareToRecordAsync']>[0],
): CapturePersistence {
  const pending = new Directory(Paths.document, 'ExpoAudio');
  const library = new Directory(Paths.document, 'recordings');

  function sourceFile(uri: string | null) {
    if (!uri) throw new Error('Recording has no local file.');
    const source = new File(uri);
    if (!namePattern.test(source.name) || new File(pending, source.name).uri !== source.uri) {
      throw new Error('Recording does not belong to the capture directory.');
    }
    return source;
  }

  return {
    prepare: name => recorder.prepareToRecordAsync({
      ...options, directory: 'document', fileName: name ?? `Recording-${Date.now()}-${randomUUID()}`,
    }),
    beforeStop: () => {
      const source = sourceFile(recorder.uri);
      const journal = new File(pending, source.name + journalSuffix);
      if (!journal.exists) journal.create();
    },
    save: uri => publish(sourceFile(uri)),
    recover: async () => {
      if (!pending.exists) return;
      let recoveryFailed = false;
      for (const journal of pending.list()) {
        if (!(journal instanceof File) || !journal.name.endsWith(journalSuffix)) continue;
        const name = journal.name.slice(0, -journalSuffix.length);
        if (!namePattern.test(name)) continue;
        try {
          const source = new File(pending, name);
          const destination = new File(library, name);
          if (!source.exists && destination.exists) journal.delete();
          else await publish(source);
        } catch {
          recoveryFailed = true;
        }
      }
      if (recoveryFailed) throw new Error('Could not recover a recording.');
    },
  };
}
