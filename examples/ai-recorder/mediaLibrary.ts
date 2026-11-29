import { Directory, File, FileMode, Paths } from 'expo-file-system';
import { getDocumentAsync } from 'expo-document-picker';
import { requireNativeModule } from 'expo';
import type { ImportSelection } from './libraryImport';

const recordings = new Directory(Paths.document, 'recordings');
const imports = new Directory(Paths.document, '.recorder-imports');

// Native Recorder sources are managed by the platform file adapter.
export async function verifyTranscriptionMedia(_file: File, _signal?: AbortSignal) { return true; }

export function listRecordings() {
  if (!recordings.exists) return [];
  return recordings.list()
    .filter((entry): entry is File => entry instanceof File && entry.name.endsWith('.m4a'))
    .sort((a, b) => Number(b.name.split('-')[1]) - Number(a.name.split('-')[1]));
}

export function playbackSource(file: File) {
  return { uri: file.uri, release: () => {} };
}

export async function pickAudio(): Promise<ImportSelection | undefined> {
  const selection = await getDocumentAsync({ type: '*/*', copyToCacheDirectory: true });
  if (selection.canceled) return;
  const asset = selection.assets[0];
  const cached = new File(asset.uri);
  const mediaProbe = () => requireNativeModule('RecorderMediaProbe');
  let handle: ReturnType<File['open']> | undefined;
  return {
    name: asset.name,
    get size() { return cached.size; },
    async read(offset, length) {
      handle ??= cached.open(FileMode.ReadOnly);
      handle.offset = offset;
      return handle.readBytes(length);
    },
    decodedSamples: () => mediaProbe().decodedSamples(cached.uri),
    async commit(id) {
      recordings.create({ idempotent: true });
      imports.create({ idempotent: true });
      const destination = new File(recordings, id);
      const staged = new File(imports, id + '.pending');
      const stagedLabel = new File(imports, id + '.name');
      const label = new File(recordings, id + '.name');
      if (destination.exists || label.exists || staged.exists || stagedLabel.exists) throw new Error('Recording ID in use');
      // Only the last rename makes the recording visible to listRecordings.
      try {
        await cached.copy(staged);
        if (staged.size !== cached.size) throw new Error('Incomplete recording copy');
        await stagedLabel.write(asset.name);
        await mediaProbe().promoteImport(id);
      } catch (error) {
        try { if (stagedLabel.exists) stagedLabel.delete(); }
        finally { if (staged.exists) staged.delete(); }
        throw error;
      }
    },
    dispose() {
      try { handle?.close(); } finally { if (cached.exists) cached.delete(); }
    },
  };
}
