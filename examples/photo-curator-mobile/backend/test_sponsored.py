"""Offline, real gateway and private TLS. No network outside loopback."""
from contextlib import ExitStack, closing
import http.client
import json
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import ssl
import tempfile
import time
import unittest
from unittest.mock import patch
from urllib.parse import urlsplit

from backend import hosted_deployment as baseline, docker_native_deployment as native
from backend.hosted import CONSENT, SLOTS, Registry, Target, digest
from backend.hosted_worker import Worker, project_credential
from backend.protocol import Error
from backend.storage import HOLD, Ledger, Sponsored, database, private_state
from backend.test_recovery import final
from backend.test_server import job, upload
from fixtures.hosted import SimulatedPhone, hosted, serve
from scripts.prepare_hosted_project import prepare


class SponsoredReview(unittest.TestCase):
    def start(self, **options):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        endpoint, self.counts, self.registry, self.workers = self.enterContext(hosted(self.root, **options))
        self.port = urlsplit(endpoint["origin"]).port
        self.trust = ssl.create_default_context(cafile=str(self.root / "identity.pem"))
        self.phones = {s: SimulatedPhone() for s in SLOTS}
        for phone in self.phones.values():
            nonce = self.call("POST", "/v3/device/challenge", body=dict(key=phone.key))
            self.assertFalse(nonce["registered"])
            self.call("POST", "/v3/device/register", body=phone.registration(nonce["challenge"]))

    def call(self, method, path, slot=None, body=None, status=200, consent=Sponsored.consent, *,
             outgoing=None, omit=None):
        link = http.client.HTTPSConnection("127.0.0.1", self.port, context=self.trust, timeout=6)
        headers = {"Content-Type": "application/json", "X-Curator-Settings": "1"}
        if method == "POST" and slot and consent:
            headers["X-Curator-Consent"] = consent
        if slot:
            phone = self.phones[slot]
            nonce = self.call("POST", "/v3/device/challenge", body=dict(key=phone.key))
            self.assertTrue(nonce["registered"])
            checksum = digest(json.dumps(body) if body is not None else "")
            headers["Authorization"] = "Bearer " + phone.key
            headers["X-Curator-Challenge"] = nonce["challenge"]
            headers["X-Curator-Body"] = checksum
            headers["X-Curator-Assertion"] = phone.assertion(
                nonce["challenge"], method, path, checksum, headers.get("X-Curator-Consent", ""))
        try:
            if omit:
                del headers[omit]
            payload = outgoing if outgoing is not None else body
            link.request(method, path, None if payload is None else json.dumps(payload), headers)
            response = link.getresponse()
            self.assertEqual(response.status, status, path)
            self.assertEqual(response.getheader("Cache-Control"), "no-store")
            data = response.read()
            self.assertNotIn(b"sk-proj-", data)
            self.assertNotIn(b"authorization", data)
            return json.loads(data)
        finally:
            link.close()

    def review(self, slot):
        body = job(count=1)
        path = "/v2/jobs/" + body["id"]
        first = self.call("POST", "/v2/jobs", slot, body)
        self.assertEqual(self.call("POST", "/v2/jobs", slot, body), first)
        payload = upload(first["requests"][0])
        self.call("POST", path + "/evidence", slot, payload)
        for _ in range(200):
            if not self.workers[slot].ledger.private_dispatch_state()["inFlight"]:
                return path, payload
            time.sleep(.01)
        self.fail("Missing settlement")

    def test_exact_request_required_before_accepting_a_review(self):
        self.start()
        body = job(count=1)
        for omitted in ("X-Curator-Assertion", "X-Curator-Body", "X-Curator-Challenge", "X-Curator-Settings"):
            self.call("POST", "/v2/jobs", "a", body, omit=omitted, status=401)
        self.call("POST", "/v2/jobs", "a", body, outgoing=job(count=2), status=401)
        self.assertEqual(self.counts["creates"], 0)
        self.assertEqual(self.counts["simulatedCalls"], 0)
        self.assertEqual(self.registry.budget()["reservedOrSpentMicros"], 0)

    def test_shared_capacity_not_aliased_to_an_installation_or_review(self):
        def review(**kw):
            result = final(**kw)
            result["usage"]["usd"] = .40
            return result
        self.start(project_cents=175, reviewer=review)
        for slot in "aaa" + "b":  # One person exceeds both previous lifetime limits.
            self.assertEqual(self.call("GET", "/v2/budget", slot), dict(policy=Sponsored.consent, available=True))
            path, _ = self.review(slot)
            self.assertEqual(self.call("GET", path, slot)["status"], "complete")
            self.call("GET", path, "c", status=404)
            self.call("DELETE", path, slot)
        self.assertEqual(self.counts["simulatedCalls"], 4)
        self.call("DELETE", "/v1/device", "a")
        self.call("GET", "/v2/budget", "a", status=401)
        report = self.registry.budget()
        self.assertEqual((report["totalCents"], report["reservedOrSpentMicros"]), (175, 1600000))
        for slot in "bc":
            self.assertFalse(self.call("GET", "/v2/budget", slot)["available"])
            self.call("POST", "/v2/jobs", slot, job(count=1), status=429)
        self.assertEqual(self.counts["simulatedCalls"], 4)

    def test_ambiguous_reply_is_reconciled_without_duplicate_inference(self):
        self.start(interrupt=True)
        self.call("POST", "/v3/invite/claim", body=dict(code="a"*43), status=401)
        for route in ("/v3/credentials", "/v3/funding"):
            self.call("POST", route, "a", {}, status=404)
        for consent in (None, CONSENT):
            self.call("POST", "/v2/jobs", "a", job(count=1), status=403, consent=consent)
        body = job(count=1)
        path = "/v2/jobs/" + body["id"]
        req = self.call("POST", "/v2/jobs", "a", body)["requests"][0]
        payload = upload(req)
        self.call("POST", path + "/evidence", "a", payload, status=503)
        for _ in range(100):
            if self.call("GET", path, "a")["status"] == "complete":
                break
            time.sleep(.01)
        self.assertEqual(self.call("GET", path, "a")["status"], "complete")
        self.call("POST", path + "/evidence", "a", payload, status=409)
        self.assertEqual(self.counts["simulatedCalls"], 1)

    def test_lost_worker_reply_freezes_the_reservation_and_never_retries(self):
        self.start()
        first = self.call("POST", "/v2/jobs", "a", job(count=1))
        path = "/v2/jobs/" + first["id"]
        original = Target.call

        def lose_reply(target, method, route, *args, **kwargs):
            result = original(target, method, route, *args, **kwargs)
            if route.endswith("/evidence"):
                raise OSError("Simulated loss after worker admission")
            return result

        with patch.object(Target, "call", lose_reply):
            self.call("POST", path + "/evidence", "a", upload(first["requests"][0]), status=503)
        for _ in range(200):
            if self.call("GET", path, "a")["status"] == "complete":
                break
            time.sleep(.01)
        for _ in range(2):
            report = self.registry.dispatch_status()
            self.assertTrue(report["pendingDispatch"] and report["meteringHold"])
            self.assertEqual(report["reservedOrSpentMicros"], HOLD)
            self.call("POST", "/v2/jobs", "b", job(count=1), status=503)
        self.call("DELETE", path, "a")
        self.call("DELETE", "/v1/device", "a")
        self.assertEqual(self.counts["simulatedCalls"], 1)

    def test_unmetered_turn_holds_every_worker_but_not_deletion(self):
        def unknown(**_):
            raise RuntimeError("unknown outcome")
        self.start(reviewer=unknown)
        path, _ = self.review("a")
        self.assertTrue(self.registry.budget()["meteringHold"])
        self.call("POST", "/v2/jobs", "b", job(count=1), status=503)
        self.call("GET", path + "/export", "a")
        self.call("DELETE", path, "a")
        self.call("DELETE", "/v1/device", "a")
        self.assertEqual(self.registry.budget()["reservedOrSpentMicros"], HOLD)
        self.assertFalse(self.call("GET", "/v2/budget", "c")["available"])

    def test_only_the_explicit_project_and_three_distinct_workers(self):
        self.start()
        role = self.root / "worker-a"
        vault = (role / "vault").read_bytes()
        binding = digest((role / "bootstrap").read_text())
        envelope = self.root / "prepared/worker-a/trial"
        self.assertNotIn(b"sk-proj-", envelope.read_bytes())
        self.assertNotIn(b"sk-proj-", (self.root / "prepared/gateway/project").read_bytes())
        for slot, expected in (("b", binding), ("a", "0"*64)):
            with self.assertRaises(ValueError):
                project_credential(envelope, vault, slot, expected)
        expired = self.registry.project["expiresAt"]
        _, key = project_credential(envelope, vault, "a", binding, clock=lambda: expired)
        self.assertIsNone(key())
        self.registry.clock = lambda: expired
        self.call("POST", "/v2/jobs", "a", job(count=1), status=429)
        self.assertEqual(self.counts["simulatedCalls"], 0)
        for cents in (None, True, 0, 53, -1, 1.5):
            with self.assertRaises(Error):
                prepare(self.root, self.root / "fake-reference", self.root / "forbidden",
                        project_cents=cents, not_before=expired - 60, expires_at=expired)
        self.assertFalse((self.root / "forbidden").exists())

    def test_removed_or_mismatched_authority_never_switches_payer(self):
        self.start()
        path, _ = self.review("b")
        envelope = self.root / "prepared/worker-b/trial"
        envelope.unlink()
        self.assertFalse(self.call("GET", "/v3/service", "b")["ready"])
        self.call("POST", "/v2/jobs", "b", job(count=1), status=403)
        # Simulate one unreachable project binding. Even a different healthy
        # worker must not be admitted against an incomplete aggregate.
        self.workers["c"].ledger.limits = Sponsored("f"*64)
        self.call("POST", "/v2/jobs", "a", job(count=1), status=503)
        self.call("DELETE", path, "b")
        self.call("DELETE", "/v1/device", "b")
        self.assertEqual(self.counts["simulatedCalls"], 1)

    def test_setup_rejects_shared_vault_and_insecure_reference(self):
        self.start()
        now = int(time.time())
        destination = self.root / "invalid"
        def denied():
            with self.assertRaises(ValueError):
                prepare(self.root, self.root / "fake-reference", destination,
                        project_cents=500, not_before=now, expires_at=now+60)
            self.assertFalse(destination.exists())
        (self.root / "fake-reference").chmod(0o644)
        denied()
        (self.root / "fake-reference").chmod(0o600)
        (self.root / "worker-c/vault").write_bytes((self.root / "worker-b/vault").read_bytes())
        denied()

    def test_restart_preserves_aggregate_and_rejects_policy_changes(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp).resolve()
            with hosted(root) as (_, _, registry, workers):
                project = registry.project
                targets = registry.targets
                ledger = workers["a"].ledger
                with ledger.lock, ledger.db:
                    ledger.db.execute("UPDATE spend SET micros=1320000")
                credentials, policy = ledger.credentials, ledger.limits
            target = targets["a"]
            args = (root / "worker-a/state", "127.0.0.1", target.port, "127.0.0.1", digest(target.bootstrap()))
            with Worker(*args, credentials=credentials, project=policy) as restarted:
                self.assertEqual(restarted.ledger.private_budget()["reservedOrSpentMicros"], 1320000)
            with self.assertRaises(ValueError):
                Worker(*args, credentials=credentials)
            with self.assertRaises(ValueError):
                Worker(*args, credentials=credentials, project=Sponsored("0"*64))
            for changed in (None, project | dict(projectCents=999)):
                with self.assertRaises(ValueError):
                    Registry(root / "gateway", targets, project=changed)
            with closing(sqlite3.connect(root / "worker-a/state/curator.sqlite")) as db, db:
                db.execute("DELETE FROM spend")
            with self.assertRaises(ValueError):
                Worker(*args, credentials=credentials, project=policy)


class ProjectRecovery(unittest.TestCase):
    def root(self):
        return Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()

    def test_complete_snapshot_and_identity_alone_cannot_reopen_project(self):
        for restore in ("older-snapshot", "identity-only", "before-first-settlement-read"):
            with self.subTest(restore=restore):
                self.restore(restore)

    def restore(self, restore):
        root = self.root()

        def simulated(**kw):
            result = final(**kw)
            result["usage"]["usd"] = .40
            return result

        with hosted(root, project_cents=54, reviewer=simulated) as (_, counts, registry, workers):
            project, targets = registry.project, registry.targets
            options = {slot: dict(credentials=w.ledger.credentials, project=w.ledger.limits)
                       for slot, w in workers.items()}
            first, second = (SimulatedPhone().worker_token(registry) for slot in "ab")
            state, snapshot = root / "worker-a/state", root / "snapshot"
            with workers["a"].ledger.lock:
                shutil.copytree(state, snapshot, ignore=shutil.ignore_patterns("owner.lock"))
            body = job(count=1)
            registry.dispatch(targets["a"], "POST", "/v2/jobs", first, body, Sponsored.consent, True)
            route = "/v2/jobs/" + body["id"]
            request = targets["a"].call("GET", route, first)["requests"][0]
            registry.dispatch(targets["a"], "POST", route + "/evidence", first,
                              upload(request), Sponsored.consent, True)
            for _ in range(200):
                if not workers["a"].ledger.private_dispatch_state()["inFlight"]:
                    break
                time.sleep(.01)
            self.assertEqual(targets["a"].call("GET", route, first)["status"], "complete")
            if restore != "before-first-settlement-read":
                self.assertEqual(registry.budget()["reservedOrSpentMicros"], 400000)

        def restart(stack):
            for slot, target in targets.items():
                worker = Worker(root / ("worker-" + slot) / "state", "127.0.0.1", target.port,
                                "127.0.0.1", digest(target.bootstrap()), **options[slot])
                self.assertEqual(worker.pin, target.pin)
                serve(stack, worker)
            return stack.enter_context(closing(Registry(root / "gateway", targets, project=project)))

        if restore != "before-first-settlement-read":
            with ExitStack() as stack:
                original = restart(stack)
                self.assertEqual(original.budget()["reservedOrSpentMicros"], 400000)
                self.assertFalse(original.terms(targets["b"], second)["available"])
        saved = root / "saved"
        state.rename(saved)
        if restore == "identity-only":
            state.mkdir(mode=0o700)
            shutil.copy2(saved / "identity.pem", state / "identity.pem")
            with ExitStack() as stack, self.assertRaises(ValueError):
                restart(stack)
            self.assertFalse((state / "curator.sqlite").exists())
        else:
            snapshot.rename(state)
            for _ in range(2):
                with ExitStack() as stack:
                    restored = restart(stack)
                    report = restored.budget()
                    self.assertGreaterEqual(report["reservedOrSpentMicros"], 400000)
                    self.assertTrue(report["meteringHold"])
                    self.assertFalse(restored.terms(targets["b"], second)["available"])
                    with self.assertRaises(Error) as denied:
                        restored.dispatch(targets["b"], "POST", "/v2/jobs", second,
                                          job(count=1), Sponsored.consent, True)
                    self.assertEqual(denied.exception.code, 503)
        self.assertEqual(counts["simulatedCalls"], 1)

    def test_zero_spend_still_requires_dispatch_continuity(self):
        with hosted(self.root()) as (_, _, registry, workers):
            token = SimulatedPhone().worker_token(registry)
            target = registry.target(token)
            with self.assertRaises(Error):
                target.call("POST", "/v2/jobs", token, job(count=1), Sponsored.consent)
            registry.dispatch(target, "POST", "/v2/jobs", token, job(count=1), Sponsored.consent, True)
            self.assertEqual(registry.budget()["reservedOrSpentMicros"], 0)
            ledger = workers["a"].ledger
            with ledger.lock, ledger.db:
                ledger.db.execute("UPDATE sponsored_project SET checkpoint=authorization")
            self.assertTrue(registry.budget()["meteringHold"])
            self.assertFalse(registry.terms(target, token)["available"])

    def test_malformed_spend_is_never_reinitialized(self):
        for damage in ("DELETE FROM spend", "UPDATE spend SET micros='invalid'", "DROP TABLE spend"):
            with self.subTest(damage=damage):
                root = self.root()
                with closing(database(root)) as db, db:
                    db.execute(damage)
                with private_state(root), self.assertRaises(ValueError):
                    Ledger(root, "https://local.invalid", "fixture", "fixture", time.time, None)
                with closing(sqlite3.connect(root / "curator.sqlite")) as db:
                    if damage.startswith("DROP"):
                        self.assertFalse(db.execute("SELECT 1 FROM sqlite_master WHERE name='spend'").fetchone())
                    else:
                        self.assertFalse(db.execute("SELECT 1 FROM spend WHERE micros=0").fetchone())

    def test_project_rejects_missing_gateway_checkpoint(self):
        root = self.root()
        with hosted(root) as (_, _, registry, _):
            targets, project = registry.targets, registry.project
        with closing(sqlite3.connect(root / "gateway/routes.sqlite")) as db, db:
            db.execute("DELETE FROM project_accounting WHERE slot='a'")
        with self.assertRaises(Error):
            Registry(root / "gateway", targets, project=project)

    def test_interrupted_writes_recover_only_committed_spend(self):
        writer = """
import os, sqlite3, sys
db = sqlite3.connect(sys.argv[1])
db.execute('PRAGMA cache_size=8')
db.execute('BEGIN IMMEDIATE')
db.execute('UPDATE spend SET micros=456000')
db.execute("INSERT INTO devices VALUES('generated', 'local')")
db.execute("INSERT INTO jobs VALUES('generated', 'job', '{}', '{}', 0)")
for part in range(32):
    db.execute("INSERT INTO media VALUES('generated','job','request',?,zeroblob(32768))", (part,))
os._exit(23)
"""
        for sponsored in (False, True):
            with self.subTest(sponsored=sponsored), ExitStack() as stack:
                root = self.root()
                if sponsored:
                    with hosted(root) as (_, _, _, workers):
                        original = workers["a"].ledger
                        credentials, policy = original.credentials, original.limits
                    state = root / "worker-a/state"
                else:
                    state = root
                with closing(database(state, authorization=policy.authorization if sponsored else None)) as db, db:
                    db.execute("UPDATE spend SET micros=120000")
                crash = subprocess.run([sys.executable, "-B", "-c", writer, state / "curator.sqlite"])
                self.assertEqual(crash.returncode, 23)
                self.assertGreater((state / "curator.sqlite-journal").stat().st_size, 512)
                stack.enter_context(private_state(state))
                ledger = stack.enter_context(closing(Ledger(
                    state, "https://local.invalid", "live" if sponsored else "fixture", "fixture", time.time, None,
                    policy if sponsored else None, credentials if sponsored else None)))
                self.assertEqual(ledger.db.execute("SELECT micros FROM spend").fetchall(), [(120000,)])
                self.assertEqual(ledger.db.execute("SELECT count(*) FROM media").fetchone(), (0,))


class IsolatedProfile(unittest.TestCase):
    def test_no_overlap_with_419_or_tester_state(self):
        def plan(cohort):
            base = baseline.build_plan(cohort, "sha256:" + "1"*64, baseline.AUTHORITY, "8.8.8.8",
                                       {slot: slot*64 for slot in SLOTS}, 100, 200)
            return native.build_plan(base, "sha256:" + "2"*64, storage_mode="named-volumes-v1",
                                     ingress_mode=native.CONNECTOR)
        probe, testers = plan("synthetic"), plan("testers")
        self.assertEqual(probe["compose"]["name"], "photo-curator-synthetic-v2")
        self.assertEqual(probe["baseline"]["hostIngressPort"], 18746)
        self.assertEqual(len(probe["compose"]["networks"]), 6)
        self.assertNotIn("172.29.", json.dumps(probe))
        self.assertNotIn("18743", str(probe["baseline"]["hostIngressPort"]))
        self.assertNotIn("projectFile", probe["baseline"]["configs"]["gateway"])
        self.assertIn("projectFile", testers["baseline"]["configs"]["gateway"])
        for config in (probe, testers):
            native.validate(config)
        for kind in ("networks", "volumes"):
            def names(config):
                return {config["compose"]["name"] + "_" + name for name in config["compose"][kind]}
            self.assertFalse(names(probe) & names(testers))
        for field, legacy in (("name", "photo-curator-synthetic"), ("networks", testers["compose"]["networks"])):
            changed = json.loads(json.dumps(probe))
            changed["compose"][field] = legacy
            with self.assertRaises(ValueError):
                native.validate(changed)
