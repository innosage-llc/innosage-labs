import { requireNativeModule } from 'expo';
import type { File } from 'expo-file-system';
import type { TransferOutcome } from './transcriptTransfer';

type NativeTransfer = {
  readSidecar(name: string): Promise<string | null>;
  exportMarkdown(filename: string, markdown: string, save: boolean, recordingName: string): Promise<TransferOutcome>;
  forgetSnapshots(recordingName: string): Promise<void>;
  pruneSnapshots(): Promise<void>;
};

const transfer = () => requireNativeModule<NativeTransfer>('RecorderTranscriptExport');

export async function readTranscriptSidecar(file: File) {
  return (await transfer().readSidecar(file.name)) ?? undefined;
}

export function transferTranscript(filename: string, markdown: string, save: boolean, recordingName?: string) {
  if (!recordingName) throw new Error('The recording is unavailable.');
  return transfer().exportMarkdown(filename, markdown, save, recordingName);
}

export function forgetLocalTranscriptShares(recordingName: string) {
  return transfer().forgetSnapshots(recordingName);
}

export function pruneTranscriptShareCache() {
  void transfer().pruneSnapshots().catch(() => { /* A later launch or export retries stale cache cleanup. */ });
}
