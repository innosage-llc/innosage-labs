"""Approval/plan controls only; no real network, invites or provider keys."""
from contextlib import redirect_stdout
from io import StringIO
import json
import sys
import unittest
from unittest.mock import patch

from fixtures import hosted_live_probe as probe


class HostedProbe(unittest.TestCase):
    def test_default_plan_never_claims_or_reads_approval(self):
        with (patch.object(sys, "argv", ["probe"]), patch.object(probe, "HostedClient") as client,
              patch.object(probe, "private_bytes") as read, patch.object(probe, "source_revision") as source,
              redirect_stdout(StringIO()) as stream):
            probe.main()
        client.assert_not_called(); read.assert_not_called(); source.assert_not_called()
        self.assertEqual(json.loads(stream.getvalue())["status"], "plan-only")
        self.assertEqual(probe.DATA["reviewAndLifetimeCents"], 110)

    def test_requires_separate_current_approval_and_verified_synthetic_deployment(self):
        revision = "a" * 40
        deployment = dict(origin=probe.ORIGIN, revision=revision, syntheticOnly=True,
                          syntheticSlotCents=110, reviewedMain=True, tenantIsolationVerified=True,
                          tlsVerified=True, proxyPrivacyVerified=True, providerStandardPricingVerified=True,
                          separateFromTesterSlots=True, noRealTesterInActiveSyntheticGateway=True,
                          recoveryAndLimitsVerified=True, syntheticSlot="synthetic-qualification",
                          syntheticInviteSHA256="c"*64, syntheticInventorySHA256="d"*64,
                          gatewayConfigSHA256="e"*64)
        def attempt(d, changes=None, *, now=10, invite="c"*64):
            raw = json.dumps(d).encode()
            approval = dict(approvedPaidSynthetic=True, ownerDecision="fixture only",
                            deploymentSHA256=probe.digest(raw), origin=probe.ORIGIN, revision=revision,
                            maxCents=110, funding="trial", syntheticOnly=True, expires=20,
                            syntheticSlot=d["syntheticSlot"], syntheticInviteSHA256=d["syntheticInviteSHA256"],
                            gatewayConfigSHA256=d["gatewayConfigSHA256"])
            approval.update(changes or {})
            probe.authorize(json.dumps(approval).encode(), raw, revision, invite, now=now)
        attempt(deployment)
        for key in ("reviewedMain", "tenantIsolationVerified", "tlsVerified", "proxyPrivacyVerified",
                    "providerStandardPricingVerified", "separateFromTesterSlots", "noRealTesterInActiveSyntheticGateway",
                    "recoveryAndLimitsVerified"):
            with self.subTest(key=key), self.assertRaises(ValueError):
                attempt(deployment | {key: False})
        for bad in ({"approvedPaidSynthetic": False}, {"maxCents": 111}, {"maxCents": 110.0},
                    {"funding": "byok"}, {"syntheticOnly": False}, {"deploymentSHA256": "x"},
                    {"origin": "https://example.invalid"}, {"revision": "b"*40}, {"syntheticSlot": "synthetic-other-slot"},
                    {"syntheticInviteSHA256": "f"*64}, {"gatewayConfigSHA256": "f"*64}):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                attempt(deployment, bad)
        with self.assertRaises(ValueError):
            attempt(deployment, now=21)
        with self.assertRaises(ValueError):
            attempt(deployment, invite="f"*64)  # a different valid-shaped invite's digest
        with self.assertRaises(ValueError):
            attempt(deployment | {"syntheticSlot": "real-tester-slot"})

    def test_paid_execution_without_explicit_gate_does_not_connect(self):
        with patch.object(sys, "argv", ["probe", "--execute"]), patch.object(probe, "HostedClient") as client:
            with self.assertRaises(ValueError):
                probe.main()
        client.assert_not_called()
