"""Approval/plan controls only; no real network, invites or provider keys."""
from contextlib import redirect_stdout
from io import StringIO
import json
import sys
import unittest
from unittest.mock import patch

from fixtures import hosted_live_probe as probe


def network_fixture(cohort="synthetic", mode="compose-netns-controller-v1"):
    # Invented private artifact digests: never use as a live receipt.
    relays = ("relay-a",) if cohort == "synthetic" else ("relay-a", "relay-b", "relay-c")
    token = lambda label: probe.digest((cohort + ":" + label).encode())
    connector = ("ingress-connector",) if mode == "compose-netns-controller-v1" else ()
    return dict(mode=mode, profile="synthetic-v2" if cohort == "synthetic" else "testers", planSHA256=token("plan"),
                observedRoute=probe.required_route(cohort), priorRouteQuiesced=True, endToEndVerified=True,
                ingressMode="loopback-connector-v1" if connector else "direct-internal-v1",
                ingressReadbackSHA256=token("ingress"),ingressSourceVerified=True,loopbackPublicationVerified=True,
                policyImageDigest="sha256:" + "9"*64 if mode == "compose-netns-controller-v1" else None,
                namespaceReceipts={k:token(k) for k in ("gateway","worker-a","worker-b","worker-c",*relays,*connector)},
                relayRefreshReceipts={k:token("refresh:" + k) for k in relays},
                independentReadbackVerified=True,freshStartGatesVerified=True,providerExpiryVerified=True)


class HostedProbe(unittest.TestCase):
    def test_separate_profile_must_match_exact_cohort(self):
        for cohort in ("synthetic", "testers"):
            receipt = network_fixture(cohort)
            probe.network_control(receipt, cohort)
            for old in ("synthetic", "synthetic-v2" if cohort == "testers" else "testers"):
                with self.assertRaises(ValueError):
                    probe.network_control(receipt | dict(profile=old), cohort)

    def test_exclusive_mac_forward_must_match_the_single_approved_cohort(self):
        for cohort, target, other in (("synthetic", 18746, 18744), ("testers", 18744, 18746)):
            receipt = network_fixture(cohort)
            route = receipt["observedRoute"]
            self.assertEqual(route["upstream"], f"127.0.0.1:{target}")
            self.assertEqual(route["forwardedHost"], "photo-curator-staging.innosage.co:8443")
            for change in ({"upstream": "127.0.0.1:18743"}, {"upstream": "127.0.0.1:18745"},
                           {"upstream": f"127.0.0.1:{other}"}, {"exclusive": False}, {"exclusive": 1},
                           {"vpsUpstreams": [{"peer": "127.0.0.1", "privateTCP": 18745}]},
                           {"vpsUpstreams": route["vpsUpstreams"] * 2}, {"redirects": ["elsewhere"]},
                           {"fallbacks": ["127.0.0.1:18743"]}, {"forwardedHost": probe.HOSTNAME}):
                with self.assertRaises(ValueError):
                    probe.network_control(receipt | dict(observedRoute=route | change), cohort)
            for key in ("endToEndVerified", "priorRouteQuiesced"):
                with self.assertRaises(ValueError):
                    probe.network_control(receipt | {key: False}, cohort)

    def test_default_plan_never_claims_or_reads_approval(self):
        with (patch.object(sys, "argv", ["probe"]), patch.object(probe, "HostedClient") as client,
              patch.object(probe, "private_bytes") as read, patch.object(probe, "source_revision") as source,
              redirect_stdout(StringIO()) as stream):
            probe.main()
        client.assert_not_called(); read.assert_not_called(); source.assert_not_called()
        self.assertEqual(json.loads(stream.getvalue())["status"], "plan-only")
        self.assertEqual(probe.DATA["reviewAndLifetimeCents"], 110)
        self.assertEqual([r["kind"] for r in probe.SELECTION], ["photo"] * 6)
        self.assertEqual(len({r["id"] for r in probe.SELECTION}),6)
        with self.assertRaises(ValueError):
            probe.six_stills(probe.SELECTION[:5])

    def test_requires_separate_current_approval_and_verified_synthetic_deployment(self):
        revision = "a" * 40
        inventory = dict(authority=probe.HOST, workerBindingSHA256="f"*64,observedAt=8,
                         slots={slot: dict(inviteSHA256=dig*64, consumed=False, expires=1225,
                                           hasRecordedRouteToken=False)
                                for slot,dig in zip("abc","cde")})
        readback = dict(gatewayConfigSHA256="e"*64, gatewayInstance="synthetic-instance",
                        workerBindingSHA256="f"*64, revision=revision, origin=probe.ORIGIN, active=True,
                        cohort="synthetic-only", realTesterCount=0, observedAt=8, imageDigest="sha256:"+"1"*64,
                        linuxConfinementVerified=True, workerNamespacePolicyVerified=True, ipEgressVerified=True,
                        fundedSlots=["a"],inertSlots=["b","c"],networkControl=network_fixture(),
                        syntheticSlotLabels=dict(a="synthetic-qualification", b="synthetic-spare-b", c="synthetic-spare-c"))
        deployment = dict(origin=probe.ORIGIN, revision=revision, syntheticOnly=True,
                          syntheticSlotCents=110, reviewedMain=True, tenantIsolationVerified=True,
                          tlsVerified=True, proxyPrivacyVerified=True, providerStandardPricingVerified=True,
                          separateFromTesterSlots=True, noRealTesterInActiveSyntheticGateway=True,
                          recoveryAndLimitsVerified=True, linuxConfinementVerified=True,
                          workerNamespacePolicyVerified=True, ipEgressVerified=True, fundedSlots=["a"],
                          inertSlots=["b","c"],syntheticSlot="synthetic-qualification",
                          syntheticSlotAlias="a", syntheticInviteSHA256="c"*64, gatewayConfigSHA256="e"*64,
                          gatewayInstance="synthetic-instance", workerBindingSHA256="f"*64,networkControl=network_fixture())
        def attempt(d, changes=None, *, now=10, invite="c"*64, inv=inventory, g=readback):
            i_raw, g_raw = json.dumps(inv).encode(), json.dumps(g).encode()
            d = d | {"syntheticInventorySHA256":probe.digest(i_raw), "gatewayReadbackSHA256":probe.digest(g_raw)}
            raw = json.dumps(d).encode()
            approval = dict(approvedPaidSynthetic=True, ownerDecision="fixture only",
                            deploymentSHA256=probe.digest(raw), origin=probe.ORIGIN, revision=revision,
                            maxCents=110, funding="trial", syntheticOnly=True, expires=1210,
                            syntheticSlot=d["syntheticSlot"], syntheticInviteSHA256=d["syntheticInviteSHA256"],
                            syntheticSlotAlias=d["syntheticSlotAlias"], gatewayConfigSHA256=d["gatewayConfigSHA256"],
                            gatewayInstance=d["gatewayInstance"])
            approval.update(changes or {})
            probe.authorize(json.dumps(approval).encode(), raw, i_raw, g_raw, revision, invite, now=now)
        attempt(deployment)
        old = network_fixture(mode="native-host-nsenter-v1")
        attempt(deployment|{"networkControl":old},g=readback|{"networkControl":old})
        for bad in (network_fixture()|{"policyImageDigest":None},
                    network_fixture()|{"independentReadbackVerified":False},
                    network_fixture()|{"freshStartGatesVerified":False},
                    network_fixture()|{"providerExpiryVerified":False},
                    network_fixture()|{"loopbackPublicationVerified":False},
                    network_fixture()|{"ingressSourceVerified":False},
                    network_fixture()|{"namespaceReceipts":{}},
                    network_fixture()|{"relayRefreshReceipts":{}}):
            with self.assertRaises(ValueError):
                attempt(deployment|{"networkControl":bad})
        with self.assertRaises(ValueError):
            attempt(deployment,g=readback|{"networkControl":network_fixture("testers")})
        for key in ("reviewedMain", "tenantIsolationVerified", "tlsVerified", "proxyPrivacyVerified",
                    "providerStandardPricingVerified", "separateFromTesterSlots", "noRealTesterInActiveSyntheticGateway",
                    "recoveryAndLimitsVerified", "linuxConfinementVerified", "workerNamespacePolicyVerified",
                    "ipEgressVerified"):
            with self.subTest(key=key), self.assertRaises(ValueError):
                attempt(deployment | {key: False})
        for bad in ({"approvedPaidSynthetic": False}, {"maxCents": 111}, {"maxCents": 110.0},
                    {"funding": "byok"}, {"syntheticOnly": False}, {"deploymentSHA256": "x"},
                    {"origin": "https://example.invalid"}, {"revision": "b"*40}, {"syntheticSlot": "synthetic-other-slot"},
                    {"syntheticInviteSHA256": "f"*64}, {"gatewayConfigSHA256": "f"*64}):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                attempt(deployment, bad)
        for bad in ({"realTesterCount": 1}, {"observedAt": -1000}, {"active": False},
                    {"revision": "b"*40}, {"cohort": "real-testers"},
                    {"linuxConfinementVerified":False},{"workerNamespacePolicyVerified":False},{"ipEgressVerified":False}):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                attempt(deployment, g=readback|bad)
        i_bad = inventory | {"slots": inventory["slots"] | {"a": inventory["slots"]["a"]|{"consumed":True}}}
        with self.assertRaises(ValueError):
            attempt(deployment, inv=i_bad)
        with self.assertRaises(ValueError):
            attempt(deployment, inv=inventory|{"observedAt":-1000})
        with self.assertRaises(ValueError):
            attempt(deployment, now=1211)
        with self.assertRaises(ValueError):
            attempt(deployment, invite="f"*64)  # a different valid-shaped invite's digest
        with self.assertRaises(ValueError):
            attempt(deployment | {"syntheticSlot": "real-tester-slot"})
        # Internally consistent metadata for a real-shaped spare invite must
        # still be refused: only alias a is funded and deliverable.
        changed = deployment|{"syntheticSlot":"synthetic-spare-b","syntheticSlotAlias":"b","syntheticInviteSHA256":"d"*64}
        with self.assertRaises(ValueError):
            attempt(changed,invite="d"*64)
        for field,value in (("fundedSlots",["a","b"]),("inertSlots",["c"])):
            with self.assertRaises(ValueError):
                attempt(deployment,g=readback|{field:value})
            with self.assertRaises(ValueError):
                attempt(deployment|{field:value})

    def test_paid_execution_without_explicit_gate_does_not_connect(self):
        with patch.object(sys, "argv", ["probe", "--execute"]), patch.object(probe, "HostedClient") as client:
            with self.assertRaises(ValueError):
                probe.main()
        client.assert_not_called()


    def test_expired_consent_never_opens_network(self):
        client = probe.HostedClient(1)
        with patch.object(probe.http.client, "HTTPSConnection") as net:
            with self.assertRaises(ValueError):
                client.call("POST", "/v2/jobs", {}, paid=True)
            with self.assertRaises(ValueError):
                client.claim("a"*43)
            net.assert_not_called()


    def test_expiry_during_tls_handshake_no_paid_http_request(self):
        client = probe.HostedClient(100)
        with patch.object(probe.time,"time",side_effect=[99,101]), patch.object(probe.http.client,"HTTPSConnection") as net:
            with self.assertRaises(ValueError):
                client.call("POST","/v2/jobs",{},paid=True)
            self.assertEqual(net.call_args.args, ("photo-curator-staging.innosage.co",))
            self.assertEqual(net.call_args.kwargs["port"], 8443)
            net.return_value.connect.assert_called_once()
            net.return_value.request.assert_not_called()
            net.return_value.close.assert_called_once()
