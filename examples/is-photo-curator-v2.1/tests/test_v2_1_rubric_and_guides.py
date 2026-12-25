"""Deterministic integrity tests for v2.1 editorial rubric, QUALITY observations, and guide pointers."""
import json
import re
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

EXAMPLE_DIR = Path(__file__).resolve().parent.parent
SKILL_DIR = EXAMPLE_DIR / 'skill' / 'is-photo-curator'
REFS_DIR = SKILL_DIR / 'references'
SCRIPTS_DIR = SKILL_DIR / 'scripts'
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))


class RubricAndGuidesTest(unittest.TestCase):
    def test_all_curation_control_task_guides_exist_and_have_agent_instructions(self):
        import curation_control as control

        self.assertTrue(control.TASKS)
        for requirement, (guide_name, instruction) in control.TASKS.items():
            guide_path = REFS_DIR / guide_name
            self.assertTrue(guide_path.is_file(), f'Missing guide for {requirement}: {guide_path}')
            text = guide_path.read_text(encoding='utf-8')
            self.assertGreater(len(text.strip()), 200, f'Guide for {requirement} looks unexpectedly short: {guide_name}')
            self.assertTrue(instruction.strip(), f'Empty instruction for {requirement}')

        # Verify visual task guide (references/video-review.md) has real agent instructions, not a UI stub.
        visual_guide = (REFS_DIR / control.TASKS['visual'][0]).read_text(encoding='utf-8')
        for marker in ('curation-begin', 'curation-submit', '"decisions"', '"highlight"', 'highlight_note', 'editorial-rubric.md'):
            self.assertIn(marker, visual_guide, f'Missing visual-review agent instruction marker: {marker}')

    def test_editorial_rubric_matches_video_segments_rubric_and_image_exists(self):
        import video_segments

        rubric_path = REFS_DIR / 'editorial-rubric.md'
        self.assertTrue(rubric_path.is_file(), 'Missing references/editorial-rubric.md')
        text = rubric_path.read_text(encoding='utf-8')

        self.assertIn(video_segments.RUBRIC, text)
        self.assertIn('quiet-sequences.png', text)
        self.assertIn('.photo-curator/v2.1/', text)

        # Ensure v1-only workflow anachronisms were removed.
        for obsolete in ('Classic', '完成本组', '待删除', '.photo-curator-v2'):
            self.assertNotIn(obsolete, text, f'Found v1/v2 anachronism in editorial-rubric.md: {obsolete}')

        img_path = REFS_DIR / 'quiet-sequences.png'
        self.assertTrue(img_path.is_file(), 'Missing references/quiet-sequences.png')
        self.assertTrue(img_path.read_bytes().startswith(b'\x89PNG\r\n\x1a\n'), 'quiet-sequences.png is not a valid PNG')

    def test_all_referenced_guides_in_skill_and_references_exist(self):
        # 1. Every references/*.md or references/*.png mentioned in SKILL.md and references/curation-guide.md must exist.
        ref_pat = re.compile(r'references/([A-Za-z0-9_.-]+\.(?:md|png))')
        for source in (SKILL_DIR / 'SKILL.md', REFS_DIR / 'curation-guide.md'):
            content = source.read_text(encoding='utf-8')
            matches = ref_pat.findall(content)
            self.assertTrue(matches, f'Expected references/* links in {source.name}')
            for filename in matches:
                target = REFS_DIR / filename
                self.assertTrue(target.is_file(), f'Broken reference {filename} in {source.name}')

        # 2. Relative markdown links inside every references/*.md must resolve cleanly (excluding external URLs).
        link_pat = re.compile(r'\[[^\]]+\]\(([^)#]+)(?:#[^)]+)?\)')
        for md_file in sorted(REFS_DIR.glob('*.md')):
            content = md_file.read_text(encoding='utf-8')
            for target_rel in link_pat.findall(content):
                if target_rel.startswith(('http://', 'https://', 'mailto:')):
                    continue
                resolved = (md_file.parent / target_rel).resolve()
                self.assertTrue(resolved.is_file(), f'Broken relative link {target_rel} in {md_file.name}')

        # 3. Verify key cross-links to editorial-rubric.md and feedback.md are wired.
        self.assertIn('references/editorial-rubric.md', (SKILL_DIR / 'SKILL.md').read_text(encoding='utf-8'))
        self.assertIn('references/feedback.md', (SKILL_DIR / 'SKILL.md').read_text(encoding='utf-8'))
        self.assertIn('editorial-rubric.md', (REFS_DIR / 'curation-guide.md').read_text(encoding='utf-8'))
        self.assertIn('feedback.md', (REFS_DIR / 'curation-guide.md').read_text(encoding='utf-8'))
        self.assertIn('editorial-rubric.md', (REFS_DIR / 'review.md').read_text(encoding='utf-8'))
        self.assertIn('editorial-rubric.md', (REFS_DIR / 'video-context.md').read_text(encoding='utf-8'))

    def test_photo_criteria_and_quality_tags_documented_and_exposed(self):
        import curation_batch as batch
        import curation_control as control
        import merge_review

        review_text = (REFS_DIR / 'review.md').read_text(encoding='utf-8')
        rubric_text = (REFS_DIR / 'editorial-rubric.md').read_text(encoding='utf-8')

        for tag in sorted(merge_review.QUALITY):
            self.assertIn(f'`{tag}`', review_text, f'QUALITY tag {tag} missing from references/review.md')
            self.assertIn(f'`{tag}`', rubric_text, f'QUALITY tag {tag} missing from references/editorial-rubric.md')

        # Verify --criterion vs QUALITY distinction is documented in review.md.
        for criterion in ('sharpness', 'expression', 'framing', 'light', 'duplicate', 'action'):
            self.assertIn(criterion, review_text, f'--criterion value {criterion} missing from references/review.md')

        # Verify curation_batch.begin() exposes observations in photo submission_shape and mentions QUALITY.
        with tempfile.TemporaryDirectory(prefix='pc-v21-shape-') as tmp:
            root = Path(tmp).resolve()
            runtime = root / '.photo-curator' / 'v2.1'
            (runtime / 'grids').mkdir(parents=True)
            photo = root / 'IMG_0001.jpg'
            photo.write_bytes(b'\xff\xd8\xff\xe0test\xff\xd9')
            st = photo.stat()
            item_id = 'photo_001'
            state_data = {
                'status': 'awaiting_visual_review',
                'items': [{
                    'id': item_id, 'kind': 'photo', 'path': str(photo),
                    'size': st.st_size, 'mtime_ns': st.st_mtime_ns, 'sha256': 'a' * 64,
                    'selection': True,
                }],
                'groups': [],
            }
            (runtime / 'scan-v5.json').write_text(json.dumps(state_data), encoding='utf-8')
            (runtime / 'grids' / 'index.json').write_text(json.dumps([{'number': 1, 'id': item_id}]), encoding='utf-8')
            (runtime / 'grids' / 'grid-01.jpg').write_bytes(b'grid-bytes')

            pending = {'photos': [item_id]}
            run_state = {
                'run': 'run001',
                'status': 'review',
                'desk': 'unified',
                'claimed': 1,
                'remaining': {'photos': 1},
                'claim': control.batch_identity('photos', [item_id], pending),
            }
            with patch.object(batch.vr, 'HERE', runtime), \
                 patch.object(batch.vr, 'PHOTO_STATE', runtime / 'scan-v5.json'):
                begun = batch.begin(run_state, 1, lambda _: pending, lambda *a: (None, None), None, None, None)

            self.assertIn('submission_shape', begun)
            decision_example = begun['submission_shape']['decisions'][0]
            self.assertIn('observations', decision_example)
            self.assertEqual(decision_example['observations'], [])
            self.assertIn('QUALITY', begun['instruction'])
            self.assertIn('references/editorial-rubric.md', begun['instruction'])

    def test_photo_observations_persist_validate_and_stay_backward_compatible(self):
        import curation_batch as batch
        import curation_control as control
        import merge_review

        with tempfile.TemporaryDirectory(prefix='pc-v21-obs-') as tmp:
            root = Path(tmp).resolve()
            runtime = root / '.photo-curator' / 'v2.1'
            (runtime / 'grids').mkdir(parents=True)

            items = []
            index = []
            for n in range(1, 5):
                photo = root / f'IMG_000{n}.jpg'
                photo.write_bytes(f'\xff\xd8\xff\xe0photo-{n}\xff\xd9'.encode('latin1'))
                st = photo.stat()
                item_id = f'p{n}'
                items.append({
                    'id': item_id, 'kind': 'photo', 'path': str(photo),
                    'size': st.st_size, 'mtime_ns': st.st_mtime_ns, 'sha256': f'{n}' * 64,
                    'selection': True,
                })
                index.append({'number': n, 'id': item_id})

            state_path = runtime / 'scan-v5.json'
            state_path.write_text(json.dumps({
                'status': 'awaiting_visual_review', 'items': items, 'groups': [],
            }), encoding='utf-8')
            (runtime / 'grids' / 'index.json').write_text(json.dumps(index), encoding='utf-8')
            (runtime / 'grids' / 'grid-01.jpg').write_bytes(b'grid-bytes')

            ids = [f'p{n}' for n in range(1, 5)]
            pending = {'photos': ids}
            run_state = {
                'run': 'run002',
                'status': 'review',
                'desk': 'unified',
                'claimed': 1,
                'remaining': {'photos': 4},
                'claim': control.batch_identity('photos', ids, pending),
            }

            with patch.object(batch.vr, 'HERE', runtime), \
                 patch.object(batch.vr, 'PHOTO_STATE', state_path), \
                 patch.object(merge_review, 'HERE', runtime):
                batch.begin(run_state, 1, lambda _: pending, lambda *a: (None, None), None, None, None)

                # 1. Invalid QUALITY tag (e.g. a --criterion name 'sharpness') is rejected loudly without mutating state.
                before_text = state_path.read_text(encoding='utf-8')
                bad_tag_file = root / 'bad-tag.json'
                bad_tag_file.write_text(json.dumps({'decisions': [
                    {'numbers': [1], 'keep': False, 'reason': 'Blurry', 'observations': ['sharpness']},
                    {'numbers': [2], 'keep': True, 'reason': 'Clear'},
                    {'numbers': [3], 'keep': True, 'reason': 'Clear'},
                    {'numbers': [4], 'keep': True, 'reason': 'Clear'},
                ]}), encoding='utf-8')
                with self.assertRaises(ValueError):
                    batch.submit(run_state, 1, bad_tag_file, lambda _: pending)
                self.assertEqual(state_path.read_text(encoding='utf-8'), before_text)

                # 2. Non-empty observations with keep:null is rejected loudly without mutating state.
                bad_null_file = root / 'bad-null.json'
                bad_null_file.write_text(json.dumps({'decisions': [
                    {'numbers': [1], 'keep': None, 'reason': 'Unreadable preview', 'observations': ['blur']},
                    {'numbers': [2], 'keep': True, 'reason': 'Clear'},
                    {'numbers': [3], 'keep': True, 'reason': 'Clear'},
                    {'numbers': [4], 'keep': True, 'reason': 'Clear'},
                ]}), encoding='utf-8')
                with self.assertRaises(ValueError):
                    batch.submit(run_state, 1, bad_null_file, lambda _: pending)
                self.assertEqual(state_path.read_text(encoding='utf-8'), before_text)

                # 3. Non-list, None, and non-string element observations are rejected loudly without mutating state.
                for bad_value in ('blur', None, [123]):
                    bad_type_file = root / 'bad-type.json'
                    bad_type_file.write_text(json.dumps({'decisions': [
                        {'numbers': [1], 'keep': False, 'reason': 'Blurry', 'observations': bad_value},
                        {'numbers': [2], 'keep': True, 'reason': 'Clear'},
                        {'numbers': [3], 'keep': True, 'reason': 'Clear'},
                        {'numbers': [4], 'keep': True, 'reason': 'Clear'},
                    ]}), encoding='utf-8')
                    with self.assertRaises(ValueError):
                        batch.submit(run_state, 1, bad_type_file, lambda _: pending)
                    self.assertEqual(state_path.read_text(encoding='utf-8'), before_text)

                # 4. Valid submission combining: valid tags (deduplicated), empty [], omitted (backward-compat), and keep:null.
                good_file = root / 'good.json'
                good_file.write_text(json.dumps({'decisions': [
                    {'numbers': [1], 'keep': False, 'reason': 'Closed eyes and blur vs #2', 'observations': ['expression', 'blur', 'blur']},
                    {'numbers': [2], 'keep': True, 'reason': 'Sharp face and natural smile', 'observations': []},
                    {'numbers': [3], 'keep': True, 'reason': 'Distinct wide angle'},
                    {'numbers': [4], 'keep': None, 'reason': 'Preview unreadable', 'observations': []},
                ]}), encoding='utf-8')
                batch.submit(run_state, 1, good_file, lambda _: pending)

            saved = {item['id']: item for item in json.loads(state_path.read_text(encoding='utf-8'))['items']}
            self.assertEqual(saved['p1']['observations'], ['expression', 'blur'])
            self.assertFalse(saved['p1']['recommendation'])
            self.assertNotIn('observations', saved['p2'])
            self.assertTrue(saved['p2']['recommendation'])
            self.assertNotIn('observations', saved['p3'])
            self.assertTrue(saved['p3']['recommendation'])
            self.assertIsNone(saved['p4']['recommendation'])
            self.assertTrue(saved['p4']['analysis_unavailable'])
            self.assertNotIn('observations', saved['p4'])

            # 5. Re-reviewing p1 (had ['expression', 'blur']) with omitted observations or [] clears stale observations.
            with patch.object(merge_review, 'HERE', runtime):
                # Re-review p1 -> keep=True with observations omitted
                merge_review.merge({'decisions': [
                    {'numbers': [1], 'keep': True, 'reason': 'Closer inspection shows sharp eyes'},
                ]})
                after_omit = {item['id']: item for item in json.loads(state_path.read_text(encoding='utf-8'))['items']}
                self.assertTrue(after_omit['p1']['recommendation'])
                self.assertNotIn('observations', after_omit['p1'])

                # Set observations back on p1, then re-review with observations=[] -> cleared cleanly
                merge_review.merge({'decisions': [
                    {'numbers': [1], 'keep': False, 'reason': 'Blur confirmed', 'observations': ['blur']},
                ]})
                self.assertEqual(
                    {item['id']: item for item in json.loads(state_path.read_text(encoding='utf-8'))['items']}['p1']['observations'],
                    ['blur'],
                )
                merge_review.merge({'decisions': [
                    {'numbers': [1], 'keep': True, 'reason': 'Keep after all', 'observations': []},
                ]})
                after_empty = {item['id']: item for item in json.loads(state_path.read_text(encoding='utf-8'))['items']}
                self.assertTrue(after_empty['p1']['recommendation'])
                self.assertNotIn('observations', after_empty['p1'])

    def test_setup_sh_installs_rubric_feedback_and_quiet_sequences(self):
        import shutil
        import subprocess

        with tempfile.TemporaryDirectory(prefix='pc-v21-m2-setup-') as tmp:
            repo = Path(tmp) / 'repo'
            ex = repo / 'examples' / 'is-photo-curator-v2.1'
            shutil.copytree(EXAMPLE_DIR, ex, ignore=shutil.ignore_patterns('__pycache__', '*.pyc'))
            subprocess.run(['git', 'init', '-q', str(repo)], check=True)
            subprocess.run(['git', '-C', str(repo), 'config', 'user.email', 'test@example.com'], check=True)
            subprocess.run(['git', '-C', str(repo), 'config', 'user.name', 'Test'], check=True)
            subprocess.run(['git', '-C', str(repo), 'add', '.'], check=True)
            subprocess.run(['git', '-C', str(repo), 'commit', '-q', '-m', 'init'], check=True)
            rev = subprocess.check_output(['git', '-C', str(repo), 'rev-parse', 'HEAD'], text=True).strip()

            skills_dir = Path(tmp) / 'skills'
            setup = ex / 'setup.sh'
            plan_out = subprocess.check_output(
                ['bash', str(setup), '--plan', '--revision', rev, '--skills-dir', str(skills_dir)],
                text=True,
            )
            token = re.search(r'PLAN ([0-9a-f]{40})', plan_out).group(1)
            subprocess.check_output(
                ['bash', str(setup), '--revision', rev, '--expect-plan', token, '--skills-dir', str(skills_dir)],
                text=True,
            )
            installed_refs = skills_dir / 'is-photo-curator' / 'references'
            self.assertTrue((installed_refs / 'editorial-rubric.md').is_file())
            self.assertTrue((installed_refs / 'feedback.md').is_file())
            self.assertTrue((installed_refs / 'quiet-sequences.png').is_file())
            self.assertTrue((installed_refs / 'quiet-sequences.png').read_bytes().startswith(b'\x89PNG\r\n\x1a\n'))


if __name__ == '__main__':
    unittest.main()
