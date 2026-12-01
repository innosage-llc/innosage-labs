import { Host } from '@expo/ui';
import { Slider } from '@expo/ui/swift-ui';
import { accessibilityLabel, disabled, frame } from '@expo/ui/swift-ui/modifiers';
import type { PlaybackSeekProps } from './PlaybackSeek.types';
export function PlaybackSeek({ enabled, label, onValueChangeFinished, ...props }: PlaybackSeekProps) {
  return <Host matchContents={{ vertical: true }} style={{ width: '100%' }}><Slider {...props} min={0}
    onEditingChanged={editing => { if (!editing) onValueChangeFinished(); }}
    modifiers={[frame({ minHeight: 44 }), disabled(!enabled), accessibilityLabel(label)]} /></Host>;
}
