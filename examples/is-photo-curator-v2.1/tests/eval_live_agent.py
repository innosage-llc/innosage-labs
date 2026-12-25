#!/usr/bin/env python3
"""Opt-in Tier 3 Live-Agent Rubric Eval Harness for Photo Curator v2.1 (PC-12).

Strictly opt-in / manual / release-scoped — never blocks normal local CI.
Supports:
  --score-workspace <dir>   Score an existing reviewed Hero (or quiet) workspace against expected.json.
  --score-golden            Offline 0-token self-check running the exact same scorer on a golden Hero replay.
  --runner-cmd "<cmd>"      Build clean raw fixture in a disposable temp folder, run <cmd>, and score result.

Emits normalized Tier 3 outcome JSON (passed | flaky | failed | skipped | blocked)
with strict privacy redaction (zero local paths, home directories, or tokens).
"""
import argparse
import contextlib
import hashlib
import json
import os
import re
import shlex
import subprocess
import sys
import tempfile
from pathlib import Path

EXAMPLE_DIR = Path(__file__).resolve().parent.parent
SKILL_SCRIPTS = EXAMPLE_DIR / 'skill' / 'is-photo-curator' / 'scripts'
EXPECTED_PATH = EXAMPLE_DIR / 'tests' / 'fixtures' / 'slices' / 'expected.json'

TIER3_STATUSES = ('passed', 'flaky', 'failed', 'skipped', 'blocked')
PRIVATE_LEAK_RE = re.compile(
    r'(/Users/|/home/|[A-Za-z]:\\Users\\|/private/tmp|/var/folders/|/tmp/|127\.0\.0\.1:\d+|"token"\s*:\s*"[0-9a-f]{16}")',
    re.I,
)


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _load_json(path: Path):
    if not path.is_file():
        return None
    return json.loads(path.read_text(encoding='utf-8'))


def load_expected(path: Path = EXPECTED_PATH) -> dict:
    return json.loads(Path(path).read_text(encoding='utf-8'))


def score_hero_workspace(
    workspace_dir: Path,
    expected: dict | None = None,
    *,
    originals_before: dict[str, str] | None = None,
    mode: str = 'workspace',
) -> dict:
    """Score a reviewed Hero Fixture workspace strictly against expected.json tolerances."""
    exp = (expected or load_expected())['hero']
    root = Path(workspace_dir).resolve()
    runtime = root / '.photo-curator' / 'v2.1'
    checks = []

    def record(name: str, ok: bool, detail: str):
        checks.append({'check': name, 'passed': bool(ok), 'detail': detail})

    manifest = _load_json(root / '.photo-curator' / 'manifest.json')
    slot_meta = _load_json(runtime / 'storage.json')
    scan = _load_json(runtime / 'scan-v5.json')
    progress = _load_json(runtime / 'curation-progress.json')
    event_map = _load_json(runtime / 'event-map.json')
    live_notes = _load_json(runtime / 'video-context' / 'live-notes.json') or {}

    if scan is None:
        return _finalize_result(
            mode=mode,
            fixture=exp['fixture'],
            status='blocked',
            checks=[{'check': 'runtime_present', 'passed': False, 'detail': 'Missing .photo-curator/v2.1/scan-v5.json'}],
            retry_count=0,
        )

    # 1. Storage contract
    storage_ok = (
        isinstance(manifest, dict) and manifest.get('root_schema_version') == 1
        and manifest.get('active_slot') == 'v2.1'
        and isinstance(slot_meta, dict) and slot_meta.get('schema_version') == 1
        and slot_meta.get('slot') == 'v2.1'
    )
    record('storage_contract', storage_ok, 'Single-root .photo-curator/v2.1 manifest.json & storage.json v1')

    # 2. Final verification status
    ver = (progress or {}).get('verification') if isinstance(progress, dict) else {}
    ver_ok = (
        isinstance(progress, dict)
        and progress.get('status') == 'ready'
        and isinstance(ver, dict)
        and ver.get('result') == 'passed'
        and int(ver.get('pending_count') if ver.get('pending_count') is not None else 1) <= exp['verification']['max_pending']
    )
    record(
        'verification_passed',
        ver_ok,
        f"status={(progress or {}).get('status')}, result={(ver or {}).get('result')}, pending={(ver or {}).get('pending_count')}",
    )

    # 3. Originals untouched (if baseline hashes supplied)
    if originals_before is not None:
        missing_or_mutated = []
        for fname, old_hash in sorted(originals_before.items()):
            p = root / fname
            if not p.is_file() or _sha256(p) != old_hash:
                missing_or_mutated.append(fname)
        extra_root = sorted(
            {p.name for p in root.iterdir() if p.is_file()} - set(originals_before) - {'选片台.command', '选片台.cmd'}
        )
        orig_ok = not missing_or_mutated and not extra_root
        record(
            'originals_untouched',
            orig_ok,
            'All original files byte-identical' if orig_ok else f'mutated={missing_or_mutated}, extra={extra_root}',
        )

    items = [i for i in scan.get('items', []) if isinstance(i, dict) and not i.get('cleared')]
    by_name = {Path(i['path']).name: i for i in items if i.get('path')}
    by_id = {i['id']: i for i in items if i.get('id')}

    # 4. Photos: must_keep kept
    keep_bad = [
        fname for fname in exp['photos']['must_keep']
        if (by_name.get(fname) or {}).get('recommendation') is not True
    ]
    record(
        'photos_must_keep',
        not keep_bad,
        f"All {len(exp['photos']['must_keep'])} key photos kept" if not keep_bad else f'Not kept: {keep_bad}',
    )

    # 5. Photos: must_discard_with_tags discarded with required QUALITY observation tags
    tag_bad = []
    for fname, req_tags in exp['photos']['must_discard_with_tags'].items():
        item = by_name.get(fname) or {}
        obs = item.get('observations') if isinstance(item.get('observations'), list) else []
        if item.get('recommendation') is not False or not set(req_tags).issubset(set(obs)):
            tag_bad.append(f'{fname}(rec={item.get("recommendation")},obs={obs})')
    record(
        'photos_discard_quality_tags',
        not tag_bad,
        'Blurred and closed-eyes burst takes discarded with expected QUALITY tags' if not tag_bad else f'Mismatch: {tag_bad}',
    )

    # 6. Photo group coherence & scene boundary checks
    coherence_n = len(scan.get('scene_coherence') or {})
    separations_n = len(scan.get('scene_separations') or {})
    gb_ok = (
        coherence_n >= exp['photos']['min_groups_checked']
        and separations_n >= exp['photos']['min_boundaries_checked']
    )
    record(
        'photo_groups_and_boundaries',
        gb_ok,
        f'groups_checked={coherence_n}, boundaries_checked={separations_n}',
    )

    # 7. Live Photo pairing, Best Moment suggestion, and sound verdict
    lp_spec = exp['live_photo']
    lp_item = by_name.get(lp_spec['file']) or {}
    paired_ok = bool(lp_item.get('paired_id') and lp_item['paired_id'] in by_id)
    best_ok = isinstance(lp_item.get('live_suggestion'), dict) and lp_item['live_suggestion'].get('frame') is not None
    lp_note = live_notes.get(lp_item.get('id')) if isinstance(live_notes, dict) else None
    verdict = lp_note.get('verdict') if isinstance(lp_note, dict) else None
    sound_ok = (verdict in lp_spec['allowed_sound_verdicts']) if isinstance(lp_note, dict) else False
    lp_ok = (
        (paired_ok or not lp_spec['require_paired'])
        and (best_ok or not lp_spec['require_best_moment'])
        and sound_ok
    )
    record(
        'live_photo_rubric',
        lp_ok,
        f'paired={paired_ok}, best_moment={best_ok}, sound_verdict={verdict}',
    )

    # 8. Videos: grounded highlight, complete speech excerpt, and silent clip kept
    v_items = ((scan.get('video_review') or {}).get('items') or []) if isinstance(scan.get('video_review'), dict) else []
    v_by_name = {Path(v['path']).name: v for v in v_items if isinstance(v, dict) and v.get('path')}

    def _v_rec(v):
        if not isinstance(v, dict):
            return None
        return (v.get('visual_review') or {}).get('recommendation') or v.get('recommendation')

    v_keep_bad = [fn for fn in exp['videos']['must_keep'] if _v_rec(v_by_name.get(fn)) != 'keep']
    v_silent_bad = [fn for fn in exp['videos']['silent_must_keep'] if _v_rec(v_by_name.get(fn)) != 'keep']
    v_hi_bad = []
    for fn in exp['videos']['require_highlight']:
        v = v_by_name.get(fn) or {}
        has_hi = bool(
            (v.get('discovery') or {}).get('picks')
            or ((v.get('segments') or {}).get('highlight') or {}).get('source') == 'visual'
        )
        if not has_hi:
            v_hi_bad.append(fn)
    v_sp_bad = []
    for fn in exp['videos']['require_speech_excerpt']:
        v = v_by_name.get(fn) or {}
        disc = v.get('discovery') or {}
        ret_mode = (disc.get('retention') or {}).get('mode')
        picks = disc.get('picks') or []
        has_speech = ret_mode == 'excerpts' and any('speech' in (p.get('sources') or []) for p in picks if isinstance(p, dict))
        if not has_speech:
            v_sp_bad.append(fn)
    videos_ok = not (v_keep_bad or v_silent_bad or v_hi_bad or v_sp_bad)
    record(
        'videos_rubric_and_silent_keep',
        videos_ok,
        'All videos kept; highlight + speech excerpt grounded; silent clip kept'
        if videos_ok
        else f'keep_bad={v_keep_bad}, silent_bad={v_silent_bad}, hi_bad={v_hi_bad}, speech_bad={v_sp_bad}',
    )

    # 9. Events: GPS split, daily snapshot, bounded count, screenshots excluded
    ev_list = (event_map or {}).get('events') if isinstance(event_map, dict) else []
    ev_list = ev_list if isinstance(ev_list, list) else []
    ev_spec = exp['events']
    count_ok = ev_spec['min_events'] <= len(ev_list) <= ev_spec['max_events']
    daily_ok = (not ev_spec['require_daily_snapshot']) or any(e.get('daily') for e in ev_list if isinstance(e, dict))

    # Map each media filename to the event indices containing it
    id_to_name = {i['id']: Path(i['path']).name for i in items if i.get('id') and i.get('path')}
    file_events = {}
    for idx, ev in enumerate(ev_list):
        if not isinstance(ev, dict):
            continue
        ev_ids = set()
        for sc in ev.get('scenes', []) or []:
            if isinstance(sc, dict):
                ev_ids.update(sc.get('ids', []) or [])
        for rel in ev.get('related', []) or []:
            if isinstance(rel, dict) and rel.get('id'):
                ev_ids.add(rel['id'])
        for mid in ev_ids:
            fname = id_to_name.get(mid)
            if fname:
                file_events.setdefault(fname, set()).add(idx)

    park_ev = set().union(*(file_events.get(f, set()) for f in ev_spec['park_files']))
    bday_ev = set().union(*(file_events.get(f, set()) for f in ev_spec['birthday_files']))
    split_ok = bool(park_ev) and bool(bday_ev) and park_ev.isdisjoint(bday_ev)
    ss_leaked = [f for f in exp['photos']['screenshots_excluded_from_events'] if f in file_events]
    events_ok = count_ok and daily_ok and (split_ok or not ev_spec['require_park_birthday_split']) and not ss_leaked
    record(
        'events_gps_split_daily_and_screenshots',
        events_ok,
        f'events={len(ev_list)}, daily={daily_ok}, gps_split={split_ok}, screenshots_leaked={ss_leaked}',
    )

    retry_count = int((progress or {}).get('rejections', 0) or 0) if isinstance(progress, dict) else 0
    overall = 'passed' if all(c['passed'] for c in checks) else 'failed'
    return _finalize_result(
        mode=mode,
        fixture=exp['fixture'],
        status=overall,
        checks=checks,
        retry_count=retry_count,
    )


def _finalize_result(*, mode: str, fixture: str, status: str, checks: list, retry_count: int) -> dict:
    assert status in TIER3_STATUSES, f'Invalid Tier 3 status: {status}'
    passed_count = sum(1 for c in checks if c['passed'])
    failed_checks = [c['check'] for c in checks if not c['passed']]
    payload = {
        'schema_version': 1,
        'product': 'is-photo-curator-v2.1',
        'promise': 'PC-12',
        'tier': 'tier3-live-eval',
        'mode': mode,
        'fixture': fixture,
        'status': status,
        'score': {'passed': passed_count, 'total': len(checks)},
        'failed_checks': failed_checks,
        'retry_count': retry_count,
        'checks': checks,
    }
    raw = json.dumps(payload, ensure_ascii=False)
    leak = PRIVATE_LEAK_RE.search(raw)
    if leak:
        raise RuntimeError(f'Privacy redaction failed on Tier 3 eval output: {leak.group(0)}')
    return payload


def run_golden_self_check() -> dict:
    """Offline 0-token dry-run: build a golden Hero workspace in a temp dir and score it."""
    if str(SKILL_SCRIPTS) not in sys.path:
        sys.path.insert(0, str(SKILL_SCRIPTS))
    import hero_sample
    import workspace as ws_pkg

    with tempfile.TemporaryDirectory(prefix='pc-tier3-golden-') as td:
        target = Path(td) / 'sunny-park-and-birthday'
        # Redirect build chatter to stderr so stdout remains clean JSON.
        sys.stdout.flush()
        saved_fd1 = os.dup(1)
        try:
            os.dup2(2, 1)
            with contextlib.redirect_stdout(sys.stderr):
                hero_sample.build_preview_workspace(target, ws_pkg=ws_pkg)
        finally:
            sys.stdout.flush()
            os.dup2(saved_fd1, 1)
            os.close(saved_fd1)
        originals = {
            p.name: _sha256(p) for p in sorted(target.iterdir())
            if p.is_file() and p.name not in ('选片台.command', '选片台.cmd')
        }
        return score_hero_workspace(target, originals_before=originals, mode='golden-dryrun')


def run_live_runner(runner_cmd: str, *, timeout: int = 900) -> dict:
    """Opt-in live execution: generate clean raw Hero media, run user-supplied agent CLI, and score."""
    if str(SKILL_SCRIPTS) not in sys.path:
        sys.path.insert(0, str(SKILL_SCRIPTS))
    import hero_sample

    with tempfile.TemporaryDirectory(prefix='pc-tier3-live-') as td:
        target = Path(td) / 'sunny-park-and-birthday'
        hero_sample.build_hero_fixture(target)
        originals = {p.name: _sha256(p) for p in sorted(target.iterdir()) if p.is_file()}

        env = dict(os.environ, PC_EVAL_FOLDER=str(target))
        formatted = runner_cmd.replace('{folder}', shlex.quote(str(target)))
        proc = subprocess.run(
            formatted, shell=True, cwd=str(td), env=env,
            capture_output=True, text=True, timeout=timeout, check=False,
        )
        if proc.returncode != 0:
            return _finalize_result(
                mode='live-runner',
                fixture='sunny-park-and-birthday',
                status='blocked',
                checks=[{'check': 'runner_exit', 'passed': False, 'detail': f'runner exited {proc.returncode}'}],
                retry_count=0,
            )
        return score_hero_workspace(target, originals_before=originals, mode='live-runner')


def main(argv=None):
    parser = argparse.ArgumentParser(description='Opt-in Tier 3 rubric evaluator for Photo Curator v2.1 (PC-12).')
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument('--score-workspace', type=Path, help='Score an existing reviewed Hero Fixture folder')
    group.add_argument('--score-golden', action='store_true', help='Run deterministic 0-token self-check on a golden Hero replay')
    group.add_argument('--runner-cmd', help='Live agent CLI command to run against a clean disposable Hero folder ({folder} or $PC_EVAL_FOLDER)')
    parser.add_argument('--out', type=Path, default=None, help='Optional path to write normalized Tier 3 JSON result')
    parser.add_argument('--quiet', action='store_true', help='Suppress stdout JSON output')
    args = parser.parse_args(argv)

    if args.score_golden:
        result = run_golden_self_check()
    elif args.runner_cmd:
        result = run_live_runner(args.runner_cmd)
    else:
        result = score_hero_workspace(args.score_workspace, mode='workspace')

    text = json.dumps(result, ensure_ascii=False, indent=2) + '\n'
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(text, encoding='utf-8')
    if not args.quiet:
        print(text, end='')
    return 0 if result['status'] == 'passed' else 1


if __name__ == '__main__':
    raise SystemExit(main())
