"""Invented hosted release records only. No Apple, live provider or actual deployment."""
from datetime import datetime, timedelta, timezone
import json
import unittest

from fixtures.hosted_live_probe import qualification_context
from tests.test_hosted_probe import network_fixture
from scripts.first_build import Hold
from scripts.hosted_release import ORIGIN, app_origin, fields, sha, verify, action_timing


def raw(data):
    return json.dumps(data, sort_keys=True).encode()


def candidate(roster=None, now=None):
    now = now or datetime.now(timezone.utc)
    observed = int(now.timestamp()) - 180
    expires = int((now + timedelta(hours=1)).timestamp())
    roster = roster or ["tester-a","tester-b","tester-c"]
    inv = dict(authority="photo-curator-staging.innosage.co:8443",workerBindingSHA256="d"*64,observedAt=observed,
               appAttest=dict(appID="AAAAAAAAAA.org.example.trial", build="1", internalDistributionSHA256="c"*64),
               slots={slot: dict(consumed=False, expires=expires, hasRecordedRouteToken=False) for slot in "abc"})
    dep = dict(origin=ORIGIN, revision="a"*40, imageDigest="sha256:"+"b"*64,
               workerBindingSHA256="d"*64, cohort="approved-internal-testers", gatewayInstance="testers-fixture",
               internalOnly=True, active=True, reviewedMain=True, tenantIsolationVerified=True,
               tlsVerified=True, proxyPrivacyVerified=True, linuxConfinementVerified=True,
               workerNamespacePolicyVerified=True, ipEgressVerified=True,
               providerStandardPricingVerified=True, recoveryAndLimitsVerified=True, noSyntheticStateReused=True,
               managedPolicy="openai-luna-medium-sponsored-1", aggregateMeteringVerified=True,
               networkControl=network_fixture("testers"))
    started = int(now.timestamp())-240
    conditions = dict(linuxConfinementVerified=True,workerNamespacePolicyVerified=True,ipEgressVerified=True,
                      fundedSlots=["a"],inertSlots=["b","c"],networkControl=network_fixture())
    synthetic_inventory = dict(authority="photo-curator-staging.innosage.co:8443",workerBindingSHA256="e"*64,observedAt=started-30,
                         slots={slot:dict(inviteSHA256=dig*64,consumed=False,expires=started+3600,
                                          hasRecordedRouteToken=False) for slot,dig in zip("abc","ef0")})
    gateway_readback = dict(imageDigest=dep["imageDigest"],gatewayInstance="synthetic-fixture",
                         workerBindingSHA256="e"*64, gatewayConfigSHA256="f"*64,active=True,revision=dep["revision"],
                         origin=ORIGIN,cohort="synthetic-only",realTesterCount=0,observedAt=started-30,
                         syntheticSlotLabels=dict(a="synthetic-review-fixture",b="synthetic-spare-b",c="synthetic-spare-c"),
                         **conditions)
    synthetic_deployment = dict(origin=ORIGIN, revision=dep["revision"],syntheticOnly=True,syntheticSlotCents=110,
                         reviewedMain=True,tenantIsolationVerified=True,tlsVerified=True,proxyPrivacyVerified=True,
                         providerStandardPricingVerified=True,recoveryAndLimitsVerified=True,separateFromTesterSlots=True,
                         noRealTesterInActiveSyntheticGateway=True,syntheticSlot="synthetic-review-fixture",
                         syntheticSlotAlias="a",syntheticInviteSHA256="e"*64,gatewayInstance="synthetic-fixture",
                         workerBindingSHA256="e"*64,gatewayConfigSHA256="f"*64,
                         syntheticInventorySHA256=sha(raw(synthetic_inventory)),
                         gatewayReadbackSHA256=sha(raw(gateway_readback)),**conditions)
    paid_approval = dict(approvedPaidSynthetic=True,ownerDecision="invented decision",
                         deploymentSHA256=sha(raw(synthetic_deployment)),origin=ORIGIN,revision=dep["revision"],
                         maxCents=110,funding="trial",syntheticOnly=True,expires=started+3600,
                         syntheticSlot=synthetic_deployment["syntheticSlot"],syntheticSlotAlias="a",
                         syntheticInviteSHA256="e"*64,gatewayConfigSHA256="f"*64,gatewayInstance="synthetic-fixture")
    originals = (paid_approval,synthetic_deployment,synthetic_inventory,gateway_readback)
    # Same actual report builder and historical paid authorization path.
    live = qualification_context(*map(raw, originals),dep["revision"])
    live.update(probeStartedAt=started,probeFinishedAt=started+30)
    live.update(status="passed-transport-and-user-override",
                mode="live", model="gpt-6-luna", effort="medium", reviewed=6, fixtureCriterionMatchedAll=True,
                fixtureCriterionMatches=2, scope="one synthetic review; no retries",
                selectedSyntheticStills=6, media="generated-stills-only",
                originalUploads=0, audioBytes=0, clientBytes=100, serverBytes=100, humanOverride=True,
                exportedDecisions=True, syntheticOriginalsUnchanged=True, testJobDeleted=True,testPairRevoked=True,
                physicalDevice=False, actualUsage={"usd":.01,"input":100,"output":12}, remainingCents=109)
    a = dict(team="AAAAAAAAAA", bundle="org.example.trial", build="1", audienceApprovalSHA256="c"*64,
             hostedOrigin=ORIGIN, testerAccounts=roster, revision=dep["revision"],
             hostedDeploymentSHA256=sha(raw(dep)), hostedInventorySHA256=sha(raw(inv)),
             hostedSyntheticProofSHA256=sha(raw(live)))
    p = dict(approved=a, hostedCurrentVerified=True, hostedCurrentInventorySHA256=sha(raw(inv)),
             hostedObservedAt=datetime.fromtimestamp(observed,timezone.utc).isoformat().replace("+00:00","Z"))
    return p, dep, inv, live, originals


class HostedRelease(unittest.TestCase):
    def test_app_origin_never_downgrades(self):
        app_origin({}, {})
        app_origin({"PhotoCuratorHostedOrigin": ORIGIN, "PhotoCuratorInternal": "YES"}, {"hostedOrigin": ORIGIN})
        for info,a in (({"PhotoCuratorHostedOrigin": ORIGIN}, {"hostedOrigin":ORIGIN}), ({}, {"hostedOrigin":ORIGIN}), ({"PhotoCuratorHostedOrigin":ORIGIN}, {}),
                       ({"PhotoCuratorHostedOrigin":"https://other.invalid"},{"hostedOrigin":ORIGIN}),
                       ({"PhotoCuratorHostedOrigin":"https://photo-curator-staging.innosage.co"},{"hostedOrigin":ORIGIN}),
                       ({"PhotoCuratorHostedOrigin":"https://photo-curator-staging.innosage.co:443"},{"hostedOrigin":ORIGIN})):
            with self.assertRaises(Hold):
                app_origin(info,a)

    def test_real_hosted_proof_per_stage_and_exact_roster(self):
        p,d,i,s,originals = candidate()
        verify(p,"upload",raw(d),raw(i),raw(s),raw(i),*map(raw, originals))
        for delta in (dict(managedPolicy="managed-trial-v1"), dict(aggregateMeteringVerified=False),
                      dict(internalOnly=False), dict(active=False), dict(origin="https://other.invalid"), dict(revision="z"*40),
                      dict(proxyPrivacyVerified=False), dict(networkControl=network_fixture()),
                      dict(networkControl=network_fixture("testers", "native-host-nsenter-v1")),
                      dict(workerBindingSHA256=s["workerBindingSHA256"]),
                      dict(slotAccountIDs=dict(a="tester-a",b="tester-b",c="other"))):
            altered=d|delta
            p["approved"]["hostedDeploymentSHA256"]=sha(raw(altered))
            with self.assertRaises(Hold):
                verify(p,"upload",raw(altered),raw(i),raw(s),raw(i),*map(raw, originals))
        p,d,i,s,originals = candidate()
        used = i | {"slots":i["slots"]|{"a":i["slots"]["a"]|{"consumed":True,"hasRecordedRouteToken":True}}}
        p["hostedCurrentInventorySHA256"]=sha(raw(used))
        for stage in ("upload","assignment","available"):
            with self.assertRaises(Hold):
                verify(p,stage,raw(d),raw(i),raw(s),raw(used),*map(raw, originals))
        p,d,i,s,originals=candidate()
        for remaining in (-1,1,300):
            i["slots"]["a"]["expires"]=int(datetime.now(timezone.utc).timestamp())+remaining
            p["approved"]["hostedInventorySHA256"]=p["hostedCurrentInventorySHA256"]=sha(raw(i))
            for stage in ("upload","assignment","available"):
                with self.assertRaises(Hold):
                    verify(p,stage,raw(d),raw(i),raw(s),raw(i),*map(raw,originals))

    def test_reject_replay_missing_cleanup_and_unverified_usage_even_with_matching_hash(self):
        for delta in (dict(mode="fixture"), dict(testPairRevoked=False), dict(actualUsage={"input":0,"output":0,"usd":0}),
                      dict(fixtureCriterionMatchedAll=False),dict(imageDigest="sha256:"+"a"*64),
                      dict(gatewayInstance="testers-fixture"), dict(originalUploads=1), dict(clientBytes=True),
                      dict(syntheticSlot="a"), dict(syntheticSlotAlias="other"), dict(ownerApprovalSHA256=""),
                      dict(gatewayReadbackSHA256=""),
                      dict(workerBindingSHA256=""), dict(fixtureCriterionMatches=1),
                      dict(selectedSyntheticStills=5), dict(media="mixed"),
                      dict(probeStartedAt=1), dict(probeFinishedAt=int(datetime.now(timezone.utc).timestamp())+60)):
            p,d,i,s,originals=candidate()
            bad=s|delta; p["approved"]["hostedSyntheticProofSHA256"]=sha(raw(bad))
            with self.assertRaises(Hold):
                verify(p,"upload",raw(d),raw(i),raw(bad),raw(i),*map(raw, originals))

    def test_current_inventory_file_and_freshness(self):
        p,d,i,s,originals=candidate()
        bad=i|{"authority":"other.invalid"}
        with self.assertRaises(Hold):
            verify(p,"upload",raw(d),raw(i),raw(s),raw(bad),*map(raw, originals))
        p["hostedObservedAt"]=datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00","Z")
        with self.assertRaises(Hold):
            verify(p,"upload",raw(d),raw(i),raw(s),raw(i),*map(raw, originals))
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
                          gatewayConfigSHA256="b"*64,syntheticInviteSHA256="e"*64,networkControl=network_fixture())
        readback=dict(imageDigest="sha256:"+"c"*64,syntheticSlotLabels=dict(a="synthetic-wrong-label",b="synthetic-good-label"))
        report = qualification_context(b"a",raw(deployment),b"i",raw(readback),"d"*40)
        self.assertEqual(report["syntheticSlot"],"synthetic-good-label")
        self.assertEqual(report["syntheticSlotAlias"],"b")
        self.assertEqual(report["gatewayReadbackSHA256"],sha(raw(readback)))
        with self.assertRaises(ValueError):
            qualification_context(b"a",raw(deployment|{"syntheticSlotAlias":"a"}),b"i",raw(readback),"d"*40)


    def test_original_synthetic_chain_required_even_if_receipt_hash_approved(self):
        p,d,i,s,originals=candidate()
        for pos in range(4):
            changed=list(map(raw,originals)); changed[pos]+=b" "
            with self.assertRaises(Hold):
                verify(p,"upload",raw(d),raw(i),raw(s),raw(i),*changed)
        for key in ("linuxConfinementVerified", "workerNamespacePolicyVerified", "ipEgressVerified"):
            altered=d|{key:False}
            p["approved"]["hostedDeploymentSHA256"]=sha(raw(altered))
            with self.assertRaises(Hold):
                verify(p,"upload",raw(altered),raw(i),raw(s),raw(i),*map(raw,originals))


    def test_no_reuse_of_any_synthetic_invitation_for_real_testers(self):
        p,d,i,s,originals=candidate()
        recycled=originals[2]["slots"]["c"]["inviteSHA256"]
        i["slots"]["a"]["inviteSHA256"]=recycled
        p["approved"]["hostedInventorySHA256"]=p["hostedCurrentInventorySHA256"]=sha(raw(i))
        with self.assertRaises(Hold):
            verify(p,"upload",raw(d),raw(i),raw(s),raw(i),*map(raw,originals))
