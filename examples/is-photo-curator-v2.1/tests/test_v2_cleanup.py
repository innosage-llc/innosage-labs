"""Tests for Photo Curator v2 non-locking cleanup (OS Trash, 待清理 outbox, Live Photos, undo, Finder deletion)."""
import json
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

from test_v2_workbench import SCRIPTS_DIR, load_runtime_modules, write_synthetic_jpeg, write_synthetic_mp4


class TestPhotoCuratorV2Cleanup(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='pc-v2-clean-')
        self.root = (Path(self.tmp.name).resolve() / 'album')
        self.root.mkdir()
        sys.path.insert(0, str(SCRIPTS_DIR))
        try:
            import workspace
            self.runtime = workspace.runtime_for(self.root, create=True)
            workspace.deploy(self.runtime)
        finally:
            if str(SCRIPTS_DIR) in sys.path:
                sys.path.remove(str(SCRIPTS_DIR))
            for k in list(sys.modules):
                if k in ('workspace', 'platform_io', 'journal', 'curation_control', 'curation_diagnostics'):
                    sys.modules.pop(k, None)
        self.mods, self.restore = load_runtime_modules(self.runtime)

    def tearDown(self):
        self.restore()
        self.tmp.cleanup()

    def _fixture_state(self):
        scan = self.mods['scan']
        ed = self.mods['event_desk']

        def mk_photo(name, selection, *, hold=False, live_mode=None, with_live=False):
            p = self.root / name
            write_synthetic_jpeg(p, seed=sum(ord(c) for c in name))
            st = p.stat()
            pid = ed.digest(str(p))[:20]
            prev = self.runtime / 'previews' / f'{pid}.jpg'
            shutil.copyfile(p, prev)
            item = {
                'id': pid, 'path': str(p), 'root': str(self.root),
                'size': st.st_size, 'mtime_ns': st.st_mtime_ns,
                'sha256': scan.fingerprint(p), 'kind': 'photo',
                'captured': '2026:10:05 10:00:00', 'display_time': '2026:10:05 10:00:00',
                'time_source': '原始拍摄时间', 'preview': str(prev),
                'selection': selection, 'recommendation': selection, 'reason': 'ok',
            }
            if hold:
                item['user_hold'] = True
            if live_mode:
                item['live_mode'] = live_mode
            items = [item]
            if with_live:
                mov = self.root / (p.stem + '.mov')
                write_synthetic_mp4(mov, duration=0.8)
                mst = mov.stat()
                mid = ed.digest(str(mov))[:20]
                item['paired_id'] = mid
                items.append({
                    'id': mid, 'path': str(mov), 'root': str(self.root),
                    'size': mst.st_size, 'mtime_ns': mst.st_mtime_ns,
                    'sha256': scan.fingerprint(mov), 'kind': 'live_attachment',
                    'paired_id': pid, 'selection': True, 'reason': '实况附件',
                })
            return items

        keep_photo = mk_photo('keep.jpg', True)
        keep_static_live = mk_photo('keep_static.jpg', True, live_mode='static', with_live=True)
        discard_live = mk_photo('discard_live.jpg', False, with_live=True)
        hold_photo = mk_photo('hold.jpg', True, hold=True)

        ss = self.root / 'Screenshot_01.jpg'
        write_synthetic_jpeg(ss, seed=42)
        ss_st = ss.stat()
        ss_item = {
            'id': ed.digest(str(ss))[:20], 'path': str(ss), 'root': str(self.root),
            'size': ss_st.st_size, 'mtime_ns': ss_st.st_mtime_ns,
            'sha256': scan.fingerprint(ss), 'kind': 'screenshot',
            'display_time': '2026:10:05 11:00:00', 'selection': True,
        }

        state = {
            'version': 2, 'roots': [str(self.root)], 'status': 'awaiting_visual_review',
            'items': [*keep_photo, *keep_static_live, *discard_live, *hold_photo, ss_item],
            'groups': [], 'errors': [], 'analysis_complete': True,
        }
        self.mods['journal'].save(self.runtime / self.mods['platform_io'].STATE_FILENAME, state)
        return state

    def test_trash_mode_keeps_keepers_in_place_and_handles_live_pairs(self):
        cleanup = self.mods['cleanup']
        state = self._fixture_state()

        trashed = []
        trash_bin = Path(self.tmp.name) / 'mock-trash'
        trash_bin.mkdir()

        def mock_trash(path):
            dest = trash_bin / path.name
            shutil.move(str(path), str(dest))
            trashed.append(path.name)
            return str(dest)

        p = cleanup.plan(state, include_tidy=False)
        self.assertEqual(p['kept_photos'], 2)       # keep.jpg + keep_static.jpg
        self.assertEqual(p['held_count'], 1)        # hold.jpg
        self.assertEqual(p['discard_primary_count'], 1)  # discard_live.jpg
        # 3 files to discard: keep_static.mov + discard_live.jpg + discard_live.mov
        self.assertEqual(p['discard_file_count'], 3)

        res = cleanup.execute(self.runtime, state, mode='trash', include_tidy=False, token=p['token'], trash_fn=mock_trash)
        self.assertTrue(res['ok'])
        self.assertEqual(res['trashed_count'], 3)
        self.assertEqual(set(trashed), {'keep_static.mov', 'discard_live.jpg', 'discard_live.mov'})

        # Keepers, static-only photo, held photo, and screenshot STAY IN PLACE!
        self.assertTrue((self.root / 'keep.jpg').is_file())
        self.assertTrue((self.root / 'keep_static.jpg').is_file())
        self.assertTrue((self.root / 'hold.jpg').is_file())
        self.assertTrue((self.root / 'Screenshot_01.jpg').is_file())
        # No legacy folders created and workbench stays editable!
        self.assertFalse((self.root / '保留').exists())
        self.assertFalse((self.root / '待删除').exists())
        self.assertEqual(state['status'], 'awaiting_visual_review')

    def test_folder_outbox_tidy_undo_and_graceful_finder_deletion(self):
        cleanup = self.mods['cleanup']
        journal = self.mods['journal']
        state_file = self.runtime / self.mods['platform_io'].STATE_FILENAME
        state = self._fixture_state()

        # Execute folder outbox + optional screenshot tidy
        res = cleanup.execute(self.runtime, state, mode='folder', include_tidy=True)
        journal.save(state_file, state)

        self.assertEqual(res['moved_outbox_count'], 3)
        self.assertEqual(res['moved_tidy_count'], 1)
        self.assertTrue((self.root / '待清理' / 'discard_live.jpg').is_file())
        self.assertTrue((self.root / '待清理' / 'discard_live.mov').is_file())
        self.assertTrue((self.root / '待清理' / 'keep_static.mov').is_file())
        self.assertTrue((self.root / '截图与录屏' / 'Screenshot_01.jpg').is_file())
        self.assertTrue((self.root / 'keep.jpg').is_file())
        self.assertTrue(res['undo']['available'])
        self.assertEqual(res['undo']['restorable_count'], 4)

        # Undo restores everything cleanly & removes empty directories
        undo_res = cleanup.undo_last(self.runtime, state)
        journal.save(state_file, state)
        self.assertEqual(undo_res['restored'], 4)
        self.assertTrue((self.root / 'discard_live.jpg').is_file())
        self.assertTrue((self.root / 'discard_live.mov').is_file())
        self.assertTrue((self.root / 'keep_static.mov').is_file())
        self.assertTrue((self.root / 'Screenshot_01.jpg').is_file())
        self.assertFalse((self.root / '待清理').exists())
        self.assertFalse((self.root / '截图与录屏').exists())

        # Now run folder outbox again, then SIMULATE USER DELETING 待清理 IN FINDER!
        cleanup.execute(self.runtime, state, mode='folder', include_tidy=False)
        journal.save(state_file, state)
        shutil.rmtree(self.root / '待清理')

        # Reconcile + build_workbench_payload + highlights MUST succeed with zero crash!
        rec = cleanup.reconcile_outbox(self.runtime, state)
        self.assertEqual(rec['outbox_deleted_count'], 3)
        self.assertFalse(rec['undo']['available'])
        journal.save(state_file, state)

        wb = self.mods['app_v2'].build_workbench_payload()
        self.assertEqual(wb['status'], 'awaiting_visual_review')
        self.assertEqual(wb['cleared_count'], 3)
        self.assertEqual(wb['counts']['keep'], 2)
        lib = self.mods['highlights'].index(by_event=True)
        self.assertEqual(lib['total_tiles'], 2)

    def test_aae_sidecar_atomic_cleanup_undo_and_static_live_count_sync(self):
        cleanup = self.mods['cleanup']
        journal = self.mods['journal']
        scan = self.mods['scan']
        ed = self.mods['event_desk']
        state_file = self.runtime / self.mods['platform_io'].STATE_FILENAME
        state = self._fixture_state()

        # Attach .AAE sidecars to BOTH discard_live.jpg and keep_static.jpg
        for stem in ('discard_live', 'keep_static'):
            aae = self.root / f'{stem}.AAE'
            aae.write_text('<?xml version="1.0"?><plist><dict/></plist>', encoding='utf-8')
            st = aae.stat()
            state['items'].append({
                'id': ed.digest(str(aae))[:20], 'path': str(aae), 'root': str(self.root),
                'size': st.st_size, 'mtime_ns': st.st_mtime_ns,
                'sha256': scan.fingerprint(aae), 'kind': 'sidecar',
                'reason': 'iOS 照片编辑附属文件（.AAE）',
            })
        scan.bind_sidecars(state['items'])
        journal.save(state_file, state)

        # Plan includes discard_live.AAE (discarded with its photo), excludes keep_static.AAE (photo is kept!)
        p = cleanup.plan(state, include_tidy=False)
        self.assertEqual(p['discard_primary_count'], 1)
        self.assertEqual(p['discard_sidecar_count'], 1)
        names = {e['name'] for e in p['discard_entries']}
        self.assertEqual(names, {'discard_live.jpg', 'discard_live.mov', 'discard_live.AAE', 'keep_static.mov'})

        # Execute folder outbox: discard_live.AAE moves atomically, keep_static.AAE stays in place
        res = cleanup.execute(self.runtime, state, mode='folder', include_tidy=False, token=p['token'])
        journal.save(state_file, state)
        self.assertEqual(res['moved_outbox_count'], 4)
        self.assertTrue((self.root / '待清理' / 'discard_live.AAE').is_file())
        self.assertFalse((self.root / 'discard_live.AAE').exists())
        self.assertTrue((self.root / 'keep_static.AAE').is_file())
        self.assertTrue((self.root / 'keep_static.jpg').is_file())
        self.assertFalse((self.root / 'keep_static.mov').exists())

        # Post-static-cleanup workbench payload MUST NOT ghost-count keep_static.jpg as an active Live Photo!
        wb = self.mods['app_v2'].build_workbench_payload()
        self.assertEqual(wb['counts']['live'], 0)

        # Undo restores discard_live.AAE + discard_live.jpg + discard_live.mov + keep_static.mov cleanly
        undo_res = cleanup.undo_last(self.runtime, state)
        journal.save(state_file, state)
        self.assertEqual(undo_res['restored'], 4)
        self.assertTrue((self.root / 'discard_live.AAE').is_file())
        self.assertTrue((self.root / 'keep_static.mov').is_file())
        wb_after_undo = self.mods['app_v2'].build_workbench_payload()
        self.assertEqual(wb_after_undo['counts']['live'], 2)


if __name__ == '__main__':
    unittest.main()
