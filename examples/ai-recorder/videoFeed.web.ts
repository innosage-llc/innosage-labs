import { framePump } from './public/recorder-video.worker.js';

type Feed = {
  stream: MediaStream;
  replace(track?: MediaStreamTrack, preview?: HTMLVideoElement): void | Promise<boolean | void>;
  close(): void;
};
type FrameAPI = {
  MediaStreamTrackProcessor?: unknown;
  MediaStreamTrackGenerator?: new (options: { kind: 'video' }) => MediaStreamTrack;
};

function firstPicture(track?: MediaStreamTrack, preview?: HTMLVideoElement) {
  if (!track || track.muted || track.readyState !== 'live' || !preview || preview.readyState < 2 ||
      !(preview.srcObject instanceof MediaStream) || preview.srcObject.getVideoTracks()[0] !== track) return;
  try { return new VideoFrame(preview, { timestamp: 0 }); }
  catch { return undefined; }
}

// Never put the capture device directly in MediaRecorder. Changing its track
// set ends the file. Keep the output stable across camera and display changes.
export async function videoFeed(track: MediaStreamTrack | undefined, onFault: () => void, signal: AbortSignal): Promise<Feed> {
  // Without a sensor, lock the initial phone orientation. Later inputs fit
  // inside these bounds just like a camera swap during a normal take.
  const settings = track?.getSettings() ?? (window.innerHeight > window.innerWidth
    ? { width: 720, height: 1280 } : { width: 1280, height: 720 });
  const w = settings.width || 1280, h = settings.height || 720;
  const scale = Math.min(1, 1920 / Math.max(w, h), 1080 / Math.min(w, h));
  const width = Math.max(2, Math.round(w * scale / 2) * 2);
  const height = Math.max(2, Math.round(h * scale / 2) * 2);
  const api = window as FrameAPI;
  if (typeof api.MediaStreamTrackProcessor === 'function' && api.MediaStreamTrackGenerator &&
      typeof VideoFrame === 'function' && typeof OffscreenCanvas === 'function') {
    const output = new api.MediaStreamTrackGenerator({ kind: 'video' });
    try {
      const feed = framePump(output, width, height, onFault);
      return { stream: new MediaStream([output]), replace(next, preview) { return feed.replace(next, firstPicture(next, preview)); },
        close() { feed.close(); output.stop(); } };
    } catch (error) { output.stop(); throw error; }
  }
  const worker = await workerFeed(width, height, onFault, signal);
  if (worker) return worker;
  if (signal.aborted) throw Error('Preview closed');
  return canvasFeed(width, height, onFault);
}

function workerFeed(width: number, height: number, onFault: () => void, signal: AbortSignal) {
  return new Promise<Feed | undefined>(resolve => {
    let worker: Worker;
    try { worker = new Worker('/recorder-video.worker.js', { type: 'module' }); }
    catch { resolve(undefined); return; }
    let output: MediaStreamTrack | undefined;
    let sequence = 0;
    let acknowledge: ((ready?: boolean) => void) | undefined;
    const timeout = setTimeout(fail, 3000);
    signal.addEventListener('abort', fail);
    function fail() {
      signal.removeEventListener('abort', fail);
      clearTimeout(timeout);
      if (output) {
        worker.terminate();
        acknowledge?.();
        onFault();
      } else { worker.terminate(); resolve(undefined); }
    }
    worker.onerror = worker.onmessageerror = fail;
    worker.onmessage = ({ data }) => {
      if (data.sequence) {
        if (data.sequence === sequence) acknowledge?.(data.ready);
        return;
      }
      if (!data.output) return fail();
      signal.removeEventListener('abort', fail);
      clearTimeout(timeout);
      const track: MediaStreamTrack = output = data.output;
      resolve({
        stream: new MediaStream([track]),
        replace(next, preview) {
          // Keep the generated track live. Disabling it can permanently
          // truncate a WebKit recording. Wait for the worker's black frame.
          acknowledge?.();
          return new Promise<boolean | void>(done => {
            const timer = setTimeout(fail, 6000);
            acknowledge = ready => { clearTimeout(timer); acknowledge = undefined; done(ready); };
            let input: MediaStreamTrack | undefined;
            const seed = firstPicture(next, preview);
            try {
              input = next?.clone();
              const transfers: Transferable[] = input ? [input] : [];
              if (seed) transfers.push(seed);
              worker.postMessage({ input, seed, sequence: ++sequence }, transfers);
            } catch { seed?.close(); input?.stop(); fail(); }
          });
        },
        close() { worker.terminate(); acknowledge?.(); track.stop(); },
      });
    };
    worker.postMessage({ width, height });
  });
}

// Older browsers without insertable video streams need a visible recording tab.
function canvasFeed(width: number, height: number, onFault: () => void): Feed {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false })!;
  const stream = canvas.captureStream(30);
  let player: HTMLVideoElement | undefined;
  let settle: ((ok: boolean) => void) | undefined;
  function draw(source = player) {
    // Preserve the current share's seed while its new player is buffering.
    if (source && (source.readyState < 2 || !source.videoWidth)) {
      // The seed may predate MediaRecorder.start(). Repaint the retained
      // pixels so a stationary share also reaches the new encoder.
      ctx.drawImage(canvas, 0, 0);
      return;
    }
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (!source) return;
    const w = source.videoWidth, h = source.videoHeight;
    const fit = Math.min(canvas.width / w, canvas.height / h);
    ctx.drawImage(source, (canvas.width - w * fit) / 2, (canvas.height - h * fit) / 2, w * fit, h * fit);
    settle?.(true);
  }
  function replace(next?: MediaStreamTrack, preview?: HTMLVideoElement) {
    settle?.(false);
    if (player) { player.pause(); player.srcObject = null; player = undefined; }
    draw();
    if (!next) return;
    const ready = new Promise<boolean>(resolve => {
      const timer = setTimeout(() => settle?.(false), 2500);
      settle = ok => { clearTimeout(timer); settle = undefined; resolve(ok); };
    });
    if (!next.muted && preview?.srcObject instanceof MediaStream &&
        preview.srcObject.getVideoTracks()[0] === next) draw(preview);
    const pending = player = document.createElement('video');
    pending.muted = pending.playsInline = true;
    pending.srcObject = new MediaStream([next]);
    void pending.play().then(() => {
      if (player === pending) draw();
    }).catch(() => {
      if (player !== pending || next.readyState !== 'live') return;
      if (settle) settle(false);
      else onFault();
    });
    return ready;
  }
  const timer = window.setInterval(() => draw(), 1000 / 30);
  return { stream, replace, close() {
    clearInterval(timer);
    replace();
    stream.getTracks().forEach(t => t.stop());
  } };
}
