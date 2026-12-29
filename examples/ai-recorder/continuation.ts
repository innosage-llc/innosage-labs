/** A take's wall clock is for display only. The playback clock counts media. */
export type Take = { id: string; recordedAt: number; durationMs: number; hasAudio?: boolean };
export type Timeline = { mode: 'audio' | 'camera' | 'screen-camera'; takes: Take[] };
export type Boundary = Take & { startMs: number; endMs: number };

export function boundaries({ takes }: Timeline): Boundary[] {
  if (!Array.isArray(takes) || !takes.length) throw new Error('No recording.');
  const ids = new Set<string>();
  let cursor = 0;
  return takes.map(take => {
    if (!/^[A-Za-z0-9_-]+\.(m4a|mp4|mov|webm|ogg)$/.test(take.id) || ids.has(take.id)
      || !Number.isSafeInteger(take.durationMs) || take.durationMs <= 0
      || !Number.isSafeInteger(take.recordedAt) || take.recordedAt <= 0) throw new Error('Invalid session.');
    ids.add(take.id);
    const startMs = cursor;
    cursor += take.durationMs;
    if (!Number.isSafeInteger(cursor)) throw new Error('Invalid duration.');
    return { ...take, startMs, endMs: cursor };
  });
}

export function appendTake(current: Timeline, expectedLast: string, mode: Timeline['mode'], take: Take): Timeline {
  if (mode !== current.mode) throw new Error('Use the original recording mode.');
  if (current.takes.some(item => item.id === take.id)) return current;
  if (current.takes.at(-1)?.id !== expectedLast) throw new Error('Recording changed. Reopen the recording.');
  const next = { mode, takes: [...current.takes, take] };
  boundaries(next);
  return next;
}

export function totalMs(timeline: Timeline) {
  return boundaries(timeline).at(-1)!.endMs;
}
