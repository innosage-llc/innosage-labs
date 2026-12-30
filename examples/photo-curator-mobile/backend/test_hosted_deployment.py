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

from backend.hosted import HOSTED_AUTHORITY
from backend.hosted_deployment import (AUTHORITY, build_plan, build_refresh, validate, validate_bundle,
                                validate_refresh, write_plan, write_refresh)
from backend.hosted_deploy_runtime import FixedRelay, bridge, read_target, target_record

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
        self.assertEqual(AUTHORITY, HOSTED_AUTHORITY)
        self.assertEqual(AUTHORITY, "photo-curator-staging.innosage.co:8443")
        for item in (a, b):
            validate(item)
            self.assertEqual(item["imagePolicy"]["identityType"], "repository-digest")
            self.assertTrue(item["imagePolicy"]["requirePreloadedConfigIDRootFSSourceReadback"])
            self.assertTrue(all(s["pull_policy"] == "never" and "build" not in s for s in item["compose"]["services"].values()))
            synthetic = item["environment"] == "synthetic"
            self.assertEqual(len(item["compose"]["services"]), 6 if synthetic else 8)
            self.assertEqual(len(item["nft"]), 5 if synthetic else 7)
            for slot in "abc":
                w = item["compose"]["services"]["worker-" + slot]
                self.assertEqual(set(w["networks"]), {"private-" + slot})
                self.assertTrue(item["compose"]["networks"]["private-" + slot]["internal"])
                self.assertEqual([m["target"] for m in w["volumes"] if not m["read_only"]], ["/state"])
                if synthetic and slot != "a":
                    self.assertNotIn("relay-" + slot, item["compose"]["services"])
                    self.assertNotIn("uplink-" + slot, item["compose"]["networks"])
                    self.assertNotIn("relay-" + slot, item["targets"])
                    self.assertIsNone(item["configs"]["worker-" + slot]["trialKeyFile"])
                    self.assertNotIn("/run/secrets/trial", {m["target"] for m in w["volumes"]})
                    self.assertNotIn("tcp dport 443", item["nft"]["worker-" + slot])
                    continue
                self.assertEqual(item["configs"]["worker-" + slot]["trialKeyFile"], "/run/secrets/trial")
                r = item["compose"]["services"]["relay-" + slot]
                self.assertEqual(set(r["networks"]), {"private-" + slot, "uplink-" + slot})
                self.assertEqual({m["target"] for m in r["volumes"]}, {"/run/start-gate", "/run/provider-target"})
                self.assertTrue(all(m["read_only"] for m in r["volumes"]))
                self.assertIn("set provider4 { type ipv4_addr; flags timeout; }", item["nft"]["relay-" + slot])
                self.assertIn("ip daddr @provider4 tcp dport 443", item["nft"]["relay-" + slot])
                self.assertIn("ip saddr @provider4 tcp sport 443", item["nft"]["relay-" + slot])
                self.assertNotIn(IP, item["nft"]["relay-" + slot])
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
            original_route = (out / "required-route.json").read_text()
            self.assertEqual(json.loads(original_route), a["ingressRoute"])
            self.assertEqual(a["ingressRoute"]["vpsUpstreams"], [{"peer": "Mac Studio", "privateTCP": 18745}])
            self.assertEqual(a["ingressRoute"]["upstream"], "127.0.0.1:18746")
            self.assertEqual(b["ingressRoute"]["upstream"], "127.0.0.1:18744")
            (out / "required-route.json").write_text(original_route + "reverse_proxy 127.0.0.1:18744\n")
            with self.assertRaises(ValueError):
                validate_bundle(out)
            (out / "required-route.json").write_text(original_route)
            (out / "worker-a.nft").write_text("accept all")
            with self.assertRaises(ValueError):
                validate_bundle(out)

    def test_tampering(self):
        changes = [
            lambda p: p["compose"]["services"]["worker-a"].update(network_mode="host"),
            lambda p: p["compose"]["services"]["worker-a"].update(pull_policy="always"),
            lambda p: p["compose"]["services"]["relay-a"].update(build="."),
            lambda p: p["imagePolicy"].update(requirePreloadedConfigIDRootFSSourceReadback=False),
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
            lambda p: p["targets"]["relay-a"].update(slot="b"),
            lambda p: p["compose"]["services"]["relay-a"]["volumes"][-1].update(read_only=False),
        ]
        for change in changes:
            with self.subTest(change=change):
                item = copy.deepcopy(plan())
                change(item)
                with self.assertRaises(ValueError):
                    validate(item)

    def test_invalid_inputs(self):
        local = "sha256:" + "1" * 64
        local_plan = build_plan("testers", local, AUTHORITY, IP, PINS, NOW, NOW+300)
        validate(local_plan)
        self.assertEqual(local_plan["imagePolicy"]["identityType"], "local-config-id")
        self.assertTrue(all(s["image"] == local and s["pull_policy"] == "never"
                            for s in local_plan["compose"]["services"].values()))
        for bad_image in ("example.invalid/fixture", "example.invalid/fixture:latest",
                          "example.invalid/fixture:latest@" + local, "sha256:123",
                          "sha256:" + "A" * 64, "https://example.invalid/image@" + local):
            with self.assertRaises(ValueError):
                build_plan("synthetic", bad_image, AUTHORITY, IP, PINS, NOW, NOW+300)

        for ip in ("127.0.0.1", "10.0.0.1", "169.254.169.254", "224.0.0.1", "203.0.113.1", "::1"):
            with self.assertRaises(ValueError):
                build_plan("synthetic", IMAGE, AUTHORITY,
                           ip, PINS, NOW, NOW + 300)
        for environment in ("synthetic", "testers"):
            for authority in ("photo-curator-synthetic.innosage.co", "photo-curator-staging.example.invalid",
                              "photo-curator-staging.innosage.co", "photo-curator-staging.innosage.co:443",
                              "photo-curator-staging.innosage.co:08443", "PHOTO-CURATOR-STAGING.innosage.co:8443",
                              "https://photo-curator-staging.innosage.co:8443", "photo-curator-staging.innosage.co.:8443"):
                with self.assertRaises(ValueError):
                    build_plan(environment, IMAGE, authority, IP, PINS, NOW, NOW+300)
        with self.assertRaises(ValueError):
            build_plan("synthetic", IMAGE, AUTHORITY, IP, PINS, NOW, NOW+86401)


class RefreshTests(unittest.TestCase):
    def test_expiring_namespace_transaction(self):
        p = plan()
        changed_ip = "93.184.216.35"  # declarative fixture only, never contacted
        result = build_refresh(p, "a", changed_ip, NOW, NOW + 60, NOW + 5)
        self.assertEqual(result["relay"], "relay-a")
        self.assertEqual(result["timeoutSeconds"], 53)
        self.assertEqual(result["applyBefore"], NOW + 7)
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp) / "refresh"
            write_refresh(p, result, output)
            self.assertEqual(result, validate_refresh(p, output, NOW + 6))
            self.assertEqual((output / "replace-provider.nft").read_text(),
                             "flush set inet photo_hosted provider4\n"
                             "add element inet photo_hosted provider4 { 93.184.216.35 timeout 53s }\n")
            self.assertEqual(json.loads((output / "target.json").read_text()), result["target"])
            with self.assertRaises(ValueError):
                validate_refresh(p, output, NOW + 7)
            with self.assertRaises(ValueError):
                validate_refresh(plan("testers"), output, NOW + 6)
            (output / "replace-provider.nft").write_text("flush ruleset")
            with self.assertRaises(ValueError):
                validate_refresh(p, output, NOW + 6)
        for bad in (("d", changed_ip, NOW, NOW+60, NOW+5), ("a", "127.0.0.1", NOW, NOW+60, NOW+5),
                    ("a", changed_ip, NOW, NOW+7, NOW+5), ("a", changed_ip, NOW+6, NOW+60, NOW+5),
                    ("b", changed_ip, NOW, NOW+60, NOW+5), ("c", changed_ip, NOW, NOW+60, NOW+5)):
            with self.assertRaises(ValueError):
                build_refresh(p, *bad)

    def test_target_file_rotation_denial(self):
        with tempfile.TemporaryDirectory() as temp:
            file = Path(temp) / "target.json"
            good = target_record("synthetic", "a", IP, NOW, NOW + 30)
            file.write_text(json.dumps(good))
            self.assertEqual(read_target(file, "synthetic", "a", NOW+1), (IP, 443))
            self.assertIsNone(read_target(file, "synthetic", "b", NOW+1))
            self.assertIsNone(read_target(file, "testers", "a", NOW+1))
            self.assertIsNone(read_target(file, "synthetic", "a", NOW-1))
            self.assertIsNone(read_target(file, "synthetic", "a", NOW+30))
            for tampered in ({**good, "provider": "example.invalid"}, {**good, "ipv4": "127.0.0.1"},
                             {**good, "extra": True}, {**good, "expires": NOW+86401}):
                file.write_text(json.dumps(tampered))
                self.assertIsNone(read_target(file, "synthetic", "a", NOW+1))
            replacement = file.with_suffix(".new")
            replacement.write_text(json.dumps(target_record("synthetic", "a", "93.184.216.35", NOW+1, NOW+60)))
            os.replace(replacement, file)
            self.assertEqual(read_target(file, "synthetic", "a", NOW+2), ("93.184.216.35", 443))
            file.chmod(0o666)
            self.assertIsNone(read_target(file, "synthetic", "a", NOW+2))
            file.unlink()
            file.symlink_to(replacement)
            self.assertIsNone(read_target(file, "synthetic", "a", NOW+2))
            file.unlink()
            os.mkfifo(file)
            self.assertIsNone(read_target(file, "synthetic", "a", NOW+2))

    def test_active_stream_cut_when_target_denied(self):
        client, left = socket.socketpair()
        right, peer = socket.socketpair()
        allowed = threading.Event()
        allowed.set()
        for sock in (client, peer):
            sock.settimeout(3)
        def run():
            with left, right:
                bridge(left, right, allowed.is_set)
        worker = threading.Thread(target=run)
        worker.start()
        try:
            client.sendall(b"opaque")
            self.assertEqual(peer.recv(6), b"opaque")
            allowed.clear()
            self.assertEqual(peer.recv(1), b"")
        finally:
            client.close()
            peer.close()
            worker.join(4)
        self.assertFalse(worker.is_alive())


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

class LinuxNamespaceGuardTests(unittest.TestCase):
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


# Native Mac acceptance cannot claim a Linux namespace result. The actual
# Linux verification image exercises this test, without a fake skip/pass.
if sys.platform != "linux":
    del LinuxNamespaceGuardTests
