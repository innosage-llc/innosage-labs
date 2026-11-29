import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { requireThat } from './core.mjs';

export function checkBundleInputs(root, env) {
  const project = realpathSync(root);
  requireThat(realpathSync(env.PROJECT_ROOT) === project &&
    realpathSync(resolve(project,env.ENTRY_FILE)) === join(project,'index.ts'), 'unexpected effective Recorder entry');
  const fromApp = createRequire(join(project,'package.json'));
  const fromExpo = createRequire(fromApp.resolve('expo/package.json'));
  requireThat(
    realpathSync(env.NODE_BINARY) === realpathSync(process.execPath) &&
    realpathSync(env.CLI_PATH) === realpathSync(fromExpo.resolve('@expo/cli')) &&
    env.BUNDLE_COMMAND === 'export:embed', 'unexpected effective Recorder iOS bundle inputs');
  for (const key of ['EXPO_OVERRIDE_METRO_CONFIG','BUNDLE_CONFIG','EXTRA_PACKAGER_ARGS','SKIP_BUNDLING']) {
    requireThat(!env[key], 'unexpected Recorder bundle override: '+key);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) checkBundleInputs(process.argv[2], process.env);
