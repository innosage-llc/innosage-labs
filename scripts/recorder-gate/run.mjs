#!/usr/bin/env node
// Canonical local CI/startup-only entry point. This command cannot merge.
import { join } from 'node:path';
import { cli, loadCandidate, outDir, checkout, sourceIdentity, assertSnapshot, prSnapshot, run } from './host.mjs';
import { changedPaths, requireThat, writeJSON } from './core.mjs';
import { localCI } from './local-ci.mjs';
import { aggregate } from './aggregate.mjs';
import { keepSimulatorOption } from './simulator.mjs';
import { withCandidateWorktree } from './workspace.mjs';

async function main() {
  const o = cli(process.argv.slice(2), ['candidate','output','android','ios-runtime','keep-ios-simulator','keep-source']);
  requireThat(o['keep-source'] === undefined || o['keep-source'] === 'true', 'use --keep-source true to retain the candidate worktree');
  const candidate = loadCandidate(o.candidate); const output = outDir(o.output);
  const receipt = { candidate, status: 'FAIL' };
  try {
    assertSnapshot(candidate, prSnapshot(candidate.repo, candidate.pr));
    await withCandidateWorktree({ output, receipt, keep: o['keep-source'] === 'true' }, async ({ source, deferSourceCleanup }) => {
      checkout(candidate, source);
      const paths = changedPaths(run('git', ['diff','--name-status','-z','--find-renames',candidate.base,candidate.head]));
      receipt.ci = localCI(source, paths, output); sourceIdentity(source,candidate);
      receipt.startup = await aggregate({ source,candidate,paths,output,deferSourceCleanup,targets:{
        android:o.android, iosRuntime:o['ios-runtime'], keepIosSimulator:keepSimulatorOption(o['keep-ios-simulator']),
      } });
      sourceIdentity(source,candidate);
    });
    assertSnapshot(candidate,prSnapshot(candidate.repo,candidate.pr)); receipt.status='PASS';
  } catch(e) { receipt.error=e.message; if(e.ciReceipt) receipt.ci=e.ciReceipt; throw e; }
  finally { writeJSON(join(output,'local-gate.json'),receipt); }
}
main().catch(e=>{ console.error(e.message);process.exitCode=1; });
