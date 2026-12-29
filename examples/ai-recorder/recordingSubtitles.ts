import { serializeSubtitles, type SubtitleCue, type SubtitleRange } from './subtitles.ts';
import type { SubtitleVideoTiming } from './subtitleVideoTiming.ts';

const range = /^\[((?:\d+:)?\d\d:[0-5]\d(?:\.\d{1,3})?) - ((?:\d+:)?\d\d:[0-5]\d(?:\.\d{1,3})?)\]\s*(.*)$/;

function milliseconds(stamp: string) {
  const parts = stamp.split(':').map(Number);
  if (parts.length === 3 && parts[1] >= 60) throw new Error('Invalid source timestamp.');
  return Math.round(parts.reduce((seconds, part) => seconds * 60 + part, 0) * 1000);
}

/** Read the immutable, locally committed service transcript. Edited prose has no timing authority. */
export function recordingSubtitles(original: string, video?: SubtitleVideoTiming, session?: SubtitleRange) {
  const cues: SubtitleCue[] = [];
  for (const line of original.split(/\r?\n/)) {
    const match = range.exec(line);
    if (match) {
      cues.push({ startMs: milliseconds(match[1]), endMs: milliseconds(match[2]), text: match[3] });
    } else if (line.trim()) {
      const last = cues.at(-1);
      if (!last || /^\[\d+:/.test(line)) throw new Error('This transcript needs timed speech.');
      last.text += '\n' + line;
    }
  }
  return serializeSubtitles(cues, video, session);
}

export function canExportRecordingSubtitles(original: string) {
  try { recordingSubtitles(original); return true; }
  catch { return false; }
}
