import { recordingFormat } from './meetingCapture.web';
import type { VideoSources } from './meetingLibrary.web';

const videoFormats = ['video/webm;codecs=vp8,opus', 'video/mp4', 'video/webm'];
const videoFormat = () => videoFormats.find(type => MediaRecorder.isTypeSupported(type));

export function videoSupported(mobile: boolean) {
  return !!(window.isSecureContext && typeof navigator.mediaDevices?.getUserMedia === 'function' &&
    (mobile || typeof navigator.mediaDevices.getDisplayMedia === 'function') &&
    typeof HTMLCanvasElement.prototype.captureStream === 'function' &&
    typeof AudioContext !== 'undefined' && recordingFormat() && videoFormat());
}

// Keep one encoder track for the whole take. A replacement input never changes
// a recorder's track set. Black frames have no UI, poster or last-frame overlay.
function videoFeed(track: MediaStreamTrack, onFault: () => void) {
  const canvas = document.createElement('canvas');
  const { width = 1280, height = 720 } = track.getSettings();
  const scale = Math.min(1, 1920 / Math.max(width, height), 1080 / Math.min(width, height));
  canvas.width = Math.max(2, Math.round(width * scale / 2) * 2);
  canvas.height = Math.max(2, Math.round(height * scale / 2) * 2);
  const ctx = canvas.getContext('2d', { alpha: false })!;
  const stream = canvas.captureStream(30);
  let player: HTMLVideoElement | undefined;
  function draw() {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (!player || player.readyState < 2 || !player.videoWidth) return;
    const w = player.videoWidth, h = player.videoHeight;
    const fit = Math.min(canvas.width / w, canvas.height / h);
    ctx.drawImage(player, (canvas.width - w * fit) / 2, (canvas.height - h * fit) / 2, w * fit, h * fit);
  }
  function replace(next?: MediaStreamTrack) {
    if (player) { player.pause(); player.srcObject = null; player = undefined; }
    if (next) {
      player = document.createElement('video');
      player.muted = player.playsInline = true;
      player.srcObject = new MediaStream([next]);
      const pending = player;
      void pending.play().catch(() => { if (player === pending && next.readyState === 'live') onFault(); });
    }
    draw();
  }
  replace(track);
  const timer = window.setInterval(draw, 1000 / 30);
  return { stream, replace, close() {
    clearInterval(timer);
    replace();
    stream.getTracks().forEach(t => t.stop());
  } };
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

export function startEncoding(camera: MediaStreamTrack, mic: MediaStreamTrack | undefined,
  display: MediaStream | undefined, notifyFault: () => void) {
  // The session releases its encoder handle before the stop events arrive.
  // Keep any error through the final dataavailable + stop events of all tracks.
  let incomplete = false;
  function onFault() {
    incomplete = true;
    notifyFault();
  }
  const context = new AudioContext();
  const audio = context.createMediaStreamDestination();
  const feeds: ReturnType<typeof videoFeed>[] = [];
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
  function addFeed(input: MediaStreamTrack) {
    const feed = videoFeed(input, onFault);
    feeds.push(feed);
    const stream = new MediaStream([...feed.stream.getVideoTracks(), ...audio.stream.getAudioTracks()]);
    encoders.push(encode(stream, videoFormat()!, onFault));
    return feed;
  }
  function cleanup() {
    feeds.forEach(f => f.close());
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
    encoders.push(encode(audio.stream, recordingFormat()!, onFault));
    const cameraFeed = addFeed(camera);
    const screenFeed = display && addFeed(display.getVideoTracks()[0]);
    const recordedAt = Date.now();
    let elapsed = 0;
    let since: number | undefined = performance.now();
    const duration = () => Math.round(elapsed + (since === undefined ? 0 : performance.now() - since));
    encoders.forEach(({ recorder }) => recorder.start(1000));
    return {
      duration, mix, camera: cameraFeed.replace,
      pause() {
        elapsed = duration();
        since = undefined;
        encoders.forEach(({ recorder }) => recorder.pause());
        cameraFeed.replace();
        screenFeed?.replace();
        mix();
      },
      resume(display: MediaStream) {
        screenFeed?.replace(display.getVideoTracks()[0]);
        mix(display.getAudioTracks()[0]);
        encoders.forEach(({ recorder }) => recorder.resume());
        since = performance.now();
      },
      async finish(): Promise<Take> {
        const length = duration();
        try {
          const [sound, video, screen] = await Promise.all(encoders.map(e => e.finish()));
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
