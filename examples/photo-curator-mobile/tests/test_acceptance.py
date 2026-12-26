"""A successful Xcode invocation or matching total alone must never meet the gate."""
from copy import deepcopy
import unittest

from scripts.accept import compare_phone, Failure


class Acceptance(unittest.TestCase):
    def test_unmatched(self):
        receipt = dict(items=11, reviewed=11, photos=["a001", "a004", "a005", "a007", "a008", "a009"],
                       videos=["a006", "a010", "a011"], eventCount=3, sceneCount=5,
                       highlights={"a010": [2400, 6600], "a006": [0, 2200], "a011": [0, 0]},
                       provider="Offline replay", destination="127.0.0.1", pinFailures=0, usageUSD=0,
                       receivedBytes=8000, postedBytes=8000, audioBytes=0, originals=0,
                       eventMembers=[["a001", "a002", "a003", "a004", "a005", "a006"],
                                     ["a007"], ["a008", "a009", "a010", "a011"]],
                       counts={"preview": 8, "frames": 4, "clip": 2, "detail": 1})
        self.assertEqual(compare_phone(receipt, 11)["matched"], 11)
        for mutate in (
            lambda r: r.update(provider="unapproved"),
            lambda r: r.update(pinFailures=1),
            lambda r: r.update(reviewed=10),
            lambda r: r["counts"].update(frames=3),
            lambda r: r["counts"].update(detail=0),
            lambda r: r.update(receivedBytes=1),
            lambda r: r.update(originals=1),
            lambda r: r.update(audioBytes=1),
            lambda r: r.update(eventCount=2),
            lambda r: r["eventMembers"][1].append(r["eventMembers"][0].pop(1)),
            lambda r: r["videos"].pop(),
            lambda r: r["photos"].append("a002"),
            lambda r: r["highlights"].update(a010=[4600, 6600]),
        ):
            broken = deepcopy(receipt)
            mutate(broken)
            with self.assertRaises(Failure):
                compare_phone(broken, 11)
