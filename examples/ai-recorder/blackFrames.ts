import type { VideoSample } from 'mediabunny';

// Only discard repeats of a verified black picture. A dark or stationary
// interview, a single slide or even one visible pixel must survive.
export function uniformBlack(bytes: Uint8Array, pixels: number, fullRange: boolean) {
  if (!pixels || pixels % 8 || bytes.byteOffset % 4 || bytes.byteLength !== pixels * 1.5) return false;
  const words = new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  const black = fullRange ? 0 : 0x10101010;
  for (let i = 0; i < pixels / 4; i++) if (words[i] !== black) return false;
  for (let i = pixels / 4; i < words.length; i++) if (words[i] !== 0x80808080) return false;
  return true;
}

export function sparseBlackFrames(end: number) {
  let buffer = new Uint8Array(0);
  let lastBlack = -Infinity;
  async function isBlack(sample: VideoSample) {
    if (sample.format !== 'NV12' && sample.format !== 'I420') return false;
    const { width, height } = sample.visibleRect;
    const bytes = sample.allocationSize();
    if (bytes !== width * height * 1.5) return false;
    if (buffer.length !== bytes) buffer = new Uint8Array(bytes);
    await sample.copyTo(buffer);
    return uniformBlack(buffer, width * height, sample.colorSpace.fullRange === true);
  }
  return async (sample: VideoSample) => {
    // Some hardware decoders can encode a surface but cannot read its planes.
    // A failed read is never evidence of black.
    if (!await isBlack(sample).catch(() => false)) {
      lastBlack = -Infinity;
      return sample;
    }
    // Keep the first black frame exactly on the boundary, a seekable heartbeat
    // and the final sample. MP4 samples span the interval to the next timestamp.
    if (sample.timestamp - lastBlack < 1 && sample.timestamp + sample.duration < end - 0.001) return null;
    lastBlack = sample.timestamp;
    return sample;
  };
}
