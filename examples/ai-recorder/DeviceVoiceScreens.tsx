import type { SpeakerResult } from './transcriptCompletion';
import type { ReactNode } from 'react';
import type { RecordingSummary } from './ui/recording-display';
import type { ProOperation } from './ProClient';

export function DeviceVoiceSettings(_props: { recordings: readonly RecordingSummary[]; busy: boolean; onOpen?: () => void }) { return null; }
export function DeviceVoiceReader({ children }: {
  operation?: ProOperation; restoring: boolean; recordingName: string; uri: string; speakers?: SpeakerResult; original: string; hasSavedEdit: boolean; children: ReactNode;
  renderTimestamp?: (start?: string, end?: string) => ReactNode;
  pauseRecording?: () => void;
}) { return children; }
