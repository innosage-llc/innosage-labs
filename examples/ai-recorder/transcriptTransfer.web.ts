import type { File as RecordingFile } from './recorderFiles.web';
import type { TransferOutcome } from './transcriptTransfer';

export async function readTranscriptSidecar(file: RecordingFile) {
  return file.exists ? file.text() : undefined;
}
export async function transferTranscript(filename: string, markdown: string, save: boolean): Promise<TransferOutcome> {
  const blob = new globalThis.File([markdown], filename, { type: 'text/markdown' });
  if (!save && navigator.canShare?.({ files: [blob] })) {
    try { await navigator.share({ files: [blob] }); return 'dismissed'; }
    catch (error) { if (error instanceof DOMException && error.name === 'AbortError') return 'cancelled'; throw error; }
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url; link.download = filename;
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  return 'saved';
}
