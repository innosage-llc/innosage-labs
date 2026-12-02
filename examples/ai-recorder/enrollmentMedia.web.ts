import { useCallback, useEffect, useRef, useState } from 'react';
import { createTake, decodeVoice, enrollmentBlob, releaseTake } from './browserVoiceAudio.web';
import { recordingFormat } from './meetingCapture.web';

type Phase = 'idle' | 'starting' | 'recording' | 'saving';
type Take = { stream?: MediaStream; encoder?: MediaRecorder; timer?: ReturnType<typeof setTimeout>; url?: string };
type Preview = { audio?: HTMLAudioElement; url?: string };

export function useEnrollmentMedia(onRecorded: (clip: { uri: string; label: string }) => void) {
  const selected = useRef(onRecorded);
  selected.current = onRecorded;
  const take = useRef<Take | undefined>(undefined);
  const preview = useRef<Preview | undefined>(undefined);
  const [phase, setPhase] = useState<Phase>('idle');
  const [message, setMessage] = useState<string>();
  const [previewUri, setPreviewUri] = useState<string>();

  const stopPreview = useCallback(() => {
    const current = preview.current;
    preview.current = undefined;
    setPreviewUri(undefined);
    if (current?.audio) {
      current.audio.onended = null; current.audio.onerror = null;
      current.audio.pause(); current.audio.removeAttribute('src'); current.audio.load();
    }
    if (current?.url) URL.revokeObjectURL(current.url);
  }, []);

  const discardTake = useCallback(() => {
    stopPreview();
    const current = take.current;
    take.current = undefined;
    if (current) {
      clearTimeout(current.timer);
      if (current.encoder?.state === 'recording') current.encoder.stop();
      current.stream?.getTracks().forEach(track => track.stop());
      if (current.url) releaseTake(current.url);
    }
    setPhase('idle');
  }, [stopPreview]);

  const playPreview = useCallback(async (uri: string) => {
    stopPreview();
    const current: Preview = {};
    preview.current = current;
    setPreviewUri(uri);
    setMessage(undefined);
    try {
      const blob = await enrollmentBlob(uri);
      if (preview.current !== current) return;
      current.url = URL.createObjectURL(blob);
      const audio = new Audio(current.url);
      current.audio = audio;
      audio.onended = () => { if (preview.current === current) stopPreview(); };
      audio.onerror = () => {
        if (preview.current === current) { stopPreview(); setMessage('Could not play this clip.'); }
      };
      await audio.play();
    } catch {
      if (preview.current === current) { stopPreview(); setMessage('Could not play this clip.'); }
    }
  }, [stopPreview]);

  function stopRecording() {
    const active = take.current;
    if (active?.encoder?.state === 'recording') {
      clearTimeout(active.timer);
      setPhase('saving');
      active.encoder.stop();
    }
  }
  async function startRecording() {
    if (take.current && !take.current.url) return;
    discardTake();
    const current: Take = {};
    take.current = current;
    setMessage(undefined);
    setPhase('starting');
    try {
      const format = recordingFormat();
      if (!format || !navigator.mediaDevices?.getUserMedia) throw new Error('Microphone recording is unavailable in this browser.');
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      if (current !== take.current) { stream.getTracks().forEach(track => track.stop()); return; }
      current.stream = stream;
      const encoder = new MediaRecorder(stream, { mimeType: format });
      current.encoder = encoder;
      const chunks: Blob[] = [];
      encoder.ondataavailable = event => { if (take.current === current && event.data.size) chunks.push(event.data); };
      encoder.onerror = () => {
        if (take.current === current) { discardTake(); setMessage('Microphone recording failed. Record another clip.'); }
      };
      encoder.onstop = async () => {
        clearTimeout(current.timer);
        stream.getTracks().forEach(track => track.stop());
        if (current !== take.current) return;
        setPhase('saving');
        const blob = new Blob(chunks, { type: encoder.mimeType });
        chunks.length = 0;
        try {
          const pcm = await decodeVoice(blob);
          pcm.samples.fill(0);
          if (take.current !== current) return;
          current.url = createTake(blob);
          setPhase('idle');
          selected.current({ uri: current.url, label: 'New recording' });
        } catch {
          if (take.current === current) { discardTake(); setMessage('Record 2–30 seconds of clear speech and try again.'); }
        }
      };
      encoder.start();
      setPhase('recording');
      // Leave headroom for encoder padding under the 30-second enrollment limit.
      current.timer = setTimeout(stopRecording, 29000);
    } catch (error) {
      if (current !== take.current) return;
      discardTake();
      setMessage(error instanceof DOMException && error.name === 'NotAllowedError'
        ? 'Allow microphone access in this browser, then record again.' : 'Could not start the microphone. Check your input and try again.');
    }
  }

  useEffect(() => {
    const visibility = () => {
      if (document.visibilityState !== 'hidden') return;
      stopPreview();
      if (take.current && !take.current.url) discardTake();
    };
    document.addEventListener('visibilitychange', visibility);
    return () => { document.removeEventListener('visibilitychange', visibility); discardTake(); };
  }, [discardTake, stopPreview]);

  return { previewUri, playPreview, stopPreview, phase, startRecording, stopRecording, discardTake, message };
}
