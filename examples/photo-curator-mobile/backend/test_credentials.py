"""Synthetic credential controls: no provider request, no actual API key."""
from contextlib import nullcontext
from pathlib import Path
import tempfile
import threading
import unittest

from cryptography.fernet import Fernet

from backend.credentials import CredentialManager, read_private_file
from backend.protocol import Error
from backend.server import Service
from backend.storage import Limits, digest
from backend.reviewer import ReviewError
from backend.test_server import HTTPS, job
from backend.test_recovery import final

USER = "sk-fixture-only-user"
OWNER = "sk-fixture-only-owner"


class VaultTests(unittest.TestCase):
    def test_ciphertext_restart_and_no_fallback(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder)
            master = Fernet.generate_key()
            def open_vault():
                return CredentialManager(path, master, default_funding="trial", operator_key=lambda: OWNER)
            first = open_vault()
            self.assertEqual(first.status()["funding"], "trial")
            self.assertEqual(first.set_key(USER), dict(funding="byok", ready=True, supportsBYOK=True, provider="OpenAI"))
            self.assertNotIn(USER.encode(), (path / "credentials.vault").read_bytes())
            self.assertEqual((path / "credentials.vault").stat().st_mode & 0o077, 0)
            second = open_vault()
            self.assertEqual(second.status()["funding"], "byok")
            second.revoke()
            self.assertEqual(open_vault().status()["funding"], "disabled")
            self.assertFalse(open_vault().status()["ready"])
            self.assertTrue(open_vault().restore("trial")["ready"])
            with self.assertRaises(Exception):
                CredentialManager(path, Fernet.generate_key(), default_funding="trial")

    def test_missing_spend_db_holds_existing_vault(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder)
            manager = CredentialManager(path, Fernet.generate_key(), default_funding="owner")
            manager.set_key(USER)
            with self.assertRaises(ValueError):
                Service(path, "127.0.0.1", 0, "live", limits=Limits(110, 110), credentials=manager)
            self.assertFalse((path / "curator.sqlite").exists())

    def test_missing_vault_and_disabled_manager_fail_closed(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder)
            master = Fernet.generate_key()
            def manager():
                return CredentialManager(path, master, default_funding="owner")
            with Service(path, "127.0.0.1", 0, "live", limits=Limits(110, 110), credentials=manager()):
                pass
            (path / "credentials.vault").unlink()
            with self.assertRaises(ValueError):
                Service(path, "127.0.0.1", 0, "live", limits=Limits(110, 110), credentials=manager())
            with self.assertRaises(ValueError):
                Service(path, "127.0.0.1", 0, "fixture")

    def test_stale_manager_reloads_under_service_lock(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder)
            master = Fernet.generate_key()
            def manager():
                return CredentialManager(path, master, default_funding="owner",
                                         reviewer=lambda *args, **kw: self.fail("Unexpected provider call"))
            first = manager()
            with Service(path, "127.0.0.1", 0, "live", limits=Limits(110, 110), credentials=first) as host:
                token = digest(host.ledger.register()["token"])
                host.ledger.request(token, "set_key", None, {"key": USER})
                second = manager()
                self.assertEqual(second.status()["funding"], "byok")
                host.ledger.request(token, "delete_key", None, None)
            with Service(path, "127.0.0.1", 0, "live", limits=Limits(110, 110), credentials=second):
                self.assertEqual(second.status()["funding"], "disabled")
                with self.assertRaises(Error):
                    second.review()

    def test_stale_prepared_turn_cannot_send_after_revoke(self):
        with tempfile.TemporaryDirectory() as folder:
            def stub(key, *, guard, **_):
                self.assertEqual(key, USER)
                vault.revoke()
                with guard():
                    self.fail("Revoked turn was permitted")
            vault = CredentialManager(Path(folder), Fernet.generate_key(), default_funding="owner", reviewer=stub)
            self.assertFalse(vault.status()["ready"])
            vault.set_key(USER)
            with self.assertRaises(Error):
                vault.review(guard=nullcontext)
            self.assertEqual(vault.status()["funding"], "disabled")

    def test_private_file_rejects_symlink_and_permission(self):
        with tempfile.TemporaryDirectory() as folder:
            p = Path(folder) / "secret"
            p.write_bytes(b"fixture")
            p.chmod(0o644)
            with self.assertRaises(ValueError):
                read_private_file(p)
            p.chmod(0o600)
            self.assertEqual(read_private_file(p), b"fixture")
            link = p.with_name("link")
            link.symlink_to(p)
            with self.assertRaises(OSError):
                read_private_file(link)


class ManagedHTTPS(HTTPS):
    def setUp(self):
        self.master = Fernet.generate_key()
        self.sends = []
        self.usage_override = None
        self.impossible = False
        super().setUp()

    def start(self):
        self.mode = "live"
        def reviewer(key, *, guard, **params):
            with guard():
                self.sends.append(key)
            if self.impossible:
                raise ReviewError("synthetic anomaly", metering_hold=True)
            result = final(**params)
            if self.usage_override is not None:
                result["usage"].update(self.usage_override)
            return result
        manager = CredentialManager(self.state, self.master, default_funding="trial",
                                    operator_key=lambda: OWNER, reviewer=reviewer)
        self.service = Service(self.state, "127.0.0.1", self.port, self.mode,
                               clock=lambda: self.now, limits=Limits(110, 110), credentials=manager)
        self.port = self.service.server_address[1]
        self.qr = self.service.pairing()
        self.thread = threading.Thread(target=self.service.serve_forever, args=(0.02,))
        self.thread.start()

    def test_authorization_and_budget_survive_changes(self):
        self.call("GET", "/v3/service", code=401)
        self.call("POST", "/v3/credentials", {"key": USER}, code=401)
        self.pair()
        self.assertEqual(self.call("GET", "/v3/service")["funding"], "trial")
        self.call("POST", "/v3/credentials", {"key": USER, "extra": 1}, code=400)
        self.assertEqual(self.call("POST", "/v3/credentials", {"key": USER})["funding"], "byok")
        self.assertEqual(self.sends, [])
        self.restart()
        self.assertEqual(self.call("GET", "/v3/service")["funding"], "byok")
        state = self.create(job(count=1))
        self.call("POST", "/v3/funding", {"funding": "trial"}, code=409)
        self.call("POST", "/v3/credentials", {"key": OWNER}, code=409)
        done, _ = self.finish(state)
        self.assertIn(done["status"], ("complete", "partial"))
        self.assertEqual(self.sends, [USER])
        remaining = self.call("GET", "/v2/budget")["remainingCents"]
        self.assertLess(remaining, 110)
        self.assertEqual(self.call("DELETE", "/v3/credentials")["funding"], "disabled")
        self.call("POST", "/v1/jobs", job(count=1), code=403)
        self.call("GET", self.path)
        self.call("GET", self.path + "/export")
        self.call("DELETE", self.path)
        self.call("POST", "/v3/funding", {"funding": "owner"}, code=409)
        self.assertTrue(self.call("POST", "/v3/funding", {"funding": "trial"})["ready"])
        self.assertEqual(self.call("GET", "/v2/budget")["remainingCents"], remaining)

    def test_single_pairing_and_device_revocation(self):
        self.pair()
        self.call("POST", "/v3/credentials", {"key": USER})
        qr = self.service.pairing()
        self.call("POST", "/v1/pair", {k: qr[k] for k in ("origin", "challenge")}, code=429)
        self.call("DELETE", "/v1/device")
        self.call("GET", "/v3/service", code=401)
        self.token = None
        self.qr = self.service.pairing()
        self.pair()
        self.assertEqual(self.call("GET", "/v3/service")["funding"], "disabled")


    def check_hold(self, override, measured, over=False):
        self.usage_override = override
        self.pair()
        state, _ = self.finish(self.create(job(count=1)))
        self.assertEqual(state["status"], "partial")
        self.assertFalse(state["retryAllowed"])
        self.assertEqual(self.service.ledger.private_budget(), dict(
            totalCents=110, reservedOrSpentMicros=measured, meteringHold=True, overCap=over))
        self.assertEqual(self.call("GET", "/v2/budget")["remainingCents"], 0)
        self.call("POST", "/v1/jobs", job(count=1), code=429)
        self.restart()
        self.assertEqual(self.service.ledger.private_budget()["reservedOrSpentMicros"], measured)
        self.assertTrue(self.service.ledger.private_budget()["meteringHold"])
        self.call("GET", self.path)
        self.call("DELETE", self.path)
        self.call("POST", "/v3/credentials", {"key": USER})
        self.call("POST", "/v1/jobs", job(count=1), code=429)
        self.assertEqual(len(self.sends), 1)

    def test_measured_over_hold_under_cap(self):
        self.check_hold({"usd": .65}, 650000)

    def test_measured_over_cap_remains_unclipped(self):
        self.check_hold({"usd": 1.25}, 1250000, True)

    def test_oversized_input_holds_even_with_low_charge(self):
        self.check_hold({"input": 1050001}, 10000)

    def test_oversized_output_holds_even_with_low_charge(self):
        self.check_hold({"output": 8193}, 10000)

    def test_impossible_usage_retains_full_reservation(self):
        self.impossible = True
        self.check_hold(None, 540000)
