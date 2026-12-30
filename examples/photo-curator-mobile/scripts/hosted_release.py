"""Offline binding for a real hosted-first private beta, not a deployment or approval tool."""
import hashlib
import json
import math
import re
from datetime import datetime, timezone

from scripts.first_build import exact_list, instant, require
from fixtures.hosted_live_probe import HOST, ORIGIN, network_control, authorize, qualification_context

SLOTS = {"a", "b", "c"}


def sha(data):
    return hashlib.sha256(data).hexdigest()


def fields(proof, now=None):
    wanted = proof["approved"]
    require(wanted["hostedOrigin"] == ORIGIN and len(exact_list(wanted["testerAccounts"], "hosted testers")) == 3,
            "approved hosted first beta origin and exact roster")
    for name in ("hostedDeploymentSHA256", "hostedInventorySHA256", "hostedSyntheticProofSHA256"):
        require(type(wanted[name]) is str and re.fullmatch(r"[a-f0-9]{64}", wanted[name]),
                "bound hosted proof")
    require(proof["hostedCurrentVerified"] is True
            and re.fullmatch(r"[a-f0-9]{64}", proof["hostedCurrentInventorySHA256"]),
            "current hosted deployment readback")
    age = ((now or datetime.now(timezone.utc)) - instant(proof["hostedObservedAt"])).total_seconds()
    require(0 <= age <= 900, "fresh hosted inventory")
    if "inventory" in proof:
        separation = (instant(proof["inventory"]["observedAt"]) - instant(proof["hostedObservedAt"])).total_seconds()
        require(abs(separation) <= 900, "Apple and hosted observations disagree in time")


def app_origin(info, approved):
    actual = info.get("PhotoCuratorHostedOrigin", "")
    require((actual == "" and "hostedOrigin" not in approved)
            or (actual == approved.get("hostedOrigin") == ORIGIN), "hosted app origin")


def inventory_slots(observed, binding):
    require(observed["authority"] == HOST and observed["workerBindingSHA256"] == binding
            and type(observed["observedAt"]) is int and type(observed["slots"]) is dict and observed["slots"].keys() == SLOTS,
            "hosted gateway slot inventory")
    invite_ids = {}
    for slot, row in observed["slots"].items():
        require(row.keys() == {"inviteSHA256", "consumed", "expires", "hasRecordedRouteToken"}
                and type(row["expires"]) is int and re.fullmatch(r"[a-f0-9]{64}", row["inviteSHA256"])
                and type(row["consumed"]) is type(row["hasRecordedRouteToken"]) is bool
                and row["consumed"] is row["hasRecordedRouteToken"] is False, "hosted invite already or ambiguously issued")
        invite_ids[slot] = (row["inviteSHA256"], row["expires"])
    require(len({row[0] for row in invite_ids.values()}) == 3, "duplicate hosted invite")
    return invite_ids


def verify(proof, phase, deployment_bytes, inventory_bytes, synthetic_bytes, current_bytes,
           paid_approval, paid_deployment, paid_inventory, paid_readback, *, now=None):
    """Match original private readbacks, separately verified by the operator.

    This gate does not contact staging, authenticate a human's attestation,
    establish provider billing terms, or publish the application.
    """
    now = now or datetime.now(timezone.utc)
    fields(proof, now)
    a = proof["approved"]
    require(a["hostedDeploymentSHA256"] == sha(deployment_bytes)
            and a["hostedInventorySHA256"] == sha(inventory_bytes)
            and a["hostedSyntheticProofSHA256"] == sha(synthetic_bytes)
            and proof["hostedCurrentInventorySHA256"] == sha(current_bytes),
            "original hosted readback files")
    d, i, s, current = map(json.loads, (deployment_bytes, inventory_bytes, synthetic_bytes, current_bytes))
    require(d["origin"] == s["origin"] == a["hostedOrigin"] == ORIGIN and
            d["revision"] == s["revision"] == a["revision"]
            and re.fullmatch(r"sha256:[a-f0-9]{64}", d["imageDigest"])
            and d["imageDigest"] == s["imageDigest"]
            and re.fullmatch(r"[a-f0-9]{64}", d["workerBindingSHA256"])
            and re.fullmatch(r"[a-f0-9]{64}", s["workerBindingSHA256"])
            and d["workerBindingSHA256"] != s["workerBindingSHA256"],
            "exact reviewed hosted runtime and separately isolated synthetic worker")
    require(d.get("managedPolicy") == "openai-luna-medium-sponsored-1"
            and d.get("aggregateMeteringVerified") is True, "owner-funded project policy and metering")
    require(d["cohort"] == "approved-internal-testers"
            and type(d["gatewayInstance"]) is str
            and re.fullmatch(r"testers-[A-Za-z0-9_-]{6,64}", d["gatewayInstance"])
            and re.fullmatch(r"synthetic-[A-Za-z0-9_-]{6,64}", s["gatewayInstance"])
            and d["gatewayInstance"] != s["gatewayInstance"]
            and type(d["slotAccountIDs"]) is dict and d["slotAccountIDs"].keys() == SLOTS
            and set(d["slotAccountIDs"].values()) == set(a["testerAccounts"]),
            "exact approved hosted tester identity mapping")
    for key in ("active", "reviewedMain", "tenantIsolationVerified", "tlsVerified",
                "proxyPrivacyVerified", "linuxConfinementVerified", "workerNamespacePolicyVerified",
                "ipEgressVerified", "providerStandardPricingVerified", "recoveryAndLimitsVerified",
                "noSyntheticStateReused"):
        require(d[key] is True, "incomplete hosted deployment gate")
    try:
        tester_policy = network_control(d["networkControl"], "testers")
        synthetic_policy = network_control(s["networkControl"], "synthetic")
    except (TypeError, ValueError, KeyError, AttributeError) as error:
        from scripts.first_build import Hold
        raise Hold("original reviewed network control receipts") from error
    require(tester_policy["mode"] == synthetic_policy["mode"]
            and tester_policy["ingressMode"] == synthetic_policy["ingressMode"]
            and tester_policy["ingressReadbackSHA256"] != synthetic_policy["ingressReadbackSHA256"]
            and tester_policy["policyImageDigest"] == synthetic_policy["policyImageDigest"]
            and tester_policy["policyImageDigest"] != d["imageDigest"]
            and tester_policy["planSHA256"] != synthetic_policy["planSHA256"]
            and not (set(tester_policy["namespaceReceipts"].values()) | set(tester_policy["relayRefreshReceipts"].values())).intersection(
                set(synthetic_policy["namespaceReceipts"].values()) | set(synthetic_policy["relayRefreshReceipts"].values())),
            "same reviewed network control mode with separate real cohort receipts")
    original = inventory_slots(i, d["workerBindingSHA256"])
    live = inventory_slots(current, d["workerBindingSHA256"])
    require(original == live and i["observedAt"] <= current["observedAt"]
            == instant(proof["hostedObservedAt"]).timestamp(), "changed hosted invitations or stale inventory bytes")
    # The approved Apple action may begin up to 900 seconds after
    # observation. Do not treat a nearly expired invite as deliverable.
    require(all(expires > now.timestamp() + 900 for _, expires in live.values()),
            "hosted invitation lacks a safe 15-minute delivery/action window")
    started, finished = s["probeStartedAt"], s["probeFinishedAt"]
    require(type(started) is type(finished) is int
            and 0 < started <= finished <= i["observedAt"] <= instant(proof["hostedObservedAt"]).timestamp()
            and finished-started <= 600, "synthetic qualification timeline")
    try:
        authorization = json.loads(paid_approval)
        authorize(paid_approval, paid_deployment, paid_inventory, paid_readback,
                  a["revision"], authorization["syntheticInviteSHA256"], now=started)
        context = qualification_context(paid_approval, paid_deployment, paid_inventory,
                                        paid_readback, a["revision"])
    except (TypeError, ValueError, KeyError, AttributeError) as error:
        from scripts.first_build import Hold
        raise Hold("original synthetic approval and deployment evidence") from error
    require(all(s[k] == v for k,v in context.items()), "actual synthetic receipt source binding")
    synthetic_invites = {row["inviteSHA256"] for row in json.loads(paid_inventory)["slots"].values()}
    require(not synthetic_invites.intersection(row[0] for row in live.values()),
            "synthetic invitation reused for tester")
    require(s["status"] == "passed-transport-and-user-override" and s["mode"] == "live"
            and s["model"] == "gpt-6-luna" and s["effort"] == "medium"
            and type(s["reviewed"]) is int and s["reviewed"] == 6
            and s["fixtureCriterionMatchedAll"] is True and s["fixtureCriterionMatches"] == 2
            and s.get("media") == "generated-stills-only" and type(s.get("selectedSyntheticStills")) is int
            and s["selectedSyntheticStills"] == 6 and s["scope"] == "one synthetic review; no retries"
            and re.fullmatch(r"synthetic-[A-Za-z0-9_-]{6,64}", s["syntheticSlot"])
            and s["syntheticSlotAlias"] == "a"
            and all(re.fullmatch(r"[a-f0-9]{64}", s[k]) for k in ("deploymentSHA256", "ownerApprovalSHA256",
                        "syntheticInventorySHA256", "gatewayReadbackSHA256", "gatewayConfigSHA256",
                        "syntheticInviteSHA256"))
            and type(s["originalUploads"]) is type(s["audioBytes"]) is int
            and s["originalUploads"] == s["audioBytes"] == 0
            and type(s["clientBytes"]) is type(s["serverBytes"]) is int
            and s["clientBytes"] == s["serverBytes"] > 0
            and all(s[key] is True for key in ("humanOverride", "exportedDecisions", "syntheticOriginalsUnchanged",
                                               "testJobDeleted", "testPairRevoked"))
            and s["physicalDevice"] is False, "measured synthetic qualification")
    usage = s["actualUsage"]
    require(type(usage["usd"]) in (int, float) and math.isfinite(usage["usd"]) and 0 < usage["usd"] <= 1.10
            and type(usage["input"]) is type(usage["output"]) is int
            and usage["input"] > 0 and usage["output"] > 0
            and type(s["remainingCents"]) is int and 0 <= s["remainingCents"] < 110,
            "verified measured synthetic usage")


def action_timing(record, proof, history):
    def recent(action, observed):
        return 0 <= (instant(action) - instant(observed)).total_seconds() <= 900
    require(recent(record["startedAt"], history[0]["hostedObservedAt"]),
            "upload started after hosted inventory expired")
    if len(history) == 2:
        require(recent(proof["assignmentStartedAt"], history[1]["hostedObservedAt"]),
                "assignment started after hosted inventory expired")
