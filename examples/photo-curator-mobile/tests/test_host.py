"""Synthetic release layout. Never load a launch agent or read Keychain here."""
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch, call

from scripts import host


class Installation(unittest.TestCase):
    def test_network_and_private_mode_are_explicit(self):
        for address in ("0.0.0.0/0", "8.8.8.8/24", "10.2.3.0/24", "192.168.2.255/24",
                        "10.2.3.4/8", "127.0.0.1/32"):
            with self.assertRaises(ValueError):
                host.config(address, 8743)
        self.assertEqual(host.config("10.2.3.4/24", 8743)["mode"], "fixture")
        policy = dict(service="dummy", account="dummy", jobCents=100, totalCents=300)
        for invalid in ({}, dict(policy, secret="blocked"), dict(policy, jobCents=0)):
            with self.assertRaises(ValueError):
                host.config("10.2.3.4/24", 8743, invalid)

    def test_byok_only_requires_explicit_private_vault_reference_and_bounds(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp).resolve()
            key = base / "synthetic-vault-key"
            key.write_bytes(b"synthetic metadata test; never used as a credential")
            key.chmod(0o600)
            root = base / "state"
            root.mkdir(mode=0o700)
            policy = dict(vaultKeyFile=str(key), jobCents=110, totalCents=110)
            with patch.object(host, "ROOT", root):
                config = host.config("10.2.3.4/24", 8743, policy)
                self.assertEqual(config["mode"], "live")
                self.assertNotIn("service", config)
                self.assertNotIn("account", config)
                self.assertEqual(config["vaultKeyFile"], str(key))
                # A managed hybrid needs both explicit references, never one partial field.
                config = host.config("10.2.3.4/24", 8743, policy | {
                    "service": "synthetic-reference", "account": "synthetic-reference"})
                self.assertEqual(config["jobCents"], 110)
                for bad in (policy | {"service": "partial"}, policy | {"key": "not-a-path"},
                            policy | {"vaultKeyFile": "relative"}, policy | {"jobCents": 53}):
                    with self.assertRaises(ValueError):
                        host.config("10.2.3.4/24", 8743, bad)
                link = base / "alias"
                link.symlink_to(key)
                with self.assertRaises(ValueError):
                    host.config("10.2.3.4/24", 8743, policy | {"vaultKeyFile": str(link)})
                inner = root / "forbidden"
                inner.touch(mode=0o600)
                with self.assertRaises(ValueError):
                    host.config("10.2.3.4/24", 8743, policy | {"vaultKeyFile": str(inner)})
                key.chmod(0o644)
                with self.assertRaises(ValueError):
                    host.config("10.2.3.4/24", 8743, policy)

    def test_update_rolls_back_only_this_job(self):
        with patch.object(host, "unload") as stop, patch.object(host, "load",
                side_effect=[RuntimeError(), None]) as start:
            with self.assertRaises(RuntimeError):
                host.activate("new", "old")
            self.assertEqual(start.call_args_list, [call("new"), call("old")])
            self.assertEqual(stop.call_count, 2)

    def test_failed_first_activation_retries_without_resetting_existing_state(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            release = root / "releases" / ("a" * 40)
            release.mkdir(parents=True)
            (release / "ready").write_text(release.name)
            file = root / "fixture" / "service.json"
            record = file.parent / "curator.sqlite"
            def activate(port):
                args = ["host", "activate", "--revision", release.name,
                        "--address", "10.0.0.2/24", "--port", str(port)]
                with patch.object(sys, "argv", args):
                    host.main()

            original = os.umask(0o077)
            self.addCleanup(os.umask, original)
            with patch.object(host, "ROOT", root), patch.object(host, "AGENT", root / "agent"), \
                    patch.object(host, "loaded", return_value=False), patch.object(sys, "platform", "darwin"), \
                    patch.object(host, "load", side_effect=[RuntimeError(), None, RuntimeError()]):
                with self.assertRaises(RuntimeError):
                    activate(8743)
                self.assertFalse(file.exists())
                activate(8744)
                self.assertEqual(json.loads(file.read_bytes())["port"], 8744)
                record.write_bytes(b"existing usage")
                with self.assertRaises(RuntimeError):
                    activate(8744)
                with self.assertRaises(ValueError):
                    activate(8743)
                self.assertEqual(json.loads(file.read_bytes())["port"], 8744)
                self.assertEqual(record.read_bytes(), b"existing usage")

    def test_runtime_survives_without_checkout(self):
        with tempfile.TemporaryDirectory() as scratch:
            root = Path(scratch).resolve()
            release = root / "releases" / ("a" * 40)
            state = root / "fixture"
            state.mkdir(mode=0o700)
            for name in host.FILES:
                target = release / "backend" / name
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(host.SOURCE / "backend" / name, target)
            (release / "ready").write_text(release.name)
            with patch.object(host, "ROOT", root):
                item = host.descriptor(release.name, "fixture")
            self.assertNotIn(str(host.SOURCE), str(item))
            self.assertNotIn("OPENAI", str(item))
            self.assertTrue(item["KeepAlive"])
            with socket.socket() as probe:
                probe.bind(("127.0.0.1", 0))
                port = probe.getsockname()[1]
            (state / "service.json").write_text(json.dumps(dict(
                mode="fixture", host="127.0.0.1", network="127.0.0.0/8", port=port)))
            for attempt in (0, 1):
                child = [sys.executable] + item["ProgramArguments"][1:]
                env = dict(HOME=str(root), PATH=os.defpath)
                if os.environ.get("BUILD_SCRATCH_ID"):
                    child = [Path.home() / ".local/bin/with-build-scratch", "join",
                             os.environ["BUILD_SCRATCH_ID"], "--", *child]
                    env["HOME"] = str(Path.home())
                with subprocess.Popen(child, env=env, cwd=release, stdout=subprocess.PIPE,
                                      stderr=subprocess.PIPE) as process:
                    try:
                        for _ in range(100):
                            if (state / "pair.sock").is_socket() and (state / "identity.pem").exists():
                                break
                            self.assertIsNone(process.poll())
                            time.sleep(0.05)
                        with patch.object(host, "loaded", return_value=True):
                            host.status(item)
                        self.assertFalse(list(state.glob("*pair*.json")))
                        if not attempt:
                            certificate = (state / "identity.pem").stat().st_ino
                        self.assertEqual(certificate, (state / "identity.pem").stat().st_ino)
                    finally:
                        process.terminate()
                        out, err = process.communicate(timeout=12)
                        self.assertFalse(out or err, "background service unexpectedly logged data")
                self.assertFalse((state / "pair.sock").exists())
