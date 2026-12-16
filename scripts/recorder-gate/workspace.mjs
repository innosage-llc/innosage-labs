import { existsSync, lstatSync, mkdtempSync, realpathSync, rmdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { requireThat, writeJSON } from './core.mjs';
import { run } from './host.mjs';

export async function withCandidateWorktree({ output, receipt, keep = false }, action) {
  const directory = mkdtempSync(join(tmpdir(), 'labs-startup-'));
  const source = join(directory, 'source');
  const workspace = receipt.workspace = { source, cleanup: 'pending' };
  const marker = join(output, 'workspace.json');
  const deferSourceCleanup = reason => {
    workspace.cleanup = 'deferred';
    workspace.reason ??= reason;
  };
  try {
    writeJSON(marker, workspace);
    return await action({ source, deferSourceCleanup });
  } catch (error) {
    if (error?.ciReceipt && (error.code === 'ETIMEDOUT' || error.ciReceipt.commands?.some(command => command.signal))) {
      deferSourceCleanup('A local CI command was interrupted.');
    }
    throw error;
  } finally {
    try {
      if (workspace.cleanup === 'pending' && keep) workspace.cleanup = 'kept';
      if (workspace.cleanup === 'pending') {
        // Git removes ignored build products from this clean detached checkout.
        // A dirty or locked checkout stays available for review.
        if (existsSync(source)) {
          requireThat(lstatSync(source).isDirectory(), 'unexpected candidate worktree path');
          const gitFile = join(source, '.git');
          if (existsSync(gitFile)) {
            requireThat(lstatSync(gitFile).isFile(), 'expected a linked candidate worktree');
            run('git', ['worktree', 'remove', source], { cwd: source });
          } else {
            rmdirSync(source);
          }
        }
        rmdirSync(directory);
        workspace.cleanup = 'removed';
      }
    } catch (error) {
      workspace.cleanup = 'failed';
      workspace.reason = error.message;
      console.warn(`Could not release the candidate worktree at ${source}. ${error.message}`);
    } finally {
      writeJSON(marker, workspace);
    }
  }
}

export function releaseXcodeCaches(derived) {
  if (!existsSync(derived)) return;
  requireThat(lstatSync(derived).isDirectory(), 'expected a real Xcode build directory');
  const root = realpathSync(derived);
  for (const relative of [
    'Build/Intermediates.noindex', 'ModuleCache.noindex', 'Index.noindex',
    'SDKExplicitPrecompiledModules', 'SDKStatCaches.noindex', 'CompilationCache.noindex',
  ]) {
    const candidate = join(root, relative);
    if (!existsSync(candidate)) continue;
    requireThat(realpathSync(candidate) === candidate, `Unexpected link in Xcode cache: ${relative}`);
    rmSync(candidate, { recursive: true, force: true });
  }
}
