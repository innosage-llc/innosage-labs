import assert from 'node:assert/strict';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { artifact, commit } from './core.mjs';

const targets = new Map([
  ['staging', ['recorder-web-staging', 'recorder-staging.innosage.co']],
  ['production', ['recorder-web-production', 'recorder.innosage.co']],
]);

// This only emits Wrangler configuration. Operators publish using the release
// record for the chosen build, which can predate the current Staging build.
export function releaseConfig(environment, archive, sourceCommit, expectedDigest) {
  assert.ok(targets.has(environment), 'choose staging or production');
  commit(sourceCommit);
  assert.match(expectedDigest, /^[0-9a-f]{64}$/, 'expected archive SHA-256 required');
  const manifest = JSON.parse(readFileSync(join(archive, 'manifest.json'), 'utf8'));
  assert.equal(manifest.commit, sourceCommit, 'source commit differs from release record');
  assert.equal(manifest.sha256, expectedDigest, 'digest differs from release record');
  const files = artifact(join(archive, 'site'));
  assert.equal(files.sha256, expectedDigest, 'archived site bytes changed');
  assert.deepEqual(files.files, manifest.files, 'file manifest changed');

  const [name, hostname] = targets.get(environment);
  return {
    name,
    compatibility_date: '2026-04-27',
    workers_dev: false,
    preview_urls: false,
    assets: { directory: './site', html_handling: 'force-trailing-slash', not_found_handling: 'none' },
    routes: [{ pattern: hostname, custom_domain: true }],
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const args = process.argv.slice(2);
  assert.equal(args.length, 4, 'usage: web-release-config.mjs <staging|production> <archive> <full commit> <sha256>');
  console.log(JSON.stringify(releaseConfig(...args), null, 2));
}
