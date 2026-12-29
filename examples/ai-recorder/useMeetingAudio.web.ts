import { useEffect, useRef, useState } from 'react';
import { defaultM4AFilename } from './audioShareFilename';
import { meetingCaptureSupported, startMeetingCapture, type FinishedMeeting } from './meetingCapture.web';
import { listMeetings, meetingFilename, saveMeeting } from './meetingLibrary.web';
import type { CapturePhase } from './ui/navigation';
import type { RecordingSummary } from './ui/recording-display';
import { recordingSavedMessage } from './ui/recordFeedback';
import type { CaptureSetup } from './captureDevices.web';

export function useMeetingAudio() {
  const [upgradeIncomplete, setUpgradeIncomplete] = useState(false);
  const [phase, setPhase] = useState<CapturePhase>('idle');
  const [message, setMessage] = useState('');
  const [durationMillis, setDuration] = useState(0);
  const [captureLabel, setCaptureLabel] = useState('');
  const [savedUri, setSavedUri] = useState<string>();
  const [recordings, setRecordings] = useState<RecordingSummary[]>([]);
  const [libraryStatus, setLibraryStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [unsaved, setUnsaved] = useState<{ blob: Blob; filename: string }>();
  const pendingCopy = useRef(false);
  const mounted = useRef(false);
  const active = useRef<AbortController | undefined>(undefined);
  const running = useRef<Awaited<ReturnType<typeof startMeetingCapture>> | undefined>(undefined);
  const listVersion = useRef(0);

  async function refresh() {
    const version = ++listVersion.current;
    setLibraryStatus(value => value === 'error' ? 'loading' : value);
    try {
      let incomplete = false;
      const rows = await listMeetings(() => { incomplete = true; });
      if (mounted.current && version === listVersion.current) {
        setUpgradeIncomplete(incomplete);
        setRecordings(rows);
        setLibraryStatus('ready');
      }
    } catch (error) {
      if (mounted.current && version === listVersion.current) setLibraryStatus('error');
      throw error;
    }
  }
  useEffect(() => {
    mounted.current = true;
    void refresh().catch(() => {
      if (mounted.current) setMessage('Local Library storage is unavailable. You can download your recording after stopping.');
    });
    const leave = (event: BeforeUnloadEvent) => {
      if (active.current || pendingCopy.current) { event.preventDefault(); event.returnValue = true; }
    };
    const abort = () => active.current?.abort();
    window.addEventListener('beforeunload', leave);
    window.addEventListener('pagehide', abort);
    return () => {
      mounted.current = false;
      window.removeEventListener('beforeunload', leave);
      window.removeEventListener('pagehide', abort);
      abort();
    };
  }, []);
  useEffect(() => {
    if (phase !== 'recording') return;
    const timer = window.setInterval(() => {
      if (running.current) setDuration(performance.now() - running.current.startedAt);
    }, 350);
    return () => window.clearInterval(timer);
  }, [phase]);

  function start(options?: CaptureSetup, publish: typeof saveMeeting = saveMeeting) {
    if (active.current || pendingCopy.current) return;
    const controller = new AbortController();
    active.current = controller;
    setMessage(''); setSavedUri(undefined); setDuration(0); setCaptureLabel('');
    setPhase('starting');
    function updateCurrent() { return mounted.current && active.current === controller; }
    async function finish({ blob, durationMillis, interruption, recordedAt }: FinishedMeeting) {
      running.current = undefined;
      if (updateCurrent()) setPhase('saving');
      const storageName = meetingFilename(blob, recordedAt);
      try {
        const uri = await publish(storageName, blob, durationMillis, recordedAt);
        if (updateCurrent()) {
          setSavedUri(uri);
          setDuration(durationMillis);
          setMessage(interruption ? interruption + ' The captured audio was saved in Library.' : recordingSavedMessage);
          await refresh().catch(() => setMessage('Saved in this browser. Reload to refresh Library.'));
        }
      } catch {
        if (updateCurrent()) {
          if (blob.size) {
            pendingCopy.current = true;
            setUnsaved({ blob, filename: defaultM4AFilename(storageName) ?? storageName });
            setMessage('Local storage could not save this recording. Download the audio before leaving.');
          } else setMessage('No audio was recorded. Check the shared audio source and microphone, then try again.');
        }
      } finally {
        if (updateCurrent()) setPhase('idle');
        if (active.current === controller) active.current = undefined;
      }
    }
    void startMeetingCapture(controller.signal, result => { void finish(result); }, options).then(capture => {
      if (!updateCurrent()) { capture.stop(); return; }
      running.current = capture;
      setCaptureLabel(capture.label);
      setPhase('recording');
    }).catch(error => {
      if (updateCurrent()) {
        setPhase('idle');
        setMessage(error instanceof Error ? error.message : 'Recording did not start. Check your shared audio and microphone.');
      }
      if (active.current === controller) active.current = undefined;
    });
  }
  function acknowledgeDownloadedCopy() {
    pendingCopy.current = false;
    setUnsaved(undefined);
    setMessage('');
  }
  function stop() {
    if (!running.current) return;
    setPhase('saving');
    running.current.stop();
  }
  return { phase, message, durationMillis, savedUri, recordings, libraryStatus, upgradeIncomplete, available: meetingCaptureSupported(),
    captureLabel, unsaved, acknowledgeDownloadedCopy, refresh, start, stop };
}
