"""A successful Xcode invocation or matching total alone must never meet the gate."""
from copy import deepcopy
import unittest
import json
from pathlib import Path
import tempfile
from unittest.mock import patch

from scripts import accept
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
        scale = deepcopy(receipt)
        scale.update(items=110, reviewed=110, counts={"preview": 100, "frames": 11, "clip": 4, "detail": 1})
        scale["eventMembers"][0].extend(f"a{i:03}" for i in range(12, 111))
        scale["photos"].extend(["a012", "a015", "a016"])
        for index in range(104, 111):
            key = f"a{index:03}"
            scale["videos"].append(key)
            scale["highlights"][key] = [[0, 2200], [2400, 6600], [0, 0]][(index - 104) % 3]
        self.assertEqual(compare_phone(scale, 110)["matched"], 11)
        for field in ("eventMembers", "videos", "photos", "highlights"):
            with self.subTest(field=field), self.assertRaises(Failure):
                compare_phone(dict(scale, **{field: receipt[field]}), 110)
        for mutate in (
            lambda r: r["eventMembers"][0].extend(["a001", "a777"]),
            lambda r: r["highlights"].pop("a011"),
            lambda r: r["highlights"].update(a006=[-1, 999999]),
            lambda r: r["highlights"].update(a011=[1, 0]),
            lambda r: r["highlights"].update(a010=[0, 0]),
            lambda r: r["photos"].append("a006"),
            lambda r: r["photos"].append("a001"),
            lambda r: r["videos"].append("a006"),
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
            with self.subTest(line=mutate.__code__.co_firstlineno), self.assertRaises(Failure):
                compare_phone(broken, 11)

    def test_native_acceptance_requires_exact_welcome_and_legacy_counts(self):
        for defect in (None, "missingBlank", "wrongBlank", "missingWelcome", "wrongHost", "wrongJourney", "extraWelcome", "missingHostedJourney", "missingContracts", "wrongContracts", "blankContracts"):
            with self.subTest(defect=defect), tempfile.TemporaryDirectory() as folder:
                root = Path(folder)
                calls = []
                def fake_run(*args, **kwargs):
                    calls.append(args)
                    device = args[args.index("--device") + 1]
                    out = Path(args[args.index("--evidence-dir") + 1]) / device
                    out.mkdir(parents=True)
                    blank = "--welcome-only" in args
                    self.assertEqual("--hosted-configured" in args, not blank)
                    counts = {"unitTests": 0 if blank else 16, "journeyTests": 0 if blank else 5,
                              "hostedConfigured": not blank, "welcomeTests": 1, "hostedContractTests": 0 if blank else 6}
                    if blank:
                        if defect == "missingBlank": counts.pop("welcomeTests")
                        if defect == "wrongBlank": counts["hostedConfigured"] = True
                        if defect == "blankContracts": counts["hostedContractTests"] = 6
                    else:
                        if defect != "missingHostedJourney": counts["hostedJourneyTests"] = 1
                        if defect == "missingWelcome": counts.pop("welcomeTests")
                        if defect == "wrongHost": counts["hostedConfigured"] = False
                        if defect == "wrongJourney": counts["journeyTests"] = 4
                        if defect == "extraWelcome": counts["welcomeTests"] = 2
                        if defect == "missingContracts": counts.pop("hostedContractTests")
                        if defect == "wrongContracts": counts["hostedContractTests"] = 5
                    (out / "tests.json").write_text(json.dumps(counts))
                    if not blank:
                        (out / "receipt.json").write_text("{}")
                with patch.object(accept, "run", side_effect=fake_run), patch.object(accept, "compare_phone", return_value={"matched": 11}):
                    if defect:
                        with self.assertRaises((Failure, KeyError)):
                            accept.native(root)
                    else:
                        result = accept.native(root)
                        self.assertEqual(len(calls), 3)
                        self.assertFalse(result["unconfiguredWelcome"]["hostedConfigured"])
                        self.assertEqual(result["compact"]["welcomeTests"], 1)
                        self.assertEqual(result["large"]["journeyTests"], 5)
                        self.assertEqual(result["compact"]["hostedContractTests"], 6)
                        self.assertEqual(result["large"]["hostedContractTests"], 6)
                        self.assertEqual(result["unconfiguredWelcome"]["hostedContractTests"], 0)
