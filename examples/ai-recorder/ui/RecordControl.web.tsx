import { meetingCaptureSupported } from '../meetingCapture.web';
import type { CapturePhase } from './navigation';
import { RecordingTransport } from './RecordingTransport';

/** Same 96-unit circular transport geometry; enables meeting audio capture on supported browsers. */
export function RecordControl({ phase, onPress }: { phase: CapturePhase; onPress: () => void }) {
  const supported = meetingCaptureSupported();
  return (
    <RecordingTransport
      phase={phase}
      onPress={supported ? onPress : undefined}
      unavailable={!supported}
    />
  );
}
