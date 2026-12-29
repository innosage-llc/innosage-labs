import type { Directory, File } from 'expo-file-system';

export function recordingDeletionPending(_recording: File): boolean {
  return false;
}

export async function deleteLocalRecording(_recording: File, _recordings: Directory, _label?: string,
  _removeSessions?: (owner: string) => Promise<void>): Promise<void> {
  throw new Error('Recording deletion is unavailable on this platform.');
}

export async function deleteLocalVideoData(_id: string): Promise<void> {
  throw new Error('Video deletion is unavailable on this platform.');
}

export async function recoverRecordingDeletions(_recordings: Directory,
  _removeSessions?: (owner: string) => Promise<void>): Promise<void> {}
