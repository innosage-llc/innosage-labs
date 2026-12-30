"""Managed beta uses synthetic leases only. No network or external credentials."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from cryptography.fernet import Fernet
from backend.credentials import CredentialManager
from backend.hosted_worker import trial_credential
from backend.protocol import Error

SYNTH = "sk-synthetic-proof-only"
BIND = "a" * 64


class ManagedOnly(unittest.TestCase):
    def test_lease_matches_one_worker_one_model_time_and_limit(self):
        with TemporaryDirectory() as root:
            p = Path(root) / "lease"
            good = dict(schema="managed-probe-v2", cohort="synthetic", slot="a", workerBinding=BIND,
                        provider="OpenAI", model="gpt-6-luna", effort="medium", maxCents=110,
                        maxReviews=1, maxTurns=2, notBefore=100, expiresAt=300, projectKey=SYNTH)
            def read(cohort="synthetic", slot="a", when=200):
                return trial_credential(p, cohort=cohort, slot=slot, binding=BIND, clock=lambda:when)
            for change in ({}, {"workerBinding":"b"*64},{"maxTurns":3},{"maxReviews":True},{"maxCents":111},
                           {"notBefore":201},{"expiresAt":200},{"expiresAt":86501},{"model":"different"},
                           {"effort":"high"},{"extra":True},{"slot":"c"},{"cohort":"testers"}):
                p.write_text(json.dumps(good|change)); p.chmod(0o600)
                self.assertEqual(read(),None if change else SYNTH)
            p.write_text(json.dumps(good))
            self.assertEqual(read(when=100),SYNTH)
            self.assertIsNone(read(when=300))
            self.assertIsNone(read(slot="b"))
            self.assertIsNone(read(cohort="testers"))
            p.write_text(json.dumps(good|{"cohort":"testers","slot":"b"}))
            self.assertIsNone(read(cohort="testers",slot="b"))
            p.write_text(json.dumps(good|{"schema":"managed-trial-v1"}))
            self.assertIsNone(read())
            p.chmod(0o644)
            self.assertIsNone(read(cohort="testers",slot="b"))
            p.chmod(0o600); p.write_text(SYNTH)
            self.assertIsNone(read())
            p.unlink()
            self.assertIsNone(read())

    def test_legacy_personal_vault_retires_without_silent_operator_funding(self):
        with TemporaryDirectory() as root:
            state=Path(root)
            vault=Fernet.generate_key()
            prior=CredentialManager(state, vault, default_funding="trial")
            prior.set_key(SYNTH)
            getter=lambda: self.fail("operator funding cannot be used as fallback")
            managed=CredentialManager(state,vault,default_funding="trial",operator_key=getter,allow_byok=False)
            self.assertEqual(managed.status(),dict(funding="disabled",ready=False,supportsBYOK=False,provider="OpenAI"))
            managed.initialize()
            record=json.loads(Fernet(vault).decrypt(managed.path.read_bytes()))
            self.assertEqual(record,dict(default="trial",funding="disabled",key=None))
            with self.assertRaises(Error): managed.set_key(SYNTH)
            with self.assertRaises(Error): managed.restore("trial")
            managed.reload()
            self.assertFalse(managed.status()["ready"])
