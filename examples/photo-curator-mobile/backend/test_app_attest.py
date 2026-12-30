"""Offline DeviceCheck wire and concurrency checks with ephemeral synthetic signers."""
import base64
import cbor2
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import datetime, timedelta, timezone
from hashlib import sha256
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec

from backend.app_attest import AppAttest, CBOR, NONCE, client_hash
from backend.hosted import Registry, Target, digest
from backend.protocol import Error
from fixtures.hosted import POLICY, SimulatedPhone, SimulatorProof, hosted


def cbor(value):
    def header(tag, count):
        if count < 24:
            return bytes([tag * 32 + count])
        if count <= 255:
            return bytes([tag * 32 + 24, count])
        return bytes([tag * 32 + 25]) + count.to_bytes(2, "big")
    if type(value) is int:
        return header(0, value) if value >= 0 else header(1, -1 - value)
    if type(value) is bytes:
        return header(2, len(value)) + value
    if type(value) is str:
        return header(3, len(value)) + value.encode()
    if type(value) is list:
        return header(4, len(value)) + b"".join(map(cbor, value))
    return header(5, len(value)) + b"".join(cbor(k) + cbor(v) for k, v in value.items())


def cert(subject, key, issuer=None, signer=None, nonce=None, *, ca=True, expired=False):
    name = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, subject)])
    now = datetime.now(timezone.utc)
    builder = (x509.CertificateBuilder().public_key(key.public_key()).serial_number(x509.random_serial_number())
               .subject_name(name).issuer_name(issuer.subject if issuer else name)
               .not_valid_before(now - timedelta(hours=1)).not_valid_after(now + timedelta(minutes=-1 if expired else 10))
               .add_extension(x509.BasicConstraints(ca, None), True)
               .add_extension(x509.KeyUsage(not ca, False, False, False, False, ca, ca, False, False), True))
    if nonce is not None:
        builder = builder.add_extension(x509.UnrecognizedExtension(NONCE, b"\x30\x24\xa1\x22\x04\x20" + nonce), False)
    return builder.sign(signer or key, hashes.SHA256())


def encoded(obj):
    return base64.b64encode(cbor(obj)).decode()


class AppleEvidence(unittest.TestCase):
    def setUp(self):
        self.phone = SimulatedPhone()
        self.request = client_hash("register", self.phone.key, "test")
        self.verifier = AppAttest(POLICY)
        self.ca = ec.generate_private_key(ec.SECP384R1())
        self.verifier.root = cert("Test root", self.ca)
        self.signer = ec.generate_private_key(ec.SECP256R1())
        self.properties = {"apple_validation_category_01": bytes.fromhex("02000000"), "apple_bundle_version_01": "1"}

    def attestation(self, *, properties=None, rp=None, aaguid=None, counter=0, ca=True, expired=False,
                    point=None, flags=0xc0, wire=None):
        issuer = cert("Intermediate", self.signer, self.verifier.root, self.ca, ca=ca)
        point = point or self.phone.point
        auth = ((rp or self.verifier.rp) + bytes([flags]) + counter.to_bytes(4, "big")
                + (aaguid or b"appattest" + bytes(7)) + b"\x00\x20" + sha256(point).digest()
                + cbor({1: 2, 3: -7, -1: 1, -2: point[1:33], -3: point[33:]})
                + (wire if wire is not None else cbor(self.properties if properties is None else properties)))
        leaf = cert("Credential", self.phone.private, issuer, self.signer,
                    sha256(auth + self.request).digest(), ca=False, expired=expired)
        chain = [item.public_bytes(serialization.Encoding.DER) for item in (leaf, issuer)]
        return encoded(dict(fmt="apple-appattest", attStmt=dict(x5c=chain, receipt=b"test"), authData=auth))

    def assertion(self, extensions, flags=0x80):
        auth = self.verifier.rp + bytes([flags]) + (3).to_bytes(4, "big") + cbor(extensions)
        signature = self.phone.private.sign(auth + self.request, ec.ECDSA(hashes.SHA256()))
        return encoded(dict(authenticatorData=auth, signature=signature))

    def test_complete_proof_and_strict_trust_anchor(self):
        evidence = self.attestation()
        point = self.verifier.attest(self.phone.key, evidence, self.request)
        self.assertEqual(point, self.phone.point)
        with self.assertRaises(Error):
            AppAttest(POLICY).attest(self.phone.key, evidence, self.request)
        with self.assertRaises(Error):
            self.verifier.attest(self.phone.key, evidence, bytes(32))
        with self.assertRaises(Error):
            self.verifier.attest(SimulatedPhone().key, evidence, self.request)
        for change in (dict(ca=False), dict(expired=True), dict(counter=1), dict(flags=0x80), dict(flags=0x41),
                       dict(rp=bytes(32)), dict(aaguid=b"appattestdevelop"), dict(point=SimulatedPhone().point)):
            with self.subTest(change=change.keys()), self.assertRaises(Error):
                self.verifier.attest(self.phone.key, self.attestation(**change), self.request)

    def test_validation_guide_layout_with_synthetic_testflight_identity(self):
        # Fixed bytes, independent of the fixture serializer, derived from Apple's
        # Attestation Object Validation Guide. No reference credentials are trusted.
        prefix = bytes.fromhex(
            "a2776170706c655f62756e646c655f76657273696f6e5f30316131"
            "781c6170706c655f76616c69646174696f6e5f63617465676f72795f3031")
        wire = prefix + bytes.fromhex("4402000000")
        self.assertEqual(cbor2.loads(wire), self.properties)
        proof = self.attestation(flags=0x40, wire=wire)
        self.assertEqual(self.verifier.attest(self.phone.key, proof, self.request), self.phone.point)
        for invalid in (prefix + bytes.fromhex("4401000000"), prefix + bytes.fromhex("4400000002"),
                        prefix + b"\x41\x02", prefix + b"\x02", wire + b"\xa0",
                        b"\xa3" + wire[1:] + wire[27:], cbor2.dumps(dict(validationCategory=2, bundleVersion="1")),
                        cbor2.dumps(self.properties | dict(apple_bundle_version_01="1.0")),
                        cbor2.dumps(self.properties | dict(apple_validation_category_01=b"\x04\0\0\0"))):
            with self.subTest(length=len(invalid)), self.assertRaises(Error):
                self.verifier.attest(self.phone.key, self.attestation(flags=0x40, wire=invalid), self.request)

    def test_distribution_version_and_assertion_binding(self):
        correct = dict(validationCategory=2, bundleVersion="1")
        self.assertEqual(self.verifier.assertion(self.phone.point, self.assertion(correct), self.request), 3)
        with self.assertRaises(Error):
            self.verifier.assertion(self.phone.point, self.assertion(self.properties), self.request)
        with self.assertRaises(Error):
            self.verifier.assertion(self.phone.point, self.assertion(correct | dict(validationCategory=b"\2\0\0\0")), self.request)
        for bad in ({}, dict(validationCategory=2), dict(bundleVersion="1"), correct | dict(bundleVersion=1),
                    correct | dict(bundleVersion="10"), correct | dict(validationCategory=4),
                    self.properties | dict(validationCategory=1, bundleVersion="1")):
            with self.subTest(bad=bad), self.assertRaises(Error):
                self.verifier.attest(self.phone.key, self.attestation(properties=bad), self.request)
            with self.assertRaises(Error):
                self.verifier.assertion(self.phone.point, self.assertion(bad), self.request)
        for message, flags in ((self.request, 0), (self.request, 0x40), (self.request, 0xc0), (bytes(32), 0x80)):
            with self.assertRaises(Error):
                self.verifier.assertion(self.phone.point, self.assertion(correct, flags), message)

    def test_malformed_and_ambiguous_cbor(self):
        for invalid in (b"", b"\xa2\x01\x01\x01\x02", b"\xa0\x00", b"\xbf\xff", b"\xa1\x81\x01\x01",
                        b"\xa1\x01\xfb", b"\xa1\x01\x7a\xff\xff\xff\xff", b"\x81" * 9):
            with self.assertRaises(Error):
                CBOR(invalid).finish()
        with self.assertRaises(Error):
            self.verifier.attest(self.phone.key, "not base64", self.request)


class InstallationAccess(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        _, self.counts, self.gateway, self.workers = self.enterContext(hosted(self.root))
        self.phone = SimulatedPhone()

    def registration(self, phone):
        return phone.registration(self.gateway.challenge(phone.key)["challenge"])

    def signed(self, phone):
        challenge = self.gateway.challenge(phone.key)["challenge"]
        args = ("GET", "/v2/budget", digest(""), "")
        return (phone.key, challenge, phone.assertion(challenge, *args), *args)

    def test_replay_failed_proof_and_restart_do_not_create_a_route(self):
        registry = self.gateway
        registration = self.registration(self.phone)
        with self.assertRaises(Error):
            registry.register(**(registration | {"attestation": self.registration(SimulatedPhone())["attestation"]}))
        with self.assertRaises(Error):
            registry.register(**registration)
        with patch("backend.hosted.time.monotonic", return_value=1):
            stale = self.registration(self.phone)
        with self.assertRaises(Error):
            registry.register(**stale)
        self.assertEqual(registry.db.execute("SELECT count(*) FROM installations").fetchone(), (0,))
        registry.register(**self.registration(self.phone))
        args = self.signed(self.phone)
        with self.assertRaises(Error):
            registry.authenticate(*args[:4], "/v3/service", *args[5:])
        with self.assertRaises(Error):
            registry.authenticate(*args)
        target, token = registry.authenticate(*self.signed(self.phone))
        self.assertNotEqual(token, self.phone.key)
        self.assertEqual(target, registry.targets["a"])
        unused = self.signed(self.phone)
        # Restart the registry independently of the running loopback fixture.
        state = self.root / "restart"
        state.mkdir(mode=0o700)
        routes = state / "routes.sqlite"
        routes.touch(mode=0o600)
        with closing(sqlite3.connect(routes)) as db:
            registry.db.backup(db)
        with closing(Registry(state, registry.targets, project=registry.project)) as resumed:
            resumed.attest = SimulatorProof()
            self.gateway = resumed
            with self.assertRaises(Error):
                resumed.authenticate(*unused)
            self.phone.counter = 0
            with self.assertRaises(Error):
                resumed.authenticate(*self.signed(self.phone))
            self.phone.counter = 4
            self.assertEqual(resumed.authenticate(*self.signed(self.phone)), (target, token))
            self.assertEqual(resumed.revoke("a"), {"revoked": True})
            self.assertEqual(resumed.revoke("a"), {"revoked": True})
            with self.assertRaises(Error):
                resumed.register(**self.registration(self.phone))
            with self.assertRaises(Error):
                resumed.authenticate(*self.signed(self.phone))
            with self.assertRaises(Error):
                target.call("GET", "/v2/budget", token)
        self.assertEqual(self.counts["simulatedCalls"], 0)

    def test_reconciliation_serializes_with_a_late_or_lost_registration(self):
        def register(payload):
            try:
                return self.gateway.register(**payload)
            except Error as error:
                return error.code
        def reconcile(payload):
            return self.gateway.reconcile(payload["key"], payload["challenge"])

        cancelled = self.registration(self.phone)
        self.assertEqual(reconcile(cancelled), {"registered": False})
        self.assertEqual(register(cancelled), 401)
        late = self.registration(self.phone)
        with ThreadPoolExecutor(2) as pool:
            pending = pool.submit(register, late)
            negative = pool.submit(reconcile, late)
            observed = negative.result()
            self.assertEqual(observed, {"registered": pending.result() == {"registered": True}})
        if not observed["registered"]:
            late = self.registration(self.phone)
            self.assertEqual(register(late), {"registered": True})
        self.assertEqual(reconcile(late), {"registered": True})
        self.gateway.revoke("a")
        self.assertEqual(reconcile(late), {"registered": True})
        self.assertEqual(self.gateway.db.execute("SELECT sum(consumed) FROM slots").fetchone(), (1,))
        self.assertEqual(self.counts["simulatedCalls"], 0)

    def test_revocation_survives_pre_activation_and_a_lost_reply(self):
        for slot, activate in (("a", False), ("b", True)):
            phone = SimulatedPhone()
            self.gateway.register(**self.registration(phone))
            pending = self.signed(phone)
            if activate:
                self.gateway.authenticate(*self.signed(phone))
            send = Target.call

            def lose_reply(*args):
                send(*args)
                raise Error(503)

            with patch.object(Target, "call", lose_reply), self.assertRaises(Error):
                self.gateway.revoke(slot)
            with self.assertRaises(Error):
                self.gateway.authenticate(*pending)
            self.assertEqual(self.gateway.revoke(slot), {"revoked": True})
            with self.assertRaises(Error):
                self.gateway.authenticate(*self.signed(phone))
            target = self.gateway.targets[slot]
            owner = digest(self.gateway._worker_token(target.bootstrap(), phone.key))
            with self.assertRaises(Error):
                target.call("POST", "/internal/activate", target.bootstrap(), {"owner": owner})
        self.assertEqual(self.counts["simulatedCalls"], 0)

    def test_concurrent_registration_and_ambiguous_worker_activation(self):
        registry = self.gateway
        def register(payload):
            try:
                return registry.register(**payload)
            except Error as error:
                return error.code
        with ThreadPoolExecutor(6) as pool:
            same = list(pool.map(register, [self.registration(self.phone) for _ in range(6)]))
            self.assertEqual(same.count({"registered": True}), 1)
            self.assertEqual(same.count(401), 5)
            distinct = list(pool.map(register, [self.registration(SimulatedPhone()) for _ in range(6)]))
            self.assertEqual(distinct.count(429), 4)
        self.assertEqual(registry.db.execute("SELECT count(DISTINCT point) FROM installations").fetchone(), (3,))
        activate = Target.call

        def lost(*args):
            activate(*args)
            raise Error(503)

        with patch.object(Target, "call", lost), self.assertRaises(Error):
            registry.authenticate(*self.signed(self.phone))
        signed = self.signed(self.phone)
        def authenticate(_):
            try:
                return registry.authenticate(*signed)[0]
            except Error as error:
                return error.code
        with ThreadPoolExecutor(4) as pool:
            results = list(pool.map(authenticate, range(4)))
        self.assertEqual(results.count(registry.targets["a"]), 1)
        self.assertEqual(results.count(401), 3)
        self.assertEqual(self.counts["simulatedCalls"], 0)
