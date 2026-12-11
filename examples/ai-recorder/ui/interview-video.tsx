import type { ReactNode } from 'react';
import type { CapturePhase } from './navigation';
import type { CaptureInterlock } from './interviewCaptureGuard';
import type { InterviewVideo } from './interviewLibraryModel';

export type InterviewVideoControls = {
  selected: boolean;
  phase: CapturePhase;
  videos: InterviewVideo[];
  immersive: ReactNode;
  readyAccessory: ReactNode;
  detail: (clip: InterviewVideo, close: () => void,
    prepareAudio?: (clip: InterviewVideo, source: string) => Promise<void>) => ReactNode;
  back: () => void;
  leave: () => void;
};

// The option is only shipped in the gated local Android verification build.
export function useInterviewVideo(_enabled: boolean, _beforeStart: () => void, _interlock: CaptureInterlock,
  _onCommitted: (video: InterviewVideo) => void): InterviewVideoControls | undefined {
  return undefined;
}
