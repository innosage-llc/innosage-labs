"""Synthetic scheduler failure injection; never runs Docker, DNS or a provider."""
from pathlib import Path
import fcntl
import tempfile
import unittest
from unittest.mock import patch

from backend.test_docker_native_deployment import plan, readback
from scripts import provider_lifecycle as lifecycle, provider_renewal as renewal
from tests.test_provider_dns import receipt, prepared
from tests.test_provider_renewal import Fake, binding


class Scheduled(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.folder = Path(self.temp.name)
        self.p = plan()
        self.prep = prepared(self.p)
        self.b = binding(self.p, self.prep)
        self.x = Fake(self.p, self.prep, self.b)
        self.checkpoint = renewal.renew_once(
            self.p, self.prep, "a", receipt(), self.b, self.x,
            wall=self.x.wall, monotonic=self.x.monotonic)
        lifecycle.initialize(self.folder, self.p, self.prep, "a", self.b,
                             self.checkpoint, self.x, wall=self.x.wall)
        self.x.step(2)
        self.table_remaining()
        self.queries = 0

    def table_remaining(self):
        target = self.x.target
        raw = renewal.doh.strict_json(self.x.raw)["refresh"]
        left = target["expires"] - int(self.x.now)
        self.x.table = readback(self.p["namespacePolicies"]["relay-a"],
                               {"val": target["ipv4"], "timeout": raw["timeoutSeconds"],
                                "expires": left}) if left > 0 else readback(
                                    self.p["namespacePolicies"]["relay-a"])

    def obs(self):
        self.queries += 1
        return receipt(start=int(self.x.now), complete=int(self.x.now))

    def renew(self, observation=None):
        return lifecycle.renew_scheduled(self.folder, self.p, self.prep, "a", self.b,
                                        observation or self.obs, self.x,
                                        wall=self.x.wall, monotonic=self.x.monotonic)

    def test_success_and_restart_of_scheduler_with_same_active_generation(self):
        new = self.renew()
        self.assertEqual(new["state"], "verified")
        self.assertEqual(self.x.writes, 2)
        self.x.step(2)
        self.table_remaining()
        self.renew()
        self.assertEqual(self.x.writes, 3)

    def test_missed_deadline_sticky_no_query_or_publication(self):
        self.x.step(self.checkpoint["renewBy"] - int(self.x.now))
        self.table_remaining()
        for _ in range(2):
            with self.assertRaises(ValueError):
                self.renew()
        self.assertEqual((self.queries, self.x.writes), (0, 1))

    def test_deadline_crossed_after_verification_before_query_no_dispatch(self):
        # Start inside the last fractional second. Verification succeeds but
        # the scheduler stalls before it starts the observation.
        self.x.step(self.checkpoint["renewBy"] - self.x.now - 0.25)
        self.table_remaining()
        original = lifecycle.verify_active
        def delayed(*args):
            original(*args)
            self.x.step(0.25)
        with patch.object(lifecycle, "verify_active", side_effect=delayed):
            with self.assertRaises(ValueError):
                self.renew()
        self.assertEqual((self.queries, self.x.writes), (0, 1))
        with self.assertRaises(ValueError):
            self.renew()

    def test_observation_callback_delay_past_deadline_no_publication(self):
        self.x.step(self.checkpoint["renewBy"] - self.x.now - 0.25)
        self.table_remaining()
        def delayed():
            self.x.step(0.25)
            self.table_remaining()
            return self.obs()
        with self.assertRaises(ValueError):
            self.renew(delayed)
        self.assertEqual((self.queries, self.x.writes), (1, 1))
        with self.assertRaises(ValueError):
            self.renew()

    def test_actual_observation_before_deadline_may_complete_after_it(self):
        self.x.step(self.checkpoint["renewBy"] - self.x.now - 0.25)
        self.table_remaining()
        def observed_in_time():
            started = int(self.x.now)
            self.x.step(0.5)
            self.table_remaining()
            self.queries += 1
            return receipt(start=started, complete=int(self.x.now), ttl=40)
        self.assertEqual(self.renew(observed_in_time)["state"], "verified")
        self.assertEqual((self.queries, self.x.writes), (1, 2))

    def test_monotonic_deadline_crossing_not_extended_by_small_wall_rollback(self):
        self.x.step(self.checkpoint["renewBy"] - self.x.now - 0.25)
        self.table_remaining()
        original = lifecycle.verify_active
        def delayed(*args):
            original(*args)
            self.x.mono += 0.5
        with patch.object(lifecycle, "verify_active", side_effect=delayed):
            with self.assertRaises(ValueError):
                self.renew()
        self.assertEqual((self.queries, self.x.writes), (0, 1))

    def test_missing_provider_element_or_changed_generation_holds(self):
        self.x.table = readback(self.p["namespacePolicies"]["relay-a"])
        with self.assertRaises(ValueError):
            self.renew()
        self.table_remaining()
        with self.assertRaises(ValueError):
            self.renew()
        self.assertEqual((self.queries, self.x.writes), (0, 1))

    def test_dns_failure_consumes_checkpoint_no_retry(self):
        def fail():
            raise TimeoutError("synthetic DoH failure")
        with self.assertRaises(TimeoutError):
            self.renew(fail)
        with self.assertRaises(ValueError):
            self.renew()
        self.assertEqual((self.queries, self.x.writes), (0, 1))

    def test_crash_during_query_sticky_and_manual_init_cannot_reset(self):
        def fail():
            raise KeyboardInterrupt()
        with self.assertRaises(KeyboardInterrupt):
            self.renew(fail)
        with self.assertRaises(ValueError):
            self.renew()
        with self.assertRaises(ValueError):
            lifecycle.initialize(self.folder, self.p, self.prep, "a", self.b,
                                 self.checkpoint, self.x, wall=self.x.wall)

    def test_lease_expires_during_query_no_reopen(self):
        def delayed():
            self.x.step(self.checkpoint["expires"] - int(self.x.now))
            self.table_remaining()
            return self.obs()
        with self.assertRaises(ValueError):
            self.renew(delayed)
        self.assertEqual(self.x.writes, 1)

    def test_lost_ack_or_confirmation_ambiguous_stays_held(self):
        self.x.mode = "lost"
        with self.assertRaises(renewal.RenewalUnconfirmed):
            self.renew()
        self.x.mode = None
        with self.assertRaises(ValueError):
            self.renew()
        self.assertEqual(self.x.writes, 2)

    def test_clock_drift_during_observation_sticky(self):
        def drift():
            self.x.now += 3
            self.table_remaining()
            return self.obs()
        with self.assertRaises(ValueError):
            self.renew(drift)
        with self.assertRaises(ValueError):
            self.renew()
        self.assertEqual(self.x.writes, 1)

    def test_concurrent_scheduler_cannot_consume_active_checkpoint(self):
        with (self.folder / ".lock").open("rb+") as held:
            fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)
            with self.assertRaises(BlockingIOError):
                self.renew()
        self.assertEqual(self.x.writes, 1)
        self.renew()
        self.assertEqual(self.x.writes, 2)

    def test_old_dns_observation_not_accepted_even_if_still_fresh(self):
        with self.assertRaises(ValueError):
            self.renew(lambda: receipt(start=int(self.x.now)-1, complete=int(self.x.now)))
        with self.assertRaises(ValueError):
            self.renew()
        self.assertEqual(self.x.writes, 1)

    def test_checkpoint_deadline_not_extended_by_operator_metadata(self):
        other = self.folder / "other"
        other.mkdir(mode=0o700)
        fabricated = {**self.checkpoint, "renewBy": self.checkpoint["renewBy"] + 1}
        with self.assertRaises(ValueError):
            lifecycle.initialize(other, self.p, self.prep, "a", self.b,
                                 fabricated, self.x, wall=self.x.wall)
        self.assertFalse((other / "state.json").exists())

    def test_same_id_new_start_generation_rejected_before_query(self):
        self.x.binding={**self.b,"controllerInstance":
                        "b"*64+"@2026-12-28T01:00:09.000000000Z"}
        with self.assertRaises(ValueError):
            self.renew()
        self.assertEqual((self.queries,self.x.writes),(0,1))


if __name__ == "__main__":
    unittest.main()
