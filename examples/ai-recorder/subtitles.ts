export interface SubtitleCue {
  startMs: number;
  endMs: number;
  text: string;
}

function timestamp(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const hhmmss = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  return hhmmss.map(value => String(value).padStart(2, '0')).join(':') +
    ',' + String(ms % 1000).padStart(3, '0');
}

/** Preserve measured intervals, including gaps. A blank line separates SRT records. */
export function serializeSubtitles(cues: readonly SubtitleCue[], offsetMs = 0): string {
  if (!cues.length || !Number.isSafeInteger(offsetMs)) throw new Error('No usable subtitle timing.');
  let previous = -1;
  return cues.map(({ startMs, endMs, text }, index) => {
    const start = Math.max(0, startMs + offsetMs);
    const end = endMs + offsetMs;
    if (!Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs) || startMs < 0 ||
        startMs < previous || !Number.isSafeInteger(end) || end <= start || !text.trim()) {
      throw new Error('Invalid subtitle timing or text.');
    }
    previous = startMs;
    const body = text.trim().replace(/\r\n?/g, '\n').replace(/\n(?:[ \t]*\n)+/g, '\n');
    return [index + 1, timestamp(start) + ' --> ' + timestamp(end), body, ''].join('\n');
  }).join('\n');
}
