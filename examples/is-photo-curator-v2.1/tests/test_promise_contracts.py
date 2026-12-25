"""Deterministic Tier 1 executable product-promise contracts (0 LLM tokens).

Validates:
- promises/registry.json & promises/journeys.json schema + positive_check resolution
- Hero Fixture end-to-end golden replay under .photo-curator/v2.1/ (zero writes to originals)
- All 7 adversarial shortcut/malformed submission gates rejected loudly by real Python validators
- docs/evidence/hero/ provenance freshness & strict privacy redaction
- scripts/run_promise_health.py normalized statuses & failing exit-code preservation
"""
import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

EXAMPLE_DIR = Path(__file__).resolve().parent.parent
PROMISES_DIR = EXAMPLE_DIR / 'promises'
FIXTURES_DIR = EXAMPLE_DIR / 'fixtures'
EVIDENCE_DIR = EXAMPLE_DIR / 'docs' / 'evidence' / 'hero'
HELPER_SCRIPTS_DIR = EXAMPLE_DIR / 'scripts'
SKILL_DIR = EXAMPLE_DIR / 'skill' / 'is-photo-curator'

if str(HELPER_SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(HELPER_SCRIPTS_DIR))


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


class PromiseContractsTest(unittest.TestCase):
    _hero_result = None

    @classmethod
    def _get_hero_result(cls):
        if cls._hero_result is None:
            import generate_evidence
            cls._hero_result = generate_evidence.run_hero_replay(out_evidence_dir=None)
        return cls._hero_result

    def test_registry_and_journeys_schema_and_positive_checks_resolve(self):
        import run_promise_health

        registry = json.loads((PROMISES_DIR / 'registry.json').read_text(encoding='utf-8'))
        self.assertEqual(registry['schema_version'], 1)
        self.assertEqual(registry['product'], 'is-photo-curator-v2.1')
        promises = registry['promises']
        self.assertGreaterEqual(len(promises), 14)

        required_fields = {
            'id', 'category', 'promise', 'promise_zh', 'owner_boundary', 'fixture',
            'tier', 'platforms', 'positive_check', 'negative_gates', 'doc_evidence',
            'status', 'last_known_risk',
        }
        valid_tiers = {'tier1-deterministic', 'tier2-ui', 'tier3-live-eval'}
        valid_statuses = {'implemented', 'planned-m4', 'planned-m5'}

        seen_ids = set()
        for entry in promises:
            self.assertTrue(required_fields <= set(entry), f'Missing fields in {entry.get("id")}')
            self.assertNotIn(entry['id'], seen_ids, f'Duplicate promise ID: {entry["id"]}')
            seen_ids.add(entry['id'])
            self.assertIn(entry['tier'], valid_tiers)
            self.assertIn(entry['status'], valid_statuses)
            self.assertTrue(entry['promise'].strip())
            self.assertTrue(entry['promise_zh'].strip())
            if entry['status'] == 'implemented':
                self.assertEqual(entry['tier'], 'tier1-deterministic')
                self.assertIsInstance(entry['positive_check'], str)
                loaded = run_promise_health._resolve_test_case(entry['positive_check'])
                self.assertIsNotNone(loaded, f'Unresolvable positive_check for {entry["id"]}: {entry["positive_check"]}')

        for expected_id in ('PC-G01', 'PC-G02', 'PC-G03', 'PC-01', 'PC-04', 'PC-05', 'PC-06', 'PC-07', 'PC-08', 'PC-09', 'PC-10', 'PC-11'):
            self.assertIn(expected_id, seen_ids)

        journeys = json.loads((PROMISES_DIR / 'journeys.json').read_text(encoding='utf-8'))
        self.assertEqual(journeys['schema_version'], 1)
        self.assertEqual(journeys['product'], 'is-photo-curator-v2.1')
        node_ids = [n['id'] for n in journeys['nodes']]
        self.assertEqual(node_ids, ['local-prep', 'guided-batches', 'editorial-rubric', 'python-gates'])
        for node in journeys['nodes']:
            self.assertTrue(node['label'].strip() and node['label_zh'].strip())
            for pid in node['promises']:
                self.assertIn(pid, seen_ids, f'Journey node {node["id"]} references unknown promise {pid}')
        for edge in journeys['edges']:
            self.assertIn(edge['from'], node_ids)
            self.assertIn(edge['to'], node_ids)

    def test_hero_fixture_golden_replay_and_storage_contract(self):
        result = self._get_hero_result()
        summary = result['verify_summary']

        self.assertEqual(summary['fixture'], 'sunny-park-and-birthday')
        self.assertEqual(summary['rubric'], 'curation-v3')
        self.assertEqual(summary['storage_slot'], '.photo-curator/v2.1/')
        self.assertEqual(summary['root_schema_version'], 1)
        self.assertEqual(summary['slot_schema_version'], 1)
        self.assertTrue(summary['completed'])
        self.assertTrue(summary['may_finish'])
        self.assertEqual(summary['verification'], {'result': 'passed', 'pending_count': 0})

        # Zero writes to original media files
        self.assertEqual(summary['originals_total'], 14)
        self.assertTrue(summary['originals_untouched'])

        # Media discovery, Live Photo pairing, and screenshot isolation
        counts = summary['media_counts']
        self.assertEqual(counts['photos'], 8)
        self.assertEqual(counts['live_photos_paired'], 1)
        self.assertEqual(counts['sidecars'], 1)
        self.assertEqual(counts['videos'], 3)
        self.assertEqual(counts['screenshots_in_other'], 1)

        # Photo review QUALITY tags + group/boundary verification
        pr = summary['photo_review']
        self.assertEqual(pr['reviewed_count'], 8)
        self.assertEqual(pr['kept'], 6)
        self.assertEqual(pr['discarded'], 2)
        self.assertEqual(pr['quality_observations']['IMG_0002.jpg'], ['blur'])
        self.assertEqual(pr['quality_observations']['IMG_0003.jpg'], ['expression'])
        self.assertGreaterEqual(pr['scene_coherence_checked'], 1)
        self.assertGreaterEqual(pr['scene_separations_checked'], 1)

        # Live Photo Best Moment + sound verdict
        lp = summary['live_photo']
        self.assertEqual(lp['file'], 'IMG_0005.jpg')
        self.assertEqual(lp['sound_verdict'], 'complete')
        self.assertTrue(lp['original_untouched'])

        # Videos: VID_0010 has grounded highlight + full speech pick; silent VID_0011 is kept
        vids = {v['file']: v for v in summary['video_review']}
        self.assertTrue(vids['VID_0010.mp4']['has_highlight'])
        self.assertTrue(vids['VID_0010.mp4']['has_speech_pick'])
        self.assertEqual(vids['VID_0011.mp4']['recommendation'], 'keep')
        self.assertEqual(vids['VID_0011.mp4']['retention_mode'], 'whole')

        # Events: >1 km offline GPS split, 1 daily snapshot, screenshot excluded
        ev = summary['events']
        self.assertGreater(ev['gps_cluster_separation_km'], 2.0)
        self.assertEqual(ev['event_count'], 3)
        self.assertEqual(ev['daily_snapshot_count'], 1)
        self.assertTrue(ev['screenshot_excluded'])

    def test_hero_fixture_adversarial_gates_rejected(self):
        result = self._get_hero_result()
        transcript = json.loads((FIXTURES_DIR / 'hero_transcript.json').read_text(encoding='utf-8'))
        expected_ids = {row['id'] for row in transcript['adversarial_gates']}

        rejected = {row['id']: row for row in result['gate_receipts']['rejected_adversarial_gates']}
        self.assertEqual(set(rejected), expected_ids)
        for gate_id, row in rejected.items():
            self.assertTrue(row['rejected'], f'Adversarial gate not rejected: {gate_id}')
            self.assertTrue(row['error'].strip(), f'Empty rejection error for {gate_id}')

    def test_doc_evidence_freshness_and_privacy_redaction(self):
        import generate_evidence

        ledger_path = EVIDENCE_DIR / 'ledger.json'
        self.assertTrue(ledger_path.is_file(), 'Missing docs/evidence/hero/ledger.json')
        ledger = json.loads(ledger_path.read_text(encoding='utf-8'))

        # 1. Structural provenance freshness (SHA-256 of generator, transcript, runtime manifest, registry)
        prov = ledger['provenance']
        self.assertEqual(prov['hero_generator_sha256'], _sha256(FIXTURES_DIR / 'hero_generator.py'))
        self.assertEqual(prov['hero_transcript_sha256'], _sha256(FIXTURES_DIR / 'hero_transcript.json'))
        self.assertEqual(prov['runtime_sha256'], _sha256(SKILL_DIR / 'references' / 'runtime.sha256'))
        self.assertEqual(prov['promise_registry_sha256'], _sha256(PROMISES_DIR / 'registry.json'))

        # 2. All committed artifacts exist and meet format/size budgets
        artifact_names = {a['file'] for a in ledger['artifacts']}
        self.assertEqual(artifact_names, {'grid-01.jpg', 'gate-receipts.json', 'verify-summary.json'})
        grid_bytes = (EVIDENCE_DIR / 'grid-01.jpg').read_bytes()
        self.assertTrue(grid_bytes.startswith(b'\xff\xd8'), 'grid-01.jpg must be a valid JPEG')
        self.assertLess(len(grid_bytes), 200 * 1024, 'grid-01.jpg exceeded 200 KB budget')

        # 3. Strict privacy & token redaction check across all generated JSON and user guides
        files_to_scan = [
            EVIDENCE_DIR / 'ledger.json',
            EVIDENCE_DIR / 'gate-receipts.json',
            EVIDENCE_DIR / 'verify-summary.json',
        ]
        for guide in (EXAMPLE_DIR / 'docs' / 'how-ai-reviews.md', EXAMPLE_DIR / 'docs' / 'how-ai-reviews.zh-CN.md'):
            if guide.is_file():
                files_to_scan.append(guide)
        for path in files_to_scan:
            text = path.read_text(encoding='utf-8')
            match = generate_evidence.PRIVATE_LEAK_RE.search(text)
            self.assertIsNone(match, f'Privacy/token leak {match.group(0) if match else ""} in {path.name}')

    def test_run_promise_health_cli_normalizes_statuses_and_preserves_exit_code(self):
        import run_promise_health

        with tempfile.TemporaryDirectory(prefix='pc-health-test-') as td:
            tdir = Path(td)
            # Case A: Mini registry with 1 passing implemented check + 1 planned-m4 check -> exit 0
            ok_reg = tdir / 'ok-registry.json'
            ok_out = tdir / 'ok-health.json'
            ok_reg.write_text(json.dumps({
                'schema_version': 1,
                'product': 'is-photo-curator-v2.1',
                'rubric_version': 'curation-v3',
                'promises': [
                    {
                        'id': 'PC-G02',
                        'tier': 'tier1-deterministic',
                        'status': 'implemented',
                        'promise': 'Should not be duplicated into health output',
                        'positive_check': 'tests.test_v2_1_rubric_and_guides.RubricAndGuidesTest.test_editorial_rubric_matches_video_segments_rubric_and_image_exists',
                    },
                    {
                        'id': 'PC-10',
                        'tier': 'tier2-ui',
                        'status': 'planned-m4',
                        'promise': 'Planned UI promise',
                        'positive_check': None,
                    },
                ],
            }), encoding='utf-8')

            res_ok = subprocess.run(
                [sys.executable, '-B', str(HELPER_SCRIPTS_DIR / 'run_promise_health.py'),
                 '--registry', str(ok_reg), '--out', str(ok_out), '--quiet'],
                capture_output=True, text=True, check=False,
            )
            self.assertEqual(res_ok.returncode, 0, res_ok.stderr)
            health_ok = json.loads(ok_out.read_text(encoding='utf-8'))
            self.assertTrue(health_ok['all_implemented_passed'])
            self.assertEqual(health_ok['summary']['passed'], 1)
            self.assertEqual(health_ok['summary']['skipped'], 1)
            # Never duplicate stale promise prose in promise-health.json
            for row in health_ok['promises']:
                self.assertNotIn('promise', row)
                self.assertNotIn('promise_zh', row)
                self.assertIn(row['status'], run_promise_health.VALID_STATUSES)

            # Case B: Implemented promise with missing positive_check -> normalized 'missing' & exit code 1!
            bad_reg = tdir / 'bad-registry.json'
            bad_out = tdir / 'bad-health.json'
            bad_reg.write_text(json.dumps({
                'schema_version': 1,
                'product': 'is-photo-curator-v2.1',
                'rubric_version': 'curation-v3',
                'promises': [
                    {
                        'id': 'PC-BROKEN',
                        'tier': 'tier1-deterministic',
                        'status': 'implemented',
                        'positive_check': 'tests.nonexistent_module.NoClass.test_missing',
                    },
                ],
            }), encoding='utf-8')

            res_bad = subprocess.run(
                [sys.executable, '-B', str(HELPER_SCRIPTS_DIR / 'run_promise_health.py'),
                 '--registry', str(bad_reg), '--out', str(bad_out), '--quiet'],
                capture_output=True, text=True, check=False,
            )
            self.assertEqual(res_bad.returncode, 1)
            health_bad = json.loads(bad_out.read_text(encoding='utf-8'))
            self.assertFalse(health_bad['all_implemented_passed'])
            self.assertEqual(health_bad['summary']['missing'], 1)
            self.assertEqual(health_bad['promises'][0]['status'], 'missing')


if __name__ == '__main__':
    unittest.main()
