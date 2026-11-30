import { File, Directory, Paths } from 'expo-file-system';
import { randomUUID } from 'expo-crypto';
import { shareAsync } from 'expo-sharing';
import type { TransferOutcome } from './transcriptTransfer';

export function readTranscriptSidecar(file: File) {
  return file.exists ? file.text() : undefined;
}

export async function transferTranscript(filename: string, markdown: string, _save: boolean): Promise<TransferOutcome> {
  if (!filename.endsWith('.md') || /[/\\]/.test(filename)) throw new Error('Invalid transcript filename.');
  const dir = new Directory(Paths.cache, 'transcript-' + randomUUID());
  dir.create();
  try {
    const file = new File(dir, filename);
    await file.write(markdown);
    await shareAsync(file.uri, { UTI: 'net.daringfireball.markdown' });
    return 'dismissed';
  } finally { dir.delete(); }
}
