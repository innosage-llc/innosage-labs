import type { AudioStage, SubtitleMedia } from './subtitleVideo';
import type { ExtractedAudio } from './libraryImport';

// Platforms without an edit renderer keep the original packet-only picker.
// Camera recordings and ordinary audio files never enter this hook.
export async function renderNativeEdit(_media: SubtitleMedia, _sourceUri: string, _targetUri: string,
  _stage: AudioStage, _signal: AbortSignal): Promise<ExtractedAudio | undefined> {
  return undefined;
}
