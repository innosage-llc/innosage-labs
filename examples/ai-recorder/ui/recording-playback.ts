import { useEffect, useState } from 'react';
import { requireOptionalNativeModule } from 'expo-modules-core';

export const recordingSpeeds = [0.75, 1, 1.25, 1.5, 2] as const;
export type RecordingSpeed = typeof recordingSpeeds[number];

const bins = 52;
const cached = new Map<string, readonly number[]>();

export function useRecordingWaveform(uri?: string) {
  const [waveform, setWaveform] = useState<{ uri: string; peaks: readonly number[] }>();
  useEffect(() => {
    if (!uri) return;
    let active = true;
    const previous = cached.get(uri);
    if (previous) {
      setWaveform({ uri, peaks: previous });
      return;
    }
    const module = requireOptionalNativeModule<{ waveformPeaks(uri: string, count: number): Promise<number[]> }>('RecorderMediaProbe');
    if (module?.waveformPeaks) {
      void module.waveformPeaks(uri, bins).then(peaks => {
        if (peaks.length !== bins || peaks.some(value => !Number.isFinite(value) || value < 0 || value > 1)) return;
        if (cached.size >= 12) cached.delete(cached.keys().next().value!);
        cached.set(uri, peaks);
        if (active) setWaveform({ uri, peaks });
      }).catch(() => { /* The ordinary seek control remains available. */ });
    }
    return () => { active = false; };
  }, [uri]);
  return waveform?.uri === uri ? waveform?.peaks : undefined;
}
