export type VoiceWindow = { speaker: string; startMs: number; endMs: number };
export type LocalMatchPlan = { audioSha256: string; windows: VoiceWindow[] };
const speaker = /^SPEAKER_0[1-8]$/;
const digest = /^[a-f0-9]{64}$/;
const maxDuration = 4 * 60 * 60 * 1000;

export function validVoiceBounds(startMs: number, endMs: number) {
  return Number.isSafeInteger(startMs) && Number.isSafeInteger(endMs) && startMs >= 0 &&
    endMs <= maxDuration && endMs - startMs >= 2000 && endMs - startMs <= 5000;
}

export function parseLocalMatchPlan(value: unknown): LocalMatchPlan | undefined {
  if (!value || typeof value !== 'object') return;
  const { audioSha256, windows } = value as LocalMatchPlan;
  if (typeof audioSha256 !== 'string' || !digest.test(audioSha256) || !Array.isArray(windows) ||
      windows.length < 1 || windows.length > 16) return;
  const counts = new Map<string, number>();
  let previousEnd = 0;
  for (const w of windows) {
    if (!w || typeof w.speaker !== 'string' || !speaker.test(w.speaker) || w.startMs < previousEnd || !validVoiceBounds(w.startMs, w.endMs)) return;
    const count = (counts.get(w.speaker) ?? 0) + 1;
    if (count > 2) return;
    counts.set(w.speaker, count);
    previousEnd = w.endMs;
  }
  return { audioSha256, windows: windows.map(({ speaker, startMs, endMs }) => ({ speaker, startMs, endMs })) };
}

/** Keep real bounds from the authenticated numbered result before service cleanup. Never infer an end from display text. */
export function localMatchPlan(payload: {
  schema_version?: string; status?: string; duration_ms?: number;
  segments?: { start_ms: number; end_ms: number }[];
  annotations?: { index: number; speaker: string; reason: string }[];
}, audioSha256: string): LocalMatchPlan | undefined {
  const { segments, annotations, duration_ms: duration } = payload;
  if (payload.schema_version !== 'draft-speaker-attribution/v1' || payload.status !== 'completed' ||
      !Number.isSafeInteger(duration) || duration! <= 0 || duration! > maxDuration ||
      !Array.isArray(segments) || segments.length > 100_000 || annotations?.length !== segments.length) return;
  // Segment indices follow transcript order. Some valid service responses return acoustic time out of order.
  const ordered: { startMs: number; endMs: number; speaker?: string }[] = [];
  for (const [i, row] of segments.entries()) {
    const annotation = annotations[i];
    if (!row || !annotation || annotation.index !== i || !Number.isSafeInteger(row.start_ms) ||
        !Number.isSafeInteger(row.end_ms) || row.start_ms < 0 || row.end_ms < row.start_ms ||
        row.end_ms > duration!) return;
    ordered.push({ startMs: row.start_ms, endMs: row.end_ms,
      speaker: annotation.reason === 'unique_full_coverage' && speaker.test(annotation.speaker) ? annotation.speaker : undefined });
  }
  ordered.sort((left, right) => left.startMs - right.startMs || left.endMs - right.endMs);
  // Consecutive overlapping rows for the same confirmed speaker describe one interval.
  // Keep other speaker and unknown rows for the conflict check below.
  const intervals: typeof ordered = [];
  for (const row of ordered) {
    const last = intervals.at(-1);
    if (row.speaker && last?.speaker === row.speaker && row.startMs < last.endMs)
      last.endMs = Math.max(last.endMs, row.endMs);
    else intervals.push(row);
  }
  const spans: VoiceWindow[] = [];
  let priorEnd = 0;
  let adjacentSpeaker: string | undefined;
  for (const [i, row] of intervals.entries()) {
    const overlaps = row.startMs < priorEnd || (intervals[i + 1]?.startMs ?? Infinity) < row.endMs;
    priorEnd = Math.max(priorEnd, row.endMs);
    if (overlaps || !row.speaker) {
      adjacentSpeaker = undefined;
      continue;
    }
    // A text timestamp can interrupt a span, but cannot supply audio bounds.
    if (row.startMs === row.endMs) {
      if (row.speaker !== adjacentSpeaker) adjacentSpeaker = undefined;
      continue;
    }
    const previous = spans.at(-1);
    // The ordinary sidecar often times individual words. Admit a brief pause within a continuous speaker run.
    if (adjacentSpeaker === row.speaker && previous?.speaker === row.speaker && row.startMs - previous.endMs <= 250)
      previous.endMs = row.endMs;
    else spans.push({ speaker: row.speaker, startMs: row.startMs, endMs: row.endMs });
    adjacentSpeaker = row.speaker;
  }
  const windows: VoiceWindow[] = [];
  for (const id of new Set(spans.map(w => w.speaker))) {
    const longest = spans.filter(w => w.speaker === id && w.endMs - w.startMs >= 2_000)
      .sort((a, b) => (b.endMs - b.startMs) - (a.endMs - a.startMs) || a.startMs - b.startMs);
    for (const w of longest.slice(0, 2)) windows.push({ ...w, endMs: Math.min(w.endMs, w.startMs + 5_000) });
  }
  return parseLocalMatchPlan({ audioSha256, windows: windows.sort((a, b) => a.startMs - b.startMs) });
}
