import type { SubtitleVideoTiming } from './subtitleVideoTiming.ts';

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
export type SubtitleRange = { startMs: number; endMs: number };

export function serializeSubtitles(cues: readonly SubtitleCue[], video?: SubtitleVideoTiming, range?: SubtitleRange): string {
  const offsetMs = video?.offsetMs ?? 0;
  const durationMs = video?.durationMs;
  const movieEnd = durationMs !== undefined && Number.isSafeInteger(durationMs) && durationMs > 0
    ? durationMs : Infinity;
  if (range && (!Number.isSafeInteger(range.startMs) || !Number.isSafeInteger(range.endMs)
      || range.startMs < 0 || range.endMs <= range.startMs || range.endMs > movieEnd)) throw new Error('Invalid session timing.');
  if (!cues.length || !Number.isSafeInteger(offsetMs)) throw new Error('No usable subtitle timing.');
  let previous = -1;
  let latestEnd = 0;
  const visibleCues: SubtitleCue[] = [];
  for (const { startMs, endMs, text } of cues) {
    const start = Math.max(range?.startMs ?? 0, startMs + offsetMs);
    const shiftedEnd = endMs + offsetMs;
    if (!Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs) || startMs < 0 ||
        startMs < previous || !Number.isSafeInteger(shiftedEnd) || endMs < startMs || !text.trim()) {
      throw new Error('Invalid subtitle timing or text.');
    }
    previous = startMs;
    const end = Math.min(shiftedEnd, range?.endMs ?? movieEnd);
    if (end <= start) continue;
    const body = text.trim().replace(/\r\n?/g, '\n').replace(/\n(?:[ \t]*\n)+/g, '\n');
    visibleCues.push({ startMs: start, endMs: end, text: body });
    latestEnd = Math.max(latestEnd, end);
  }
  if (!visibleCues.length) throw new Error('No usable subtitle timing.');

  // An empty SRT cue is discarded by parsers. Retain the movie boundaries
  // with a zero-width character so silent time is included in the cue span.
  const firstStart = visibleCues[0].startMs;
  if (video && firstStart > 0) visibleCues.unshift({ startMs: 0, endMs: firstStart, text: '\u200B' });
  if (movieEnd !== Infinity && movieEnd > latestEnd) {
    visibleCues.push({ startMs: latestEnd, endMs: movieEnd, text: '\u200B' });
  }
  return visibleCues.map(({ startMs, endMs, text }, index) =>
    [index + 1, timestamp(startMs) + ' --> ' + timestamp(endMs), text, ''].join('\n')).join('\n');
}
