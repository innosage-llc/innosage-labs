"""Private trial controls. No platform credentials or provider calls."""
import os
import socket
from pathlib import Path
import tempfile
import threading
import time
from unittest.mock import patch

from backend.test_recovery import final, more
from backend.test_server import HTTPS, job, upload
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

    def test_pre_consent_phone_cannot_create_or_send_after_upgrade(self):
        self.live(final)
        refused = job(count=1)
        self.call("POST", "/v1/jobs", refused, legacy=True, code=403)
        self.call("GET", "/v1/jobs/" + refused["id"], code=404)
        self.assertEqual(self.call("GET", "/v1/budget")["remainingCents"], 54)

    def test_restored_pre_consent_phone_retains_only_safe_access(self):
        self.live(final)
        state = self.create(job(count=2, audio=True))
        self.restart()
        self.service.ledger.limits = Limits(54, 54)
        self.call("POST", self.path + "/evidence", upload(state["requests"][0]), legacy=True, code=403)
        self.assertEqual(self.call("GET", self.path), state)
        def old(code, **command):
            return self.call("POST", self.path + "/action", command, code=code, legacy=True)
        off = old(200, action="audio", enabled=False)
        self.assertFalse(off["audio"])
        old(403, action="audio", enabled=True)
        cancelled = old(200, action="cancel")
        self.assertEqual(cancelled["status"], "cancelled")
        for action in ("resume", "retry", "compare", "reassess", "available"):
            old(403, action=action)
        self.assertEqual(self.call("GET", self.path), cancelled)
        self.assertEqual(cancelled["bytes"], 0)
        self.assertEqual(self.call("GET", "/v1/budget")["remainingCents"], 54)
        self.call("DELETE", self.path)
        self.call("DELETE", "/v1/device")

    def test_stale_limits_and_downgrade_block_create_resume_and_upload(self):
        self.live(final, per_job=100, total=300)
        terms = self.call("GET", "/v2/budget")
        self.assertEqual((terms["jobCents"], terms["totalCents"], terms["holdCents"]), (100, 300, 54))
        original = job(count=1)
        state = self.create(original)
        denied = job(count=1)
        path = self.path.replace("/v1/", "/v2/")
        self.service.ledger.limits = Limits(100, 301)
        stale = {"X-Curator-Consent": "openai-luna-medium-1/100/300/54"}
        for headers in (None, stale, {"X-Curator-Consent": "openai-luna-medium-1/100/301/53"}):
            self.call("POST", "/v2/jobs", denied, headers=headers, code=403)
            self.call("POST", path + "/evidence", upload(state["requests"][0]), headers=headers, code=403)
        self.call("GET", "/v1/jobs/" + denied["id"], code=404)
        self.assertEqual(state, self.call("GET", self.path))
        cancelled = self.action("cancel")
        self.call("POST", path + "/action", {"action": "resume"}, headers=stale, code=403)
        self.assertEqual(cancelled, self.call("GET", self.path))
        self.assertEqual(self.call("GET", "/v2/budget")["remainingCents"], 301)
        done, _ = self.finish(self.action("resume"))
        self.assertEqual(done["status"], "complete")
        self.assertEqual(self.call("GET", "/v2/budget")["remainingCents"], 300)

    def test_held_balance_refuses_concurrent_new_ids_but_replays_accepted_create(self):
        from concurrent.futures import ThreadPoolExecutor
        started, release = threading.Event(), threading.Event()
        def held(**params):
            started.set()
            release.wait(10)
            return final(**params)
        self.live(held, total=55)
        original = job(count=1)
        initial = self.create(original)
        denied = [job(count=1) for _ in range(4)]
        try:
            active = self.submit(initial["requests"][0])
            self.assertTrue(started.wait(3))
            def attempt(body):
                self.call("POST", "/v1/jobs", body, code=429)
                self.call("GET", "/v1/jobs/" + body["id"], code=404)
            with ThreadPoolExecutor(4) as pool:
                list(pool.map(attempt, denied))
            self.assertEqual(self.call("POST", "/v1/jobs", original), active)
            self.assertEqual(self.call("GET", "/v2/budget")["remainingCents"], 1)
        finally:
            release.set()
        self.assertEqual(self.finish(active)[0]["status"], "complete")
        self.assertEqual(self.call("GET", "/v2/budget")["remainingCents"], 54)
        accepted = self.create(denied[0])
        self.assertEqual(self.create(denied[0]), accepted)
        self.assertEqual(accepted["bytes"], 0)
        self.assertEqual(self.call("GET", "/v2/budget")["remainingCents"], 54)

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
            self.assertEqual(self.call("GET", second), two)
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
            self.assertEqual(self.call("GET", second), waiting)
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

    def test_last_audio_withdrawal_requires_retry_even_with_available_credit(self):
        calls = []

        def turn(**params):
            calls.append([r["kind"] for r in params["evidence"]])
            if len(calls) == 1:
                return more("audio", asset="a006", startMs=0, endMs=1000)
            return final(**params)

        self.live(turn, per_job=60, total=60)
        sample = self.create(job(count=6, audio=True))
        while sample["status"] == "waiting":
            sample = self.submit(sample["requests"][0])
        pending = self.waiting(sample)
        self.assertEqual([r["kind"] for r in pending["requests"]], ["audio"])
        withdrawn = self.action("audio", enabled=False)
        self.assertEqual(withdrawn["status"], "failed")
        self.assertTrue(withdrawn["retryAllowed"])
        self.assertFalse(withdrawn["requests"])
        self.assertEqual(self.call("GET", "/v1/budget")["remainingCents"], 59)
        self.assertEqual(len(calls), 1)
        self.submit(pending["requests"][0], code=409)
        result, _ = self.finish(self.action("retry"))
        self.assertEqual(result["status"], "complete")
        self.assertEqual(len(calls), 2)
        self.assertNotIn("audio", calls[-1])

    def waiting(self, sample):
        for _ in range(200):
            if sample["status"] != "reviewing":
                return sample
            time.sleep(.01)
            sample = self.call("GET", self.path)
        self.fail("Scripted review did not return within the test window")

    def test_other_reservation_allows_read_cancel_and_audio_withdrawal(self):
        for cancel, only_audio in ((True, False), (False, False), (False, True)):
            with self.subTest(cancel=cancel, only_audio=only_audio):
                self._hold_controls(cancel, only_audio)

    def _hold_controls(self, cancel, only_audio):
        started, release = threading.Event(), threading.Event()
        calls = []

        def turn(**params):
            calls.append([r["kind"] for r in params["evidence"]])
            if len(calls) == 1:
                response = more("audio", asset="a006", startMs=0, endMs=1000)
                if not only_audio:
                    response["requests"].extend(more()["requests"])
                return response
            started.set()
            release.wait(10)
            return final(**params)

        # Use the same durable ledger for every subcase. Allow one full turn,
        # including all previously measured cents, but never two concurrent turns.
        self.live(turn, per_job=60, total=60)
        sample = self.create(job(count=6, audio=True))
        own = self.path
        while sample["status"] == "waiting" and sample["requests"][0]["kind"] != "audio":
            sample = self.submit(sample["requests"][0])
        sample = self.waiting(sample)
        audio = sample["requests"][0]
        self.assertEqual(audio["kind"], "audio")
        if not only_audio:
            sample = self.submit(audio, [b"AB" * 16000])
            self.assertEqual(sample["audioBytes"], 32000)
        active = self.create(job(count=1))
        other = self.path
        try:
            pending = self.submit(active["requests"][0])
            self.assertTrue(started.wait(3))
            self.path = own
            self.assertEqual(self.call("GET", own), sample)
            self.submit(sample["requests"][0], code=429)
            if cancel:
                state = self.action("cancel")
                self.assertEqual(state["status"], "cancelled")
            else:
                state = self.action("audio", enabled=False)
                self.assertFalse(state["audio"])
                self.assertNotIn("audio", [r["kind"] for r in state["requests"]])
                self.assertNotEqual(state["status"], "reviewing")
            self.assertFalse(any(b"AB" * 200 in p.read_bytes() for p in self.state.iterdir() if p.is_file()))
            self.assertEqual(len(calls), 2)
        finally:
            release.set()
        self.path = other
        self.assertEqual(self.finish(pending)[0]["status"], "complete")
        self.path = own
        self.submit(audio, code=409)
        self.assertEqual(self.call("GET", own), state)
        self.assertEqual(len(calls), 2)
        self.call("DELETE", own)
        self.call("DELETE", other)
        self.call("DELETE", "/v1/device")

    def test_limits_are_positive_and_bounded(self):
        for args in ((0, 54), (-1, 54), (54, 53), (True, 100), (100, 1.2)):
            with self.assertRaises(ValueError):
                Limits(*args)
