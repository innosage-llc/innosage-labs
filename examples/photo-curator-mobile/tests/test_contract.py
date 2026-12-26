"""Public contract examples and adversarial receipts shared with the phone."""
from collections import Counter
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import unittest

from fixtures.weekend import SOURCE, manifest
from fixtures.reference import validate_completion

ROOT = Path(__file__).resolve().parents[1]
WIRE = json.loads((ROOT / "contracts/v1.json").read_text())


class Contract(unittest.TestCase):
    def test_fall_back_retains_creation_order(self):
        from backend.protocol import Error, validate_create
        data = deepcopy(WIRE["create"])
        earlier, later = data["assets"]
        earlier.update(day=1, minute=119)
        later.update(day=1, minute=61)
        validate_create(data)
        later["day"] = 0
        with self.assertRaises(Error):
            validate_create(data)

    def test_replay_provenance(self):
        pins = json.loads((ROOT / "fixtures/baseline.json").read_text())
        for name, digest in pins["sourceHashes"].items():
            self.assertEqual(hashlib.sha256((SOURCE / name).read_bytes()).hexdigest(), digest)
        self.assertEqual(pins["rubric"], "curation-v3")
        self.assertEqual(pins["matched"], [row["id"] for row in manifest()])

    def test_v1(self):
        self.assertEqual(WIRE["qr"]["v"], 1)
        self.assertEqual(WIRE["pair"]["origin"], WIRE["qr"]["origin"])
        self.assertEqual(WIRE["create"]["assets"], WIRE["job"]["assets"])
        self.assertEqual(WIRE["job"]["reviewed"], len(WIRE["job"]["decisions"]))
        self.assertEqual(WIRE["job"]["requests"][0]["kind"], "frames")
        for permission in ("retryAllowed", "resumeAllowed", "newWorkAllowed"):
            self.assertIs(WIRE["job"][permission], False)
        frames = WIRE["job"]["requests"][0]
        upload = WIRE["timedUpload"]
        self.assertEqual(upload["request"], frames["id"])
        self.assertEqual(len(upload["data"]), len(frames["timesMs"]))
        for actual, target in zip(upload["timesMs"], frames["timesMs"], strict=True):
            self.assertTrue(max(0, target - 250) <= actual <= target)
        self.assertFalse(WIRE["job"]["audio"])
        with self.assertRaises(ValueError):
            validate_completion(WIRE["job"])

    def test_no_unearned_coverage(self):
        job = deepcopy(WIRE["job"])
        job.update(status="complete", requests=[], reviewed=2)
        video = dict(job["decisions"][0], asset="a002", evidence=["r002"], endMs=2200)
        job["decisions"].append(video)
        receipts = {"r001": {"asset": "a001", "kind": "preview", "timesMs": []},
                    "r002": WIRE["job"]["requests"][0]}
        validate_completion(job, receipts)
        for mutate in (
            lambda j: j["decisions"].pop(),
            lambda j: j.update(reviewed=1),
            lambda j: j.update(requests=[receipts["r002"]]),
            lambda j: j.update(originals=1),
            lambda j: j.update(audioBytes=1),
            lambda j: j["decisions"][1].update(asset="a001"),
            lambda j: j["decisions"][1].update(evidence=["r001"]),
            lambda j: j["decisions"][1].update(endMs=3000),
            lambda j: j["decisions"][1].update(startMs=1234, endMs=1235),
            lambda j: j["assets"][0].update(kind="live", durationMs=1000),
            lambda j: j["decisions"][0].update(quality=["invented"]),
            lambda j: j["decisions"][0].update(reason=""),
        ):
            broken = deepcopy(job)
            mutate(broken)
            with self.assertRaises(ValueError):
                validate_completion(broken, receipts)

    def test_mixed(self):
        self.assertEqual(Counter(row["kind"] for row in manifest("scale")),
                         {"photo": 99, "live": 1, "video": 10})
        self.assertEqual(len({row["id"] for row in manifest("scale")}), 110)
        self.assertEqual([row["id"] for row in manifest("missing") if not row["available"]], ["a012"])
        self.assertEqual(manifest()[4]["motion"], "IMG_0005.mov")
        self.assertEqual(manifest()[5]["durationMs"], 2200)
        self.assertEqual(manifest()[10]["durationMs"], 4000)
