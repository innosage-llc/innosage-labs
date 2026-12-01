import { Pressable, View } from 'react-native';
import type { CapturePhase } from './navigation';
import { useTheme } from './theme';

export const RECORD_CONTROL_SIZE = 96;
const IDLE_GLYPH_SIZE = 56;
const STOP_GLYPH_SIZE = 50;
const STOP_GLYPH_RADIUS = 5;

const PRESSED_FACE_FILL = {
  light: '#D4D4D4',
  dark: '#3C3C3C',
} as const;

const REST_SHADOW = {
  light: '0 2px 4px 0 rgba(0, 0, 0, 0.13)',
  dark: '0 2px 4px 0 rgba(0, 0, 0, 0.26)',
} as const;

const ACCESSIBLE_LABELS: Record<CapturePhase, string> = {
  idle: 'Start recording',
  starting: 'Starting…',
  recording: 'Stop and save recording',
  saving: 'Saving…',
  importing: 'Start recording',
};

type RecordingTransportProps = {
  phase: CapturePhase;
  onPress?: () => void;
  /** Force neutral disabled presentation when native capture is unavailable (e.g. web). */
  unavailable?: boolean;
};

/**
 * Approved A4 borderless 96x96 circular transport control.
 * Uses Pressable + View geometry so pressed fill and flat shadow removal work live on native
 * within a single accessible button target.
 */
export function RecordingTransport({
  phase,
  onPress,
  unavailable = false,
}: RecordingTransportProps) {
  const { mode, palette } = useTheme();
  const showStopGlyph = !unavailable && (phase === 'recording' || phase === 'saving');
  const disabled = unavailable || (phase !== 'idle' && phase !== 'recording');
  const busy = !unavailable && (phase === 'starting' || phase === 'saving');
  const label = unavailable ? ACCESSIBLE_LABELS.idle : ACCESSIBLE_LABELS[phase];
  const pressedFill = PRESSED_FACE_FILL[mode];
  const restShadow = REST_SHADOW[mode];

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, busy }}
      disabled={disabled}
      onPress={disabled ? undefined : onPress}
      testID="carbon-record-control"
      style={({ pressed }) => {
        const isPressed = !disabled && pressed;
        return {
          width: RECORD_CONTROL_SIZE,
          height: RECORD_CONTROL_SIZE,
          borderRadius: RECORD_CONTROL_SIZE / 2,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: isPressed ? pressedFill : palette.surfaceContainerHigh,
          boxShadow: isPressed || disabled ? undefined : restShadow,
        };
      }}
    >
      <View
        testID="carbon-record-control-glyph"
        pointerEvents="none"
        accessible={false}
        importantForAccessibility="no-hide-descendants"
        style={{
          width: showStopGlyph ? STOP_GLYPH_SIZE : IDLE_GLYPH_SIZE,
          height: showStopGlyph ? STOP_GLYPH_SIZE : IDLE_GLYPH_SIZE,
          borderRadius: showStopGlyph ? STOP_GLYPH_RADIUS : IDLE_GLYPH_SIZE / 2,
          backgroundColor: unavailable ? palette.outline : palette.onLiveContainer,
          opacity: !unavailable && disabled ? 0.55 : 1,
        }}
      />
    </Pressable>
  );
}
