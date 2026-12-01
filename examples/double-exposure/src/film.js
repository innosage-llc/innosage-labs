import {
  AudioBufferSource,
  BufferTarget,
  CanvasSource,
  Mp4OutputFormat,
  Output,
  canEncodeAudio,
  canEncodeVideo,
} from 'mediabunny';
import { FPS, FRAMES, SECONDS, revealAngle } from './optics.js';
import { Bench } from './bench.js';

export function download(blob, name) {
  const url = URL.createObjectURL(blob),
    a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

// Two struck-bronze notes and the soft bearing noise as the block turns.
// All samples are synthesized locally; the score ends before the last frame.
export function score() {
  const rate = 48000,
    b = new AudioBuffer({
      length: rate * SECONDS - 2048,
      sampleRate: rate,
      numberOfChannels: 1,
    }),
    out = b.getChannelData(0);
  let seed = 1604,
    low = 0;
  const notes = [
    [0.12, 293.66, 0.38],
    [3.54, 440, 0.19],
    [6.32, 392, 0.31],
    [6.39, 587.33, 0.13],
  ];
  for (let i = 0; i < out.length; i++) {
    const t = i / rate;
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    low = 0.985 * low + 0.015 * (seed / 2147483648 - 1);
    const motion = Math.abs(
      revealAngle((t + 0.007) / SECONDS) - revealAngle(t / SECONDS),
    );
    let v = low * 0.55 * motion;
    for (const [when, f, amp] of notes) {
      const dt = t - when;
      if (dt < 0 || dt > 2.9) continue;
      let ring = 0;
      for (const [ratio, gain, decay] of [
        [1, 1, 1.27],
        [2.73, 0.35, 0.62],
        [4.16, 0.17, 0.28],
        [6.14, 0.05, 0.16],
      ])
        ring +=
          gain * Math.sin(2 * Math.PI * f * ratio * dt) * Math.exp(-dt / decay);
      v += amp * ring * (1 - Math.exp(-dt * 200));
    }
    out[i] = Math.tanh(v) * Math.min(1, (out.length / rate - t) / 0.31);
  }
  return b;
}
export function filmRig(light = 'parallel') {
  const canvas = document.createElement('canvas');
  canvas.width = 720;
  canvas.height = 1280;
  const bench = new Bench(canvas);
  return {
    canvas,
    frame(t) {
      bench.draw(revealAngle(t), light, { film: true, t });
    },
    dispose() {
      bench.dispose();
    },
  };
}
export async function makeFilm(light, progress = () => {}) {
  const config = {
    width: 720,
    height: 1280,
    bitrate: 6_000_000,
    frameRate: FPS,
  };
  if (!(await canEncodeVideo('avc', config)))
    throw new Error(
      '本机缺少 H.264 编码器。可打开示例短片，或在 Chrome / Edge 导出。',
    );
  const rig = filmRig(light),
    target = new BufferTarget(),
    output = new Output({
      target,
      format: new Mp4OutputFormat({ fastStart: 'in-memory' }),
    });
  const video = new CanvasSource(rig.canvas, {
    codec: 'avc',
    bitrate: 6_000_000,
    keyFrameInterval: 1,
  });
  output.addVideoTrack(video, { frameRate: FPS });
  try {
    const audio = (await canEncodeAudio('aac', {
      numberOfChannels: 1,
      sampleRate: 48000,
      bitrate: 96000,
    }))
      ? new AudioBufferSource({ codec: 'aac', bitrate: 96000 })
      : null;
    if (audio) output.addAudioTrack(audio);
    await output.start();
    if (audio) {
      await audio.add(score());
      audio.close();
    }
    for (let i = 0; i < FRAMES; i++) {
      rig.frame(i / (FRAMES - 1));
      await video.add(i / FPS, 1 / FPS);
      if (i % 5 === 0) {
        progress((i + 1) / FRAMES);
        await new Promise((ok) => setTimeout(ok, 0));
      }
    }
    await output.finalize();
    progress(1);
    return new Blob([target.buffer], { type: 'video/mp4' });
  } catch (e) {
    await output.cancel().catch(() => {});
    throw e;
  } finally {
    rig.dispose();
  }
}
