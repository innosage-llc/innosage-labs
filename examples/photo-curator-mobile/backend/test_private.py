"""Private trial controls. No platform credentials or provider calls."""
import os
import socket
from pathlib import Path
import tempfile
import threading
from unittest.mock import patch

from backend.test_recovery import final
from backend.test_server import HTTPS, job
from backend.server import Service
from backend.private import Control, credential, request_code
from backend.storage import Limits


class PrivateService(HTTPS):
    def test_owner_socket_issues_only_on_demand_and_invalidates_old_codes(self):
        with tempfile.TemporaryDirectory(dir="/tmp") as root:
            path = Path(root) / "control"
            with Control(self.service, path):
                self.assertEqual(path.stat().st_mode & 0o077, 0)
                first, second = request_code(path), request_code(path)
                self.assertNotEqual(first["challenge"], second["challenge"])
                self.assertEqual(second["expires"], int(self.now) + 300)
                self.assertFalse((self.state / "pair.json").exists())
                self.call("POST", "/v1/pair", {k: first[k] for k in ("origin", "challenge")}, code=401)
                self.qr = second
                self.pair()
                self.call("POST", "/v1/pair", self.challenge, code=401)
                self.qr = request_code(path)
                self.now += 301
                self.call("POST", "/v1/pair", {k: self.qr[k] for k in ("origin", "challenge")}, code=410)
            self.assertFalse(path.exists())

    def test_private_source_network(self):
        with Service(self.state.parent / "scoped", "127.0.0.1", 0, network="127.0.0.0/24") as server:
            self.assertTrue(server.verify_request(None, ("127.0.0.1", 99)))
            for host in ("127.0.1.1", "10.0.0.2", "8.8.8.8"):
                self.assertFalse(server.verify_request(None, (host, 99)))
        with self.assertRaises(ValueError):
            Service(self.state.parent / "other", "127.0.0.1", 0, network="0.0.0.0/0")

    def test_bind_failure_does_not_create_a_stale_host_identity(self):
        with tempfile.TemporaryDirectory() as folder, socket.socket() as busy:
            busy.bind(("127.0.0.1", 0))
            busy.listen()
            root = Path(folder).resolve()
            with self.assertRaises(OSError):
                Service(root, "127.0.0.1", busy.getsockname()[1], "fixture")
            self.assertFalse((root / "identity.pem").exists())
            with Service(root, "127.0.0.1", 0, "fixture"):
                self.assertTrue((root / "identity.pem").exists())

    def test_missing_key_cannot_fall_back_to_shell(self):
        with patch.dict(os.environ, {"OPENAI_API_KEY": "ambient"}), \
                patch("subprocess.run", side_effect=OSError):
            with self.assertRaises(ValueError):
                credential("fixture", "fake")

    def live(self, turn, per_job=54, total=54):
        self.mode, self.review = "live", turn
        self.restart()
        self.service.ledger.limits = Limits(per_job, total)
        self.pair()

    def test_failed_turn_keeps_full_reservation_after_revoke_and_restart(self):
        calls = []
        def interrupted(**params):
            calls.append(True)
            raise TimeoutError()
        self.live(interrupted)
        state, _ = self.finish(self.create(job(count=1)))
        self.assertEqual(state["status"], "partial")
        self.assertFalse(state["newWorkAllowed"])
        self.assertFalse(state["requests"])
        self.assertIn("budget", state["message"].lower())
        self.call("DELETE", "/v1/device")
        self.live(interrupted)
        self.call("POST", "/v1/jobs", job(count=1), code=429)
        self.assertEqual(len(calls), 1)
        self.assertEqual(self.call("GET", "/v1/budget")["remainingCents"], 0)

    def test_settled_cost_frees_unused_hold_but_not_job_or_global_spend(self):
        self.live(final, total=55)
        state, _ = self.finish(self.create(job(count=1)))
        self.assertEqual(state["status"], "complete")
        self.assertFalse(state["newWorkAllowed"])
        self.action("reassess", instruction="Quiet", code=429)
        self.call("DELETE", self.path)
        self.assertEqual(self.call("GET", "/v1/budget")["remainingCents"], 54)
        another, _ = self.finish(self.create(job(count=1)))
        self.assertEqual(another["reviewed"], 1)
        self.call("POST", "/v1/jobs", job(count=1), code=429)

    def test_pending_upload_cannot_spend_the_same_reservation(self):
        started, release = threading.Event(), threading.Event()
        def delayed(**params):
            started.set()
            release.wait(5)
            return final(**params)
        self.live(delayed)
        one = self.create(job(count=1))
        first = self.path
        two = self.create(job(count=1))
        second = self.path
        self.path = first
        try:
            self.submit(one["requests"][0])
            self.assertTrue(started.wait(3))
            self.path = second
            self.submit(two["requests"][0], code=429)
            self.call("GET", second, code=429)
            self.path = first
            self.call("DELETE", first)
        finally:
            release.set()
        self.restart()
        self.service.ledger.limits = Limits(54, 54)
        self.assertEqual(self.call("GET", "/v1/budget")["remainingCents"], 0)
        self.call("GET", first, code=404)
        exhausted = self.call("GET", second)
        self.assertEqual(exhausted["status"], "partial")
        self.assertFalse(exhausted["requests"])
        self.assertFalse(exhausted["newWorkAllowed"])

    def test_reserved_credit_does_not_erase_another_reviews_plan(self):
        started, release = threading.Event(), threading.Event()
        calls = []
        def delayed(**params):
            calls.append(True)
            started.set()
            release.wait(5)
            return final(**params)

        self.live(delayed, total=55)
        one = self.create(job(count=1))
        first = self.path
        two = self.create(job(count=2))
        second = self.path
        waiting = self.submit(two["requests"][0])
        self.path = first
        try:
            active = self.submit(one["requests"][0])
            self.assertTrue(started.wait(3))
            self.path = second
            self.submit(waiting["requests"][0], code=429)
            self.call("GET", second, code=429)
        finally:
            release.set()
        self.path = first
        self.assertEqual(self.finish(active)[0]["status"], "complete")
        self.assertEqual(self.call("GET", "/v1/budget")["remainingCents"], 54)
        self.path = second
        self.assertEqual(self.call("GET", second), waiting)
        self.submit(two["requests"][0], code=409)
        done, sent = self.finish(waiting)
        self.assertEqual((done["status"], done["reviewed"]), ("complete", 2))
        self.assertEqual(sent, waiting["requests"])
        self.assertEqual(len(calls), 2)
        self.assertEqual(self.call("GET", "/v1/budget")["remainingCents"], 53)
        self.call("POST", "/v1/jobs", job(count=1), code=429)

    def test_limits_are_positive_and_bounded(self):
        for args in ((0, 54), (-1, 54), (54, 53), (True, 100), (100, 1.2)):
            with self.assertRaises(ValueError):
                Limits(*args)
