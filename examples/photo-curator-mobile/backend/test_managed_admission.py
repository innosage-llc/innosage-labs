"""Managed admission tests: generated images, injected reviewer, no network."""

import copy
from concurrent.futures import ThreadPoolExecutor
import tempfile
import threading
import time
import unittest
from pathlib import Path

from backend.protocol import Error
from backend.storage import HOLD, Ledger, Limits, digest
from backend.test_recovery import final, more
from backend.test_server import job, upload


class ManagedAdmission(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.state = Path(temp.name)
        self.ledger = None
        self.addCleanup(self.close)
        self.limits = Limits(110, 110)
        self.review = lambda **p: self.fail("unexpected review")

    def start(self, managed=True):
        self.ledger = Ledger(self.state, "https://synthetic", "live", "OpenAI", time.time,
                             self.review, self.limits, managed_trial=managed)
        if managed:
            self.ledger.enable_hosted_dispatch()

    def close(self):
        if self.ledger:
            self.ledger.close()
            self.ledger = None

    def restart(self):
        self.close()
        self.start()

    def pair(self):
        self.owner = digest(self.ledger.register()["token"])

    def request(self, operation, body=None, *, job_id=None, consent=True):
        return self.ledger.request(self.owner, operation, job_id or self.body["id"], body,
                                   consent=self.limits.consent if consent else None)

    def denied(self, code, operation, body=None, **kwargs):
        with self.assertRaises(Error) as error:
            self.request(operation, body, **kwargs)
        self.assertEqual(error.exception.code, code)

    def create(self):
        self.body = job(count=1)
        return self.request("create", self.body)

    def submit(self, view):
        return self.request("evidence", upload(view["requests"][0]))

    def settle(self):
        for _ in range(500):
            if not self.ledger.private_dispatch_state()["inFlight"]:
                return self.request("get")
            time.sleep(.01)
        self.fail("injected turn did not settle")

    def test_create_idempotent_and_single_distinct_review_even_before_dispatch(self):
        self.start()
        self.pair()
        snapshot = self.create()
        self.assertEqual(self.request("create", self.body), snapshot)
        changed = copy.deepcopy(self.body)
        changed["audio"] = True
        self.denied(409, "create", changed)
        self.denied(429, "create", job(count=1))
        self.request("action", {"action": "cancel"}, consent=False)
        self.assertEqual(self.request("delete"), {"deleted": True})
        self.restart()
        self.assertEqual(self.request("budget")["remainingCents"], 0)
        self.denied(429, "create", self.body)
        self.denied(429, "create", job(count=1))
        self.request("revoke")
        self.pair()
        self.denied(429, "create", job(count=1))
        self.assertEqual(self.ledger.private_budget()["reservedOrSpentMicros"], 0)

    def test_two_turn_cap_despite_low_settled_usage_and_safe_completed_controls(self):
        calls = []
        def review(**params):
            calls.append(params)
            return more() if len(calls) == 1 else final(**params)
        self.review = review
        self.start()
        self.pair()
        self.submit(self.create())
        waiting = self.settle()
        self.assertEqual(waiting["status"], "waiting")
        self.submit(waiting)
        done = self.settle()
        self.assertEqual((done["status"], done["reviewed"], done["newWorkAllowed"]), ("complete", 1, False))
        self.assertEqual(len(calls), 2)
        self.assertEqual(self.ledger.private_budget()["reservedOrSpentMicros"], 20_000)
        self.assertEqual(self.request("budget")["remainingCents"], 0)
        self.denied(429, "action", {"action": "reassess", "instruction": "clearer review"})
        self.assertEqual(self.request("create", self.body), done)
        self.restart()
        self.assertFalse(self.request("get")["newWorkAllowed"])
        self.denied(429, "action", {"action": "reassess", "instruction": "clearer review"})
        locked = self.request("action", {"action": "lock", "asset": "a001"}, consent=False)
        self.assertTrue(locked["decisions"][0]["locked"])
        self.assertEqual(self.request("export")["decisions"], locked["decisions"])
        self.assertEqual(self.request("delete"), {"deleted": True})
        self.denied(429, "create", job(count=1))
        self.assertEqual(len(calls), 2)

    def test_unknown_usage_cancel_keeps_turn_debit_through_restart(self):
        entered, release = threading.Event(), threading.Event()
        def review(**_):
            entered.set()
            release.wait(3)
            raise RuntimeError("synthetic uncertainty")
        self.review = review
        self.start()
        self.pair()
        try:
            self.submit(self.create())
            self.assertTrue(entered.wait(2))
            self.request("action", {"action": "cancel"}, consent=False)
        finally:
            release.set()
        self.settle()
        self.assertEqual(self.ledger.private_budget()["reservedOrSpentMicros"], HOLD)
        self.restart()
        retry = self.request("get")
        self.assertTrue(retry["retryAllowed"])
        waiting = self.request("action", {"action": "retry", "revision": retry["revision"]})
        self.submit(waiting)
        done = self.settle()
        self.assertEqual(done["status"], "partial")
        self.assertFalse(done["retryAllowed"])
        self.assertEqual(self.ledger.private_budget()["reservedOrSpentMicros"], 2 * HOLD)
        self.denied(429, "action", {"action": "retry", "revision": done["revision"]})
        self.request("delete")
        self.restart()
        self.denied(429, "create", job(count=1))

    def test_legacy_zero_spend_state_fails_closed_but_read_export_delete_work(self):
        self.start(managed=False)
        self.pair()
        view = self.create()
        self.close()
        self.start()
        self.assertTrue(self.ledger.private_budget()["meteringHold"])
        self.assertEqual(self.ledger.private_budget()["reservedOrSpentMicros"], 0)
        self.assertEqual(self.request("get")["status"], "partial")
        self.assertIsNotNone(self.request("export"))
        self.denied(429, "create", job(count=1))
        self.denied(429, "evidence", upload(view["requests"][0]))
        self.request("delete")
        self.restart()
        self.denied(429, "create", self.body)

    def test_policy_cannot_be_downgraded_or_missing_marker_refilled(self):
        self.start()
        self.close()
        with self.assertRaisesRegex(ValueError, "requires managed trial policy"):
            self.start(managed=False)
        self.start()
        with self.ledger.lock, self.ledger.db:
            self.ledger.db.execute("DELETE FROM trial_admission")
        self.close()
        with self.assertRaisesRegex(ValueError, "operator recovery required"):
            self.start()

    def test_self_host_keeps_multiple_reviews(self):
        self.start(managed=False)
        self.pair()
        self.create()
        self.request("create", job(count=1))
        self.request("delete")
        self.request("create", self.body)

    def test_revoke_erases_pending_evidence_and_report_without_refilling_slot(self):
        self.start()
        self.pair()
        self.body = job(count=2)
        waiting = self.request("create", self.body)
        self.submit(waiting)
        with self.ledger.lock:
            self.assertEqual(self.ledger.db.execute("SELECT count(*) FROM media").fetchone()[0], 1)
        self.request("revoke")
        with self.ledger.lock:
            for table in ("devices", "jobs", "media"):
                self.assertEqual(self.ledger.db.execute(f"SELECT count(*) FROM {table}").fetchone()[0], 0)
            self.assertEqual(self.ledger._trial_state(), (1, 0))
        self.denied(401, "get")
        self.restart()
        self.pair()
        self.denied(404, "export")
        self.denied(429, "create", job(count=1))
        self.assertEqual(self.request("budget")["remainingCents"], 0)

    def test_revoke_completed_review_preserves_settled_charge_and_turn_count(self):
        self.review = final
        self.start()
        self.pair()
        self.submit(self.create())
        self.assertEqual(self.settle()["status"], "complete")
        self.request("revoke")
        self.restart()
        with self.ledger.lock:
            self.assertEqual(self.ledger.db.execute("SELECT count(*) FROM jobs").fetchone()[0], 0)
            self.assertEqual(self.ledger._trial_state(), (1, 1))
        self.pair()
        self.assertEqual(self.ledger.private_budget()["reservedOrSpentMicros"], 10_000)
        self.assertEqual(self.request("budget")["remainingCents"], 0)
        self.denied(429, "create", job(count=1))

    def test_distinct_create_race_consumes_only_one_slot(self):
        self.start()
        self.pair()
        self.body = job(count=1)
        bodies = [self.body, job(count=1)]
        barrier = threading.Barrier(2)
        def create(body):
            barrier.wait(timeout=2)
            try:
                return self.request("create", body)["id"]
            except Error as exc:
                return exc.code
        with ThreadPoolExecutor(max_workers=2) as pool:
            outcomes = list(pool.map(create, bodies))
        self.assertEqual(outcomes.count(429), 1)
        self.assertEqual(sum(value in {b["id"] for b in bodies} for value in outcomes), 1)
        with self.ledger.lock:
            self.assertEqual(self.ledger.db.execute("SELECT count(*) FROM jobs").fetchone()[0], 1)
