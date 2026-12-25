"""Tests for the v2.1 single-root .photo-curator/ storage contract & legacy transitions."""
import hashlib
import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
SCRIPTS_DIR = ROOT_DIR / 'skill' / 'is-photo-curator' / 'scripts'
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


class StorageContractTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='pc-v21-storage-')
        self.root = Path(self.tmp.name).resolve()
        self.photo = self.root / 'IMG_0001.jpg'
        self.photo.write_bytes(b'\xff\xd8\xff\xe0dummy-jpeg-bytes\xff\xd9')
        self.photo_sha = _sha256(self.photo)

    def tearDown(self):
        self.tmp.cleanup()

    def _assert_original_untouched(self):
        self.assertTrue(self.photo.is_file())
        self.assertEqual(_sha256(self.photo), self.photo_sha)

    def test_state1_fresh_init_and_hidden_dir_confinement(self):
        import cleanup
        import platform_io as pio
        import scan
        import workspace

        runtime = workspace.runtime_for(self.root)
        self.assertEqual(runtime, self.root / '.photo-curator' / 'v2.1')
        self.assertEqual(pio.workspace_root(runtime), self.root)

        root_manifest = json.loads((self.root / '.photo-curator' / 'manifest.json').read_text(encoding='utf-8'))
        self.assertEqual(root_manifest['root_schema_version'], 1)
        self.assertEqual(root_manifest['active_slot'], 'v2.1')
        self.assertEqual(root_manifest['slots']['v2.1']['schema_version'], 1)
        self.assertEqual(root_manifest['slots']['v2.1']['runtime_family'], 'v2')
        self.assertEqual(root_manifest['slots']['v2.1']['writer_version'], '2.1')

        slot_meta = json.loads((runtime / 'storage.json').read_text(encoding='utf-8'))
        self.assertEqual(slot_meta['schema_version'], 1)
        self.assertEqual(slot_meta['slot'], 'v2.1')
        self.assertEqual(slot_meta['runtime_family'], 'v2')
        self.assertEqual(slot_meta['writer_version'], '2.1')

        # Place decoy media inside both hidden dirs — scan and cleanup must ignore/reject both.
        decoy_v21 = runtime / 'decoy1.jpg'
        decoy_v21.write_bytes(b'\xff\xd8\xff\xd9')
        decoy_legacy = self.root / '.photo-curator-v2' / 'decoy2.jpg'
        decoy_legacy.parent.mkdir(parents=True)
        decoy_legacy.write_bytes(b'\xff\xd8\xff\xd9')

        found, errors = scan.inventory_paths([self.root])
        self.assertEqual(errors, [])
        found_paths = {p for _, p in found}
        self.assertIn(self.photo, found_paths)
        self.assertNotIn(decoy_v21, found_paths)
        self.assertNotIn(decoy_legacy, found_paths)

        for decoy in (decoy_v21, decoy_legacy):
            with self.assertRaises(ValueError):
                cleanup._verify_entry(self.root, {'path': str(decoy), 'name': decoy.name})

        self._assert_original_untouched()

    def test_state2_active_v1_round_guard_blocks_both_markers(self):
        import workspace

        # Case A: active scan-v4.json with status=organized + current_round
        v1_dir = self.root / '.photo-curator'
        v1_dir.mkdir()
        v1_scan = v1_dir / 'scan-v4.json'
        v1_payload = json.dumps({'status': 'organized', 'current_round': str(v1_dir / 'rounds' / 'r1.json')})
        v1_scan.write_text(v1_payload, encoding='utf-8')

        with self.assertRaises(RuntimeError) as ctx:
            workspace.runtime_for(self.root)
        self.assertIn('一键还原', str(ctx.exception))
        self.assertFalse((v1_dir / 'v2.1').exists())
        self.assertFalse((v1_dir / 'manifest.json').exists())
        self.assertEqual(v1_scan.read_text(encoding='utf-8'), v1_payload)

        # Case B: 待删除/ + 一键还原.command even without scan-v4.json
        v1_scan.unlink()
        (self.root / '待删除').mkdir()
        (self.root / '一键还原.command').write_text('#!/bin/sh\n', encoding='utf-8')
        with self.assertRaises(RuntimeError) as ctx2:
            workspace.runtime_for(self.root)
        self.assertIn('一键还原', str(ctx2.exception))
        self.assertFalse((v1_dir / 'v2.1').exists())
        self.assertFalse((v1_dir / 'manifest.json').exists())
        self._assert_original_untouched()

    def test_state3_inactive_flat_v1_coexists_with_zero_collision(self):
        import workspace

        v1_dir = self.root / '.photo-curator'
        (v1_dir / 'rounds').mkdir(parents=True)
        v1_files = {
            v1_dir / 'scan-v4.json': json.dumps({'status': 'awaiting_visual_review', 'items': [{'id': 'v1-only'}]}),
            v1_dir / 'review.json': json.dumps({'legacy': True}),
            v1_dir / 'rounds' / '20250101.json': json.dumps({'operations': []}),
        }
        for path, content in v1_files.items():
            path.write_text(content, encoding='utf-8')
        before_hashes = {p: _sha256(p) for p in v1_files}

        runtime = workspace.runtime_for(self.root)
        self.assertEqual(runtime, v1_dir / 'v2.1')
        self.assertTrue((v1_dir / 'manifest.json').is_file())
        self.assertTrue((runtime / 'storage.json').is_file())
        # v2.1 must start clean in its slot and never misread flat v1 scan-v4.json as v2.1 state.
        self.assertFalse((runtime / 'scan-v5.json').exists())
        self.assertFalse((runtime / 'scan-v4.json').exists())
        for path, expected in before_hashes.items():
            self.assertEqual(_sha256(path), expected)
        self._assert_original_untouched()

    def test_state4_atomic_nondestructive_legacy_v2_adoption_and_idempotency(self):
        import platform_io as pio
        import workspace

        legacy = self.root / '.photo-curator-v2'
        (legacy / 'previews').mkdir(parents=True)
        (legacy / 'video-context').mkdir(parents=True)
        (legacy / 'previews' / 'p1.jpg').write_bytes(b'preview-bytes-p1')
        (legacy / 'curation.lock').write_text('stale-lock', encoding='utf-8')
        (legacy / 'app_v2.py').write_text('# stale deployed script', encoding='utf-8')

        legacy_state = {
            'status': 'awaiting_visual_review',
            'items': [
                {
                    'id': 'p1',
                    'kind': 'photo',
                    'path': str(self.photo),
                    'preview': str(legacy / 'previews' / 'p1.jpg'),
                    'selection': 'keep',
                    'live_still': {'time': 0.8},
                },
                {
                    'id': 'p2',
                    'kind': 'photo',
                    'path': str(self.root / 'IMG_0002.jpg'),
                    'selection': 'hold',
                },
            ],
            'video_review': {
                'items': [{
                    'id': 'v1',
                    'selection': 'keep',
                    'selected_ranges': [{'start': 1.2, 'end': 4.8}],
                    'excluded_ranges': [{'start': 0.0, 'end': 1.0}],
                }],
            },
        }
        legacy_events = {'events': [{'id': 'e1', 'title': '海边散步'}]}
        legacy_feedback = {'notes': [{'id': 'f1', 'tag': 'love', 'text': '构图很自然'}]}
        legacy_speech = {
            'id': 'v1',
            'transcript': [{'start': 1.5, 'end': 2.5, 'text': '生日快乐'}],
            'cache_file': str(legacy / 'video-context' / 'v1.json'),
        }

        (legacy / 'scan-v5.json').write_text(json.dumps(legacy_state, ensure_ascii=False), encoding='utf-8')
        (legacy / 'event-map.json').write_text(json.dumps(legacy_events, ensure_ascii=False), encoding='utf-8')
        (legacy / 'feedback.json').write_text(json.dumps(legacy_feedback, ensure_ascii=False), encoding='utf-8')
        (legacy / 'video-context' / 'v1.json').write_text(json.dumps(legacy_speech, ensure_ascii=False), encoding='utf-8')

        legacy_backup_hashes = {
            p.relative_to(legacy): _sha256(p)
            for p in legacy.rglob('*') if p.is_file()
        }

        # Active legacy lock refuses migration loudly without creating .photo-curator/v2.1/.
        with pio.file_lock(legacy / f'server-v{pio.APP_PROTOCOL}.lock', wait=False):
            with self.assertRaises(RuntimeError):
                workspace.runtime_for(self.root)
        self.assertFalse((self.root / '.photo-curator' / 'v2.1').exists())
        self.assertEqual([p.name for p in (self.root / '.photo-curator').iterdir() if p.name.startswith('.adopt-')], [])

        # Once legacy service lock is free, adoption runs atomically and non-destructively.
        runtime = workspace.runtime_for(self.root)
        self.assertEqual(runtime, self.root / '.photo-curator' / 'v2.1')

        # Ephemeral lock & deployed script were NOT copied; user state & previews WERE copied.
        self.assertFalse((runtime / 'curation.lock').exists())
        self.assertFalse((runtime / 'app_v2.py').exists())
        self.assertEqual((runtime / 'previews' / 'p1.jpg').read_bytes(), b'preview-bytes-p1')

        adopted_state = json.loads((runtime / 'scan-v5.json').read_text(encoding='utf-8'))
        self.assertEqual(adopted_state['items'][0]['selection'], 'keep')
        self.assertEqual(adopted_state['items'][0]['live_still'], {'time': 0.8})
        self.assertEqual(adopted_state['items'][0]['path'], str(self.photo))
        self.assertEqual(adopted_state['items'][0]['preview'], str(runtime / 'previews' / 'p1.jpg'))
        self.assertEqual(adopted_state['items'][1]['selection'], 'hold')
        self.assertEqual(adopted_state['video_review']['items'][0]['selected_ranges'], [{'start': 1.2, 'end': 4.8}])
        self.assertEqual(adopted_state['video_review']['items'][0]['excluded_ranges'], [{'start': 0.0, 'end': 1.0}])

        self.assertEqual(json.loads((runtime / 'event-map.json').read_text(encoding='utf-8')), legacy_events)
        self.assertEqual(json.loads((runtime / 'feedback.json').read_text(encoding='utf-8')), legacy_feedback)
        adopted_speech = json.loads((runtime / 'video-context' / 'v1.json').read_text(encoding='utf-8'))
        self.assertEqual(adopted_speech['transcript'][0]['text'], '生日快乐')
        self.assertEqual(adopted_speech['cache_file'], str(runtime / 'video-context' / 'v1.json'))

        # Metadata records migrated_from = ".photo-curator-v2".
        root_manifest = json.loads((self.root / '.photo-curator' / 'manifest.json').read_text(encoding='utf-8'))
        slot_meta = json.loads((runtime / 'storage.json').read_text(encoding='utf-8'))
        self.assertEqual(root_manifest['slots']['v2.1']['migrated_from'], '.photo-curator-v2')
        self.assertEqual(slot_meta['migrated_from'], '.photo-curator-v2')

        # Legacy .photo-curator-v2/ stays 100% intact as backup.
        for rel, expected in legacy_backup_hashes.items():
            self.assertEqual(_sha256(legacy / rel), expected)

        # Idempotency: when BOTH exist, .photo-curator/v2.1/ is authoritative and never re-migrated.
        adopted_state['items'][0]['selection'] = 'discard'
        (runtime / 'scan-v5.json').write_text(json.dumps(adopted_state, ensure_ascii=False), encoding='utf-8')
        runtime_again = workspace.runtime_for(self.root)
        self.assertEqual(runtime_again, runtime)
        reloaded = json.loads((runtime / 'scan-v5.json').read_text(encoding='utf-8'))
        self.assertEqual(reloaded['items'][0]['selection'], 'discard')
        self._assert_original_untouched()

    def test_schema_compatibility_future_rejection_and_additive_fields(self):
        import workspace

        # Additive unknown fields in root manifest and slot storage.json must be preserved.
        sroot = self.root / '.photo-curator'
        slot = sroot / 'v2.1'
        slot.mkdir(parents=True)
        (sroot / 'manifest.json').write_text(json.dumps({
            'root_schema_version': 1,
            'active_slot': 'v2.1',
            'future_optional_note': 'keep-me',
            'slots': {
                'v2.1': {'schema_version': 1, 'runtime_family': 'v2', 'writer_version': '2.1', 'custom_tag': 'ok'},
            },
        }), encoding='utf-8')
        (slot / 'storage.json').write_text(json.dumps({
            'schema_version': 1,
            'slot': 'v2.1',
            'runtime_family': 'v2',
            'writer_version': '2.1',
            'extra_flag': True,
        }), encoding='utf-8')

        workspace.runtime_for(self.root)
        root_manifest = json.loads((sroot / 'manifest.json').read_text(encoding='utf-8'))
        slot_meta = json.loads((slot / 'storage.json').read_text(encoding='utf-8'))
        self.assertEqual(root_manifest['future_optional_note'], 'keep-me')
        self.assertEqual(root_manifest['slots']['v2.1']['custom_tag'], 'ok')
        self.assertTrue(slot_meta['extra_flag'])

        # Higher incompatible root_schema_version fails loudly without mutating disk state.
        future_root = json.dumps({'root_schema_version': 99, 'active_slot': 'v9', 'slots': {}})
        (sroot / 'manifest.json').write_text(future_root, encoding='utf-8')
        with self.assertRaises(RuntimeError) as ctx:
            workspace.runtime_for(self.root)
        self.assertIn('99', str(ctx.exception))
        self.assertEqual((sroot / 'manifest.json').read_text(encoding='utf-8'), future_root)

        # Higher incompatible slot schema_version fails loudly without mutating disk state.
        (sroot / 'manifest.json').write_text(json.dumps(root_manifest), encoding='utf-8')
        future_slot = json.dumps({'schema_version': 99, 'slot': 'v2.1'})
        (slot / 'storage.json').write_text(future_slot, encoding='utf-8')
        with self.assertRaises(RuntimeError) as ctx2:
            workspace.runtime_for(self.root)
        self.assertIn('99', str(ctx2.exception))
        self.assertEqual((slot / 'storage.json').read_text(encoding='utf-8'), future_slot)
        self._assert_original_untouched()

    def test_sibling_nested_version_slots_remain_isolated(self):
        import shutil
        import workspace

        sroot = self.root / '.photo-curator'
        v2_slot = sroot / 'v2'
        v3_slot = sroot / 'v3'
        v2_slot.mkdir(parents=True)
        v3_slot.mkdir(parents=True)
        v2_file = v2_slot / 'scan-v5.json'
        v3_file = v3_slot / 'state-v3.json'
        v2_file.write_text(json.dumps({'slot': 'v2', 'keep': True}), encoding='utf-8')
        v3_file.write_text(json.dumps({'slot': 'v3', 'future': True}), encoding='utf-8')
        (sroot / 'manifest.json').write_text(json.dumps({
            'root_schema_version': 1,
            'active_slot': 'v3',
            'slots': {
                'v2': {'schema_version': 1, 'runtime_family': 'v2', 'writer_version': '2.0'},
                'v3': {'schema_version': 2, 'runtime_family': 'v3', 'writer_version': '3.0'},
            },
        }), encoding='utf-8')
        v2_sha = _sha256(v2_file)
        v3_sha = _sha256(v3_file)

        # Running v2.1 initializes & deploys .photo-curator/v2.1/ without touching v2/ or v3/.
        runtime = workspace.runtime_for(self.root)
        workspace.deploy(runtime)
        self.assertEqual(_sha256(v2_file), v2_sha)
        self.assertEqual(_sha256(v3_file), v3_sha)

        manifest = json.loads((sroot / 'manifest.json').read_text(encoding='utf-8'))
        self.assertIn('v2', manifest['slots'])
        self.assertIn('v3', manifest['slots'])
        self.assertIn('v2.1', manifest['slots'])
        self.assertEqual(manifest['slots']['v3']['writer_version'], '3.0')

        # Resetting .photo-curator/v2.1/ and re-initializing leaves sibling slots untouched.
        shutil.rmtree(runtime)
        runtime2 = workspace.runtime_for(self.root)
        self.assertEqual(runtime2, sroot / 'v2.1')
        self.assertEqual(_sha256(v2_file), v2_sha)
        self.assertEqual(_sha256(v3_file), v3_sha)
        self._assert_original_untouched()

    def test_highlights_keeps_user_v2_1_subfolder_and_excludes_hidden_runtimes(self):
        import highlights
        import workspace
        from unittest.mock import patch

        runtime = workspace.runtime_for(self.root)
        user_v21 = self.root / 'v2.1' / 'IMG_0001.jpg'
        user_v21.parent.mkdir()
        user_v21.write_bytes(b'\xff\xd8\xff\xe0user-v21-photo\xff\xd9')
        st = user_v21.stat()
        item = {
            'id': 'u1', 'kind': 'photo', 'path': str(user_v21), 'selection': 'keep',
            'size': st.st_size, 'mtime_ns': st.st_mtime_ns,
        }

        hidden_v21 = runtime / 'decoy.jpg'
        hidden_v21.write_bytes(b'\xff\xd8\xff\xd9')
        hst = hidden_v21.stat()
        hidden_v21_item = {'id': 'h1', 'path': str(hidden_v21), 'size': hst.st_size, 'mtime_ns': hst.st_mtime_ns}

        hidden_legacy = self.root / '.photo-curator-v2' / 'decoy.jpg'
        hidden_legacy.parent.mkdir(parents=True)
        hidden_legacy.write_bytes(b'\xff\xd8\xff\xd9')
        lst = hidden_legacy.stat()
        hidden_legacy_item = {'id': 'h2', 'path': str(hidden_legacy), 'size': lst.st_size, 'mtime_ns': lst.st_mtime_ns}

        with patch.object(highlights, 'HERE', runtime):
            self.assertEqual(highlights._available(item, {}), user_v21)
            self.assertIsNone(highlights._available(hidden_v21_item, {}))
            self.assertIsNone(highlights._available(hidden_legacy_item, {}))

    def test_deploy_updates_unmodified_legacy_v2_launcher_and_preserves_custom_or_symlink(self):
        import os
        import stat
        import platform_io as pio
        import workspace

        # Check helper for both macOS .command and Windows .cmd (LF and CRLF).
        legacy_mac = workspace._launcher_content('app_v2.py', pio.LEGACY_V2_RUNTIME, windows=False)
        legacy_win = workspace._launcher_content('app_v2.py', pio.LEGACY_V2_RUNTIME, windows=True)
        self.assertTrue(workspace._is_unmodified_legacy_v2_launcher(legacy_mac, 'app_v2.py', windows=False))
        self.assertTrue(workspace._is_unmodified_legacy_v2_launcher(legacy_win, 'app_v2.py', windows=True))
        self.assertTrue(workspace._is_unmodified_legacy_v2_launcher(
            legacy_win.replace('\n', '\r\n'), 'app_v2.py', windows=True,
        ))
        self.assertFalse(workspace._is_unmodified_legacy_v2_launcher(legacy_mac + '# custom\n', 'app_v2.py', windows=False))
        self.assertFalse(workspace._is_unmodified_legacy_v2_launcher(legacy_win + 'rem custom\n', 'app_v2.py', windows=True))

        # Unmodified legacy v2 launcher is atomically rewritten to target .photo-curator/v2.1.
        ext = '.cmd' if pio.WINDOWS else '.command'
        launcher = self.root / f'选片台{ext}'
        legacy_text = workspace._launcher_content('app_v2.py', pio.LEGACY_V2_RUNTIME, windows=pio.WINDOWS)
        launcher.write_text(legacy_text, encoding='utf-8')
        if not pio.WINDOWS:
            launcher.chmod(0o755)

        runtime = workspace.runtime_for(self.root)
        workspace.deploy(runtime)
        expected_v21 = workspace._launcher_content('app_v2.py', pio.RUNTIME, windows=pio.WINDOWS)
        self.assertEqual(launcher.read_text(encoding='utf-8').replace('\r\n', '\n'), expected_v21)
        if not pio.WINDOWS:
            self.assertEqual(stat.S_IMODE(launcher.stat().st_mode), 0o755)

        # User-customized launcher is left completely untouched.
        custom_text = legacy_text + '# user custom tweak\n'
        launcher.write_text(custom_text, encoding='utf-8')
        workspace.deploy(runtime)
        self.assertEqual(launcher.read_text(encoding='utf-8'), custom_text)

        # Symlinked launcher is left completely untouched.
        if not pio.WINDOWS:
            target_file = self.root / 'custom-target.sh'
            target_file.write_text(legacy_text, encoding='utf-8')
            launcher.unlink()
            os.symlink(target_file, launcher)
            workspace.deploy(runtime)
            self.assertTrue(launcher.is_symlink())
            self.assertEqual(target_file.read_text(encoding='utf-8'), legacy_text)

    def test_legacy_v2_adoption_locks_nested_lock_and_stray_storage_json(self):
        import platform_io as pio
        import workspace

        legacy = self.root / '.photo-curator-v2'
        (legacy / 'video-preview').mkdir(parents=True)
        (legacy / 'scan-v5.json').write_text(json.dumps({'status': 'awaiting_visual_review', 'items': []}), encoding='utf-8')
        (legacy / 'video-preview' / 'play.lock').write_text('nested-lock', encoding='utf-8')
        (legacy / 'storage.json').write_text('{corrupt stray storage metadata', encoding='utf-8')

        # Holding video-grids.lock blocks migration cleanly.
        with pio.file_lock(legacy / 'video-grids.lock', wait=False):
            with self.assertRaises(RuntimeError):
                workspace.runtime_for(self.root)
        self.assertFalse((self.root / '.photo-curator' / 'v2.1').exists())

        # Holding any top-level *.lock file also blocks migration cleanly.
        with pio.file_lock(legacy / 'custom-worker.lock', wait=False):
            with self.assertRaises(RuntimeError):
                workspace.runtime_for(self.root)
        self.assertFalse((self.root / '.photo-curator' / 'v2.1').exists())

        # Once locks are idle, adoption succeeds, skips nested play.lock and stray storage.json.
        runtime = workspace.runtime_for(self.root)
        self.assertFalse((runtime / 'video-preview' / 'play.lock').exists())
        slot_meta = json.loads((runtime / 'storage.json').read_text(encoding='utf-8'))
        self.assertEqual(slot_meta['schema_version'], 1)
        self.assertEqual(slot_meta['slot'], 'v2.1')
        self.assertEqual(slot_meta['migrated_from'], '.photo-curator-v2')

    def test_active_v1_round_plus_legacy_v2_blocks_before_migration(self):
        import workspace

        legacy = self.root / '.photo-curator-v2'
        legacy.mkdir()
        legacy_scan = legacy / 'scan-v5.json'
        legacy_scan.write_text(json.dumps({'status': 'awaiting_visual_review', 'items': []}), encoding='utf-8')
        legacy_sha = _sha256(legacy_scan)

        (self.root / '待删除').mkdir()
        (self.root / '一键还原.command').write_text('#!/bin/sh\n', encoding='utf-8')

        with self.assertRaises(RuntimeError) as ctx:
            workspace.runtime_for(self.root)
        self.assertIn('一键还原', str(ctx.exception))
        self.assertFalse((self.root / '.photo-curator' / 'v2.1').exists())
        self.assertFalse((self.root / '.photo-curator' / 'manifest.json').exists())
        self.assertEqual(_sha256(legacy_scan), legacy_sha)
        self._assert_original_untouched()

    def test_malformed_storage_metadata_fails_loudly_without_mutating_disk(self):
        import workspace

        sroot = self.root / '.photo-curator'
        slot = sroot / 'v2.1'
        slot.mkdir(parents=True)

        # Malformed root manifest.json
        bad_manifest = '{not valid json'
        manifest_path = sroot / 'manifest.json'
        manifest_path.write_text(bad_manifest, encoding='utf-8')
        with self.assertRaises(RuntimeError):
            workspace.runtime_for(self.root)
        self.assertEqual(manifest_path.read_text(encoding='utf-8'), bad_manifest)

        # Valid root manifest, malformed slot storage.json
        manifest_path.write_text(json.dumps({'root_schema_version': 1, 'active_slot': 'v2.1', 'slots': {}}), encoding='utf-8')
        bad_slot = '[1, 2, 3]'
        slot_path = slot / 'storage.json'
        slot_path.write_text(bad_slot, encoding='utf-8')
        with self.assertRaises(RuntimeError):
            workspace.runtime_for(self.root)
        self.assertEqual(slot_path.read_text(encoding='utf-8'), bad_slot)
        self._assert_original_untouched()


if __name__ == '__main__':
    unittest.main()
