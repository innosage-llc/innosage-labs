import { useEffect, useState } from 'react';
import { File } from 'expo-file-system';
import { readRecordingDocumentActions } from './savedRecordingDocuments';

export function useLibraryTranscripts(visibleUris: readonly string[], active: boolean): ReadonlySet<string> {
  const [saved, setSaved] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    if (!active) return;
    let current = true;
    async function refresh() {
      const results = await Promise.all(visibleUris.map(async uri => {
        try {
          // Unfinished jobs and temporary writes do not qualify as saved documents.
          if (!new File(uri + '.original.txt').exists && !new File(uri + '.revision.txt').exists) return;
          const actions = await readRecordingDocumentActions(new File(uri), false);
          if (actions.transcript === 'Open transcript') return uri;
        } catch { /* An unavailable document can still be opened for recovery from its recording. */ }
      }));
      if (current) setSaved(new Set(results.filter((uri): uri is string => uri !== undefined)));
    }
    void refresh();
    return () => { current = false; };
  }, [visibleUris, active]);
  return saved;
}
