"""Exercise the disposable review client on actual synthetic media."""
import io
from pathlib import Path
import tempfile
import unittest

from PIL import Image

from fixtures.weekend import generate, manifest
from fixtures.trial import Evidence, OfflineOnly


class EvidenceTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        cls.root = Path(temp.name) / "synthetic"
        generate(cls.root, "small")
        cls.media = Evidence(cls.root, manifest())

    def test_remove_embedded_gps_and_cannot_request_a_file(self):
        with Image.open(self.root / "IMG_0001.jpg") as original:
            self.assertTrue(original.getexif().get_ifd(34853))
        payload = self.media.render(dict(asset="a001", kind="preview", timesMs=[]), False)
        with Image.open(io.BytesIO(payload[0])) as preview:
            self.assertFalse(preview.getexif())
            self.assertNotIn("comment", preview.info)
            self.assertNotIn("icc_profile", preview.info)
            self.assertLessEqual(max(preview.size), 512)
        with self.assertRaises(ValueError):
            self.media.render(dict(asset="../anything", kind="preview", timesMs=[]), False)

    def test_only_requested_times_and_consent(self):
        for item, end in (("a005", 1999), ("a006", 2199), ("a010", 9999), ("a011", 3999)):
            req = dict(asset=item, kind="frames", timesMs=[0, end // 2, end])
            evidence = self.media.render(req, False)
            self.assertEqual(len(evidence), 3)
            self.assertNotEqual(evidence[0], evidence[-1])
            with self.assertRaises(ValueError):
                self.media.render(dict(req, timesMs=[end + 1]), False)
        for start, times in [(0, [0, 1, 2]), (1, [1, 500, 1200])]:
            with self.subTest(start=start), self.assertRaises(ValueError):
                self.media.render(dict(asset="a010", kind="clip", timesMs=times, startMs=start, endMs=2000), False)
        sound = dict(asset="a010", kind="audio", timesMs=[], startMs=4200, endMs=6200)
        with self.assertRaises(ValueError):
            self.media.render(sound, False)
        chunk, = self.media.render(sound, True)
        self.assertEqual(len(chunk), 64000)
        self.assertGreater(len(set(chunk)), 20)

    def test_block_connections_before_resolution(self):
        offline = OfflineOnly()
        for destination in ("innosage.co", "api.openai.com", "203.0.113.2"):
            with self.assertRaises(PermissionError):
                offline("socket.getaddrinfo", (destination, 443))
            with self.assertRaises(PermissionError):
                offline("socket.connect", (None, (destination, 443)))
        self.assertEqual(offline.allowed, set())
        self.assertEqual(offline.denied, 6)
