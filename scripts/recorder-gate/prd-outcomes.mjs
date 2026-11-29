import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, basename, join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { PLATFORMS, sameCandidate, requireThat } from './core.mjs';

const app = 'examples/ai-recorder/';
const matrix = app + 'docs/platform-parity.md';
const readme = app + 'README.md';
const dependency = 'b4aca59089eeaf519220b80b39e1ceca3a4b9cb7';
export const contracts = {
  'library-import': {
    policy: ['libraryImport.ts','m4aDuration.ts'],
    entry: 'App.tsx',
    inputs: ['index.ts','captureSession.ts','ui/RootShell.tsx','ui/AppChrome.tsx','browserDatabase.web.ts',
      'scripts/fixtures/library-import.mjs','scripts/fixtures/recorder-test-tone.m4a','package.json','package-lock.json','app.config.js','app.json',
      'modules/recorder-media-probe/','scripts/library-import-web.mjs'],
    adapters: {
      android:['ui/RootShell.tsx','ui/AppChrome.tsx','mediaLibrary.ts','modules/recorder-media-probe/android/'],
      ios:['ui/RootShell.ios.tsx','mediaLibrary.ts','modules/recorder-media-probe/ios/'],
      web:['ui/RootShell.tsx','ui/AppChrome.web.tsx','mediaLibrary.web.ts','localFiles.web.ts'],
    },
  },
};

function rows(text) {
  const section = text.split('## Candidate outcomes')[1]?.split(/^## /m)[0] ?? '';
  return section.split('\n').filter(line => line.startsWith('| ') && !line.startsWith('| Outcome |'));
}

export function changedOutcomes(before, after, promiseChanged) {
  const previous = rows(before), current = rows(after);
  requireThat(current.length > 0, 'Recorder outcome matrix missing');
  const changed = current.filter(row => !previous.includes(row));
  const removed = previous.filter(row => !current.includes(row));
  requireThat((!promiseChanged && !removed.length) || changed.length, 'changed PRD needs a revised outcome row');
  return changed.map(row => {
    const key = row.match(/<!-- outcome:([a-z0-9-]+) -->/)?.[1];
    requireThat(key && Object.hasOwn(contracts,key), 'changed outcome needs its shared policy, adapters and platform observers');
    requireThat(row.split('|').slice(1,-1).length === 4 && row.split('|').slice(2,-1).every(cell => cell.trim()), 'changed outcome lacks a platform');
    return key;
  });
}

export function verifyMountedFile(root,platform,file) {
  const stem = file.replace(/(?:\.(?:android|ios|web|native))?\.tsx?$/, '');
  // Metro prefers platform, then native, then the unsuffixed implementation.
  const names = new Set(readdirSync(dirname(join(root,file))));
  const suffixes = [platform,...(platform === 'web' ? [] : ['native']),''];
  const available = suffixes.flatMap(suffix => ['ts','tsx','js','jsx','mjs','cjs','json'].map(ext =>
    [stem,suffix,ext].filter(Boolean).join('.'))).filter(name => names.has(basename(name)));
  // More than one extension makes resolution depend on Metro's extension order.
  requireThat(available.every(name => name.split('.').at(-1) === file.split('.').at(-1)),
    'ambiguous entry or adapter: '+available.join(', '));
  const selected = available[0];
  requireThat(selected === file, 'unregistered '+platform+' adapter or entry: '+selected);
}

export function verifyMetroConfiguration(source) {
  requireThat(!process.env.EXPO_OVERRIDE_METRO_CONFIG, 'unregistered Expo Metro config override');
  // An enclosing npm workspace can extend Expo's search beyond this checkout.
  // Inspect all ancestors before running the bundler, even without node_modules.
  for (let dir = resolve(source,app); ; dir = dirname(dir)) {
    const manifests = [join(dir,'package.json')];
    const settings = ['', 'js','cjs','mjs','json','ts','cts','mts'].flatMap(ext =>
      ['metro.config'+(ext ? '.'+ext : ''), '.config/metro'+(ext ? '.'+ext : '')].map(file => join(dir,file)));
    requireThat(!settings.some(file => existsSync(file)) &&
      manifests.every(file => !existsSync(file) || !Object.hasOwn(JSON.parse(readFileSync(file,'utf8')),'metro')),
      'unregistered Recorder Metro resolver configuration');
    if (dir === resolve(source,app) && existsSync(manifests[0])) {
      const manifest = JSON.parse(readFileSync(manifests[0],'utf8'));
      requireThat(['browser','react-native'].every(key => !Object.hasOwn(manifest,key)),
        'unregistered Recorder package redirect');
    }
    if (dir === dirname(dir)) break;
  }
}

// Expo generates these scripts after preflight and sources them during bundling.
// A fresh gate build only needs the selected Node runtime.
export function verifyXcodeEnvironment(ios) {
  for (const name of ['.xcode.env','.xcode.env.updates','.xcode.env.local']) {
    const file = join(ios,name);
    if (!existsSync(file)) continue;
    const lines = readFileSync(file,'utf8').split('\n').map(line => line.trim()).filter(line => line && !line.startsWith('#'));
    requireThat(lines.every(line => line === 'export NODE_BINARY=$(command -v node)' ||
      line === 'export NODE_BINARY='+process.execPath), 'unregistered Recorder Xcode bundle environment');
  }
}

export function requiredOutcomes(source, candidate, paths) {
  verifyMetroConfiguration(source);
  requireThat(JSON.parse(readFileSync(join(source,app,'package.json'),'utf8')).main === 'index.ts',
    'unregistered Recorder package entry');
  const read = file => readFileSync(join(source,file),'utf8');
  const git = (...args) => execFileSync('git',args,{cwd:source,encoding:'utf8',stdio:['ignore','pipe','pipe']});
  let base = candidate.base;
  // #146 adopts the matrix from the explicit build 18 dependency. Once main
  // contains the matrix, every comparison uses the candidate's current base.
  if (!git('ls-tree',base,'--',matrix).trim()) {
    git('merge-base','--is-ancestor',base,dependency);
    git('merge-base','--is-ancestor',dependency,candidate.head);
    base = dependency;
  }
  const promise = text => text.split('## Product promise and release status')[1]?.split('\n### ')[0]?.trim();
  const required = new Set(changedOutcomes(git('show',base+':'+matrix),read(matrix),
    promise(git('show',base+':'+readme)) !== promise(read(readme))));
  for (const [key,contract] of Object.entries(contracts)) {
    const files = [contract.entry,...contract.policy,...contract.inputs,...Object.values(contract.adapters).flat()];
    if (paths.some(path => files.some(file => file.endsWith('/') ? path.startsWith(app+file) : path === app+file)) ||
        paths.some(path => path.startsWith('scripts/recorder-gate/') || path === 'scripts/auto-merge-ci.mjs')) required.add(key);
    for (const file of files) requireThat(existsSync(join(source,app,file)), 'missing outcome source: '+file);
    for (const [platform, adapters] of Object.entries(contract.adapters)) {
      for (const file of [contract.entry, ...adapters].filter(name => /\.tsx?$/.test(name))) {
        verifyMountedFile(join(source,app),platform,file);
      }
    }
    for (const policy of contract.policy) {
      const folder = dirname(join(source,app,policy)), stem = basename(policy,'.ts');
      requireThat(!readdirSync(folder).some(name => name.startsWith(stem+'.') && /\.(android|ios|native|web)\.[cm]?[jt]sx?$/.test(name)), 'platform fork: '+policy);
      requireThat(!/\bPlatform\s*\.\s*(OS|select)\b/.test(read(app+policy)), 'platform branching in '+policy);
    }
    requireThat(PLATFORMS.every(p => contract.adapters[p]?.length), 'missing adapter registration');
    requireThat(read(matrix).includes('<!-- outcome:'+key+' -->'), 'registered outcome missing from matrix');
  }
  return [...required];
}

export function verifyOutcome(receipt, platform, candidate, artifact) {
  requireThat(receipt?.candidate && sameCandidate(receipt.candidate,candidate) && receipt.platform === platform &&
    receipt.artifact === artifact?.sha256 && /^[0-9a-f]{64}$/.test(receipt.artifact), 'outcome evidence missing or stale');
  requireThat(receipt.outcome === 'library-import' && /^Import-\d+-[a-f0-9-]+\.m4a$/.test(receipt.id) &&
    receipt.sha256 === '07b0d24a10e960aa9b45bfff066318cd946da98d521d39b2ad2e51f8575fecb7', 'Library identity or fixture digest missing');
  if (platform === 'android') requireThat(receipt.airplaneMode === true && receipt.noDefaultNetwork === true &&
    receipt.monitoredLaunches === 4 && receipt.processProxyHttpAttempts === 0 && receipt.expoFetchControlAttempts > 0, 'missing emulator network controls');
  if (platform === 'ios') requireThat(receipt.offline === 'Simulator Recorder HTTP transport' && receipt.offlineLaunches === 4,
    'missing Simulator network failure controls');
  const cases = ['cancel','repeat','forged','damaged','save-failure','retry', 'offline-playback'];
  requireThat(cases.every(test => receipt.cases?.includes(test)), 'incomplete Library entry scenarios');
}
