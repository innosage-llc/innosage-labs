import { meetingCaptureSupported } from '../meetingCapture.web';
import type { CapturePhase } from './navigation';
import { RecordingTransport } from './RecordingTransport';

/** Same 96-unit circular transport geometry; enables meeting audio capture on supported browsers. */
export function RecordControl({
  phase,
  onPress,
  unavailable = false,
}: {
  phase: CapturePhase;
  onPress?: () => void;
  unavailable?: boolean;
}) {
  const supported = meetingCaptureSupported();
  const blocked = !supported || (unavailable && phase === 'idle');
  return (
    <RecordingTransport
      phase={phase}
      onPress={blocked ? undefined : onPress}
      unavailable={blocked}
    />
  );
}
