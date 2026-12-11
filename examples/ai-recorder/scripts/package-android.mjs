#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import policy from '../android-packaging.cjs';

const app = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repo = resolve(app, '../..');
const canonical = /^(?:git@github\.com:|https:\/\/github\.com\/|ssh:\/\/git@github\.com\/)innosage-llc\/innosage-labs(?:\.git)?$/;
const mainRef = 'refs/remotes/origin/main';
const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
const javaTool = name => process.env.JAVA_HOME ? join(process.env.JAVA_HOME, 'bin', name) : name;
const usage = [
  'pr|main --commit <full SHA> [--plan | --out <new directory> [--offline]]',
  'release-plan --commit <approved full main SHA>',
  'release-build --commit <approved full main SHA> --execute-existing-eas',
  'seal-release --commit <approved full main SHA> --aab <file> --build-json <EAS metadata> --previous-version-code <number> --upload-signer <SHA256> --receipt <new JSON file>',
  'check-promotion --aab <file> --receipt <sealed JSON file> --internal-version-code <number> --internal-sha256 <SHA256>',
].join('\n');

function requireThat(condition, message) {
  if (!condition) throw new Error(message);
}
function run(command, args, { cwd = app, env = process.env, live = false } = {}) {
  const result = spawnSync(command, args, { cwd, env, encoding: 'utf8',
    stdio: live ? 'inherit' : ['ignore', 'pipe', 'pipe'] });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(command + ' (' + args[0] + ') failed with exit ' + result.status +
      (result.stderr?.trim() ? ': ' + result.stderr.trim() : ''));
  }
  return result.stdout?.trim() ?? '';
}
function git(...args) { return run('git', args, { cwd: repo }); }
const readJSON = path => JSON.parse(readFileSync(path, 'utf8'));
const output = object => console.log(JSON.stringify(object, null, 2));

function assertCheckout(commit, requireMain) {
  requireThat(policy.fullCommit.test(commit ?? '') && git('rev-parse', 'HEAD') === commit,
    'Check out the exact approved full commit SHA before packaging.');
  requireThat(git('status', '--porcelain=v1', '--untracked-files=all') === '',
    'Use a clean isolated worktree; packaging does not include uncommitted changes.');
  if (requireMain) {
    requireThat(canonical.test(git('remote', 'get-url', 'origin')),
      'The main/release lane requires the canonical InnoSage Labs origin.');
    git('merge-base', '--is-ancestor', commit, mainRef);
  }
}

function apkTools() {
  requireThat(sdk, 'Set ANDROID_HOME or ANDROID_SDK_ROOT to the installed Android SDK.');
  const analyzer = join(sdk, 'cmdline-tools/latest/bin/apkanalyzer');
  const buildTools = join(sdk, 'build-tools');
  const signer = readdirSync(buildTools)
    .filter(name => /^\d+(?:\.\d+)+$/.test(name))
    .sort((a,b) => b.localeCompare(a, undefined, { numeric: true }))
    .map(name => join(buildTools, name, 'apksigner')).find(existsSync);
  requireThat(existsSync(analyzer) && signer, 'Install Android cmdline-tools/latest and build-tools (apkanalyzer and apksigner).');
  return { analyzer, signer };
}
async function fileIdentity(path) {
  requireThat(statSync(path).isFile(), 'Expected a regular artifact file.');
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of createReadStream(path)) { bytes += chunk.length; hash.update(chunk); }
  requireThat(bytes > 0, 'Artifact is empty.');
  return { sha256: hash.digest('hex'), bytes };
}

async function buildPreview(identity, { out, offline }) {
  requireThat(out, 'Select a new output directory outside the worktree using --out.');
  const target = resolve(out);
  const rel = relative(repo, target);
  requireThat(rel && (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) &&
    !existsSync(target), 'The output directory must be new and outside the source worktree.');
  requireThat(!existsSync(join(app, 'android')), 'Use a fresh worktree without generated android/ files.');
  requireThat(process.env.JAVA_HOME, 'Set JAVA_HOME for the Android build (including apkanalyzer).');
  requireThat(existsSync(join(app, 'node_modules/.bin/expo')), 'Install the project lockfile with npm ci first.');
  const { analyzer, signer } = apkTools();
  const env = policy.previewEnvironment(identity, process.env);
  run('./node_modules/.bin/expo', ['prebuild', '--platform', 'android', '--no-install'], { env, live: true });
  run('./gradlew', [':app:assembleDebug', '--console=plain', '--no-daemon', '--max-workers=2',
    ...(offline ? ['--offline', '-Porg.gradle.java.installations.auto-download=false'] : [])],
  { cwd: join(app, 'android'), env, live: true });
  assertCheckout(identity.commit, identity.lane === 'main');

  const apk = join(app, 'android/app/build/outputs/apk/debug/app-debug.apk');
  const manifest = field => run(analyzer, ['manifest', field, apk]);
  requireThat(manifest('application-id') === identity.applicationId && manifest('debuggable') === 'true' &&
    manifest('version-name') === identity.versionName, 'APK manifest does not match its preview lane.');
  run('unzip', ['-tqq', apk, 'assets/index.android.bundle']);
  const receipt = { schema: 1, ...identity, versionCode: Number(manifest('version-code')),
    embeddedBundle: true, signerSha256: policy.parsePreviewSigner(run(signer, ['verify', '--print-certs', apk])),
    ...await fileIdentity(apk) };
  mkdirSync(target);
  const path = join(target, identity.filename);
  copyFileSync(apk, path, constants.COPYFILE_EXCL);
  const copied = await fileIdentity(path);
  requireThat(copied.sha256 === receipt.sha256 && copied.bytes === receipt.bytes, 'The delivered copy failed its integrity check.');
  writeFileSync(path + '.json', JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' });
  output(receipt);
}

function existingRelease(commit) {
  assertCheckout(commit, true);
  return policy.verifyExistingReleaseProfile(readJSON(join(app, 'eas.json')));
}

async function sealRelease(flags) {
  const { commit, aab, 'build-json': metadata, 'previous-version-code': previous,
    'upload-signer': expectedSigner, receipt } = flags;
  existingRelease(commit);
  requireThat(aab?.endsWith('.aab') && metadata && receipt && /^\d+$/.test(previous ?? '') &&
    /^[0-9a-f]{64}$/.test(expectedSigner ?? ''),
  'Provide the signed AAB, EAS metadata, prior Play version, expected public upload certificate digest and new receipt path.');
  const jar = process.env.BUNDLETOOL_JAR;
  requireThat(jar && isAbsolute(jar), 'Set BUNDLETOOL_JAR to the official installed bundletool jar.');
  const path = resolve(aab);
  const manifest = policy.parseBundleManifest(run(javaTool('java'), ['-jar', jar, 'dump', 'manifest', '--bundle=' + path, '--module=base']));
  run('unzip', ['-tqq', path, 'base/assets/index.android.bundle']);
  const verified = run(javaTool('jarsigner'), ['-J-Duser.language=en', '-verify', path]);
  requireThat(/^jar verified\.$/m.test(verified) && !/unsigned entries|treated as unsigned/i.test(verified),
    'AAB JAR signature did not verify all entries.');
  const certificate = run(javaTool('keytool'), ['-J-Duser.language=en', '-printcert', '-jarfile', path]);
  const digest = [...certificate.matchAll(/^\s*SHA256:\s*([A-Fa-f0-9:]+)\s*$/gm)];
  requireThat(digest.length === 1, 'Expected a single EAS AAB upload signer certificate.');
  const data = policy.releaseReceipt({ commit, build: readJSON(resolve(metadata)), manifest,
    previous: Number(previous), expectedSigner, signer: digest[0][1].replaceAll(':', '').toLowerCase(),
    ...await fileIdentity(path) });
  writeFileSync(resolve(receipt), JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
  output(data);
}

async function main() {
  const lane = process.argv[2];
  if (!lane || lane === '--help') { console.log(usage); return; }
  const { values: flags } = parseArgs({ args: process.argv.slice(3), options: {
    commit: { type: 'string' }, out: { type: 'string' }, plan: { type: 'boolean' }, offline: { type: 'boolean' },
    aab: { type: 'string' }, 'build-json': { type: 'string' }, 'previous-version-code': { type: 'string' },
    'upload-signer': { type: 'string' }, receipt: { type: 'string' }, 'internal-version-code': { type: 'string' },
    'internal-sha256': { type: 'string' }, 'execute-existing-eas': { type: 'boolean' },
  } });
  if (lane === 'pr' || lane === 'main') {
    assertCheckout(flags.commit, lane === 'main');
    const identity = policy.previewIdentity(lane, flags.commit);
    if (flags.plan) output(identity);
    else await buildPreview(identity, flags);
  } else if (lane === 'release-plan') {
    const profile = existingRelease(flags.commit);
    output({ lane: 'release', commit: flags.commit, applicationId: policy.productionId, debuggable: false,
      service: 'production-free', profile,
      buildCommand: 'npm run android:package -- release-build --commit ' + flags.commit + ' --execute-existing-eas',
      note: 'Plan only. Use the approved EAS build flow on this SHA. No store upload or promotion is performed.' });
  } else if (lane === 'release-build') {
    requireThat(flags['execute-existing-eas'], 'The authorized release operator must pass --execute-existing-eas.');
    requireThat(!existsSync(join(app, 'android')), 'Use a fresh managed worktree without generated android/ files.');
    const profile = existingRelease(flags.commit); // Recheck clean HEAD at invocation, not only at planning.
    run('eas', ['build', '--platform', 'android', '--profile', profile, '--non-interactive'],
      { env: policy.releaseEnvironment(process.env), live: true });
  } else if (lane === 'seal-release') {
    await sealRelease(flags);
  } else if (lane === 'check-promotion') {
    requireThat(flags.aab?.endsWith('.aab') && flags.receipt && /^\d+$/.test(flags['internal-version-code'] ?? '') &&
      /^[0-9a-f]{64}$/.test(flags['internal-sha256'] ?? ''), 'Provide the sealed AAB/receipt and recorded Internal Testing version code/digest.');
    const checked = policy.verifyPromotion(readJSON(resolve(flags.receipt)), await fileIdentity(resolve(flags.aab)), {
      sha256: flags['internal-sha256'], versionCode: Number(flags['internal-version-code']),
    });
    output({ ...checked, note: 'Local identity check only. No Play state checked, upload or promotion performed.' });
  } else throw new Error(usage);
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
