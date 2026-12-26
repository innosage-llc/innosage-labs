import json, pathlib, unittest
ROOT = pathlib.Path(__file__).resolve().parents[1]

class Contract(unittest.TestCase):
    def test_v1(self):
        wire = json.loads((ROOT / "contracts/v1.json").read_text())
        self.assertEqual(wire["qr"]["v"], 1)
        self.assertEqual(wire["job"]["reviewed"], len(wire["job"]["decisions"]))
        self.assertEqual(wire["create"]["assets"], wire["job"]["assets"])

    def test_mixed(self):
        from fixtures.weekend import manifest
        self.assertEqual(len(manifest("scale")), 110)
