import { requireNativeModule } from 'expo';
import { readMovieTimeline } from './subtitleMovieTimeline';
import { AudioStorageError, type AudioStage, type SubtitleMedia } from './subtitleVideo';
import type { ExtractedAudio } from './libraryImport';

type Renderer = {
  renderEditedAudio(source: string, target: string, start: number, end: number):
    Promise<{ bytes: number } | { error: 'storage' | 'timeline' | 'noAudio' | 'format' }>;
  cancelEditedAudio(target: string): void;
};
const timeline = 'This video uses an unsupported audio edit timeline.';

// Files only. A movie edit can start or end *inside* an AAC access unit.
// Never send an entire trimmed packet, even if a second edit would hide it.
export async function renderNativeEdit(media: SubtitleMedia, sourceUri: string, targetUri: string,
  stage: AudioStage, signal: AbortSignal): Promise<ExtractedAudio | undefined> {
  const { audioBounds, durationMs, fragmented } = await readMovieTimeline((start, end) => {
    signal.throwIfAborted();
    return media.read(start, end);
  }, media.size);
  if (!audioBounds) return; // Preserve the ordinary packet-copy / fragmented path.
  const { start, end } = audioBounds;
  if (fragmented || !durationMs || end > durationMs / 1000 + 0.0005) throw new Error(timeline);

  const renderer = requireNativeModule<Renderer>('RecorderMediaProbe');
  const cancel = () => renderer.cancelEditedAudio(targetUri);
  signal.throwIfAborted();
  signal.addEventListener('abort', cancel);
  try {
    const result = await renderer.renderEditedAudio(sourceUri, targetUri, start, end);
    signal.throwIfAborted();
    if ('error' in result) {
      if (result.error === 'storage') throw new AudioStorageError();
      if (result.error === 'noAudio') throw new Error('This video has no audio track.');
      if (result.error === 'format') throw new Error('Choose an MP4 or MOV with one AAC audio track.');
      throw new Error(timeline);
    }
    try { await stage.finish(result.bytes); } catch { throw new AudioStorageError(); }
    return { offsetMs: Math.round(start * 1000), durationMs };
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}
