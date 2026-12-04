import type { CSSProperties } from 'react';
import type { PlaybackSeekProps } from './PlaybackSeek.types';
export function PlaybackSeek({ value, max, enabled, onValueChange, onValueChangeFinished, label }: PlaybackSeekProps) {
  // The Expo web slider does not expose an accessible name or a palette override.
  return <input className="recorder-playback-range" type="range" value={value} min={0} max={max} step="any"
    aria-label={label} disabled={!enabled} style={{ '--recorder-progress': `${Math.max(0, Math.min(100, value / max * 100))}%` } as CSSProperties}
    onChange={event => { onValueChange(event.currentTarget.valueAsNumber); onValueChangeFinished(); }} />;
}
