import { useEffect, useMemo, useState } from 'react';
import { File } from 'expo-file-system';
import { readRecordingDocumentActions } from './savedRecordingDocuments';
import { updateTranscriptBadges } from './ui/recording-display';

export function useLibraryTranscripts(
  visibleUris: readonly string[], recordings: readonly { uri: string }[], active: boolean,
): ReadonlySet<string> {
  const [saved, setSaved] = useState<ReadonlySet<string>>(() => new Set());
  const recordingUris = useMemo(() => new Set(recordings.map(item => item.uri)), [recordings]);
  useEffect(() => {
    if (!active) return;
    let current = true;
    async function refresh() {
      const results = await Promise.all(visibleUris.map(async (uri): Promise<[string, boolean]> => {
        try {
          // Unfinished jobs and temporary writes do not qualify as saved documents.
          if (!new File(uri + '.original.txt').exists && !new File(uri + '.revision.txt').exists) return [uri, false];
          const actions = await readRecordingDocumentActions(new File(uri), false);
          return [uri, actions.transcript === 'Open transcript'];
        } catch {
          return [uri, false];
        }
      }));
      if (current) setSaved(previous => updateTranscriptBadges(previous, recordingUris, new Map(results)));
    }
    void refresh();
    return () => { current = false; };
  }, [visibleUris, recordingUris, active]);
  return saved;
}
