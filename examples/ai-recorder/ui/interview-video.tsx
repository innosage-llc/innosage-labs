import type { ReactNode } from 'react';
import type { CameraHome } from './record-camera';
import type { CapturePhase } from './navigation';
import type { CaptureInterlock } from './interviewCaptureGuard';
import type { InterviewVideo } from './interviewLibraryModel';
import type { PrepareInterviewAudio } from './InterviewDetail';

export type InterviewVideoControls = {
  importVideo?: (cacheName: string, label: string) => Promise<InterviewVideo | null>;
  forgetTake?: (id: string) => void;
  acknowledgeCommit?: (id: string) => void;
  retrySave?: { busy: boolean; run(): void };
  prepareSavedAudio?: (id: string) => Promise<string | null>;
  openContinuation?: (id: string) => void;
  selected: boolean;
  error?: string;
  phase: CapturePhase;
  videos: InterviewVideo[];
  immersive: ReactNode;
  cameraHome?: CameraHome;
  readyAccessory: ReactNode;
  detail: (clip: InterviewVideo, close: () => void, onCopy: (copy: InterviewVideo) => void,
    prepareAudio?: PrepareInterviewAudio, continuation?: import('./InterviewDetail').VideoContinuation) => ReactNode;
  back: () => void;
  leave: () => void;
};

// Camera-enabled native builds provide their own adapter. Other platforms have no native capture.
export function useInterviewVideo(_enabled: boolean, _beforeStart: () => void, _interlock: CaptureInterlock,
  _onCommitted: (video: InterviewVideo) => void, _inLibrary: boolean): InterviewVideoControls | undefined {
  return undefined;
}
