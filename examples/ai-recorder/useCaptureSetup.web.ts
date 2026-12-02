import { useEffect, useRef, useState } from 'react';
import { captureDevices, type ShareSource } from './captureDevices.web';

export function useCaptureSetup(available: boolean) {
  const [surface, setSurface] = useState<ShareSource>('monitor');
  const [microphoneId, setMicrophoneId] = useState('');
  const [devices, setDevices] = useState(() => captureDevices([]));
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const active = useRef(false);
  const request = useRef(0);
  const probing = useRef(false);
  const probeStream = useRef<MediaStream | null>(null);
  const preferredMic = devices.microphones.find(device => device.id === microphoneId);
  const disconnected = Boolean(microphoneId && !preferredMic);

  async function refresh() {
    const attempt = ++request.current;
    const entries = await navigator.mediaDevices.enumerateDevices();
    if (active.current && attempt === request.current) setDevices(captureDevices(entries));
  }

  useEffect(() => {
    if (!available || !navigator.mediaDevices?.enumerateDevices) return;
    active.current = true;
    const update = () => { void refresh().catch(() => {}); };
    const closeProbe = () => {
      active.current = false;
      request.current++;
      probeStream.current?.getTracks().forEach(track => track.stop());
    };
    const resume = () => {
      active.current = true;
      update();
    };
    update();
    navigator.mediaDevices.addEventListener('devicechange', update);
    window.addEventListener('focus', update);
    window.addEventListener('pagehide', closeProbe);
    window.addEventListener('pageshow', resume);
    return () => {
      closeProbe();
      navigator.mediaDevices.removeEventListener('devicechange', update);
      window.removeEventListener('focus', update);
      window.removeEventListener('pagehide', closeProbe);
      window.removeEventListener('pageshow', resume);
    };
  }, [available]);

  async function showMicrophones() {
    if (!active.current || probing.current) return;
    probing.current = true;
    setChecking(true);
    setError('');
    let stream: MediaStream | undefined;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      if (!active.current) return;
      probeStream.current = stream;
      await refresh();
    } catch {
      if (active.current) setError('Allow microphone access in your browser to see available microphones.');
    } finally {
      stream?.getTracks().forEach(track => track.stop());
      probeStream.current = null;
      probing.current = false;
      setChecking(false);
    }
  }

  return { ...devices, surface, setSurface, microphoneId, setMicrophoneId, disconnected, checking, error,
    showMicrophones, canStart: () => !probing.current && !disconnected };
}
