import { Directory, File, Paths } from 'expo-file-system';
import { requireNativeModule } from 'expo';
import { randomUUID } from 'expo-crypto';
import type { AudioRecorder } from 'expo-audio';
import type { CapturePersistence } from './finalizedCapture';
export function getFinalizedCapture(
  recorder: AudioRecorder, options: Parameters<AudioRecorder['prepareToRecordAsync']>[0],
): CapturePersistence {
  const native = requireNativeModule<{
    recoverFinalizedRecordings(): Promise<string[]>;
    commitFinalizedRecording(uri: string): Promise<string>;
  }>('RecorderUpload');
  return {
    recover: () => native.recoverFinalizedRecordings(),
    prepare: name => recorder.prepareToRecordAsync({ ...options,
      directory: 'document', fileName: name ?? `Recording-${Date.now()}-${randomUUID()}`,
    }),
    save: uri => native.commitFinalizedRecording(uri),
  };
}

export function forgetLocalCapture(name: string) {
  // The native recovery scanner only promotes finalized captures from this directory.
  if (!/^Recording-\d+-[a-f0-9-]{36}\.m4a$/.test(name)) return;
  const source = new File(new Directory(Paths.document, 'Audio'), name);
  if (source.exists) source.delete();
}

export function hasStoppedCapture(_name: string) { return false; }
export async function restoreStoppedCapture(_name: string): Promise<void> { throw new Error('Recording changed.'); }
