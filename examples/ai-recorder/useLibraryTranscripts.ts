const empty = new Set<string>();

export function useLibraryTranscripts(
  _visibleUris: readonly string[], _recordings: readonly { uri: string }[], _active: boolean,
): ReadonlySet<string> {
  return empty;
}
