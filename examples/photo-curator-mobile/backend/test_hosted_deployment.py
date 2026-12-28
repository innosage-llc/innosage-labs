import copy
import json
import os
from pathlib import Path
import socket
import socketserver
import subprocess
import sys
import tempfile
import threading
import time
import unittest

from backend.hosted_deployment import AUTHORITY, build_plan, validate, validate_bundle, write_plan
from backend.hosted_deploy_runtime import FixedRelay

# Pure declarative fixture, never used as a network destination. Not OpenAI.
IP = "93.184.216.34"
PINS = {slot: digit * 64 for slot, digit in zip("abc", "123")}
IMAGE = "example.invalid/fixture@sha256:" + "0" * 64
NOW = 1900000000


def plan(env="synthetic"):
    return build_plan(env, IMAGE, AUTHORITY,
                      IP, PINS, NOW, NOW + 300)


class PlanTests(unittest.TestCase):
    def test_isolated_canonical(self):
        a, b = plan(), plan("testers")
        for item in (a, b):
            validate(item)
            self.assertEqual(len(item["compose"]["services"]), 8)
            self.assertEqual(len(item["nft"]), 7)
            for slot in "abc":
                w = item["compose"]["services"]["worker-" + slot]
                r = item["compose"]["services"]["relay-" + slot]
                self.assertEqual(set(w["networks"]), {"private-" + slot})
                self.assertTrue(item["compose"]["networks"]["private-" + slot]["internal"])
                self.assertEqual(set(r["networks"]), {"private-" + slot, "uplink-" + slot})
                self.assertEqual([m["target"] for m in w["volumes"] if not m["read_only"]], ["/state"])
                self.assertTrue(all(m["target"] != "/state" for m in r["volumes"]))
            self.assertEqual(item["compose"]["services"]["ingress-adapter"]["network_mode"], "service:gateway")
        def roots(p):
            return {m["source"] for s in p["compose"]["services"].values() for m in s["volumes"]}
        self.assertTrue(roots(a).isdisjoint(roots(b)))
        self.assertNotEqual(a["hostIngressPort"], b["hostIngressPort"])
        self.assertTrue({s["user"] for s in a["compose"]["services"].values()}.isdisjoint(
            {s["user"] for s in b["compose"]["services"].values()}))
        self.assertEqual(a["authority"], b["authority"])
        self.assertEqual(a["authority"], AUTHORITY)
        self.assertTrue(a["ingressRoute"]["exclusive"])
        self.assertTrue(b["ingressRoute"]["exclusive"])
        self.assertNotEqual(a["ingressRoute"]["upstream"], b["ingressRoute"]["upstream"])
        self.assertEqual(a["configs"]["gateway"]["authority"], AUTHORITY)
        self.assertEqual(b["configs"]["gateway"]["authority"], AUTHORITY)
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "generated"
            write_plan(a, out)
            self.assertEqual(json.loads((out / "plan.json").read_text()), a)
            self.assertEqual(json.loads((out / "compose.json").read_text()), a["compose"])
            self.assertEqual((out / "worker-a.nft").read_text(), a["nft"]["worker-a"])
            validate_bundle(out)
            original_route = (out / "caddy-route.caddy").read_text()
            self.assertEqual(original_route.count("reverse_proxy"), 1)
            (out / "caddy-route.caddy").write_text(original_route + "reverse_proxy 127.0.0.1:18744\n")
            with self.assertRaises(ValueError):
                validate_bundle(out)
            (out / "caddy-route.caddy").write_text(original_route)
            (out / "worker-a.nft").write_text("accept all")
            with self.assertRaises(ValueError):
                validate_bundle(out)

    def test_tampering(self):
        changes = [
            lambda p: p["compose"]["services"]["worker-a"].update(network_mode="host"),
            lambda p: p["compose"]["services"]["worker-a"].update(privileged=True),
            lambda p: p["compose"]["services"]["worker-a"]["volumes"].append({"source": "/var/run/docker.sock"}),
            lambda p: p["compose"]["services"]["worker-a"]["networks"].update({"private-b": {"ipv4_address": "172.29.11.8"}}),
            lambda p: p["compose"]["services"]["worker-a"]["volumes"][1].update(source="/srv/photo-curator/testers/worker-a/config.json"),
            lambda p: p["compose"]["services"]["worker-a"]["volumes"][-1].update(read_only=False),
            lambda p: p["compose"]["services"]["worker-a"].update(extra_hosts=["api.openai.com=8.8.8.8"]),
            lambda p: p["compose"]["services"]["gateway"]["ports"].append("0.0.0.0:18:8744"),
            lambda p: p["compose"]["networks"]["private-a"].update(internal=False),
            lambda p: p["nft"].update({"relay-a": "accept all"}),
            lambda p: p["configs"]["worker-a"].update(gatewayIP="172.29.11.2"),
            lambda p: p["compose"]["services"]["relay-a"].update(command=["python", "untrusted.py"]),
            lambda p: p["compose"]["services"]["worker-b"].update(user=p["compose"]["services"]["worker-a"]["user"]),
            lambda p: p["compose"]["services"]["gateway"]["volumes"].append({"source": "/srv/photo-curator/synthetic/worker-a/state"}),
            lambda p: p.update(providerExpires=NOW + 301),
            lambda p: p["ingressRoute"].update(exclusive=False),
            lambda p: p["ingressRoute"].update(upstream="127.0.0.1:18744"),
            lambda p: p.update(authority="photo-curator-synthetic.innosage.co"),
            lambda p: p["configs"]["gateway"].update(authority="photo-curator-synthetic.innosage.co"),
        ]
        for change in changes:
            with self.subTest(change=change):
                item = copy.deepcopy(plan())
                change(item)
                with self.assertRaises(ValueError):
                    validate(item)

    def test_invalid_inputs(self):
        for ip in ("127.0.0.1", "10.0.0.1", "169.254.169.254", "224.0.0.1", "203.0.113.1", "::1"):
            with self.assertRaises(ValueError):
                build_plan("synthetic", IMAGE, AUTHORITY,
                           ip, PINS, NOW, NOW + 300)
        for environment in ("synthetic", "testers"):
            for authority in ("photo-curator-synthetic.innosage.co", "photo-curator-staging.example.invalid",
                              "photo-curator-staging.innosage.co:443", "PHOTO-CURATOR-STAGING.innosage.co",
                              "https://photo-curator-staging.innosage.co", "photo-curator-staging.innosage.co."):
                with self.assertRaises(ValueError):
                    build_plan(environment, IMAGE, authority, IP, PINS, NOW, NOW+300)
        with self.assertRaises(ValueError):
            build_plan("synthetic", IMAGE, AUTHORITY, IP, PINS, NOW, NOW+86401)


class Echo(socketserver.BaseRequestHandler):
    def handle(self):
        while data := self.request.recv(4096):
            self.request.sendall(data)


class RelayTests(unittest.TestCase):
    def test_fixed_opaque_loopback_relay(self):
        with socketserver.ThreadingTCPServer(("127.0.0.1", 0), Echo) as endpoint:
            et = threading.Thread(target=endpoint.serve_forever, daemon=True)
            et.start()
            with FixedRelay("127.0.0.1", 0, "127.0.0.1", "127.0.0.1", endpoint.server_address[1]) as relay:
                rt = threading.Thread(target=relay.serve_forever, daemon=True)
                rt.start()
                with socket.create_connection(relay.server_address, timeout=2) as client:
                    opaque = b"\x16\x03\x03\x00\x06\x00\xff\n\r"
                    client.sendall(opaque)
                    self.assertEqual(client.recv(len(opaque)), opaque)
                    client.shutdown(socket.SHUT_WR)
                    self.assertEqual(client.recv(1), b"")
                self.assertFalse(relay.verify_request(None, ("127.0.0.2", 1111)))
                relay.target_expiry = time.time() - 1
                self.assertFalse(relay.verify_request(None, ("127.0.0.1", 1111)))
                rt.join(0.01)  # still serving; close explicitly
                relay.shutdown()
                rt.join()
            endpoint.shutdown()
            et.join()

    @unittest.skipUnless(sys.platform.startswith("linux"), "Linux namespace startup guard")
    def test_fresh_start_challenge(self):
        with tempfile.TemporaryDirectory() as tmp:
            marker = Path(tmp) / "allow.json"
            marker.write_text("{}")
            cmd = [sys.executable, "-B", "-m", "backend.hosted_deploy_runtime", "guard",
                   "--marker", str(marker), "--label", "test", "--",
                   sys.executable, "-c", "print('ran')"]
            first = subprocess.Popen(cmd, stdout=subprocess.PIPE, text=True)
            try:
                receipt = json.loads(first.stdout.readline())
                self.assertIsNone(first.poll())
                marker.write_text(json.dumps(receipt))
                self.assertEqual(first.communicate(timeout=5)[0], "ran\n")
                second = subprocess.Popen(cmd, stdout=subprocess.PIPE, text=True)
                try:
                    new = json.loads(second.stdout.readline())
                    self.assertNotEqual(new["challenge"], receipt["challenge"])
                    time.sleep(1.1)
                    self.assertIsNone(second.poll())
                    marker.write_text(json.dumps(new))
                    self.assertEqual(second.communicate(timeout=5)[0], "ran\n")
                finally:
                    if second.poll() is None:
                        second.kill()
                        second.wait()
            finally:
                if first.poll() is None:
                    first.kill()
                    first.wait()
