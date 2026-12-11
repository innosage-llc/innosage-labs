import { File } from './recorderFiles';
import { parseSubtitleVideoTiming } from './subtitleVideoTiming';

export async function recordingSubtitleTiming(recording: File) {
  const sidecar = new File(recording.parentDirectory, recording.name + '.subtitle-offset-ms');
  if (!sidecar.exists) {
    const label = new File(recording.parentDirectory, recording.name + '.name');
    if (label.exists && /\.(mp4|mov)(?:$| · )/i.test(await label.text())) {
      throw new Error('The saved video timing is unavailable.');
    }
    return;
  }
  const value = await sidecar.text();
  try { return parseSubtitleVideoTiming(value); }
  catch { throw new Error('Invalid movie timing.'); }
}
