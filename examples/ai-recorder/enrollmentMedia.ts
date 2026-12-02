import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { createAudioPlayer, RecordingPresets, type AudioPlayer } from 'expo-audio';
import { requireNativeModule } from 'expo';
import { randomUUID } from 'expo-crypto';
import { File, Paths } from 'expo-file-system';
import { getCaptureSession } from './captureOwner';

type Clip = { uri: string; label: string };
type Phase = 'idle' | 'starting' | 'recording' | 'saving';
type Preview = { player: AudioPlayer; unsubscribe?: () => void; timer?: ReturnType<typeof setTimeout> };
type Take = { file: File; finished: boolean; state: 'capturing' | 'checking' | 'ready' };

/** The form owns the temporary take. Regular capture and enrollment share one microphone. */
export function useEnrollmentMedia(onRecorded: (clip: Clip) => void) {
  const session = getCaptureSession();
  const selected = useRef(onRecorded);
  selected.current = onRecorded;
  const preview = useRef<Preview | undefined>(undefined);
  const take = useRef<Take | undefined>(undefined);
  const [previewUri, setPreviewUri] = useState<string>();
  const [phase, setPhase] = useState<Phase>('idle');
  const [message, setMessage] = useState<string>();

  const stopPreview = useCallback(() => {
    const current = preview.current;
    preview.current = undefined;
    setPreviewUri(undefined);
    if (!current) return;
    clearTimeout(current.timer);
    current.unsubscribe?.();
    try { current.player.pause(); } finally { current.player.release(); }
  }, []);

  function playPreview(uri: string) {
    stopPreview();
    if (!uri.startsWith('file://') || (take.current && take.current.state !== 'ready') || session.getSnapshot().phase !== 'idle') return;
    setMessage(undefined);
    try {
      const player = createAudioPlayer(uri, { updateInterval: 150 });
      const current: Preview = { player };
      preview.current = current;
      setPreviewUri(uri);
      const failed = () => {
        if (preview.current !== current) return;
        stopPreview();
        setMessage('Could not play this clip. Try again.');
      };
      const sub = player.addListener('playbackStatusUpdate', status => {
        if (preview.current !== current) return;
        if (status.error) failed();
        else if (status.didJustFinish) stopPreview();
        else if (status.playing) clearTimeout(current.timer);
      });
      current.unsubscribe = () => sub.remove();
      current.timer = setTimeout(failed, 5000);
      player.play();
    } catch {
      stopPreview();
      setMessage('Could not play this clip. Try again.');
    }
  }

  const erase = useCallback((file: File) => {
    try {
      if (file.exists) file.delete();
    } catch {
      setMessage('Could not clear the temporary recording. Reopen Recorder to retry.');
    }
  }, []);

  const discardTake = useCallback(() => {
    stopPreview();
    const current = take.current;
    if (!current) return;
    take.current = undefined;
    const state = session.getSnapshot();
    setPhase(state.phase === 'idle' ? 'idle' : 'saving');
    if (current.state === 'capturing' && state.phase === 'recording') void session.stop();
    erase(current.file);
  }, [erase, session, stopPreview]);

  useEffect(() => {
    const unsubscribe = session.subscribe(() => {
      const state = session.getSnapshot();
      const current = take.current;
      if (state.phase !== 'idle') {
        if (current && state.phase !== 'importing' && state.phase !== 'deleting') setPhase(state.phase);
        return;
      }
      if (!current || current.state !== 'capturing') {
        if (!current) setPhase('idle');
        return;
      }
      if (!current.finished) {
        discardTake();
        setMessage(state.message || 'Recording stopped. You can record another clip.');
        return;
      }
      current.state = 'checking';
      setPhase('saving');
      const native = requireNativeModule<{ takeDurationMillis(uri: string): Promise<number | null> }>('RecorderVoice');
      void native.takeDurationMillis(current.file.uri).catch(() => null).then(ms => {
        if (take.current !== current) return;
        if (ms === null || ms < 2000 || ms > 30000) {
          discardTake();
          setMessage('Record 2–30 seconds of one speaker and try again.');
          return;
        }
        current.state = 'ready';
        setPhase('idle');
        setMessage(undefined);
        selected.current({ uri: current.file.uri, label: 'New recording' });
      });
    });
    const background = AppState.addEventListener('change', state => {
      if (state === 'active') return;
      stopPreview();
      if (take.current && session.getSnapshot().phase === 'recording') discardTake();
    });
    return () => {
      unsubscribe();
      background.remove();
      discardTake();
    };
  }, [session, stopPreview, discardTake]);

  function startRecording() {
    if (session.getSnapshot().phase !== 'idle') return;
    discardTake();
    setMessage(undefined);
    const fileName = `Enrollment-${randomUUID()}`;
    const file = new File(Paths.cache, Platform.OS === 'ios' ? 'ExpoAudio' : 'Audio', fileName + '.m4a');
    const current: Take = { file, finished: false, state: 'capturing' };
    take.current = current;
    void session.start({
      isCurrent: () => take.current === current && AppState.currentState === 'active',
      forDuration: 29.5,
      prepare: recorder => recorder.prepareToRecordAsync({ ...RecordingPresets.HIGH_QUALITY, directory: 'cache', fileName }),
      finished: uri => {
        if (take.current === current) current.finished = new File(uri).uri === file.uri;
        else erase(file);
      },
    }).finally(() => {
      // Cancel can arrive while the native encoder is creating its output.
      if (take.current !== current) erase(file);
    });
  }

  function stopRecording() {
    if (take.current && session.getSnapshot().phase === 'recording') void session.stop();
  }

  return { previewUri, playPreview, stopPreview, phase, startRecording, stopRecording, discardTake, message };
}
