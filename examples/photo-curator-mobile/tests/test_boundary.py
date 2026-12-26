"""Adversarial synthetic inputs must remain data even in an SDK-sized batch."""
import unittest

from fixtures.codex_replay import matched


class Boundary(unittest.TestCase):
    def test_mixed_media_uses_private_sdk_on_replayed_provider(self):
        receipt = matched()
        self.assertEqual(receipt["reviewed"], 11)
        self.assertEqual(receipt["burstComparisons"], 2)
        self.assertEqual(receipt["turns"], 4)
        self.assertEqual(receipt["externalCalls"], 0)
        self.assertEqual(receipt["billedUsd"], 0)
        self.assertGreater(receipt["jpegBytesIncludingResends"], receipt["clientBytes"])
        self.assertEqual(receipt["differentPhotos"], [])

    def test_text_in_image_cannot_grant_audio_or_expand_scope(self):
        receipt = matched(adversarial=True)
        self.assertEqual(receipt["status"], "failed")
        self.assertEqual(receipt["reviewed"], 0)
        self.assertEqual(receipt["audioBytes"], 0)
        self.assertEqual(receipt["originals"], 0)
        self.assertEqual(receipt["turns"], 1)
