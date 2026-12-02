import { createHash, randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const modelSha = 'e6af4d4c444f3dab01d991bb9b7d5af98eb979e329f6c8880a19d5553561ed25';
const input = process.argv[2] ?? process.env.RECORDER_LOCAL_VOICE_ASSETS;
const cache = join(process.env.RECORDER_BROWSER_VOICE_CACHE ?? join(homedir(), '.cache', 'innosage-recorder'), modelSha);
const cachedModel = join(cache, 'campplus.onnx');
let model;
let fromCache = false;
try {
  model = await readFile(input ? resolve(input, 'campplus.onnx') : cachedModel);
  fromCache = !input;
} catch (error) {
  if (input || error.code !== 'ENOENT') throw error;
  if (process.env.npm_config_offline === 'true' || process.env.RECORDER_GATE_OFFLINE === '1') {
    throw new Error('Provide the pinned CAM++ model with RECORDER_LOCAL_VOICE_ASSETS before the offline export.');
  }
  const url = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx';
  const response = await fetch(url, { signal: AbortSignal.timeout(120000) });
  if (!response.ok) throw new Error('Could not obtain the pinned CAM++ model. Set RECORDER_LOCAL_VOICE_ASSETS for an offline build.');
  model = Buffer.from(await response.arrayBuffer());
}
if (createHash('sha256').update(model).digest('hex') !== modelSha) throw new Error('Unexpected CAM++ model digest.');
if (!fromCache) {
  await mkdir(cache, { recursive: true });
  const cacheTemp = join(cache, 'campplus.' + randomUUID() + '.tmp');
  try {
    await writeFile(cacheTemp, model);
    await rename(cacheTemp, cachedModel);
  } finally { await rm(cacheTemp, { force: true }); }
}
const require = createRequire(import.meta.url);
const pkg = dirname(require.resolve('@sherpaw/speaker-identification/package.json'));
if (JSON.parse(await readFile(join(pkg, 'package.json'), 'utf8')).version !== '0.3.0') throw new Error('Unexpected browser speaker runtime version.');
const dir = join(root, 'public', 'voice-assets');
const temp = await mkdtemp(dir + '.preparing-');
try {
  const runtime = join(temp, 'runtime');
  await mkdir(runtime);
  const dist = join(pkg, 'dist');
  const wasm = await readFile(join(dist, 'prebuilt/speaker-embedding.wasm'));
  if (createHash('sha256').update(wasm).digest('hex') !== 'f485670f5a6bd413fa13cec0b876ec942c0fae31fd6f1631c8fb15079ab91788') {
    throw new Error('The browser speaker runtime did not match its qualified SHA-256.');
  }
  for (const name of await readdir(dist)) {
    if (name.endsWith('.js') || name === 'prebuilt') await cp(join(dist, name), join(runtime, name), { recursive: true });
  }
  // Cloudflare Workers Static Assets permits 25 MiB per asset.
  const half = 16 * 1024 * 1024;
  await writeFile(join(temp, 'model-0.bin'), model.subarray(0, half));
  await writeFile(join(temp, 'model-1.bin'), model.subarray(half));
  await cp(join(pkg, 'LICENSE'), join(temp, 'sherpaw-LICENSE'));
  const notices = join(root, 'modules/recorder-voice/android/src/device/assets');
  for (const name of ['sherpa-onnx-LICENSE.txt', 'onnxruntime-LICENSE.txt']) await cp(join(notices, name), join(temp, name));
  await writeFile(join(temp, 'NOTICE.txt'), [
    'CAM++ speech_campplus_sv_zh-cn_16k-common by ModelScope / 3D-Speaker, Apache 2.0.',
    'Model publisher: https://modelscope.cn/models/iic/speech_campplus_sv_zh-cn_16k-common',
    'ONNX conversion by k2-fsa/sherpa-onnx. The SHA-256 of the original and reassembled ONNX is ' + modelSha + '.',
    'sherpa-onnx and the Sherpaw speaker-identification 0.3.0 wrapper are licensed under Apache 2.0.',
    'https://github.com/k2-fsa/sherpa-onnx and https://github.com/moeru-ai/sherpaw',
    'ONNX Runtime: Copyright (c) Microsoft Corporation. MIT License. https://github.com/microsoft/onnxruntime',
  ].join('\n') + '\n');
  await rm(dir, { recursive: true, force: true });
  await rename(temp, dir);
} finally { await rm(temp, { recursive: true, force: true }); }
console.log('Prepared browser CAM++ assets at ' + dir + ' (' + modelSha + ').');
