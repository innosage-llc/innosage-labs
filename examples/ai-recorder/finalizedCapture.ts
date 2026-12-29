import type { AudioRecorder } from 'expo-audio';
export type CapturePersistence = {
  recover(): Promise<unknown>;
  beforeStop?(): void;
  prepare(name?: string): Promise<void>;
  save(uri: string): Promise<string>;
};
// iOS retains its existing save path; the Android-only module is never loaded.
export function getFinalizedCapture(
  _recorder: AudioRecorder, _options: Parameters<AudioRecorder['prepareToRecordAsync']>[0],
): CapturePersistence | undefined { return undefined; }

export function forgetLocalCapture(_name: string) {}

export function hasStoppedCapture(_name: string) { return false; }
export async function restoreStoppedCapture(_name: string): Promise<void> { throw new Error('Recording changed.'); }
