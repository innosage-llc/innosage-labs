#!/usr/bin/env python3
"""Photo Curator v2.1 advisory review benchmark. No media path is accepted."""
import argparse
import io
import json
import multiprocessing
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import zipfile

import albums
import codex_review
import report
import suite

SKILL = 'examples/is-photo-curator-v2.1/skill/is-photo-curator'
QUICK = ('fresh-15', 'fresh-16', 'fresh-17', 'retry', 'missing')


def git(*args):
    return subprocess.check_output(['git', *args], cwd=albums.EXAMPLE).decode().strip()


def resolve(compare):
    revisions = {}
    if compare:
        origin = git('remote', 'get-url', 'origin')
        if not re.fullmatch(r'(?:git@github\.com:|https://github\.com/)innosage-llc/innosage-labs(?:\.git)?', origin):
            raise SystemExit('Use a Labs clone with the official GitHub origin.')
        # Another comparison or PR rehearsal may fetch concurrently. Never read FETCH_HEAD.
        ref = git('ls-remote', '--exit-code', '--refs', 'origin', 'refs/heads/main')
        match = re.fullmatch(r'([0-9a-f]{40})\s+refs/heads/main', ref)
        if not match:
            raise SystemExit('Cannot resolve a unique Labs main commit.')
        revisions['baseline'] = match[1]
        git('fetch', '--quiet', '--no-tags', '--no-write-fetch-head', 'origin', match[1])
    revisions['candidate'] = git('rev-parse', 'HEAD')
    if git('status', '--porcelain', '--', 'skill', 'benchmarks', 'tests/fixtures/slices'):
        raise SystemExit('Run from a clean benchmark, fixture and skill checkout.')
    return revisions


def extract(sha, folder):
    archive = subprocess.check_output(['git', 'archive', '--format=zip', f'{sha}:{SKILL}'],
                                      cwd=albums.EXAMPLE.parents[1])
    with zipfile.ZipFile(io.BytesIO(archive)) as bundle:
        bundle.extractall(folder)
    return folder / 'scripts'


def worker(scripts, bank, cases, threads, extra, result):
    # The runtime imports sibling modules by name. Isolate both snapshots and native stdout.
    sys.path.insert(0, str(scripts))
    with open(os.devnull, 'wb') as sink:
        os.dup2(sink.fileno(), 1)
        rows = suite.run(bank, cases, threads, extra)
        result.write_text(json.dumps([rows, sorted(threads or ())]))


def measure(scripts, bank, cases, threads=None, extra=False):
    with tempfile.TemporaryDirectory() as folder:
        result = Path(folder) / 'rows.json'
        process = multiprocessing.get_context('spawn').Process(
            target=worker, args=(scripts, bank, cases, threads, extra, result))
        process.start()
        process.join()
        if process.exitcode:
            raise SystemExit('Benchmark did not finish. Inspect local workflow errors.')
        rows, seen = json.loads(result.read_text())
        if threads is not None:
            threads.update(seen)
        return rows


def execute(args):
    revisions = resolve(args.compare or args.live or args.extra_frame)
    source = 'measured' if args.live else 'simulated'
    cases = (albums.LIVE if args.live else ('long',) if args.extra_frame else
             albums.CASES if args.suite else QUICK)
    cli = codex_review.login() if args.live else None
    with tempfile.TemporaryDirectory() as folder:
        temp = Path(folder)
        scripts = {side: extract(sha, temp / side) for side, sha in revisions.items()}
        sys.path.insert(0, str(scripts['candidate']))
        import hero_sample
        bank = temp / 'fixtures'
        albums.generate(bank, hero_sample, cases)
        runs = []
        threads = set() if args.live else None
        blocked = None if cli else 'ChatGPT sign-in or CLI unavailable'
        for index in range(3 if args.live else 1):
            pair = {}
            for side in (reversed(scripts) if index % 2 else scripts):
                if args.live and blocked:
                    pair[side] = [suite.blocked(c, albums.fixture(bank, c)[3], blocked) for c in cases]
                    continue
                pair[side] = measure(scripts[side], bank, cases, threads,
                                     side == 'candidate' and args.extra_frame)
                if args.live and any(r['gap'] and r['raw'] is None for r in pair[side]):
                    blocked = 'previous measurement unavailable'
            runs.append(pair)
        return report.build(runs, cases, source, cli, revisions, args.explanation, args.evidence)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--suite', action='store_true', help='all offline scenarios')
    mode.add_argument('--live', action='store_true', help='use ChatGPT sign-in for 3 pairs per photo case (consumes usage)')
    mode.add_argument('--extra-frame', action='store_true', help='compare an extra detail request on the long clip')
    parser.add_argument('--compare', action='store_true', help='fetch current Labs main for comparison')
    parser.add_argument('--explanation', help='short public annotation')
    parser.add_argument('--evidence', help='public Labs issue or PR link')
    parser.add_argument('--out', type=Path, help='write sanitized JSON to a new file')
    args = parser.parse_args()
    if args.explanation and not re.fullmatch(r'[\w ,.!?()\-]{1,160}', args.explanation):
        parser.error('Use a short plain-text explanation without paths, links or private details.')
    if args.evidence and not re.fullmatch(
            r'https://github\.com/innosage-llc/innosage-labs/(issues|pull)/\d+(?:#issuecomment-\d+)?',
            args.evidence):
        parser.error('Use a public Labs issue or pull request link.')
    if args.out and (args.out.exists() or not args.out.parent.is_dir()):
        parser.error('Choose a new output file in an existing directory.')
    document = execute(args)
    if args.out:
        with args.out.open('x', encoding='utf-8') as output:
            json.dump(document, output, indent=2, ensure_ascii=False)
            output.write('\n')
    print(report.render(document))


if __name__ == '__main__':
    main()
