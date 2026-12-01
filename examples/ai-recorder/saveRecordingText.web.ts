import type { File } from './recorderFiles.web';

export function saveRecordingText(file: File, text: string) {
  return file.write(text);
}
