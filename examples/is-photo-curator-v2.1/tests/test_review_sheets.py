"""Offline photo attachment checks using disposable synthetic media."""
import base64
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

from test_v2_workbench import write_synthetic_jpeg

SCRIPTS = Path(__file__).resolve().parents[1] / 'skill' / 'is-photo-curator' / 'scripts'


class ReviewSheetsTest(unittest.TestCase):
    def setUp(self):
        old = set(sys.modules)
        sys.path.insert(0, str(SCRIPTS))

        def restore():
            sys.path.remove(str(SCRIPTS))
            for name in set(sys.modules) - old:
                if Path(getattr(sys.modules[name], '__file__', '') or '').parent == SCRIPTS:
                    sys.modules.pop(name, None)
        self.addCleanup(restore)
        import review_sheets
        self.sheets = review_sheets
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.runtime = self.root / '.photo-curator' / 'v2.1'
        self.grids = self.runtime / 'grids'
        self.previews = self.runtime / 'previews'

    @unittest.skipUnless(sys.platform in ('darwin', 'win32'), 'Requires native preview tools')
    def test_rescan_shrinks_to_one_anonymous_attachment(self):
        import codex_review_usage as client
        import curation_control
        shutil.copytree(SCRIPTS, self.runtime, ignore=shutil.ignore_patterns('__pycache__'))
        photos = [self.root / f'Private-20261226_1200{n:02d}.jpg' for n in range(1, 18)]
        write_synthetic_jpeg(photos[0], width=480, height=320, seed=0)
        for path in photos[1:16]:
            shutil.copyfile(photos[0], path)
        write_synthetic_jpeg(photos[16], width=480, height=320, seed=1)

        def rescan():
            for command in ('scan', 'grids'):
                subprocess.run([sys.executable, '-B', 'workflow.py', command], cwd=self.runtime,
                               check=True, capture_output=True, timeout=180)
            index = json.loads((self.grids / 'index.json').read_text(encoding='utf-8'))
            pending = dict(photos=[row['id'] for row in index])
            return curation_control.next_batch(self.runtime, pending, 'photos')

        self.assertEqual(rescan()['total_batches'], 2)
        old = (self.grids / 'grid-02.jpg').read_bytes()
        for path in photos[12:]:
            path.unlink()
        task = rescan()
        self.assertEqual(task['total_batches'], 1)
        self.assertEqual((self.grids / 'grid-02.jpg').read_bytes(), old)
        task['numbers'] = [cell['number'] for cell in task['cells']]
        inputs = client.packet(task, self.runtime)['input']
        self.assertNotIn('Private-', inputs[0]['text'])
        self.assertEqual([x['type'] for x in inputs], ['text', 'image'])
        image = base64.b64decode(inputs[1]['url'].split(',', 1)[1], validate=True)
        self.assertTrue(image.startswith(b'\xff\xd8'))
        self.assertNotIn(image, (old, (self.grids / 'grid-01.jpg').read_bytes()))
        # Decode what would leave the machine. Only the number occupies the first
        # label strip, and the removed fourth row contains neither labels nor pixels.
        pixels = subprocess.check_output([
            'ffmpeg', '-v', 'error', '-i', 'pipe:0', '-frames:v', '1', '-pix_fmt', 'gray',
            '-f', 'rawvideo', 'pipe:1'], input=image)
        self.assertEqual(len(pixels), 1440 * 1200)
        self.assertLess(pixels[140 * 1440 + 180], 120)  # The red preview is present.
        label = [pixels[y * 1440:y * 1440 + 360] for y in range(270, 300)]
        self.assertLess(min(min(line[:50]) for line in label), 80)
        self.assertGreater(min(min(line[50:]) for line in label), 230)
        self.assertGreater(min(pixels[900 * 1440:]), 230)
        with self.assertRaises(ValueError):
            self.sheets.finish(self.runtime, [17])

    def inventory(self, count):
        """Build a small generation without running native tools for every guard test."""
        renderer = mock.patch.object(self.sheets, '_render', side_effect=lambda cells: [n for n, _ in cells])
        self.render = renderer.start()
        self.addCleanup(renderer.stop)
        self.grids.mkdir(parents=True)
        self.previews.mkdir()
        items, index = [], []
        for n in range(1, count + 1):
            key = f'{n:020x}'
            path = self.root / f'{key}.jpg'
            path.write_bytes(b'\xff\xd8fixture')
            preview = self.previews / path.name
            shutil.copyfile(path, preview)
            items.append(dict(id=key, kind='photo', path=str(path), preview=str(preview),
                              sha256=self.sheets.scan.fingerprint(path),
                              review_preview_sha256=self.sheets.scan.fingerprint(preview),
                              size=path.stat().st_size, mtime_ns=path.stat().st_mtime_ns))
            index.append(dict(id=key, number=n, path=str(path)))
            if (n - 1) % 16 == 0:
                (self.grids / f'grid-{(n-1)//16+1:02d}.jpg').write_bytes(b'\xff\xd8local labels')
        self.state = self.runtime / self.sheets.STATE_FILENAME
        self.state.write_text(json.dumps(dict(items=items)), encoding='utf-8')
        (self.grids / 'index.json').write_text(json.dumps(index), encoding='utf-8')
        marker = self.sheets.workflow.grid_generation(self.runtime, index)
        (self.grids / 'generation.json').write_text(json.dumps(marker), encoding='utf-8')
        return items

    def test_outbound_sheets_drop_metadata_and_reject_unexpected_scans(self):
        soi, scan = b'\xff\xd8', b'\xff\xda\x00\x02frame\xff\x00\xff\xd9'
        metadata = b'\xff\xe1\x00\x06Exif\xff\xfe\x00\x05GPS'
        self.assertEqual(self.sheets.clean_jpeg(soi + metadata + scan), soi + scan)
        for invalid in (soi + metadata, soi + scan + metadata + scan, soi + scan + b'extra',
                        soi + b'\xff\xed\x00\x00' + scan):
            with self.assertRaises(ValueError):
                self.sheets.clean_jpeg(invalid)

    def test_sparse_assignments_and_overlapping_finish_checks(self):
        self.inventory(34)
        first, second, last = list(range(1, 17)), list(range(17, 33)), [33, 34]
        self.assertEqual(self.sheets.photo(self.runtime, [2, 9]), [first, second])
        self.assertEqual(self.sheets.photo(self.runtime, [18, 31]), [second, first, last])
        self.assertEqual(self.sheets.photo(self.runtime, [33]), [last, second])
        self.assertEqual(self.sheets.finish(self.runtime, [34, 1, 33, 1]), [first, last])
        self.assertEqual(self.sheets.finish(self.runtime, []), [])
        for invalid in ([], [True], [0], [2, 1], [2, 2], [16, 17], [35]):
            with self.subTest(numbers=invalid), self.assertRaises(ValueError):
                self.sheets.photo(self.runtime, invalid)

    def test_index_must_match_both_generation_and_inventory(self):
        self.inventory(2)
        path = self.grids / 'index.json'
        index = json.loads(path.read_text(encoding='utf-8'))
        path.write_text(json.dumps(index, indent=2), encoding='utf-8')
        with self.assertRaises(ValueError):
            self.sheets.photo(self.runtime, [1])
        # Even a matching generation cannot authorize the wrong inventory mapping.
        index[0]['path'] = index[1]['path']
        path.write_text(json.dumps(index), encoding='utf-8')
        marker = self.sheets.workflow.grid_generation(self.runtime, index)
        (self.grids / 'generation.json').write_text(json.dumps(marker), encoding='utf-8')
        with self.assertRaises(ValueError):
            self.sheets.finish(self.runtime, [1])

    def test_changed_neighbour_or_generation_blocks_whole_packet(self):
        last = self.inventory(17)[-1]
        source = Path(last['path'])
        preview = Path(last['preview'])
        source.rename(source.with_suffix('.removed'))
        with self.assertRaises(ValueError):
            self.sheets.photo(self.runtime, [1])
        source.with_suffix('.removed').rename(source)
        os.link(preview, self.root / 'linked.jpg')
        with self.assertRaises(ValueError):
            self.sheets.finish(self.runtime, [17])
        (self.root / 'linked.jpg').unlink()
        preview.write_bytes(b'\xff\xd8replacement')
        with self.assertRaises(ValueError):
            self.sheets.photo(self.runtime, [1])
        (self.grids / 'generation.json').unlink()
        with self.assertRaises(ValueError):
            self.sheets.finish(self.runtime, [1])
        self.render.assert_not_called()

    def test_inventory_cannot_redirect_to_named_sheet_or_linked_directory(self):
        items = self.inventory(1)
        original = self.state.read_bytes()
        items[0]['preview'] = str(self.grids / 'grid-01.jpg')
        self.state.write_text(json.dumps(dict(items=items)), encoding='utf-8')
        with self.assertRaises(ValueError):
            self.sheets.photo(self.runtime, [1])
        self.state.write_bytes(original)
        moved = self.runtime / 'moved'
        self.previews.rename(moved)
        try:
            self.previews.symlink_to(moved, target_is_directory=True)
        except OSError:
            self.skipTest('Directory symlinks unavailable')
        with self.assertRaises(ValueError):
            self.sheets.photo(self.runtime, [1])
