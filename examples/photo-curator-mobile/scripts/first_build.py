"""Offline, app-specific checks for an explicitly approved first TestFlight build."""
from datetime import datetime, timezone
import re


class Hold(Exception):
    pass


def require(condition, step):
    if not condition:
        raise Hold(step)


def exact_list(values, name):
    require(type(values) is list and all(type(v) is str and v.isprintable() and v.strip() == v
            and 0 < len(v) <= 128 for v in values) and len(set(values)) == len(values), name)
    return set(values)


def instant(raw):
    require(type(raw) is str and raw.endswith("Z"), "UTC observation")
    result = datetime.fromisoformat(raw[:-1] + "+00:00")
    require(result.utcoffset().total_seconds() == 0, "UTC observation")
    return result


def first_build_audience(proof, phase, history, now):
    """Owner-authorized bootstrap only. Evidence is a manual Apple readback, not an API call."""
    stages = ("upload", "assignment", "available")
    index = stages.index(phase)
    require(len(history) == index, "prior stage evidence")
    sequence = [*history, proof]
    approved = proof["approved"]
    owner, group = approved["tester"], approved["group"]
    members = exact_list(approved["testerAccounts"], "approved account roster")
    require(owner in members and approved["firstBuildOrderApproved"] is True, "first-build order")
    require(re.fullmatch(r"[a-f0-9]{64}", approved["audienceApprovalSHA256"])
            and re.fullmatch(r"[a-f0-9]{64}", proof["ipaSHA256"]), "bound approval and IPA")
    dates, default_ids = [], []
    for n, item in enumerate(sequence):
        require(item["approved"] == item["observed"] == approved and item["stage"] == stages[n]
                and item["ipaSHA256"] == proof["ipaSHA256"], "stage identity")
        inventory = item["inventory"]
        dates.append(instant(inventory["observedAt"]))
        for field in ("groupsComplete", "testersComplete", "buildAssignmentsComplete", "publicLinksChecked", "externalTestingChecked"):
            require(inventory[field] is True, "incomplete Apple inventory")
        require(inventory["app"] == approved["app"] and type(inventory["buildCount"]) is int
                and inventory["buildCount"] == (0 if n == 0 else 1), "first app build")
        require(item["individual"] == [] and item["publicLink"] is False and inventory["externalGroups"] == []
                and exact_list(inventory["allTesters"], "listed testers") == members, "full app audience")
        default = item["defaultGroup"]  # required key; null is meaningful only with positive observation
        if default is None:
            require(inventory["defaultState"] == "not-listed"
                    and all(d is None for d in default_ids), "unobserved default change")
        else:
            require(inventory["defaultState"] == "listed" and type(default) is str and bool(default)
                    and default != group and all(d in (None, default) for d in default_ids), "default identity")
        default_ids.append(default)
        seen = set()
        require(type(item["groups"]) is list, "group list")
        for row in item["groups"]:
            key = row["id"]
            require(type(key) is str and key not in seen and row["internal"] is True
                    and type(row["automatic"]) is bool, "unexpected group")
            seen.add(key)
            actual = exact_list(row["members"], "group members")
            if key == group:
                require(not row["automatic"] and actual == members, "manual group membership")
            else:
                require(key == default and not actual and not row["automatic"], "unexpected inherited or automatic access")
        require(seen == ({group} if default is None else {group, default}), "group inventory")
        require(item["state"] == ("ready", "processed-unassigned", "testing")[n]
                and item["duplicate"] is (n != 0), "stage state")
        require(exact_list(item["assignedGroups"], "assigned groups") == ({group} if n == 2 else set())
                and exact_list(item["availableTo"], "available audience") == (members if n == 2 else set()),
                "effective audience")
        if n:
            require(re.fullmatch(r"[a-f0-9]{64}", item["uploadReceiptSHA256"])
                    and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}", item["appleBuildId"])
                    and item["processingComplete"] is True, "processed Apple build")
            processed = item["processedBuild"]
            require(all(processed[k] == approved[k] for k in ("team", "app", "bundle", "version", "build"))
                    and processed["appleBuildId"] == item["appleBuildId"]
                    and re.fullmatch(r"[a-f0-9]{64}", item["uploadRecordSHA256"]),
                    "processed bundle, version and build")
            if n == 2:
                assignment_started = instant(item["assignmentStartedAt"])
                require(0 <= (assignment_started - dates[1]).total_seconds() <= 900
                        and assignment_started <= dates[2], "assignment observation and action")
                require(item["eligible"] is True
                        and item["appleBuildId"] == sequence[1]["appleBuildId"]
                        and item["uploadReceiptSHA256"] == sequence[1]["uploadReceiptSHA256"]
                        and item["uploadRecordSHA256"] == sequence[1]["uploadRecordSHA256"],
                        "assigned different or ineligible build")
    require(all(a < b for a, b in zip(dates, dates[1:])), "new inventory required after each stage")
    age = ((now or datetime.now(timezone.utc)) - dates[-1]).total_seconds()
    require(0 <= age <= 900, "stale Apple inventory")


def verify_approval(record, approved):
    """Bind the actual private written decision (and its locator) to the target roster."""
    require(type(record["source"]) is str and record["source"].isprintable()
            and record["source"].strip() == record["source"] and bool(record["source"]),
            "owner decision source")
    require(all(record[k] == approved[k] for k in ("team", "app", "bundle", "group", "tester"))
            and record["firstBuildOrderApproved"] is True
            and record["automaticDistribution"] is False and record["externalTesting"] is False
            and record["standardAppStoreConnect"] is True
            and ("hostedOrigin" not in approved or record.get("testFlightInternalTestingOnly") is True)
            and exact_list(record["testerAccounts"], "authorized IDs") ==
            exact_list(approved["testerAccounts"], "expected IDs"), "written owner decision")


def verify_upload_record(record, proof, history, original_digest):
    """Correlate actual upload and processed build by team/app/bundle/version/build."""
    previous = history[0]
    processing = (history[1] if len(history) == 2 else proof)["inventory"]["observedAt"]
    expected = proof["approved"]
    started, accepted = instant(record["startedAt"]), instant(record["acceptedAt"])
    observed = instant(previous["inventory"]["observedAt"])
    require(all(record[k] == expected[k] for k in ("team", "app", "bundle", "version", "build"))
            and record["receiptSHA256"] == proof["uploadReceiptSHA256"] == original_digest
            and record["ipaSHA256"] == proof["ipaSHA256"] and record["accepted"] is True
            and 0 <= (started - observed).total_seconds() <= 900 and started <= accepted <= instant(processing),
            "upload acceptance, time and artifact")
    # Some uploaders do not include the later Apple build ID. Never invent one;
    # correlate via the complete unique first build's actual processed identity.
    key = record["receiptAppleBuildId"]
    require(key is None or key == proof["processedBuild"]["appleBuildId"], "different Apple receipt build")
