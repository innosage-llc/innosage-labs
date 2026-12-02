import { createExtractor, initSpeakerIdentificationModule } from './voice-assets/runtime/index.js';

const modelSha = 'e6af4d4c444f3dab01d991bb9b7d5af98eb979e329f6c8880a19d5553561ed25';
let loading;
class InsufficientVoice extends Error {}

async function extractor() {
  if (!loading) loading = (async () => {
    const pieces = await Promise.all([0, 1].map(async part => {
      const url = new URL('./voice-assets/model-' + part + '.bin', import.meta.url);
      const response = await fetch(url, { credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
      if (!response.ok) throw new Error('Could not load the local speaker model.');
      return new Uint8Array(await response.arrayBuffer());
    }));
    const model = new Uint8Array(pieces[0].length + pieces[1].length);
    model.set(pieces[0]); model.set(pieces[1], pieces[0].length);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', model));
    if (Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('') !== modelSha) {
      throw new Error('The browser speaker model did not pass its integrity check.');
    }
    const module = await initSpeakerIdentificationModule();
    module.FS_createDataFile('/', 'campplus.onnx', model, true, false, false);
    try {
      const engine = createExtractor(module, { model: '/campplus.onnx', minDurationSeconds: 2 });
      if (engine.dimension !== 192) { engine.dispose(); throw new Error('Unexpected speaker model dimensions.'); }
      return engine;
    } finally { module.FS_unlink('/campplus.onnx'); }
  })().catch(error => { loading = undefined; throw error; });
  return loading;
}

self.onmessage = async ({ data }) => {
  const { id, samples, sampleRate } = data;
  try {
    const duration = samples?.length / sampleRate;
    if (!(samples instanceof Float32Array) || !Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 96000 ||
        duration < 2 || duration > 30) throw new Error('Choose 2–30 seconds of speech from one participant.');
    let power = 0;
    for (const value of samples) power += value * value;
    if (!Number.isFinite(power) || power / samples.length <= 1e-6) throw new InsufficientVoice('This excerpt has too little audible speech.');
    const vector = (await extractor()).extract(samples, sampleRate);
    if (vector.length !== 192 || !vector.every(Number.isFinite) || !vector.some(value => value !== 0)) {
      throw new Error('Could not extract a voice fingerprint.');
    }
    self.postMessage({ id, vector }, [vector.buffer]);
  } catch (error) { self.postMessage({ id, insufficient: error instanceof InsufficientVoice, error: error instanceof Error ? error.message : 'Speaker analysis failed.' }); }
  finally { if (samples instanceof Float32Array) samples.fill(0); }
};
