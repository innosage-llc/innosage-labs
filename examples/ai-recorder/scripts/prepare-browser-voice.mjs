import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const modelSha = 'e6af4d4c444f3dab01d991bb9b7d5af98eb979e329f6c8880a19d5553561ed25';
const input = process.argv[2] ?? process.env.RECORDER_LOCAL_VOICE_ASSETS;
if (!input) throw new Error('Set RECORDER_LOCAL_VOICE_ASSETS to the pinned CAM++ input directory, or pass that directory as an argument.');
const model = await readFile(resolve(input, 'campplus.onnx'));
if (createHash('sha256').update(model).digest('hex') !== modelSha) throw new Error('Unexpected CAM++ model digest.');
const require = createRequire(import.meta.url);
const pkg = dirname(require.resolve('@sherpaw/speaker-identification/package.json'));
if (JSON.parse(await readFile(join(pkg, 'package.json'), 'utf8')).version !== '0.3.0') throw new Error('Unexpected browser speaker runtime version.');
const dir = join(root, 'public', 'voice-assets');
const temp = await mkdtemp(dir + '.preparing-');
try {
  const runtime = join(temp, 'runtime');
  await mkdir(runtime);
  const dist = join(pkg, 'dist');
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
    'ONNX conversion by k2-fsa/sherpa-onnx. The SHA-256 of the original and reassembled ONNX is ' + modelSha + '.',
    'Sherpaw speaker-identification 0.3.0 wraps the sherpa-onnx C API. ONNX Runtime is licensed under MIT.',
  ].join('\n') + '\n');
  await rm(dir, { recursive: true, force: true });
  await rename(temp, dir);
} finally { await rm(temp, { recursive: true, force: true }); }
console.log('Prepared browser CAM++ assets at ' + dir + ' (' + modelSha + ').');
