type Word = { timestamp: string; start: number; speaker: string; text: string };

/** Keep speaker identity attached to its source row while restoring punctuation and spacing. */
export function structuredSpeakerTranscript(original: string, attributed: string) {
  const words: Word[] = [];
  for (const line of attributed.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const match = /^\[(\d+:\d{2}\.\d{3})\] (Speaker [1-8]|Unknown speaker): (.*)$/.exec(line);
    if (!match) return;
    const [minutes, seconds] = match[1].split(':').map(Number);
    words.push({ timestamp: match[1], start: Math.round(minutes * 60_000 + seconds * 1000), speaker: match[2], text: match[3] });
  }
  if (!words.length) return;
  const sourceRows = { readable: attributed, turns: words };
  const body = original.replace(/^\[((?:\d+:)?\d{2}:\d{2}(?:\.\d{1,3})?) - ((?:\d+:)?\d{2}:\d{2}(?:\.\d{1,3})?)\]\s*/gm, '').trimEnd();
  const decoration = (char: string) => /[\s\p{P}]/u.test(char);
  const letters = (text: string) => Array.from(text).filter(char => !decoration(char)).join('');
  if (letters(words.map(word => word.text).join('')) !== letters(body)) return sourceRows;

  const chars = Array.from(body);
  const paragraphs: (Word & { lastStart: number })[] = [];
  let cursor = 0;
  for (const word of words) {
    const expected = Array.from(letters(word.text));
    if (!expected.length) continue;
    const begin = cursor;
    for (const char of expected) {
      while (cursor < chars.length && decoration(chars[cursor])) cursor++;
      if (chars[cursor] !== char) return sourceRows;
      cursor++;
    }
    while (cursor < chars.length && decoration(chars[cursor])) cursor++;
    const fragment = chars.slice(begin, cursor).join('');
    const previous = paragraphs.at(-1);
    // Match Draft's readable bounds. Legacy rows retain only word start times,
    // so pause detection conservatively uses the gap between those starts.
    if (previous && previous.speaker === word.speaker && word.start >= previous.lastStart &&
        word.start - previous.lastStart <= 1000 && word.start - previous.start <= 10_000 &&
        previous.text.length + fragment.length <= 160) {
      previous.text += fragment;
      previous.lastStart = word.start;
    } else {
      paragraphs.push({ ...word, text: fragment, lastStart: word.start });
    }
  }
  if (cursor !== chars.length || !paragraphs.length) return sourceRows;
  const turns = paragraphs.map(row => ({ ...row, text: row.text.trim() }));
  return { turns, readable: turns.map(row => `[${row.timestamp}] ${row.speaker}: ${row.text}`).join('\n\n') };
}

export function readableSpeakerTranscript(original: string, attributed?: string): string {
  return attributed ? structuredSpeakerTranscript(original, attributed)?.readable ?? attributed : original;
}

/** Read only paired service annotations. The first numbered voice is already a complete result. */
export function formatServiceSpeakers(value: unknown): string | undefined {
  if (!value || typeof value !== 'object') return;
  const payload = value as Record<string, unknown>;
  const { segments, annotations, duration_ms: duration } = payload;
  if (payload.schema_version !== 'draft-speaker-attribution/v1' || payload.requested !== true || payload.status !== 'completed' ||
      typeof duration !== 'number' || !Number.isSafeInteger(duration) || duration <= 0 ||
      !Array.isArray(segments) || !Array.isArray(annotations) || segments.length !== annotations.length ||
      segments.length === 0 || segments.length > 100_000) return;
  const lines: string[] = [];
  let numbered = false;
  for (const [i, segment] of segments.entries()) {
    const annotation = annotations[i];
    if (!segment || !annotation || annotation.index !== i || typeof segment.text !== 'string' ||
        !Number.isSafeInteger(segment.start_ms) || !Number.isSafeInteger(segment.end_ms) ||
        segment.start_ms < 0 || segment.end_ms < segment.start_ms || segment.end_ms > duration) return;
    const speaker = annotation.speaker;
    const known = typeof speaker === 'string' && /^SPEAKER_0[1-8]$/.test(speaker);
    if (known ? annotation.reason !== 'unique_full_coverage' : speaker !== 'SPEAKER_UNKNOWN') return;
    const label = known ? 'Speaker ' + Number(speaker.slice(-2)) : 'Unknown speaker';
    const start = segment.start_ms;
    const time = Math.floor(start / 60000).toString().padStart(2, '0') + ':' +
      ((start % 60000) / 1000).toFixed(3).padStart(6, '0');
    const text = segment.text.replace(/[\r\n]+/g, ' ').trim();
    if (known && text) numbered = true;
    lines.push(`[${time}] ${label}: ${text}`);
  }
  return numbered ? lines.join('\n') : undefined;
}
