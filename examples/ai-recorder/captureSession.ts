import type { AudioRecorder, RecordingStatus } from 'expo-audio';
import type { CapturePhase } from './ui/navigation';

type Snapshot = {
  phase: CapturePhase;
  message: string;
  savedUri?: string;
  saveVersion: number;
};

type Dependencies = {
  recorder: AudioRecorder;
  microphone: () => Promise<{ granted: boolean; canAskAgain: boolean }>;
  notification: () => Promise<unknown>;
  audioMode: () => Promise<unknown>;
  prepare?: (name?: string) => Promise<void>;
  recover?: () => Promise<unknown>;
  beforeStop?: () => void;
  didStart?: (recordedAt: number) => void;
  save: (url: string) => Promise<string>;
  retrySave?: (url: string) => Promise<string>;
  permissionMessage: (canAskAgain: boolean) => string;
  savedMessage: string;
};

type EnrollmentCapture = {
  isCurrent(): boolean;
  forDuration: number;
  prepare(recorder: AudioRecorder): Promise<void>;
  finished(uri: string): void;
};

/** Owns one capture independently of React surfaces within the current JS runtime. */
export class CaptureSession {
  readonly recorder: AudioRecorder;
  readonly ready: Promise<void>;
  private snapshot: Snapshot = { phase: 'idle', message: '', saveVersion: 0 };
  private listeners = new Set<() => void>();
  private activeCapture = false;
  private enrollment?: EnrollmentCapture;
  private finishedUrls = new Set<string>();
  private pendingSave?: string;
  private androidLibraryVersion = 0;
  // Keep the completion subscription with the owner, including between screen mounts.
  private completionSubscription;

  private readonly dependencies: Dependencies;
  private playbackBinding?: { pause: () => void };

  constructor(dependencies: Dependencies) {
    this.dependencies = dependencies;
    this.recorder = dependencies.recorder;
    this.completionSubscription = this.recorder.addListener('recordingStatusUpdate', status => {
      void this.complete(status);
    });
    this.ready = this.initialize();
  }

  private async initialize() {
    if (!this.dependencies.recover) return;
    this.setPhase('starting');
    try {
      await this.dependencies.recover();
    } catch {
      this.setMessage('Could not recover a recording. Reopen the app to retry.');
    } finally {
      this.setPhase('idle');
    }
  }

  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    // A screen detaches only its rendering subscription, never the capture or completion listener.
    return () => { this.listeners.delete(listener); };
  };
  private update(patch: Partial<Snapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    this.listeners.forEach(listener => listener());
  }
  setPhase = (phase: CapturePhase) => { this.update({ phase }); };
  setMessage = (message: string) => { this.update({ message }); };

  bindPlayback(pause: () => void) {
    const binding = { pause };
    this.playbackBinding = binding;
    return () => {
      if (this.playbackBinding === binding) this.playbackBinding = undefined;
    };
  }

  startContinuation(name: string, active: () => boolean) {
    return this.start(undefined, { name, active });
  }

  async start(clip?: EnrollmentCapture, continuation?: { name: string; active(): boolean }) {
    if (this.snapshot.phase !== 'idle') return;
    this.pendingSave = undefined;
    this.update({ phase: 'starting', message: '', savedUri: undefined });
    try {
      const permission = await this.dependencies.microphone();
      if (!permission.granted) {
        this.setMessage(this.dependencies.permissionMessage(permission.canAskAgain));
        this.setPhase('idle');
        return;
      }
      if (clip && !clip.isCurrent()) { this.setPhase('idle'); return; }
      await this.dependencies.notification();
      if (continuation && !continuation.active()) {
        this.setMessage('Recording did not start. Return to the app and tap Start again.');
        this.setPhase('idle');
        return;
      }
      // Resolve the current surface after permission awaits. A detached player's
      // native object is released by its hook and must never be called later.
      this.playbackBinding?.pause();
      await this.dependencies.audioMode();
      if (clip && !clip.isCurrent()) { this.setPhase('idle'); return; }
      if (clip) await clip.prepare(this.recorder);
      else await (this.dependencies.prepare?.(continuation?.name) ?? this.recorder.prepareToRecordAsync());
      if ((clip && !clip.isCurrent()) || (continuation && !continuation.active())) {
        // Permissions or navigation changed while the encoder was preparing.
        if (continuation) this.setMessage('Recording did not start. Return to the app and tap Start again.');
        await this.recorder.stop().catch(() => {});
        this.setPhase('idle');
        return;
      }
      this.activeCapture = true;
      this.enrollment = clip;
      if (clip) this.recorder.record({ forDuration: clip.forDuration });
      else {
        const recordedAt = Date.now();
        this.recorder.record();
        try { this.dependencies.didStart?.(recordedAt); } catch { /* Capture can finish without metadata. */ }
      }
      this.setPhase('recording');
    } catch {
      this.activeCapture = false;
      this.enrollment = undefined;
      this.setMessage('Could not start recording. Return to the app and try again.');
      this.setPhase('idle');
    }
  }

  async stop() {
    if (this.snapshot.phase !== 'recording') return;
    this.setPhase('saving');
    if (!this.enrollment) {
      try { this.dependencies.beforeStop?.(); } catch { /* A journal failure must not keep the microphone active. */ }
    }
    try {
      await this.recorder.stop();
    } catch {
      this.setMessage('Could not stop the recording.');
      this.setPhase(this.recorder.getStatus().isRecording ? 'recording' : 'idle');
    }
  }

  // The Android camera lanes navigate to Library on each audio save. A
  // replacement screen may observe the same idle snapshot, not a new save.
  hasAndroidLibrarySave(version: number, uri: string) {
    const state = this.snapshot;
    return state.phase === 'idle' && state.savedUri === uri && version === state.saveVersion
      && version > this.androidLibraryVersion;
  }

  claimAndroidLibrarySave(version: number, uri: string) {
    if (!this.hasAndroidLibrarySave(version, uri)) return false;
    this.androidLibraryVersion = version;
    return true;
  }

  canRetrySave() { return this.snapshot.phase === 'idle' && this.pendingSave !== undefined; }

  async retryLastSave() {
    const url = this.pendingSave;
    const retry = this.dependencies.retrySave;
    if (!url || !retry || this.snapshot.phase !== 'idle') return;
    this.update({ phase: 'saving', message: '' });
    try {
      const savedUri = await retry(url);
      this.pendingSave = undefined;
      this.update({ savedUri, saveVersion: this.snapshot.saveVersion + 1, message: this.dependencies.savedMessage });
    } catch {
      this.update({ savedUri: undefined, message: 'Could not save the recording.' });
    } finally {
      this.setPhase('idle');
    }
  }

  private async complete(status: RecordingStatus) {
    if (!status.isFinished || !this.activeCapture || (status.url && this.finishedUrls.has(status.url))) return;
    this.activeCapture = false;
    const enrollment = this.enrollment;
    this.enrollment = undefined;
    if (status.url) this.finishedUrls.add(status.url);
    this.setPhase('saving');
    try {
      if (status.hasError || !status.url) throw new Error('Recording did not finish.');
      if (enrollment) {
        // A voice take belongs to the registration form. Only ordinary capture publishes to Library.
        enrollment.finished(status.url);
        return;
      }
      if (this.dependencies.retrySave) this.pendingSave = status.url;
      const savedUri = await this.dependencies.save(status.url);
      this.pendingSave = undefined;
      this.update({ savedUri, saveVersion: this.snapshot.saveVersion + 1, message: this.dependencies.savedMessage });
    } catch {
      this.update({ savedUri: undefined, message: 'Could not save the recording.' });
    } finally {
      this.setPhase('idle');
    }
  }
}
