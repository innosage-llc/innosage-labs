import type { CapturePhase } from './navigation';
import { RecordingTransport } from './RecordingTransport';

/** Same 96-unit circular transport geometry in neutral disabled tones; native capture is absent on web.
 * This is the normal product home, not a separate smoke-test screen.
 */
export function RecordControl({ phase }: { phase: CapturePhase; onPress: () => void }) {
  return <RecordingTransport phase={phase} unavailable />;
}
