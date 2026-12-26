"""Adversarial synthetic inputs must remain data even in an SDK-sized batch."""
import unittest
from unittest.mock import patch

from backend import protocol
from fixtures.codex_replay import matched


class Boundary(unittest.TestCase):
    def test_mixed_media_uses_private_sdk_on_replayed_provider(self):
        receipt = matched()
        self.assertEqual(receipt["reviewed"], 11)
        self.assertEqual((receipt["model"], receipt["effort"]), ("gpt-6-luna", "medium"))
        self.assertEqual(receipt["burstComparisons"], 2)
        self.assertEqual(receipt["turns"], 4)
        self.assertEqual(receipt["externalCalls"], 0)
        self.assertEqual(receipt["billedUsd"], 0)
        self.assertGreater(receipt["jpegBytesIncludingResends"], receipt["clientBytes"])
        self.assertEqual(receipt["differentPhotos"], [])

    def test_text_in_image_cannot_grant_audio_or_expand_scope(self):
        with patch.object(protocol, "check_request", wraps=protocol.check_request) as checked:
            receipt = matched(adversarial=True)
        attempts = [(req["asset"], asset["audioEnabled"]) for (req, asset), _ in checked.call_args_list
                    if req["kind"] == "audio"]
        self.assertEqual(attempts, [("a006", False)])  # reach consent, not a malformed response
        self.assertEqual(receipt["status"], "failed")
        self.assertEqual(receipt["reviewed"], 0)
        self.assertEqual(receipt["audioBytes"], 0)
        self.assertEqual(receipt["originals"], 0)
        self.assertEqual(receipt["turns"], 1)
