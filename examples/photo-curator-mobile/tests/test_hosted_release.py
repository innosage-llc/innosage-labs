"""Invented hosted release records only. No Apple, live provider or actual deployment."""
from datetime import datetime, timedelta, timezone
import json
import unittest

from fixtures.hosted_live_probe import qualification_context
from scripts.first_build import Hold
from scripts.hosted_release import ORIGIN, app_origin, fields, sha, verify, action_timing


def raw(data):
    return json.dumps(data, sort_keys=True).encode()


def candidate(roster=None):
    now = datetime.now(timezone.utc)
    expires = int((now + timedelta(hours=1)).timestamp())
    roster = roster or ["tester-a","tester-b","tester-c"]
    inv = dict(authority="photo-curator-staging.innosage.co", workerBindingSHA256="d"*64,
               slots={slot: dict(inviteSHA256=ch*64, consumed=False, expires=expires,
                                 hasRegisteredDevice=False) for slot,ch in zip("abc","abc")})
    dep = dict(origin=ORIGIN, revision="a"*40, imageDigest="sha256:"+"b"*64,
               workerBindingSHA256="d"*64, cohort="approved-internal-testers", gatewayInstance="testers-fixture",
               slotAccountIDs=dict(zip("abc",roster)), active=True, reviewedMain=True, tenantIsolationVerified=True,
               tlsVerified=True, proxyPrivacyVerified=True, linuxConfinementVerified=True,
               providerStandardPricingVerified=True, recoveryAndLimitsVerified=True, noSyntheticStateReused=True)
    synthetic_deployment = dict(syntheticSlot="synthetic-review-fixture", syntheticSlotAlias="a",
                                gatewayInstance="synthetic-fixture", workerBindingSHA256="e"*64,
                                gatewayConfigSHA256="f"*64)
    gateway_readback = dict(imageDigest=dep["imageDigest"], syntheticSlotLabels=dict(a="synthetic-review-fixture"))
    # Use actual paid runner's emitted context, not a hand-built similarly named receipt.
    live = qualification_context(raw({"fixture": True}), raw(synthetic_deployment),
                                 raw({"fixture": "inventory"}), raw(gateway_readback), dep["revision"])
    live.update(status="passed-transport-and-user-override",
                mode="live", model="gpt-6-luna", effort="medium", reviewed=6, fixtureCriterionMatchedAll=True,
                fixtureCriterionMatches=2, scope="one synthetic review; no retries",
                originalUploads=0, audioBytes=0, clientBytes=100, serverBytes=100, humanOverride=True,
                exportedDecisions=True, syntheticOriginalsUnchanged=True, testJobDeleted=True,testPairRevoked=True,
                physicalDevice=False, actualUsage={"usd":.01,"input":100,"output":12}, remainingCents=109)
    a = dict(hostedOrigin=ORIGIN, testerAccounts=roster, revision=dep["revision"],
             hostedDeploymentSHA256=sha(raw(dep)), hostedInventorySHA256=sha(raw(inv)),
             hostedSyntheticProofSHA256=sha(raw(live)))
    p = dict(approved=a, hostedCurrentVerified=True, hostedCurrentInventorySHA256=sha(raw(inv)),
             hostedObservedAt=now.isoformat().replace("+00:00","Z"))
    return p, dep, inv, live


class HostedRelease(unittest.TestCase):
    def test_app_origin_never_downgrades(self):
        app_origin({}, {})
        app_origin({"PhotoCuratorHostedOrigin": ORIGIN}, {"hostedOrigin": ORIGIN})
        for info,a in (({}, {"hostedOrigin":ORIGIN}), ({"PhotoCuratorHostedOrigin":ORIGIN}, {}),
                       ({"PhotoCuratorHostedOrigin":"https://other.invalid"},{"hostedOrigin":ORIGIN})):
            with self.assertRaises(Hold):
                app_origin(info,a)

    def test_real_hosted_proof_per_stage_and_exact_roster(self):
        p,d,i,s = candidate()
        verify(p,"upload",raw(d),raw(i),raw(s),raw(i))
        for delta in (dict(active=False), dict(origin="https://other.invalid"), dict(revision="z"*40),
                      dict(proxyPrivacyVerified=False), dict(workerBindingSHA256=s["workerBindingSHA256"]),
                      dict(slotAccountIDs=dict(a="tester-a",b="tester-b",c="other"))):
            altered=d|delta
            p["approved"]["hostedDeploymentSHA256"]=sha(raw(altered))
            with self.assertRaises(Hold):
                verify(p,"upload",raw(altered),raw(i),raw(s),raw(i))
        p,d,i,s = candidate()
        used = i | {"slots":i["slots"]|{"a":i["slots"]["a"]|{"consumed":True,"hasRegisteredDevice":True}}}
        p["hostedCurrentInventorySHA256"]=sha(raw(used))
        verify(p,"available",raw(d),raw(i),raw(s),raw(used))
        with self.assertRaises(Hold):
            verify(p,"assignment",raw(d),raw(i),raw(s),raw(used))

    def test_reject_replay_missing_cleanup_and_unverified_usage_even_with_matching_hash(self):
        for delta in (dict(mode="fixture"), dict(testPairRevoked=False), dict(actualUsage={"input":0,"output":0,"usd":0}),
                      dict(fixtureCriterionMatchedAll=False),dict(imageDigest="sha256:"+"a"*64),
                      dict(gatewayInstance="testers-fixture"), dict(originalUploads=1), dict(clientBytes=True),
                      dict(syntheticSlot="a"), dict(syntheticSlotAlias="other"), dict(ownerApprovalSHA256=""),
                      dict(gatewayReadbackSHA256=""),
                      dict(workerBindingSHA256=""), dict(fixtureCriterionMatches=1)):
            p,d,i,s=candidate()
            bad=s|delta; p["approved"]["hostedSyntheticProofSHA256"]=sha(raw(bad))
            with self.assertRaises(Hold):
                verify(p,"upload",raw(d),raw(i),raw(bad),raw(i))

    def test_current_inventory_file_and_freshness(self):
        p,d,i,s=candidate()
        bad=i|{"authority":"other.invalid"}
        with self.assertRaises(Hold):
            verify(p,"upload",raw(d),raw(i),raw(s),raw(bad))
        p["hostedObservedAt"]="2020-01-01T00:00:00Z"
        with self.assertRaises(Hold):
            fields(p)


    def test_action_timing_after_fresh_hosted_readback(self):
        now = datetime.now(timezone.utc)
        fmt = lambda t: t.isoformat().replace("+00:00", "Z")
        starting = [{"hostedObservedAt":fmt(now-timedelta(minutes=3))},
                    {"hostedObservedAt":fmt(now-timedelta(minutes=1))}]
        record = {"startedAt":fmt(now-timedelta(minutes=2))}
        p = {"assignmentStartedAt":fmt(now)}
        action_timing(record, p, starting)
        for changed in ({"startedAt":fmt(now-timedelta(minutes=4))},
                        {"startedAt":fmt(now+timedelta(minutes=20))}):
            with self.assertRaises(Hold):
                action_timing(changed,p,starting)
        with self.assertRaises(Hold):
            action_timing(record,{"assignmentStartedAt":fmt(now-timedelta(minutes=2))},starting)


    def test_receipt_binding_uses_authorized_exact_alias_label(self):
        deployment = dict(syntheticSlot="synthetic-good-label",syntheticSlotAlias="b",
                          gatewayInstance="synthetic-instance",workerBindingSHA256="a"*64,
                          gatewayConfigSHA256="b"*64)
        readback=dict(imageDigest="sha256:"+"c"*64,syntheticSlotLabels=dict(a="synthetic-wrong-label",b="synthetic-good-label"))
        report = qualification_context(b"a",raw(deployment),b"i",raw(readback),"d"*40)
        self.assertEqual(report["syntheticSlot"],"synthetic-good-label")
        self.assertEqual(report["syntheticSlotAlias"],"b")
        self.assertEqual(report["gatewayReadbackSHA256"],sha(raw(readback)))
        with self.assertRaises(ValueError):
            qualification_context(b"a",raw(deployment|{"syntheticSlotAlias":"a"}),b"i",raw(readback),"d"*40)
