export const recordingMarkerSuffix = '.markers.json';

export type RecordingMarker = { id: string; seconds: number };

export function readRecordingMarkers(raw: string): RecordingMarker[] {
  const value: unknown = JSON.parse(raw);
  if (!Array.isArray(value)) throw new Error('Could not read the saved markers.');
  const ids = new Set<string>();
  return value.map((marker: unknown) => {
    if (typeof marker !== 'object' || marker === null || !('id' in marker) ||
        typeof marker.id !== 'string' || !marker.id || ids.has(marker.id) ||
        !('seconds' in marker) || typeof marker.seconds !== 'number' ||
        !Number.isFinite(marker.seconds) || marker.seconds < 0) {
      throw new Error('Could not read the saved markers.');
    }
    ids.add(marker.id);
    return { id: marker.id, seconds: marker.seconds };
  }).sort((first, second) => first.seconds - second.seconds || first.id.localeCompare(second.id));
}

export function recordingPlayhead(seconds: number, duration?: number) {
  if (!Number.isFinite(seconds)) return 0;
  return Math.max(0, Math.min(seconds, duration && Number.isFinite(duration) && duration > 0 ? duration : seconds));
}
