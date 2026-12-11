import type { ReactNode } from 'react';
import type { CapturePhase } from './navigation';
import type { CaptureInterlock } from './interviewCaptureGuard';

export type InterviewVideoControls = {
  selected: boolean;
  phase: CapturePhase;
  durationMillis: number;
  recordDisabled: boolean;
  options: ReactNode;
  readyAccessory: ReactNode;
  savedAccessory: ReactNode;
  pressRecord: () => void;
  leave: () => void;
};

// The option is only shipped in the gated local Android verification build.
export function useInterviewVideo(_enabled: boolean, _beforeStart: () => void, _interlock: CaptureInterlock): InterviewVideoControls | undefined {
  return undefined;
}
