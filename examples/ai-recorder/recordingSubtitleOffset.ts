import { File } from './recorderFiles';
export async function recordingSubtitleOffset(recording: File) {
  const sidecar = new File(recording.parentDirectory, recording.name + '.subtitle-offset-ms');
  if (!sidecar.exists) return 0;
  const value = await sidecar.text();
  if (!/^-?\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error('Invalid movie timing.');
  return Number(value);
}
