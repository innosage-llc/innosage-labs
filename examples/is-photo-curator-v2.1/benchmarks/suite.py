"""Run one suite in a process bound to one skill snapshot."""
from pathlib import Path
import shutil
import subprocess
import tempfile

import albums
from replay import Review
from usage import score


def blocked(case, scope, reason):
    return dict(**scope, case=case, status='blocked', gap=reason, completed=0,
                missing=scope['eligible'], reused=None, rechecked=None,
                work={}, quality={}, **score(None, scope))


def scenario(bank, cases, cache, threads, extra):
    import hero_sample
    import workspace

    with tempfile.TemporaryDirectory() as folder:
        root = Path(folder).resolve() / 'album'
        root.mkdir()
        if cases == ['preview']:
            _, files, _, scope = albums.fixture(bank, 'preview')
            summary = hero_sample.build_preview_workspace(root, workspace)
            # The preview adds a launcher alongside the original media.
            if (summary['originals_total'] != len(files) or not summary['originals_untouched']
                    or any((root / name).read_bytes() != src.read_bytes() for name, src in files.items())):
                raise RuntimeError('preview fixture changed')
            return [dict(**scope, case='preview', gap=None, completed=0, missing=0, reused=0,
                         rechecked=0, status='verified',
                         work=dict(calls=0, originals=summary['originals_total']),
                         quality=dict(originals_untouched=summary['originals_untouched']),
                         **score((0, 0, 0), scope))]
        rt = workspace.runtime_for(root)
        workspace.deploy(rt)
        # Cache only the two immutable native helper binaries across this revision's cases.
        for binary in cache.iterdir():
            shutil.copy(binary, rt / binary.name)
        mods, restore = hero_sample.load_deployed_runtime(rt)
        try:
            review = Review(root, mods, threads)
            rows = []
            for case in cases:
                before, files, targets, scope = albums.fixture(bank, case)
                if before and not rows:
                    albums.materialize(before, root)
                    if review.run('setup') != 'verified':
                        raise RuntimeError('setup failed')
                if rows and rows[-1]['status'] != 'verified':
                    rows.append(blocked(case, scope, 'prior review incomplete'))
                    continue
                for filename in before.keys() - files.keys():
                    (root / filename).unlink()
                albums.materialize({k: v for k, v in files.items() if v != before.get(k)}, root)
                try:
                    status = review.run(case, extra and case == 'long')
                except (ValueError, OSError, subprocess.SubprocessError, KeyError, RuntimeError, TypeError) as exc:
                    if threads is None:
                        raise
                    if not review.meter.counts['calls']:
                        rows.append(blocked(case, scope, 'before measurement (' + type(exc).__name__ + ')'))
                        continue
                    status = 'partial'
                    if not review.meter.counts['rejected']:
                        review.meter.counts['rejected'] += 1
                    if not review.meter.failure:
                        review.meter.failure = 'review incomplete (' + type(exc).__name__ + ')'
                row = review.result(scope, targets, before, status)
                if any(albums.digest((root / k).read_bytes()) != albums.digest(v.read_bytes())
                       for k, v in files.items()):
                    raise RuntimeError('fixture changed')
                rows.append(row)
            for binary in ('preview', 'grids-tool'):
                if (rt / binary).is_file() and not (cache / binary).exists():
                    shutil.copy(rt / binary, cache / binary)
            return rows
        finally:
            restore()


def run(bank, cases, threads=None, extra=False):
    with tempfile.TemporaryDirectory() as helpers:
        results = []
        for case in cases:
            if case == 'add-20' and 'fresh-100' in cases:
                continue
            batch = [case]
            if case == 'fresh-100' and 'add-20' in cases:
                batch.append('add-20')
            if threads is not None and any(r['gap'] and r['raw'] is None for r in results):
                results.extend(blocked(c, albums.fixture(bank, c)[3], 'previous measurement unavailable')
                               for c in batch)
            else:
                results.extend(scenario(bank, batch, Path(helpers), threads, extra))
        return results
