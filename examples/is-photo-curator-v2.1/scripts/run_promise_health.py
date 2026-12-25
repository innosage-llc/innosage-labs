#!/usr/bin/env python3
"""Run Tier 1 promise contracts and emit normalized promise-health.json.

Adapted from InnoSage Draft's executable product-promise health pattern:
- Joins test outcomes against promises/registry.json at render time (output JSON
  stores only promise IDs, tiers, normalized statuses, and check pointers — never
  stale duplicated promise prose).
- Normalizes statuses to: passed | failed | skipped | missing | blocked.
- Preserves non-zero exit code when any implemented promise fails, is missing, or is blocked.
"""
import argparse
import io
import json
import subprocess
import sys
import unittest
from pathlib import Path

EXAMPLE_DIR = Path(__file__).resolve().parent.parent
DEFAULT_REGISTRY = EXAMPLE_DIR / 'promises' / 'registry.json'
VALID_STATUSES = ('passed', 'flaky', 'failed', 'skipped', 'missing', 'blocked')


def _resolve_test_case(dotted_path: str):
    """Load a single unittest.TestCase method from a dotted node path like tests.mod.Cls.test_fn."""
    parts = dotted_path.split('.')
    if len(parts) < 3:
        return None
    loader = unittest.TestLoader()
    if str(EXAMPLE_DIR) not in sys.path:
        sys.path.insert(0, str(EXAMPLE_DIR))
    tests_dir = str(EXAMPLE_DIR / 'tests')
    if tests_dir not in sys.path:
        sys.path.insert(0, tests_dir)
    # Try both 'tests.mod.Cls.method' and 'mod.Cls.method' so unittest discovery conventions match.
    candidates = [dotted_path]
    if parts[0] == 'tests':
        candidates.append('.'.join(parts[1:]))
    for name in candidates:
        try:
            suite = loader.loadTestsFromName(name)
            if suite.countTestCases() == 1:
                tc = next(iter(suite))
                if type(tc).__name__ != '_FailedTest' and getattr(tc, '_testMethodName', None) == parts[-1]:
                    return suite
        except Exception:
            continue
    return None


def _run_unique_checks(check_paths):
    """Run each unique unittest node path once and return {dotted_path: (status, detail)}."""
    results = {}
    suite_map = {}
    master = unittest.TestSuite()
    for path in sorted(set(check_paths)):
        loaded = _resolve_test_case(path)
        if loaded is None:
            results[path] = ('missing', f'Could not resolve test node: {path}')
            continue
        test_case = next(iter(loaded))
        suite_map[test_case.id()] = path
        master.addTest(test_case)

    if master.countTestCases() == 0:
        return results

    stream = io.StringIO()
    runner = unittest.TextTestRunner(stream=stream, verbosity=1)
    res = runner.run(master)

    failed_ids = {}
    for tc, tb in list(res.failures) + list(res.errors):
        last_line = next((ln.strip() for ln in reversed(tb.splitlines()) if ln.strip()), 'test failed')
        failed_ids[tc.id()] = last_line
    skipped_ids = {tc.id(): reason for tc, reason in res.skipped}

    for tc_id, dotted in suite_map.items():
        if tc_id in failed_ids:
            results[dotted] = ('failed', failed_ids[tc_id])
        elif tc_id in skipped_ids:
            results[dotted] = ('skipped', str(skipped_ids[tc_id]))
        else:
            results[dotted] = ('passed', 'ok')
    return results


def _run_ui_check(script_rel: str):
    """Run a Tier 2 Node/Playwright UI promise check script relative to EXAMPLE_DIR."""
    script_path = EXAMPLE_DIR / script_rel
    if not script_path.is_file():
        return ('missing', f'UI spec not found: {script_rel}')
    try:
        res = subprocess.run(
            ['node', str(script_path)],
            cwd=str(EXAMPLE_DIR),
            capture_output=True,
            text=True,
            check=False,
        )
    except OSError as exc:
        return ('blocked', f'Unable to invoke node for {script_rel}: {exc}')
    if res.returncode == 0:
        return ('passed', 'ok')
    tail = next(
        (ln.strip() for ln in reversed((res.stderr or res.stdout or '').splitlines()) if ln.strip()),
        f'node exited {res.returncode}',
    )
    return ('failed', tail)


def _run_tier3_dryrun(script_rel: str):
    """Run deterministic 0-token Tier 3 scorer self-check (--score-golden)."""
    script_path = EXAMPLE_DIR / script_rel
    if not script_path.is_file():
        return ('missing', f'Tier 3 evaluator not found: {script_rel}')
    try:
        res = subprocess.run(
            [sys.executable, '-B', str(script_path), '--score-golden'],
            cwd=str(EXAMPLE_DIR),
            capture_output=True,
            text=True,
            check=False,
        )
    except OSError as exc:
        return ('blocked', f'Unable to invoke python for {script_rel}: {exc}')
    if res.returncode == 0:
        return ('passed', 'dryrun ok (0-token golden self-check)')
    tail = next(
        (ln.strip() for ln in reversed((res.stderr or res.stdout or '').splitlines()) if ln.strip()),
        f'eval exited {res.returncode}',
    )
    return ('failed', tail)


def _ingest_tier3_results(results_path: Path, promise_id: str):
    """Ingest a real opt-in eval_live_agent.py JSON output for a Tier 3 promise."""
    if not results_path.is_file():
        return ('missing', f'Tier 3 results file not found: {results_path.name}')
    try:
        payload = json.loads(results_path.read_text(encoding='utf-8'))
    except (OSError, ValueError) as exc:
        return ('blocked', f'Invalid Tier 3 results JSON: {exc}')
    if not isinstance(payload, dict):
        return ('blocked', 'Tier 3 results JSON must be an object')
    if payload.get('promise') and payload.get('promise') != promise_id:
        return ('skipped', f'tier3 results targeted {payload.get("promise")}, not {promise_id}')
    status = payload.get('status')
    if status not in ('passed', 'flaky', 'failed', 'skipped', 'blocked'):
        return ('blocked', f'Unrecognized Tier 3 status: {status!r}')
    score = payload.get('score') or {}
    detail = f'ingested mode={payload.get("mode", "unknown")} score={score.get("passed", "?")}/{score.get("total", "?")}'
    if payload.get('failed_checks'):
        detail += f' failed={",".join(map(str, payload["failed_checks"]))}'
    return (status, detail)


def evaluate_promise_health(
    registry_path: Path = DEFAULT_REGISTRY,
    *,
    include_ui: bool = False,
    include_tier3_dryrun: bool = False,
    tier3_results: Path | None = None,
):
    registry = json.loads(Path(registry_path).read_text(encoding='utf-8'))
    promises = registry.get('promises', [])

    tier1_checks = [
        p['positive_check'] for p in promises
        if p.get('status') == 'implemented'
        and p.get('tier') == 'tier1-deterministic'
        and p.get('positive_check')
    ]
    outcomes = _run_unique_checks(tier1_checks)

    rows = []
    counts = {k: 0 for k in VALID_STATUSES}
    exit_code = 0

    for p in promises:
        reg_status = p.get('status', 'unknown')
        tier = p.get('tier')
        check = p.get('positive_check')
        if tier == 'tier3-live-eval' and reg_status in ('implemented', 'opt-in-eval'):
            if tier3_results is not None:
                norm, detail = _ingest_tier3_results(Path(tier3_results), p['id'])
                if norm in ('failed', 'missing', 'blocked'):
                    exit_code = 1
            elif include_tier3_dryrun:
                if not check:
                    norm, detail = ('missing', 'tier3 promise has no positive_check')
                    exit_code = 1
                else:
                    norm, detail = _run_tier3_dryrun(check)
                    if norm in ('failed', 'missing', 'blocked'):
                        exit_code = 1
            else:
                norm = 'skipped'
                detail = 'tier3-live-eval opt-in skipped by default; pass --include-tier3-dryrun or --tier3-results'
        elif reg_status != 'implemented':
            norm = 'skipped'
            detail = f'registry_status={reg_status}'
        elif not check:
            norm = 'missing'
            detail = 'implemented promise has no positive_check'
            exit_code = 1
        elif tier == 'tier2-ui':
            if not include_ui:
                norm = 'skipped'
                detail = 'tier2-ui skipped by default; pass --include-ui to run Playwright spec'
            else:
                norm, detail = _run_ui_check(check)
                if norm in ('failed', 'missing', 'blocked'):
                    exit_code = 1
        else:
            norm, detail = outcomes.get(check, ('missing', 'check did not execute'))
            if norm == 'skipped':
                norm = 'blocked'
                detail = f'implemented check skipped at runtime: {detail}'
            if norm in ('failed', 'missing', 'blocked'):
                exit_code = 1
        counts[norm] += 1
        # Store only IDs/statuses/pointers — never duplicate stale promise prose.
        rows.append({
            'id': p['id'],
            'tier': tier,
            'registry_status': reg_status,
            'status': norm,
            'positive_check': check,
            'detail': detail,
        })

    report = {
        'schema_version': 1,
        'product': registry.get('product'),
        'rubric_version': registry.get('rubric_version'),
        'include_ui': include_ui,
        'include_tier3_dryrun': include_tier3_dryrun,
        'tier3_ingested': tier3_results is not None,
        'summary': counts,
        'all_implemented_passed': exit_code == 0,
        'promises': rows,
    }
    return report, exit_code


def main(argv=None):
    parser = argparse.ArgumentParser(description='Run Tier 1 (and optional Tier 2 UI / Tier 3) promise health checks against promises/registry.json.')
    parser.add_argument('--registry', default=str(DEFAULT_REGISTRY), help='Path to promises/registry.json')
    parser.add_argument('--include-ui', action='store_true', help='Also execute implemented Tier 2 Playwright UI specs')
    parser.add_argument('--include-tier3-dryrun', action='store_true', help='Also execute deterministic 0-token Tier 3 scorer self-check (--score-golden)')
    parser.add_argument('--tier3-results', default=None, help='Optional JSON result file from an opt-in eval_live_agent.py run')
    parser.add_argument('--out', default=None, help='Optional output path for normalized promise-health.json')
    parser.add_argument('--quiet', action='store_true', help='Suppress stdout JSON output')
    args = parser.parse_args(argv)

    report, code = evaluate_promise_health(
        Path(args.registry),
        include_ui=args.include_ui,
        include_tier3_dryrun=args.include_tier3_dryrun,
        tier3_results=Path(args.tier3_results) if args.tier3_results else None,
    )
    text = json.dumps(report, ensure_ascii=False, indent=2) + '\n'
    if args.out:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(text, encoding='utf-8')
    if not args.quiet:
        print(text, end='')
    return code


if __name__ == '__main__':
    raise SystemExit(main())
