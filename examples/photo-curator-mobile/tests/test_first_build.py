"""Offline synthetic first-build examples only: no Apple access or signed production bytes."""
from copy import deepcopy
from datetime import datetime, timedelta, timezone
import hashlib
import json
from pathlib import Path
import plistlib
import sys
import tempfile
import unittest
from unittest.mock import patch

from scripts.release import Hold, check, main
from test_distribution import candidate
from test_hosted_release import candidate as hosted_candidate

NOW = datetime.now(timezone.utc).replace(microsecond=0)
ROSTER = ["acct-owner", "acct-a", "acct-b"]
STAGES = ["upload", "assignment", "available"]


def evidence():
    records = []
    for i, stage in enumerate(STAGES):
        p = candidate()
        v = p["approved"]
        v.update(tester=ROSTER[0], testerAccounts=ROSTER.copy(), firstBuildOrderApproved=True,
                 audienceApprovalSHA256="c" * 64)
        p.update(observed=deepcopy(v), stage=stage, ipaSHA256="d" * 64,
                 defaultGroup=None, groups=[dict(id=v["group"], internal=True, automatic=False,
                                                members=ROSTER.copy())],
                 state=["ready", "processed-unassigned", "testing"][i], duplicate=i > 0,
                 assignedGroups=[v["group"]] if i == 2 else [], availableTo=ROSTER.copy() if i == 2 else [],
                 inventory=dict(observedAt=(NOW - timedelta(minutes=3-i)).isoformat().replace("+00:00", "Z"),
                                app=v["app"], buildCount=int(i > 0), groupsComplete=True, testersComplete=True,
                                buildAssignmentsComplete=True, publicLinksChecked=True, externalTestingChecked=True, externalGroups=[],
                                allTesters=ROSTER.copy(),
                                defaultState="not-listed"))
        if i:
            p.update(appleBuildId="build-1", uploadReceiptSHA256="e" * 64, processingComplete=True,
                     uploadRecordSHA256="f" * 64,
                     processedBuild={k: v[k] for k in ("team","app","bundle","version","build")} | {"appleBuildId":"build-1"})
        if i == 2:
            p["eligible"] = True
            p["assignmentStartedAt"] = (NOW - timedelta(minutes=1, seconds=30)).isoformat().replace("+00:00", "Z")
        records.append(p)
    return records


def show_default(p):
    p.update(defaultGroup="system"); p["inventory"]["defaultState"] = "listed"
    p["groups"].append(dict(id="system", internal=True, automatic=False, members=[]))


class FirstBuild(unittest.TestCase):
    def test_explicit_observation_per_phase(self):
        for start in (0, 1, 2, 3):
            rows = evidence()
            for i in range(start, 3):
                show_default(rows[i])
            for i in range(3):
                check(rows[i], STAGES[i], rows[:i], now=NOW)

    def test_missing_or_changed_inventory_holds(self):
        for mutate in (
            lambda p: p.pop("defaultGroup"), lambda p: p["inventory"].pop("defaultState"),
            lambda p: p["inventory"].update(defaultState="unknown"),
            lambda p: p["inventory"].update(groupsComplete=False),
            lambda p: p["inventory"].update(testersComplete=False),
            lambda p: p["inventory"].update(buildAssignmentsComplete=False),
            lambda p: p["inventory"].update(publicLinksChecked=False),
            lambda p: p["inventory"].update(externalTestingChecked=False),
            lambda p: p["inventory"].update(externalGroups=["other"]),
            lambda p: p["inventory"].update(app="999"), lambda p: p["inventory"].update(buildCount=1),
            lambda p: p["inventory"].update(buildCount=False),
            lambda p: p["inventory"]["allTesters"].append("other"),
            lambda p: p["groups"][0].update(members=ROSTER[:2]),
            lambda p: p["groups"][0].update(members=ROSTER+[ROSTER[0]]),
            lambda p: p["groups"][0].update(internal=False), lambda p: p["groups"][0].update(automatic=True),
            lambda p: p["groups"].append(dict(id="other", internal=True, automatic=False, members=[])),
            lambda p: p.update(publicLink=True), lambda p: p.update(individual=["other"]),
            lambda p: p.update(availableTo=[ROSTER[0]]), lambda p: p.update(assignedGroups=["private"]),
            lambda p: p["approved"].update(firstBuildOrderApproved=False),
            lambda p: p["approved"].pop("testerAccounts"),
            lambda p: p.update(ipaSHA256=""), lambda p: p.update(state="testing"),
        ):
            p = evidence()[0]
            mutate(p)
            with self.assertRaises(Hold):
                check(p, "upload", now=NOW)

    def test_processed_order_and_effective_audience(self):
        for i, mutate in (
            (1, lambda p: p.update(processingComplete=False)), (1, lambda p: p.update(appleBuildId=" ")),
            (1, lambda p: p["processedBuild"].update(version="9")), (1, lambda p: p["processedBuild"].update(build="2")),
            (1, lambda p: p["processedBuild"].update(appleBuildId="wrong")),
            (1, lambda p: p.update(assignedGroups=["private"])), (1, lambda p: p.update(availableTo=ROSTER)),
            (1, lambda p: p.update(ipaSHA256="a"*64)), (1, lambda p: p["groups"][0].update(automatic=True)),
            (1, lambda p: p["groups"].append(dict(id="unexpected", automatic=False, internal=True, members=[]))),
            (2, lambda p: p.update(assignmentStartedAt="2001-01-01T00:00:00Z")),
            (2, lambda p: p.update(eligible=False)), (2, lambda p: p.update(appleBuildId="other")),
            (2, lambda p: p.update(uploadReceiptSHA256="0"*64)), (2, lambda p: p.update(availableTo=ROSTER[:2])),
            (2, lambda p: p.update(availableTo=ROSTER+["other"])), (2, lambda p: p.update(assignedGroups=[])),
        ):
            rows = evidence()
            mutate(rows[i])
            with self.assertRaises(Hold):
                check(rows[i], STAGES[i], rows[:i], now=NOW)
        rows = evidence()
        show_default(rows[0])
        with self.assertRaises(Hold):
            check(rows[1], "assignment", rows[:1], now=NOW)
        rows = evidence()
        show_default(rows[1]); rows[1]["groups"][1]["automatic"] = True
        with self.assertRaises(Hold):
            check(rows[1], "assignment", rows[:1], now=NOW)
        rows[1]["groups"][1].update(automatic=False, members=["other"])
        with self.assertRaises(Hold):
            check(rows[1], "assignment", rows[:1], now=NOW)

    def test_source_order_staleness_and_identity(self):
        rows = evidence()
        for stage, prior in (("assignment", []), ("available", rows[:1]), ("available", list(reversed(rows[:2])))):
            with self.assertRaises(Hold):
                check(rows[STAGES.index(stage)], stage, prior, now=NOW)
        for when in (NOW + timedelta(hours=1), NOW - timedelta(hours=1)):
            with self.assertRaises(Hold):
                check(rows[0], "upload", now=when)
        rows[1]["inventory"]["observedAt"] = rows[0]["inventory"]["observedAt"]
        with self.assertRaises(Hold):
            check(rows[1], "assignment", rows[:1], now=NOW)
        rows = evidence()
        rows[1]["approved"]["testerAccounts"] = rows[1]["observed"]["testerAccounts"] = ROSTER + ["other"]
        with self.assertRaises(Hold):
            check(rows[1], "assignment", rows[:1], now=NOW)

    def test_private_decision_and_chain_bound_to_actual_bytes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            def save(name, obj):
                f = root / name
                f.write_bytes(json.dumps(obj).encode()); f.chmod(0o600)
                return f
            def sha(path):
                return hashlib.sha256(path.read_bytes()).hexdigest()
            rows = evidence()
            approved = rows[0]["approved"]
            keys = ["team","app","bundle","group","tester","testerAccounts","firstBuildOrderApproved"]
            decision = {k: approved[k] for k in keys}
            decision.update(source="synthetic decision example", automaticDistribution=False,
                            externalTesting=False, standardAppStoreConnect=True, testFlightInternalTestingOnly=True)
            consent = save("decision", decision); receipt = save("receipt", {"synthetic": True})
            result = {k: approved[k] for k in ("team","app","bundle","version","build")}
            result.update(accepted=True, receiptSHA256=sha(receipt), ipaSHA256=rows[0]["ipaSHA256"],
                          startedAt=(NOW - timedelta(minutes=2, seconds=45)).isoformat().replace("+00:00", "Z"),
                          acceptedAt=(NOW - timedelta(minutes=2, seconds=30)).isoformat().replace("+00:00", "Z"),
                          receiptAppleBuildId=None)
            upload_record = save("upload-result", result)
            opts = root/"options"; opts.write_bytes(plistlib.dumps({}))
            _, hosted_deployment, hosted_inventory, hosted_live, paid_originals = hosted_candidate(ROSTER,NOW)
            hosted_inventory["appAttest"]["internalDistributionSHA256"] = sha(consent)
            hosted_files = [save("hosted-deployment", hosted_deployment),
                            save("hosted-inventory", hosted_inventory),
                            save("hosted-live", hosted_live)]
            # Preserve exactly the serialization used by the synthetic probe's
            # local fixture to bind the original record bytes.
            paid_files = []
            from test_hosted_release import raw as paid_raw
            for n, obj in enumerate(paid_originals):
                f = root / ("paid-"+str(n))
                f.write_bytes(paid_raw(obj)); f.chmod(0o600); paid_files.append(f)
            hosted_fields = dict(hostedOrigin=hosted_deployment["origin"],
                                 hostedDeploymentSHA256=sha(hosted_files[0]),
                                 hostedInventorySHA256=sha(hosted_files[1]),
                                 hostedSyntheticProofSHA256=sha(hosted_files[2]))
            trail = []
            current_files = [save("hosted-current-"+str(n),hosted_inventory|{"observedAt":int((NOW-timedelta(minutes=3-n)).timestamp())})
                             for n in range(3)]
            def invoke(i, file):
                args = ["release", STAGES[i], "--proof", str(file), "--audience-approval", str(consent),
                        "--app","synthetic.app","--ipa","synthetic.ipa","--artwork","icon","--export-options",str(opts)]
                for option, path in zip(("deployment", "inventory", "live-proof", "current-inventory",
                                         "synthetic-approval", "synthetic-deployment", "synthetic-inventory",
                                         "synthetic-readback"), hosted_files + [current_files[i]] + paid_files):
                    args.extend(["--hosted-" + option, str(path)])
                if i:
                    args.extend(["--upload-receipt", str(receipt), "--upload-record", str(upload_record)])
                for prior, original in zip(trail[:i], current_files[:i]):
                    args.extend(["--prior-proof", str(prior),"--prior-hosted-current-inventory",str(original)])
                with patch.object(sys,"argv",args), patch("scripts.release.inspect_app"), patch("scripts.release.verify_export"):
                    main()
            with self.assertRaises(SystemExit):
                invoke(0, save("unconfigured", rows[0]))
            for i, row in enumerate(rows):
                row["approved"].update(hosted_fields)
                row["observed"].update(hosted_fields)
                row.update(hostedCurrentVerified=True, hostedCurrentInventorySHA256=sha(current_files[i]),
                           hostedObservedAt=row["inventory"]["observedAt"])
                row["observed"]["audienceApprovalSHA256"] = row["approved"]["audienceApprovalSHA256"] = sha(consent)
                if i:
                    row["uploadReceiptSHA256"] = sha(receipt)
                    row["uploadRecordSHA256"] = sha(upload_record)
                row["priorProofSHA256"] = list(map(sha, trail))
                proof = save(str(i), row)
                invoke(i, proof); trail.append(proof)
            for path in (consent, receipt, upload_record, trail[0], *hosted_files, *paid_files, *current_files):
                raw = path.read_bytes()
                path.write_bytes(raw + b" ")
                with self.assertRaises(SystemExit):
                    invoke(2, trail[2])
                path.write_bytes(raw)
            for field, bad in (("team","other"), ("app","other"), ("bundle","other"), ("version","other"),
                               ("build","2"), ("accepted",False), ("receiptSHA256","0"*64), ("ipaSHA256","0"*64),
                               ("startedAt","2001-01-01T00:00:00Z"), ("startedAt","2099-01-01T00:00:00Z"),
                               ("acceptedAt", rows[0]["inventory"]["observedAt"]), ("receiptAppleBuildId","other")):
                save("upload-result", result | {field: bad})
                changed = save("variation", rows[1] | {"uploadRecordSHA256": sha(upload_record)})
                with self.subTest(field=field), self.assertRaises(SystemExit):
                    invoke(1, changed)
            save("upload-result", result)
            receipt.chmod(0o644)
            with self.assertRaises(SystemExit):
                invoke(2, trail[2])
