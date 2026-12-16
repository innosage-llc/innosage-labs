import { useRef } from 'react';
import { View, type GestureResponderEvent } from 'react-native';
import { Host } from '@expo/ui';
import { Slider } from '@expo/ui/swift-ui';
import { accessibilityHidden, accessibilityLabel, disabled, frame, opacity, tint } from '@expo/ui/swift-ui/modifiers';
import { recordingPlayhead } from './recordingMarkers';
import { formatRecordingTime } from './ui/recording-display';
import type { PlaybackSeekProps } from './PlaybackSeek.types';

export function PlaybackSeek({ enabled, label, onValueChangeFinished, waveform, video, useRecordingPalette, ...props }: PlaybackSeekProps) {
  const width = useRef(0);
  const detail = useRecordingPalette || video;
  const slider = <Host matchContents={{ vertical: true }} style={{ width: '100%' }}><Slider {...props} min={0}
    onEditingChanged={editing => { if (!editing) onValueChangeFinished(); }}
    modifiers={[frame({ minHeight: 44 }), disabled(!enabled),
      detail ? accessibilityHidden(true) : accessibilityLabel(label),
      ...(waveform ? [opacity(0.03)] : []), ...(video ? [tint('#FFFFFF')] : [])]} /></Host>;
  if (!detail) return slider;

  // The native slider's visual track is shorter than the recording player's touch area.
  function scrub(event: GestureResponderEvent) {
    const range = width.current - 12;
    if (range > 0) props.onValueChange(recordingPlayhead((event.nativeEvent.locationX - 6) / range * props.max, props.max));
  }
  return <View accessible accessibilityRole="adjustable" accessibilityLabel={label}
    accessibilityState={{ disabled: !enabled }}
    accessibilityValue={{ text: `${formatRecordingTime(props.value)} of ${formatRecordingTime(Math.round(props.max))}` }}
    accessibilityActions={enabled ? [{ name: 'increment' }, { name: 'decrement' }] : []}
    onAccessibilityAction={({ nativeEvent: { actionName } }) => {
      if (!enabled || !['increment', 'decrement'].includes(actionName)) return;
      const step = Math.max(1, props.max * 0.05) * (actionName === 'increment' ? 1 : -1);
      props.onValueChange(recordingPlayhead(props.value + step, props.max));
      onValueChangeFinished();
    }}
    onLayout={event => { width.current = event.nativeEvent.layout.width; }}
    onStartShouldSetResponder={() => enabled} onResponderGrant={scrub} onResponderMove={scrub}
    onResponderRelease={onValueChangeFinished} onResponderTerminate={onValueChangeFinished}
    style={{ width: '100%', minHeight: 44, justifyContent: 'center' }}>
    <View pointerEvents="none" aria-hidden>{slider}</View>
  </View>;
}
