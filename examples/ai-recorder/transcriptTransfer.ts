import type { File } from 'expo-file-system';

export async function readTranscriptSidecar(file: File) {
  return file.exists ? file.text() : undefined;
}

export type TransferOutcome = 'saved' | 'cancelled' | 'dismissed' | 'occupied' | 'incomplete';

export async function transferTranscript(_filename: string, _markdown: string, _save: boolean, _recordingName?: string): Promise<TransferOutcome> {
  throw new Error('Markdown transfer requires Android.');
}

// This platform creates no private Markdown share attachment.
export function pruneTranscriptShareCache() {}

export async function forgetLocalTranscriptShares(_recordingName: string) {}
