export type SubtitleVideoTiming = {
  offsetMs: number;
  durationMs?: number;
};

export function parseSubtitleVideoTiming(value: string): SubtitleVideoTiming {
  // Older native imports stored only the audio offset in the same sidecar.
  if (/^-?\d+$/.test(value) && Number.isSafeInteger(Number(value))) return { offsetMs: Number(value) };
  const timing: Partial<SubtitleVideoTiming> | null = JSON.parse(value);
  if (!timing || typeof timing.offsetMs !== 'number' || !Number.isSafeInteger(timing.offsetMs) ||
      (timing.durationMs !== undefined && (!Number.isSafeInteger(timing.durationMs) || timing.durationMs <= 0))) {
    throw new Error('Invalid movie timing.');
  }
  return { offsetMs: timing.offsetMs, durationMs: timing.durationMs };
}
