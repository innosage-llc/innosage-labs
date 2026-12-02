// Release exports and the startup gate both package the same checked speaker assets.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const options = process.argv.slice(2);
if (!options.includes('--output-dir')) options.push('--output-dir', 'dist-web');
for (const args of [
  ['scripts/prepare-browser-voice.mjs'],
  [require.resolve('expo/bin/cli'), 'export', '--platform', 'web', ...options],
]) {
  const result = spawnSync(process.execPath, args, {
    cwd, stdio: 'inherit', env: { ...process.env, EXPO_PUBLIC_RECORDER_BROWSER_VOICE_PROFILES: '1' },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
