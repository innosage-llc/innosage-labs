export const recordingSpeeds = [0.75, 1, 1.25, 1.5, 2] as const;
export type RecordingSpeed = typeof recordingSpeeds[number];

export function useRecordingWaveform(_uri?: string): readonly number[] | undefined {
  return undefined;
}
