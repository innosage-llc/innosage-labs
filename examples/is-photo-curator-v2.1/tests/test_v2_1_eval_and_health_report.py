"""Unit tests for Tier 3 eval_live_agent.py, run_promise_health.py Tier 3 flags, and render_promise_health.py."""
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

EXAMPLE_DIR = Path(__file__).resolve().parent.parent
SCRIPTS_DIR = EXAMPLE_DIR / 'scripts'
TESTS_DIR = EXAMPLE_DIR / 'tests'
SKILL_SCRIPTS = EXAMPLE_DIR / 'skill' / 'is-photo-curator' / 'scripts'

for p in (str(SCRIPTS_DIR), str(TESTS_DIR), str(SKILL_SCRIPTS)):
    if p not in sys.path:
        sys.path.insert(0, p)

import eval_live_agent  # noqa: E402
import hero_sample  # noqa: E402
import render_promise_health  # noqa: E402
import workspace as ws_pkg  # noqa: E402


class EvalAndHealthReportTest(unittest.TestCase):
    def test_eval_live_agent_passes_golden_and_fails_loudly_on_corrupted_workspaces(self):
        # 1. CLI --score-golden passes with exit 0 and zero privacy leaks
        res = subprocess.run(
            [sys.executable, '-B', str(TESTS_DIR / 'eval_live_agent.py'), '--score-golden'],
            capture_output=True, text=True, check=False,
        )
        self.assertEqual(res.returncode, 0, res.stderr)
        golden_out = json.loads(res.stdout)
        self.assertEqual(golden_out['status'], 'passed')
        self.assertEqual(golden_out['promise'], 'PC-12')
        self.assertEqual(golden_out['failed_checks'], [])
        self.assertIsNone(eval_live_agent.PRIVATE_LEAK_RE.search(res.stdout))

        # 2. Corrupted workspace mutations must each fail loudly!
        with tempfile.TemporaryDirectory(prefix='pc-eval-corrupt-') as td:
            root = Path(td) / 'sunny-park-and-birthday'
            hero_sample.build_preview_workspace(root, ws_pkg=ws_pkg)
            originals = {
                p.name: eval_live_agent._sha256(p) for p in sorted(root.iterdir())
                if p.is_file() and p.name not in ('选片台.command', '选片台.cmd')
            }
            runtime = root / '.photo-curator' / 'v2.1'
            scan_path = runtime / 'scan-v5.json'
            ev_path = runtime / 'event-map.json'
            clean_scan = scan_path.read_text(encoding='utf-8')
            clean_ev = ev_path.read_text(encoding='utf-8')

            # Baseline passes
            base_score = eval_live_agent.score_hero_workspace(root, originals_before=originals)
            self.assertEqual(base_score['status'], 'passed')

            # (a) Blurred IMG_0002.jpg kept without tag -> fails photos_discard_quality_tags
            mut = json.loads(clean_scan)
            for item in mut['items']:
                if Path(item['path']).name == 'IMG_0002.jpg':
                    item['recommendation'] = True
                    item.pop('observations', None)
            scan_path.write_text(json.dumps(mut), encoding='utf-8')
            s_blur = eval_live_agent.score_hero_workspace(root, originals_before=originals)
            self.assertEqual(s_blur['status'], 'failed')
            self.assertIn('photos_discard_quality_tags', s_blur['failed_checks'])
            scan_path.write_text(clean_scan, encoding='utf-8')

            # (b) Silent VID_0011.mp4 discarded -> fails videos_rubric_and_silent_keep
            mut = json.loads(clean_scan)
            for v in mut['video_review']['items']:
                if Path(v['path']).name == 'VID_0011.mp4':
                    v['visual_review']['recommendation'] = 'discard'
            scan_path.write_text(json.dumps(mut), encoding='utf-8')
            s_silent = eval_live_agent.score_hero_workspace(root, originals_before=originals)
            self.assertEqual(s_silent['status'], 'failed')
            self.assertIn('videos_rubric_and_silent_keep', s_silent['failed_checks'])
            scan_path.write_text(clean_scan, encoding='utf-8')

            # (c) Missing GPS split (all events collapsed into 1 event) -> fails events_gps_split_daily_and_screenshots
            ev_mut = json.loads(clean_ev)
            all_ids = [
                mid for e in ev_mut['events']
                for sc in e.get('scenes', [])
                for mid in sc.get('ids', [])
            ]
            ev_mut['events'] = [{'title': '合并', 'summary': '全合并', 'scenes': [{'title': '全部', 'ids': all_ids}]}]
            ev_path.write_text(json.dumps(ev_mut), encoding='utf-8')
            s_gps = eval_live_agent.score_hero_workspace(root, originals_before=originals)
            self.assertEqual(s_gps['status'], 'failed')
            self.assertIn('events_gps_split_daily_and_screenshots', s_gps['failed_checks'])
            ev_path.write_text(clean_ev, encoding='utf-8')

            # (d) Modified original photo -> fails originals_untouched
            (root / 'IMG_0001.jpg').write_bytes(b'MUTATED')
            s_orig = eval_live_agent.score_hero_workspace(root, originals_before=originals)
            self.assertEqual(s_orig['status'], 'failed')
            self.assertIn('originals_untouched', s_orig['failed_checks'])

    def test_run_promise_health_tier3_dryrun_and_results_ingestion(self):
        with tempfile.TemporaryDirectory(prefix='pc-t3-health-') as td:
            tdir = Path(td)
            mini_reg = tdir / 'reg.json'
            mini_reg.write_text(json.dumps({
                'schema_version': 1,
                'product': 'is-photo-curator-v2.1',
                'rubric_version': 'curation-v3',
                'promises': [
                    {
                        'id': 'PC-12',
                        'tier': 'tier3-live-eval',
                        'status': 'opt-in-eval',
                        'positive_check': 'tests/eval_live_agent.py',
                    },
                ],
            }), encoding='utf-8')

            # Default skips opt-in Tier 3 with exit 0
            out_def = tdir / 'def.json'
            r_def = subprocess.run(
                [sys.executable, '-B', str(SCRIPTS_DIR / 'run_promise_health.py'),
                 '--registry', str(mini_reg), '--out', str(out_def), '--quiet'],
                capture_output=True, text=True, check=False,
            )
            self.assertEqual(r_def.returncode, 0, r_def.stderr)
            self.assertEqual(json.loads(out_def.read_text())['promises'][0]['status'], 'skipped')

            # --include-tier3-dryrun passes with exit 0
            out_dry = tdir / 'dry.json'
            r_dry = subprocess.run(
                [sys.executable, '-B', str(SCRIPTS_DIR / 'run_promise_health.py'),
                 '--registry', str(mini_reg), '--include-tier3-dryrun', '--out', str(out_dry), '--quiet'],
                capture_output=True, text=True, check=False,
            )
            self.assertEqual(r_dry.returncode, 0, r_dry.stderr)
            self.assertEqual(json.loads(out_dry.read_text())['promises'][0]['status'], 'passed')

            # --tier3-results ingesting passing result -> exit 0
            t3_pass = tdir / 't3-pass.json'
            t3_pass.write_text(json.dumps({
                'schema_version': 1, 'promise': 'PC-12', 'mode': 'live-runner',
                'status': 'passed', 'score': {'passed': 9, 'total': 9}, 'failed_checks': [],
            }), encoding='utf-8')
            out_ing_ok = tdir / 'ing-ok.json'
            r_ing_ok = subprocess.run(
                [sys.executable, '-B', str(SCRIPTS_DIR / 'run_promise_health.py'),
                 '--registry', str(mini_reg), '--tier3-results', str(t3_pass), '--out', str(out_ing_ok), '--quiet'],
                capture_output=True, text=True, check=False,
            )
            self.assertEqual(r_ing_ok.returncode, 0, r_ing_ok.stderr)
            self.assertEqual(json.loads(out_ing_ok.read_text())['promises'][0]['status'], 'passed')

            # --tier3-results ingesting failing result -> exit 1 & status == 'failed'
            t3_fail = tdir / 't3-fail.json'
            t3_fail.write_text(json.dumps({
                'schema_version': 1, 'promise': 'PC-12', 'mode': 'live-runner',
                'status': 'failed', 'score': {'passed': 7, 'total': 9}, 'failed_checks': ['videos_rubric_and_silent_keep'],
            }), encoding='utf-8')
            out_ing_fail = tdir / 'ing-fail.json'
            r_ing_fail = subprocess.run(
                [sys.executable, '-B', str(SCRIPTS_DIR / 'run_promise_health.py'),
                 '--registry', str(mini_reg), '--tier3-results', str(t3_fail), '--out', str(out_ing_fail), '--quiet'],
                capture_output=True, text=True, check=False,
            )
            self.assertEqual(r_ing_fail.returncode, 1)
            data_fail = json.loads(out_ing_fail.read_text())
            self.assertFalse(data_fail['all_implemented_passed'])
            self.assertEqual(data_fail['promises'][0]['status'], 'failed')

    def test_render_promise_health_html_md_xss_escaping_privacy_and_30_run_history(self):
        with tempfile.TemporaryDirectory(prefix='pc-render-test-') as td:
            tdir = Path(td)
            reg_path = tdir / 'registry.json'
            reg_path.write_text(json.dumps({
                'schema_version': 1,
                'product': 'is-photo-curator-v2.1',
                'rubric_version': 'curation-v3',
                'storage_slot': '.photo-curator/v2.1/',
                'promises': [
                    {
                        'id': 'PC-XSS',
                        'tier': 'tier1-deterministic',
                        'category': 'security',
                        'promise': 'Reject <script>alert("xss")</script> cleanly',
                        'promise_zh': '拦截 <img onerror=alert(1)>',
                        'positive_check': 'tests.example.Test.test_ok',
                        'status': 'implemented',
                        'last_known_risk': 'Risk with <b>tags</b>',
                    },
                ],
            }), encoding='utf-8')
            health_path = tdir / 'health.json'
            health_path.write_text(json.dumps({
                'schema_version': 1,
                'product': 'is-photo-curator-v2.1',
                'rubric_version': 'curation-v3',
                'all_implemented_passed': True,
                'summary': {'passed': 1, 'flaky': 0, 'failed': 0, 'skipped': 0, 'missing': 0, 'blocked': 0},
                'promises': [
                    {'id': 'PC-XSS', 'tier': 'tier1-deterministic', 'status': 'passed', 'detail': 'ok <script>'},
                ],
            }), encoding='utf-8')
            history_path = tdir / 'history.json'
            # Pre-seed 32 runs to prove bounded 30-run trimming!
            history_path.write_text(json.dumps({
                'schema_version': 1,
                'product': 'is-photo-curator-v2.1',
                'max_runs': 30,
                'runs': [
                    {'recorded_at': f'2026-10-01T00:{i:02d}:00Z', 'all_implemented_passed': True,
                     'summary': {'passed': 1}, 'outcomes': {'PC-XSS': 'passed'}}
                    for i in range(32)
                ],
            }), encoding='utf-8')

            out_html = tdir / 'report.html'
            out_md = tdir / 'report.md'
            res = subprocess.run(
                [sys.executable, '-B', str(SCRIPTS_DIR / 'render_promise_health.py'),
                 '--health', str(health_path), '--registry', str(reg_path),
                 '--history', str(history_path), '--out-html', str(out_html), '--out-md', str(out_md)],
                capture_output=True, text=True, check=False,
            )
            self.assertEqual(res.returncode, 0, res.stderr)

            html_text = out_html.read_text(encoding='utf-8')
            md_text = out_md.read_text(encoding='utf-8')
            hist_data = json.loads(history_path.read_text(encoding='utf-8'))

            # Bounded 30-run history trimming & zero duplicated prose
            self.assertEqual(len(hist_data['runs']), 30)
            for run in hist_data['runs']:
                self.assertNotIn('promise', run)
                self.assertNotIn('promise_zh', run)

            # XSS escaping verified
            self.assertNotIn('<script>alert("xss")</script>', html_text)
            self.assertIn('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;', html_text)
            self.assertNotIn('<img onerror=alert(1)>', html_text)
            self.assertIn('&lt;img onerror=alert(1)&gt;', html_text)

            # Zero external requests / CDNs and zero privacy leaks
            self.assertNotIn('https://', html_text)
            self.assertNotIn('http://', html_text)
            for label, body in (('HTML', html_text), ('MD', md_text), ('HIST', history_path.read_text())):
                self.assertIsNone(render_promise_health.PRIVATE_LEAK_RE.search(body), f'Privacy leak in {label}')


if __name__ == '__main__':
    unittest.main()
