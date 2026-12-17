import { videoFeed } from './videoFeed.web';
import { recordingFormat } from './meetingCapture.web';
import type { VideoSources } from './meetingLibrary.web';

const videoFormats = ['video/mp4;codecs=avc1.42E028,mp4a.40.2', 'video/webm;codecs=vp8,opus', 'video/webm'];
const videoFormat = () => videoFormats.find(type => MediaRecorder.isTypeSupported(type));

export function videoSupported(mobile: boolean) {
  return !!(window.isSecureContext && typeof navigator.mediaDevices?.getUserMedia === 'function' &&
    (mobile || typeof navigator.mediaDevices.getDisplayMedia === 'function') &&
    typeof HTMLCanvasElement.prototype.captureStream === 'function' &&
    typeof AudioContext !== 'undefined' && recordingFormat() && videoFormat());
}

function encode(stream: MediaStream, mimeType: string, onFault: () => void) {
  const recorder = new MediaRecorder(stream, { mimeType });
  const parts: Blob[] = [];
  let finishing = false;
  const result = new Promise<Blob>(resolve => {
    recorder.ondataavailable = e => { if (e.data.size) parts.push(e.data); };
    recorder.onerror = onFault;
    recorder.onstop = () => {
      resolve(new Blob(parts, { type: parts[0]?.type || mimeType }));
      if (!finishing) onFault();
    };
  });
  return { recorder, finish() {
    finishing = true;
    if (recorder.state !== 'inactive') recorder.stop();
    return result;
  } };
}

export type Take = { incomplete: boolean; audio: Blob; videos: VideoSources; recordedAt: number; duration: number };

export async function startEncoding(camera: MediaStreamTrack | undefined, mic: MediaStreamTrack | undefined,
  display: MediaStream | undefined, notifyFault: () => void, current: () => boolean, signal: AbortSignal, preview?: HTMLVideoElement) {
  // The session releases its encoder handle before the stop events arrive.
  // Keep any error through the final dataavailable + stop events of all tracks.
  let incomplete = false;
  function onFault() {
    incomplete = true;
    notifyFault();
  }
  const context = new AudioContext();
  const audio = context.createMediaStreamDestination();
  const feeds: Awaited<ReturnType<typeof videoFeed>>[] = [];
  const encoders: ReturnType<typeof encode>[] = [];
  let inputs: MediaStreamAudioSourceNode[] = [];
  const gain = context.createGain();
  gain.connect(audio);
  function mix(...sources: (MediaStreamTrack | undefined)[]) {
    inputs.forEach(node => node.disconnect());
    const tracks = sources.filter((t): t is MediaStreamTrack => !!t);
    gain.gain.value = 1 / Math.max(1, tracks.length);
    inputs = tracks.map(track => {
      const node = context.createMediaStreamSource(new MediaStream([track]));
      node.connect(gain);
      return node;
    });
  }
  const closeFeeds = () => feeds.splice(0).forEach(f => f.close());
  signal.addEventListener('abort', closeFeeds);
  function cleanup() {
    signal.removeEventListener('abort', closeFeeds);
    closeFeeds();
    audio.stream.getTracks().forEach(t => t.stop());
    void context.close();
  }
  try {
    // Keep the timeline running when the final microphone/system input is
    // disconnected. Otherwise Chromium may end the sidecar at the last sample.
    const silence = context.createConstantSource();
    silence.offset.value = 0;
    silence.connect(gain);
    silence.start();
    void context.resume().catch(onFault);
    mix(mic, display?.getAudioTracks()[0]);
    // Keep the first feed even when starting on black. Turning the camera on
    // must replace its input, not add a track and end the MediaRecorder.
    const sources = display ? [camera, display.getVideoTracks()[0]] : [camera];
    for (const track of sources) {
      feeds.push(await videoFeed(track, onFault, signal));
      if (!current() || incomplete || signal.aborted) throw Error('Preview closed');
    }
    // Do not clone either device while the other worker is still opening.
    const attached = await Promise.all(feeds.map((feed, index) => feed.replace(sources[index], index === 1 ? preview : undefined)));
    if (!current() || signal.aborted || incomplete || attached.includes(false)) throw Error('Video source unavailable');
    const [cameraFeed, screenFeed] = feeds;
    const streams = feeds.map(feed => new MediaStream([
      ...feed.stream.getVideoTracks(), ...audio.stream.getAudioTracks(),
    ]));
    // A positive capability check can still fail at construction or start,
    // particularly when a second hardware encoder is unavailable. Retry the
    // entire set before accepting any take. Never change format mid-file.
    let recordedAt = 0, started = 0;
    for (const format of videoFormats) {
      if (!MediaRecorder.isTypeSupported(format)) continue;
      let state: 'opening' | 'discarded' | 'live' = 'opening';
      let rejectStart: () => void;
      const failed = new Promise<never>((_, reject) => { rejectStart = () => reject(Error('Encoder unavailable')); });
      function fault() {
        if (state === 'opening') rejectStart();
        else if (state === 'live') onFault();
      }
      const timeout = setTimeout(fault, 5000);
      signal.addEventListener('abort', fault);
      try {
        encoders.push(encode(audio.stream, recordingFormat()!, fault));
        for (const stream of streams) encoders.push(encode(stream, format, fault));
        recordedAt = Date.now();
        started = performance.now();
        const starts = encoders.map(({ recorder }) => new Promise<void>((resolve) => {
          recorder.onstart = () => resolve();
          recorder.start(1000);
        }));
        // start() can return before the browser allocates its encoders.
        await Promise.race([Promise.all(starts), failed]);
        if (!current() || incomplete || signal.aborted) throw Error('Preview closed');
        state = 'live';
        break;
      } catch (error) {
        state = 'discarded';
        // A rejected start may already have allocated the other encoder.
        // Wait for stop events before competing for the same resources.
        const running = encoders.splice(0).filter(e => e.recorder.state !== 'inactive');
        let deadline: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            Promise.all(running.map(e => e.finish())),
            new Promise<never>((_, reject) => {
              deadline = setTimeout(() => reject(Error('Encoder not released')), 5000);
            }),
          ]);
        } finally { clearTimeout(deadline); }
        if (!current() || incomplete || signal.aborted) throw error;
      } finally {
        signal.removeEventListener('abort', fault);
        clearTimeout(timeout);
      }
    }
    if (!encoders.length || incomplete) throw Error('Video source unavailable');
    signal.removeEventListener('abort', closeFeeds);
    let elapsed = 0;
    let since: number | undefined = started;
    const duration = () => Math.round(elapsed + (since === undefined ? 0 : performance.now() - since));
    return {
      duration, mix, camera: cameraFeed.replace,
      pause() {
        elapsed = duration();
        since = undefined;
        encoders.forEach(({ recorder }) => recorder.pause());
        mix();
        return Promise.all([cameraFeed.replace(), screenFeed?.replace()]);
      },
      screen: screenFeed?.replace,
      resume(display: MediaStream) {
        mix(display.getAudioTracks()[0]);
        encoders.forEach(({ recorder }) => recorder.resume());
        since = performance.now();
      },
      async finish(): Promise<Take> {
        const length = duration();
        try {
          const pending = encoders.map(e => e.finish());
          closeFeeds();
          const [sound, video, screen] = await Promise.all(pending);
          return { incomplete, recordedAt, duration: length, audio: sound, videos: { camera: video, screen } };
        } finally { cleanup(); }
      },
    };
  } catch (error) {
    encoders.forEach(e => { if (e.recorder.state !== 'inactive') void e.finish(); });
    cleanup();
    throw error;
  }
}
