import { requireNativeModule } from 'expo';
import { renderAndroidEdit, type Editor } from './androidEditPackets';
import type { AudioStage, SubtitleMedia } from './subtitleVideo';

export function renderNativeEdit(media: SubtitleMedia, _sourceUri: string, target: string,
  stage: AudioStage, signal: AbortSignal) {
  return renderAndroidEdit(media, target, stage, signal, () => requireNativeModule<Editor>('RecorderMediaProbe'));
}
