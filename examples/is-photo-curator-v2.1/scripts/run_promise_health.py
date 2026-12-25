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
import sys
import unittest
from pathlib import Path

EXAMPLE_DIR = Path(__file__).resolve().parent.parent
DEFAULT_REGISTRY = EXAMPLE_DIR / 'promises' / 'registry.json'
VALID_STATUSES = ('passed', 'failed', 'skipped', 'missing', 'blocked')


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


def evaluate_promise_health(registry_path: Path = DEFAULT_REGISTRY):
    registry = json.loads(Path(registry_path).read_text(encoding='utf-8'))
    promises = registry.get('promises', [])

    implemented_checks = [
        p['positive_check'] for p in promises
        if p.get('status') == 'implemented' and p.get('positive_check')
    ]
    outcomes = _run_unique_checks(implemented_checks)

    rows = []
    counts = {k: 0 for k in VALID_STATUSES}
    exit_code = 0

    for p in promises:
        reg_status = p.get('status', 'unknown')
        check = p.get('positive_check')
        if reg_status != 'implemented':
            norm = 'skipped'
            detail = f'registry_status={reg_status}'
        elif not check:
            norm = 'missing'
            detail = 'implemented promise has no positive_check'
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
            'tier': p.get('tier'),
            'registry_status': reg_status,
            'status': norm,
            'positive_check': check,
            'detail': detail,
        })

    report = {
        'schema_version': 1,
        'product': registry.get('product'),
        'rubric_version': registry.get('rubric_version'),
        'summary': counts,
        'all_implemented_passed': exit_code == 0,
        'promises': rows,
    }
    return report, exit_code


def main(argv=None):
    parser = argparse.ArgumentParser(description='Run Tier 1 promise health checks against promises/registry.json.')
    parser.add_argument('--registry', default=str(DEFAULT_REGISTRY), help='Path to promises/registry.json')
    parser.add_argument('--out', default=None, help='Optional output path for normalized promise-health.json')
    parser.add_argument('--quiet', action='store_true', help='Suppress stdout JSON output')
    args = parser.parse_args(argv)

    report, code = evaluate_promise_health(Path(args.registry))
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
