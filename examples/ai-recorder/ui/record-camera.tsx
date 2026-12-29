import type { ReactNode } from 'react';
import type { CaptureInterlock } from './interviewCaptureGuard';

export type CameraHome = {
  heading: ReactNode;
  blockedControl?: ReactNode;
  actions: ReactNode;
  footer: ReactNode;
};

export type RecordCamera = {
  busy: boolean;
  home: CameraHome;
  open: (id?: string) => Promise<boolean>;
  audioSaved: () => void;
  clear: () => void;
};

export type CameraOptions = {
  interlock: CaptureInterlock;
  ready: () => boolean;
  beforeOpen: () => void;
  message: (text: string) => void;
};

// Android owns its existing verification flow. This entry point is iPhone only.
export function useRecordCamera(_options: CameraOptions): RecordCamera | undefined {
  return undefined;
}
