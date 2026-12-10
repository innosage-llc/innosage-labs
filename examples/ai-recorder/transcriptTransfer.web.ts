import type { File as RecordingFile } from './recorderFiles.web';
import type { TransferOutcome } from './transcriptTransfer';

export async function readTranscriptSidecar(file: RecordingFile) {
  return file.textIfPresent();
}

export function transcriptMarkdownFile(filename: string, markdown: string) {
  return new File([markdown], filename, { type: filename.endsWith('.srt') ? 'application/x-subrip' : 'text/markdown' });
}

export function canShareTranscriptFile(file: File) {
  try {
    return typeof navigator.share === 'function' && navigator.canShare?.({ files: [file] }) === true;
  } catch {
    return false;
  }
}

export async function shareTranscriptFile(file: File): Promise<'dismissed' | 'cancelled'> {
  try {
    await navigator.share({ files: [file] });
    return 'dismissed';
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return 'cancelled';
    throw error;
  }
}

export function downloadTranscriptFile(file: File) {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
}

export async function transferTranscript(filename: string, markdown: string, save: boolean): Promise<TransferOutcome> {
  const file = transcriptMarkdownFile(filename, markdown);
  if (!save && canShareTranscriptFile(file)) return shareTranscriptFile(file);
  downloadTranscriptFile(file);
  return 'saved';
}
