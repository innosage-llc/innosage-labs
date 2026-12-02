import { readMeetingAudio } from './meetingLibrary.web';
import { browserUploadAudio } from './browserUploadAudio.web';
import { hashRecording } from './hashRecording.web';
import { parseLocalMatchPlan, type VoiceWindow } from './deviceMatchPlan';

const takes = new Map<string, Blob>();
const previews = new Set<string>();

export function createTake(blob: Blob) {
  const url = URL.createObjectURL(blob);
  takes.set(url, blob);
  return url;
}

export function releaseTake(uri: string) {
  if (takes.delete(uri)) URL.revokeObjectURL(uri);
}

export function discardExcerpt(uri: string) {
  if (previews.delete(uri)) URL.revokeObjectURL(uri);
}

export function isReviewedAudio(uri: string) { return previews.has(uri); }

export async function enrollmentBlob(uri: string) {
  return takes.get(uri) ?? await readMeetingAudio(uri);
}

export function verifiedWindows(hash: string, data: string): VoiceWindow[] {
  const plan = parseLocalMatchPlan({ audioSha256: hash, windows: JSON.parse(data) });
  if (!plan) throw new Error('Verified speaker excerpts are unavailable.');
  return plan.windows;
}

export async function verifiedRecording(uri: string, hash: string) {
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('Audio verification is unavailable.');
  const file = await browserUploadAudio(await readMeetingAudio(uri));
  if (await hashRecording(file) !== hash) throw new Error('The saved audio has changed.');
  return file;
}

type PCM = { samples: Float32Array<ArrayBuffer>; sampleRate: number };

// Decode just the requested interval. A four-hour meeting does not need a four-hour PCM allocation.
export async function decodeVoice(blob: Blob, window?: Pick<VoiceWindow, 'startMs' | 'endMs'>): Promise<PCM> {
  const { Input, BlobSource, MP4, WEBM, OGG, AudioBufferSink } = await import('mediabunny');
  const input = new Input({ source: new BlobSource(blob), formats: [MP4, WEBM, OGG] });
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track || (await input.getVideoTracks()).length || !await track.canDecode()) {
      throw new Error('This browser could not decode the local audio.');
    }
    const first = Math.max(0, await track.getFirstTimestamp());
    const start = first + (window ? window.startMs / 1000 : 0);
    const end = window ? first + window.endMs / 1000 : await track.computeDuration();
    const duration = window ? (window.endMs - window.startMs) / 1000 : end - start;
    if (!Number.isFinite(duration) || duration < 2 || duration > (window ? 5.000001 : 30)) {
      throw new Error('Choose 2–30 seconds of one speaker, or a verified meeting excerpt.');
    }
    const sampleRate = await track.getSampleRate();
    if (!Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 96000) {
      throw new Error('Unsupported audio sample rate.');
    }
    const samples = new Float32Array(Math.round(duration * sampleRate));
    const startFrame = Math.round(start * sampleRate);
    let coverage = 0;
    const sink = new AudioBufferSink(track);
    for await (const { timestamp, buffer } of sink.buffers(start, end)) {
      if (buffer.sampleRate !== sampleRate) throw new Error('Audio sample rate changed within this clip.');
      const offset = Math.round(timestamp * sampleRate) - startFrame;
      const source = Math.max(0, -offset, coverage - offset);
      const count = Math.min(buffer.length - source, samples.length - offset - source);
      if (count <= 0) continue;
      // Do not silently fill a hole from another part of the recording.
      if (offset + source > coverage + 1) throw new Error('This excerpt has a gap in the audio.');
      for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
        const values = buffer.getChannelData(channel);
        for (let i = 0; i < count; i++) samples[offset + source + i] += values[source + i] / buffer.numberOfChannels;
      }
      coverage = offset + source + count;
    }
    if (coverage < samples.length - 1) throw new Error('This audio ends before the selected excerpt.');
    // Decoded AAC can overshoot full scale. Native PCM16 playback and CAM++ both use [-1, 1].
    for (let i = 0; i < samples.length; i++) {
      if (!Number.isFinite(samples[i])) throw new Error('The clip contains invalid audio samples.');
      samples[i] = Math.max(-1, Math.min(1, samples[i]));
    }
    return { samples, sampleRate };
  } finally { input.dispose(); }
}

export function createExcerptPreview({ samples, sampleRate }: PCM) {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const fields = new DataView(buffer);
  function ascii(at: number, text: string) {
    for (let i = 0; i < text.length; i++) fields.setUint8(at + i, text.charCodeAt(i));
  }
  ascii(0, 'RIFF'); fields.setUint32(4, buffer.byteLength - 8, true); ascii(8, 'WAVE');
  ascii(12, 'fmt '); fields.setUint32(16, 16, true); fields.setUint16(20, 1, true);
  fields.setUint16(22, 1, true); fields.setUint32(24, sampleRate, true);
  fields.setUint32(28, sampleRate * 2, true); fields.setUint16(32, 2, true);
  fields.setUint16(34, 16, true); ascii(36, 'data'); fields.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const value = Math.max(-1, Math.min(1, samples[i]));
    fields.setInt16(44 + 2 * i, Math.round(value * (value < 0 ? 32768 : 32767)), true);
  }
  const uri = URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' }));
  previews.add(uri);
  return uri;
}

let worker: Worker | undefined;
let sequence = 0;
let idleTimer: ReturnType<typeof setTimeout> | undefined;
const requests = new Map<number, { timeout: ReturnType<typeof setTimeout>; resolve: (v: Float32Array<ArrayBuffer>) => void; reject: (error: Error) => void }>();
export class InsufficientVoice extends Error {}
function stopWorker() {
  worker?.terminate();
  worker = undefined;
  if (idleTimer) clearTimeout(idleTimer);
  for (const req of requests.values()) {
    clearTimeout(req.timeout);
    req.reject(new Error('Local voice analysis stopped. Try again.'));
  }
  requests.clear();
}

export function embedding({ samples, sampleRate }: PCM) {
  if (idleTimer) clearTimeout(idleTimer);
  if (!worker) {
    worker = new Worker('/recorder-speaker.worker.js', { type: 'module', name: 'Local voice analysis' });
    worker.onerror = stopWorker;
    worker.onmessageerror = stopWorker;
    worker.onmessage = ({ data }) => {
      const pending = requests.get(data.id);
      if (!pending) return;
      requests.delete(data.id);
      clearTimeout(pending.timeout);
      if (data.error) pending.reject(data.insufficient ? new InsufficientVoice(data.error) : new Error(data.error));
      else pending.resolve(data.vector);
      if (!requests.size) idleTimer = setTimeout(stopWorker, 90000);
    };
  }
  const id = ++sequence;
  return new Promise<Float32Array<ArrayBuffer>>((resolve, reject) => {
    const timeout = setTimeout(stopWorker, 120000);
    requests.set(id, { resolve, reject, timeout });
    try { worker!.postMessage({ id, samples, sampleRate }, [samples.buffer]); }
    catch (error) { clearTimeout(timeout); requests.delete(id); reject(error); }
  });
}
