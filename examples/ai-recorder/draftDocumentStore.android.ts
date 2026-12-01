import { CryptoDigestAlgorithm, digestStringAsync } from 'expo-crypto';
import type { File } from 'expo-file-system';
import { requireNativeModule } from 'expo';

import { draftStore, type DraftKind } from './draftDocumentModel';

type NativeStorage = {
  isBundled(): boolean;
  readDocument(pageId: string): Promise<string | null>;
  deleteDocument(pageId: string): Promise<void>;
  writeDocument(pageId: string, contents: string): Promise<void>;
};

export function draftEditorIsBundled() {
  try { return requireNativeModule<NativeStorage>('RecorderDraftEditor').isBundled(); }
  catch { return false; }
}

async function documentId(recording: File, kind: DraftKind) {
  return 'recorder-' + await digestStringAsync(CryptoDigestAlgorithm.SHA256, recording.uri + ':' + kind);
}

export async function forgetDraftDocuments(recording: File) {
  const disk = requireNativeModule<NativeStorage>('RecorderDraftEditor');
  for (const kind of ['transcript', 'summary'] as const) {
    await disk.deleteDocument(await documentId(recording, kind));
  }
}

export async function createDraftDocument(recording: File, kind: DraftKind) {
  const pageId = await documentId(recording, kind);
  const disk = requireNativeModule<NativeStorage>('RecorderDraftEditor');
  return draftStore({pageId, kind}, {
    read: () => disk.readDocument(pageId),
    write: contents => disk.writeDocument(pageId, contents),
  });
}
