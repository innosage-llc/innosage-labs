import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { run, clean } from './host.mjs';
import { exampleScope, recorderImpact, requireThat, writeJSON } from './core.mjs';

export function localCI(source, paths, output, deps = { run, clean }) {
  deps.clean(source); const commands = []; const receipt = { status:'FAIL',commands };
  function check(command, args, cwd = source, env = {}) {
    const entry={ command, args, cwd: cwd === source ? '.' : cwd.slice(source.length + 1) };commands.push(entry);
    const began=performance.now();let captured;
    try { deps.run(command, args, { cwd, timeout: 1800000, onResult:r=>{captured=r;}, env: { CI: '1', EXPO_NO_TELEMETRY: '1', npm_config_offline: 'true', PYTHONDONTWRITEBYTECODE: '1', ...env } }); }
    finally { entry.exit_code=captured?.status??null;entry.signal=captured?.signal??null;entry.duration_ms=performance.now()-began;writeFileSync(join(output,`ci-${commands.length}.log`),`${captured?.stdout??''}\n${captured?.stderr??''}`); }
  }
  try {
  const { owners, unknown } = exampleScope(paths);
  requireThat(!unknown.size, `unknown example: add its applicable local CI before merging (${[...unknown].join(', ')})`);
  check('git', ['diff', '--check', 'HEAD^1', 'HEAD']);
  const npm = dir => { const cwd = join(source, 'examples', dir); check('npm', ['ci', '--offline', '--no-audit', '--no-fund'], cwd); check('npm', ['run', 'typecheck'], cwd); check('npm', ['test'], cwd); };
  if (paths.some(path => path.startsWith('workflows/fold-and-light-reels/'))) {
    check('python3', ['-B', 'workflows/fold-and-light-reels/check.py']);
  }
  receipt.recorder = recorderImpact(paths);
  const gateChanged = paths.some(path => path === 'scripts/auto-merge-ci.mjs' || path.startsWith('scripts/recorder-gate/'));
  if (gateChanged || receipt.recorder.affected) {
    check(process.execPath, ['--test', 'scripts/recorder-gate/gate.test.mjs']);
  }
  if (receipt.recorder.affected) {
    npm('ai-recorder');
    check('npm', ['run', 'test:ios-device'], join(source, 'examples/ai-recorder'));
    if (paths.some(p => p.startsWith('examples/ai-recorder/server/'))) check(process.env.LABS85_PYTHON ?? 'python3', ['-B','-m','unittest','discover','-s','server','-v'], join(source,'examples/ai-recorder'));
  }
  if (paths.includes('scripts/ios_boot.py')) owners.add('photo-curator-mobile');
  for (const owner of owners) {
    if (owner === 'paper-street' || owner === 'double-exposure') {
      const cwd = join(source, 'examples', owner);
      check('npm', ['ci', '--offline', '--no-audit', '--no-fund'], cwd);
      check('npm', ['test'], cwd);
      check('npm', ['run', 'build'], cwd);
    }
    if (owner === 'is-penpot-studio') check(process.execPath, ['--test', 'connections.test.mjs', 'ios-snapshot.test.mjs', 'setup.test.mjs'], join(source, 'examples', owner));
    if (owner === 'studio-workspace') npm(owner);
    if (owner === 'agent-workbench') {
      const cwd = join(source, 'examples', owner);
      check('npm', ['ci', '--offline', '--ignore-scripts', '--no-audit', '--no-fund'], cwd);
      check('npm', ['test'], cwd);
    }
    if (owner === 'ai-cmo-workbench') check('bash', ['scripts/run-checks.sh'], join(source, 'examples', owner));
    if (owner === 'photo-curator-mobile') check('bash', ['scripts/accept.sh'], join(source, 'examples', owner));
    if (owner === 'x-monitor-budget') check('python3', ['-B', '-m', 'unittest', '-v', 'test_monitor'], join(source, 'examples', owner));
    if (['is-photo-curator', 'is-photo-curator-v2', 'is-photo-curator-v2.1', 'tibo-reset-post-generator'].includes(owner)) {
      check('python3', ['-B', '-m', 'unittest', 'discover', '-s', 'tests', '-v'], join(source, 'examples', owner));
      if (owner === 'is-photo-curator-v2.1') {
        check('python3', ['-B', 'scripts/run_promise_health.py', '--include-ui'], join(source, 'examples', owner));
      }
    }
  }
  // Legacy Mole Disk Watch links route to the same example and suite.
  if (owners.has('is-clean-my-mac') || owners.has('mole-disk-watch')) {
    check('python3', ['-B', '-m', 'unittest', '-v', 'test_disk_watch'], join(source, 'examples', 'is-clean-my-mac'));
  }
  deps.clean(source);receipt.status='PASS';return receipt;
  } catch (error) { receipt.error=error.message;error.ciReceipt=receipt;throw error; } finally { writeJSON(join(output,'applicable-ci.json'),receipt); }
}
