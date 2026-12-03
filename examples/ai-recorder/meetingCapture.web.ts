import type { CaptureSetup } from './captureDevices.web';

// The display picker is needed to authorize meeting sound. Its video track is never encoded.
const audioFormats = ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'];
export function recordingFormat() {
  return typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function' ? undefined : audioFormats.find(type => MediaRecorder.isTypeSupported(type));
}
export function meetingCaptureSupported() {
  return typeof window !== 'undefined' && window.isSecureContext &&
    typeof navigator.mediaDevices?.getDisplayMedia === 'function' &&
    typeof navigator.mediaDevices?.getUserMedia === 'function' &&
    typeof AudioContext !== 'undefined' && !!recordingFormat();
}
export type FinishedMeeting = { blob: Blob; durationMillis: number; recordedAt: number; interruption?: string };
const noOutput = 'This source shared no meeting audio. Choose the meeting tab and turn on Share tab audio, or choose a screen that offers Share system audio.';
const shareError = 'Meeting audio sharing did not start. Allow screen and system audio recording for this browser, then choose the meeting tab or a screen with audio sharing enabled.';
const micError = 'Microphone access did not start. Connect your headset, select its microphone in your browser or system sound settings, and allow microphone access for Recorder.';
export async function startMeetingCapture(
  signal: AbortSignal,
  onFinish: (result: FinishedMeeting) => void,
  { surface: preferredSurface = 'monitor', microphoneId }: CaptureSetup = {},
) {
  const mimeType = recordingFormat();
  if (!mimeType || !meetingCaptureSupported()) throw new Error('Open Recorder in a desktop browser that can share meeting audio, such as Chrome.');
  const tracks = new Set<MediaStreamTrack>();
  let context: AudioContext | undefined;
  let encoder: MediaRecorder | undefined;
  let interruption: string | undefined;
  let ended = false;
  let startedAt = 0;
  let stoppedAt = 0;
  const chunks: Blob[] = [];
  function release() {
    signal.removeEventListener('abort', abort);
    for (const track of tracks) track.stop();
    tracks.clear();
    if (context && context.state !== 'closed') void context.close().catch(() => {});
    context = undefined;
  }
  function stop(reason?: string) {
    if (ended) return;
    ended = true;
    stoppedAt = performance.now();
    interruption = reason;
    if (encoder?.state === 'recording' || encoder?.state === 'paused') encoder.stop();
    release();
  }
  function abort() { stop('Sharing ended.'); }
  function own(stream: MediaStream) {
    for (const track of stream.getTracks()) {
      if (ended || signal.aborted) track.stop();
      else tracks.add(track);
    }
    if (ended || signal.aborted) throw new Error('Sharing ended. Click Record to try again.');
  }
  function watch(track: MediaStreamTrack, reason: string) {
    track.addEventListener('ended', () => stop(reason), { once: true });
    if (track.readyState === 'ended') throw new Error(reason);
  }
  signal.throwIfAborted();
  signal.addEventListener('abort', abort, { once: true });
  try {
    // Invoke from the Record click, before any await, to retain the browser's user activation.
    const options = {
      video: { displaySurface: preferredSurface }, audio: { echoCancellation: false, suppressLocalAudioPlayback: false },
      systemAudio: 'include', audioSelection: 'preferred', windowAudio: 'window',
      selfBrowserSurface: 'exclude', surfaceSwitching: 'exclude',
    } as const;
    const display = await navigator.mediaDevices.getDisplayMedia(options).catch((error: unknown) => {
      if (error instanceof DOMException && error.name === 'InvalidStateError') {
        throw new Error('Return to the Recorder tab and click Record to choose your meeting audio.');
      }
      throw new Error(shareError);
    });
    own(display);
    const surface = display.getVideoTracks()[0]?.getSettings().displaySurface;
    const sharedAudio = display.getAudioTracks()[0];
    if (!sharedAudio) throw new Error(noOutput);
    for (const video of display.getVideoTracks()) video.stop();
    watch(sharedAudio, 'Meeting audio sharing ended.');
    const mic = await navigator.mediaDevices.getUserMedia({
      video: false,
      audio: { echoCancellation: true, ...(microphoneId ? { deviceId: { exact: microphoneId } } : {}) },
    }).catch((error: unknown) => {
      if (microphoneId && error instanceof DOMException &&
          (error.name === 'NotFoundError' || error.name === 'OverconstrainedError')) {
        throw new Error('The selected microphone is unavailable. Reconnect it or choose another microphone.');
      }
      throw new Error(micError);
    });
    own(mic);
    const microphone = mic.getAudioTracks()[0];
    if (!microphone) throw new Error(micError);
    watch(microphone, 'The microphone disconnected.');
    context = new AudioContext();
    await context.resume();
    if (ended || signal.aborted) throw new Error('Sharing ended. Click Record to try again.');
    const mix = context.createMediaStreamDestination();
    own(mix.stream);
    // Half gain leaves headroom when both people talk. Nothing feeds the mic back into the headset.
    const gain = context.createGain();
    gain.gain.value = 0.5;
    gain.connect(mix);
    for (const track of [sharedAudio, microphone]) {
      context.createMediaStreamSource(new MediaStream([track])).connect(gain);
    }
    encoder = new MediaRecorder(mix.stream, { mimeType, audioBitsPerSecond: 96000 });
    const recorder = encoder;
    const recordedAt = Date.now();
    recorder.ondataavailable = ({ data }) => { if (data.size) chunks.push(data); };
    recorder.onerror = () => stop('The audio encoder stopped unexpectedly.');
    recorder.onstop = () => {
      const durationMillis = Math.round((stoppedAt || performance.now()) - startedAt);
      const blob = new Blob(chunks, { type: recorder.mimeType || mimeType });
      chunks.length = 0;
      release();
      onFinish({ blob, durationMillis, recordedAt, interruption });
    };
    startedAt = performance.now();
    recorder.start(1000);
    const scope = surface === 'browser' ? 'Tab audio' : surface === 'monitor' ? 'Screen audio' : surface === 'window' ? 'Window audio' : 'Shared audio';
    return { stop: () => stop(), label: scope + ' + ' + (microphone.label || 'microphone'), startedAt };
  } catch (error) {
    release();
    throw error;
  }
}
