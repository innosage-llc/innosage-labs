"""Prepare an explicit, single-use, synthetic hosted live qualification.

Default is a no-network plan. The real run requires an operator's deployment
readback and a separate written paid-synthetic approval, never ambient keys.
"""
import argparse
import base64
from collections import Counter
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import ssl
import stat
import subprocess
import sys
import tempfile
import time
import uuid

from backend.hosted_deployment import required_route

from .reference import compare, require, validate_completion
from .trial import Evidence
from .weekend import generate, manifest

HOSTNAME = "photo-curator-staging.innosage.co"
PORT = 8443
HOST = f"{HOSTNAME}:{PORT}"
ORIGIN = "https://" + HOST
CAP = 110
HOLD = 54
TOKEN = re.compile(r"[A-Za-z0-9_-]{43}")
def six_stills(rows):
    selected = [r for r in rows if r["kind"] == "photo" and r["available"] and r["durationMs"] == 0][:6]
    require(len(selected) == 6 and len({r["id"] for r in selected}) == 6, "need six distinct generated stills")
    return selected


SELECTION = six_stills(manifest("small"))
DATA = {"model": "gpt-6-luna", "effort": "medium", "serviceTier": "default",
        "maxOutputTokens": 8192, "worstCaseStandardUSD": 0.531144,
        "reserveCents": HOLD, "reviewAndLifetimeCents": CAP,
        "origin": ORIGIN, "selectedSynthetic": len(SELECTION), "media": "generated-stills-only", "audio": False,
        "originalUploads": False, "setupNetwork": False, "status": "plan-only"}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def private_bytes(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(fd, "rb") as f:
        st = os.fstat(f.fileno())
        require(stat.S_ISREG(st.st_mode) and st.st_uid == os.getuid()
                and not st.st_mode & 0o077 and st.st_nlink == 1 and st.st_size <= 16384,
                "private evidence file required")
        return f.read(16385)


def source_revision():
    root = Path(__file__).resolve().parents[3]
    def git(*args):
        return subprocess.check_output(["git", *args], cwd=root, stderr=subprocess.DEVNULL).decode().strip()
    revision = git("rev-parse", "HEAD")
    require(re.fullmatch(r"[0-9a-f]{40}", revision) and not git("status", "--porcelain")
            and git("rev-parse", "origin/main") == revision, "reviewed clean main required")
    return revision


def verify_current_main(revision):
    root = Path(__file__).resolve().parents[3]
    remote = subprocess.check_output(["git", "ls-remote", "origin", "refs/heads/main"],
                                     cwd=root, stderr=subprocess.DEVNULL).decode().split()
    require(bool(remote) and remote[0] == revision, "current reviewed main required")


def network_control(value, cohort):
    """Bind independent original policy receipts, never infer control from Docker topology.

    Digests identify the actual operator-retained files; this offline checker
    cannot attest a live namespace or substitute for an independent readback.
    Both modes retain the exact kernel table and fail closed on expiry.
    """
    fields = {"mode", "profile", "observedRoute", "priorRouteQuiesced", "endToEndVerified", "planSHA256", "policyImageDigest", "namespaceReceipts",
              "ingressMode", "ingressReadbackSHA256", "ingressSourceVerified", "loopbackPublicationVerified",
              "relayRefreshReceipts", "independentReadbackVerified",
              "freshStartGatesVerified", "providerExpiryVerified"}
    require(isinstance(value, dict) and set(value) == fields
            and value["mode"] in ("native-host-nsenter-v1", "compose-netns-controller-v1")
            and isinstance(value["planSHA256"], str) and re.fullmatch(r"[0-9a-f]{64}", value["planSHA256"])
            and value["ingressMode"] in ("direct-internal-v1", "loopback-connector-v1")
            and isinstance(value["ingressReadbackSHA256"], str)
            and re.fullmatch(r"[0-9a-f]{64}", value["ingressReadbackSHA256"])
            and all(value[k] is True for k in ("independentReadbackVerified", "ingressSourceVerified",
                                               "loopbackPublicationVerified", "freshStartGatesVerified", "providerExpiryVerified")),
            "independent network control proof")
    require(cohort in ("synthetic", "testers")
            and value["profile"] == ("synthetic-v2" if cohort == "synthetic" else "testers"),
            "exact network proof cohort and isolated profile")
    require(value["priorRouteQuiesced"] is True and value["endToEndVerified"] is True
            and json.dumps(value["observedRoute"], sort_keys=True) == json.dumps(required_route(cohort), sort_keys=True),
            "exclusive split-host route readback including the private forward")
    if value["mode"] == "compose-netns-controller-v1":
        require(isinstance(value["policyImageDigest"], str)
                and re.fullmatch(r"sha256:[0-9a-f]{64}", value["policyImageDigest"]),
                "exact separately built policy image")
    else:
        require(value["policyImageDigest"] is None and value["ingressMode"] == "direct-internal-v1",
                "native host policy is not a controller image or Desktop connector")
    relays = {"relay-a"} if cohort == "synthetic" else {"relay-a", "relay-b", "relay-c"}
    ingress = {"ingress-connector"} if value["ingressMode"] == "loopback-connector-v1" else set()
    for key, names in (("namespaceReceipts", {"gateway", "worker-a", "worker-b", "worker-c"} | relays | ingress),
                       ("relayRefreshReceipts", relays)):
        items = value[key]
        require(isinstance(items, dict) and set(items) == names
                and all(isinstance(v, str) and re.fullmatch(r"[0-9a-f]{64}", v) for v in items.values())
                and len(set(items.values())) == len(items),
                "exact per-namespace policy and relay refresh receipt inventory")
    require(not set(value["namespaceReceipts"].values()).intersection(value["relayRefreshReceipts"].values()),
            "separate original prepare and refresh readbacks")
    return value


def authorize(approval, deployment, inventory, gateway_readback, revision, invite_digest, *, now=None):
    """Validate actual operator-read original bytes; this cannot authenticate authorship or remote state."""
    a, d, i, g = map(json.loads, (approval, deployment, inventory, gateway_readback))
    now = time.time() if now is None else now
    require(a["approvedPaidSynthetic"] is True and isinstance(a["ownerDecision"], str)
            and bool(a["ownerDecision"].strip()) and a["deploymentSHA256"] == digest(deployment)
            and a["origin"] == d["origin"] == ORIGIN and a["revision"] == d["revision"] == revision
            and type(a["maxCents"]) is type(d["syntheticSlotCents"]) is int
            and a["maxCents"] == d["syntheticSlotCents"] == CAP
            and a["funding"] == "trial" and a["syntheticOnly"] is d["syntheticOnly"] is True
            and type(d["syntheticSlot"]) is str and re.fullmatch(r"synthetic-[A-Za-z0-9_-]{6,64}", d["syntheticSlot"])
            and a["syntheticSlot"] == d["syntheticSlot"]
            and type(d["gatewayConfigSHA256"]) is str and re.fullmatch(r"[0-9a-f]{64}", d["gatewayConfigSHA256"])
            and a["gatewayConfigSHA256"] == d["gatewayConfigSHA256"] == g["gatewayConfigSHA256"]
            and type(d["gatewayInstance"]) is str and re.fullmatch(r"synthetic-[A-Za-z0-9_-]{6,64}", d["gatewayInstance"])
            and a["gatewayInstance"] == d["gatewayInstance"] == g["gatewayInstance"]
            and type(invite_digest) is str and re.fullmatch(r"[0-9a-f]{64}", invite_digest)
            and a["syntheticInviteSHA256"] == d["syntheticInviteSHA256"] == invite_digest
            and d["syntheticInventorySHA256"] == digest(inventory)
            and d["gatewayReadbackSHA256"] == digest(gateway_readback)
            and type(a["expires"]) is int and now + 600 <= a["expires"] <= now + 86400,
            "missing or wrong paid-synthetic decision")
    require(all(d[k] is True for k in ("reviewedMain", "tenantIsolationVerified", "tlsVerified",
                                      "proxyPrivacyVerified", "providerStandardPricingVerified",
                                      "separateFromTesterSlots", "noRealTesterInActiveSyntheticGateway",
                                      "recoveryAndLimitsVerified", "linuxConfinementVerified",
                                      "workerNamespacePolicyVerified", "ipEgressVerified")),
            "deployment or pricing gate incomplete")
    require(network_control(d["networkControl"], "synthetic")
            == network_control(g["networkControl"], "synthetic")
            and d["networkControl"]["policyImageDigest"] != g["imageDigest"],
            "exact original synthetic network control readback")
    require(i["authority"] == HOST and set(i["slots"]) == {"a", "b", "c"}
            and type(i["workerBindingSHA256"]) is str and re.fullmatch(r"[0-9a-f]{64}", i["workerBindingSHA256"])
            and i["workerBindingSHA256"] == d["workerBindingSHA256"] == g["workerBindingSHA256"]
            and g["revision"] == revision and g["origin"] == ORIGIN and g["active"] is True
            and all(g[k] is True for k in ("linuxConfinementVerified", "workerNamespacePolicyVerified", "ipEgressVerified"))
            and g["cohort"] == "synthetic-only" and type(g["realTesterCount"]) is int
            and g["realTesterCount"] == 0 and type(g["observedAt"]) is type(i["observedAt"]) is int
            and 0 <= now - g["observedAt"] <= 900 and 0 <= now - i["observedAt"] <= 900
            and abs(g["observedAt"] - i["observedAt"]) <= 900
            and re.fullmatch(r"sha256:[0-9a-f]{64}", g["imageDigest"]),
            "actual fresh synthetic gateway operator readback")
    labels = g["syntheticSlotLabels"]
    require(type(labels) is dict and labels.keys() == i["slots"].keys() and len(set(labels.values())) == 3
            and all(type(value) is str and re.fullmatch(r"synthetic-[A-Za-z0-9_-]{6,64}", value)
                    for value in labels.values()), "not an isolated synthetic cohort")
    alias = d["syntheticSlotAlias"]
    require(alias == "a" and labels[alias] == d["syntheticSlot"] and a["syntheticSlotAlias"] == alias
            and d["fundedSlots"] == g["fundedSlots"] == ["a"]
            and d["inertSlots"] == g["inertSlots"] == ["b","c"],
            "wrong funded synthetic slot or unverified inert spares")
    invite_digests = set()
    for row in i["slots"].values():
        require(row.keys() == {"inviteSHA256", "consumed", "expires", "hasRecordedRouteToken"}
                and row["consumed"] is False and row["hasRecordedRouteToken"] is False
                and type(row["expires"]) is int and now + 600 <= row["expires"] <= now + 86400
                and re.fullmatch(r"[0-9a-f]{64}", row["inviteSHA256"]), "synthetic slot not fresh")
        invite_digests.add(row["inviteSHA256"])
    require(len(invite_digests) == 3 and i["slots"][alias]["inviteSHA256"] == invite_digest,
            "invite does not match independently read synthetic slot")


class HostedClient:
    """Exact Staging host, system TLS verification and no redirects."""
    def __init__(self, paid_until=None):
        self.token = None
        self.mode = "live"
        self.paid_until = paid_until

    def call(self, method, path, body=None, *, paid=False, status=200):
        allowed = {("POST", "/v3/invite/claim"), ("GET", "/v3/service"),
                   ("GET", "/v2/budget"), ("POST", "/v2/jobs"), ("DELETE", "/v1/device")}
        route = re.fullmatch(r"/v([12])/jobs/([0-9a-f-]{36})(?:/(evidence|action|export))?", path)
        job_route = route and ((route[1], route[3], method) in {
            ("2", None, "GET"), ("2", None, "DELETE"), ("2", "evidence", "POST"),
            ("1", "action", "POST"), ("2", "export", "GET")})
        require((method, path) in allowed or job_route, "unapproved probe route")
        headers = {"Content-Type": "application/json", "X-Curator-Settings": "1"}
        if self.token:
            headers["Authorization"] = "Bearer " + self.token
        time_sensitive = paid or (method,path)==("POST","/v3/invite/claim")
        if time_sensitive:
            require(type(self.paid_until) is int and time.time() < self.paid_until,
                    "paid synthetic decision or invitation expired")
        if paid:
            require(method == "POST" and path.startswith("/v2/jobs"), "unexpected paid request")
            headers["X-Curator-Consent"] = f"openai-luna-medium-1/{CAP}/{CAP}/{HOLD}"
        ctx = ssl.create_default_context()
        ctx.minimum_version = ssl.TLSVersion.TLSv1_2
        connection = http.client.HTTPSConnection(HOSTNAME, port=PORT, context=ctx, timeout=30)
        try:
            payload = json.dumps(body, separators=(",", ":")).encode() if body is not None else None
            require(payload is None or len(payload) <= 5 * 1024 * 1024, "oversized request")
            if time_sensitive:
                # DNS/TLS establishment may consume the remaining window.
                # Recheck directly before admission, never send a late body.
                connection.connect()
                require(time.time() < self.paid_until, "paid synthetic decision expired before admission")
            connection.request(method, path, payload, headers)
            reply = connection.getresponse()
            require(reply.status == status and reply.headers.get_content_type() == "application/json",
                    "unexpected host response")
            data = reply.read(2 * 1024 * 1024 + 1)
            require(len(data) <= 2 * 1024 * 1024, "oversized response")
            return json.loads(data)
        finally:
            connection.close()

    def claim(self, code):
        require(TOKEN.fullmatch(code), "invalid synthetic invite")
        require(type(self.paid_until) is int and time.time() < self.paid_until,
                "synthetic approval expired before claim")
        result = self.call("POST", "/v3/invite/claim", {"code": code})
        require(result.keys() == {"token", "mode", "provider"} and result["mode"] == "live"
                and result["provider"] == "OpenAI" and TOKEN.fullmatch(result["token"]),
                "unexpected hosted identity")
        self.token = result["token"]
        s = self.call("GET", "/v3/service")
        require(s == {"funding": "trial", "provider": "OpenAI", "supportsBYOK": False, "ready": True},
                "not approved trial funding")
        b = self.call("GET", "/v2/budget")
        require(b == {"jobCents": CAP, "totalCents": CAP, "remainingCents": CAP, "holdCents": HOLD},
                "not a fresh bounded synthetic-only slot")


def run_probe(client, base):
    generate(base, "small")
    rows = six_stills(json.loads((base / "manifest.json").read_text()))
    require(rows == SELECTION, "unexpected synthetic selection")
    assets = [{k: r[k] for k in ("id", "kind", "durationMs", "day", "minute", "available")} for r in rows]
    before = {p.name: digest(p.read_bytes()) for p in base.iterdir()}
    samples = Evidence(base, rows)
    job_id = str(uuid.uuid4())
    path = "/v2/jobs/" + job_id
    received, totals = {}, Counter()
    deadline = time.monotonic() + 260
    job = None
    removed = False
    try:
        job = client.call("POST", "/v2/jobs", {"id": job_id, "assets": assets, "audio": False}, paid=True)
        while job["status"] in ("waiting", "reviewing"):
            require(time.monotonic() < deadline and len(received) < 100, "review time/evidence limit")
            if job["status"] == "reviewing":
                time.sleep(.5)
                job = client.call("GET", path)
                continue
            request = job["requests"][0]
            require(request["id"] not in received and request["kind"] != "audio", "unexpected request")
            data, observed = samples.sample(request, False)
            payload = {"request": request["id"], "data": [base64.b64encode(p).decode() for p in data]}
            if observed:
                payload["timesMs"] = observed
            job = client.call("POST", path+"/evidence", payload, paid=True)
            received[request["id"]] = dict(request, timesMs=observed)
            totals[request["kind"]] += sum(map(len, data))
        require(job["mode"] == "live" and job["provider"] == "OpenAI"
                and job.get("model") == "gpt-6-luna" and job.get("effort") == "medium",
                "unconfirmed real reviewer")
        require(job["usage"]["input"] > 0 and job["usage"]["output"] > 0
                and 0 < job["usage"]["usd"] <= CAP/100, "unverified measured provider usage")
        validate_completion(job, received)
        require(job["bytes"] == totals.total() and job["audioBytes"] == job["originals"] == 0,
                "transfer mismatch")
        assessed = compare(job["decisions"])
        photos = {r["id"] for r in rows if r["kind"] == "photo"}
        selected = sorted(d["asset"] for d in job["decisions"] if d["asset"] in photos and d["pick"])
        omitted = sorted(photos - set(selected))
        require(selected and omitted, "no meaningful photo comparison to override")
        changed = client.call("POST", "/v1/jobs/"+job_id+"/action",
                              {"action": "replace", "asset": selected[0], "other": omitted[0]})
        new_picks = {d["asset"] for d in changed["decisions"] if d["pick"]}
        require(selected[0] not in new_picks and omitted[0] in new_picks, "human replacement not saved")
        export = client.call("GET", path+"/export")
        require(export["decisions"] == changed["decisions"] and export["evidenceMap"] == received,
                "export mismatch")
        require(before == {p.name: digest(p.read_bytes()) for p in base.iterdir()},
                "synthetic originals changed")
        remaining = client.call("GET", "/v2/budget")["remainingCents"]
        report = {"status": "passed-transport-and-user-override" if assessed["burstComparisons"] == 2
                  else "held-model-quality-needs-review", "mode": job["mode"], "model": job["model"],
                "effort": job["effort"], "reviewed": job["reviewed"],
                "selectedSyntheticStills": len(SELECTION), "media": "generated-stills-only",
                "fixtureCriterionMatches": assessed["burstComparisons"],
                "fixtureCriterionMatchedAll": assessed["burstComparisons"] == 2,
                "actualUsage": job["usage"], "remainingCents": remaining, "serverBytes": job["bytes"],
                "clientBytes": totals.total(), "originalUploads": 0, "audioBytes": 0,
                "humanOverride": True, "exportedDecisions": True, "syntheticOriginalsUnchanged": True,
                "physicalDevice": False, "scope": "one synthetic review; no retries"}
        client.call("DELETE", path)
        client.call("GET", path, status=404)
        removed = True
        report["testJobDeleted"] = True
        return report
    finally:
        # No second paid attempt. Even if the initial reply was lost, try only
        # to delete this exact client-chosen synthetic job.
        if not removed:
            try:
                client.call("DELETE", path)
            except Exception:
                pass


def qualification_context(approval, deployment, inventory, gateway_readback, revision):
    """Bind the successful run to the exact already-authorized synthetic context."""
    d, g = map(json.loads, (deployment, gateway_readback))
    alias, label = d["syntheticSlotAlias"], d["syntheticSlot"]
    require(g["syntheticSlotLabels"][alias] == label, "synthetic receipt slot binding")
    return dict(origin=ORIGIN, revision=revision, gatewayInstance=d["gatewayInstance"],
                imageDigest=g["imageDigest"], workerBindingSHA256=d["workerBindingSHA256"],
                syntheticSlot=label, syntheticSlotAlias=alias, networkControl=network_control(d["networkControl"], "synthetic"),
                deploymentSHA256=digest(deployment),
                ownerApprovalSHA256=digest(approval), syntheticInventorySHA256=digest(inventory),
                gatewayReadbackSHA256=digest(gateway_readback), gatewayConfigSHA256=d["gatewayConfigSHA256"],
                syntheticInviteSHA256=d["syntheticInviteSHA256"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--execute", action="store_true")
    parser.add_argument("--allow-paid-synthetic", action="store_true")
    for flag in ("approval", "deployment", "inventory", "gateway-readback", "invite", "receipt"):
        parser.add_argument("--"+flag, type=Path)
    a = parser.parse_args()
    if not a.execute:
        print(json.dumps(DATA, indent=2))
        return
    require(a.allow_paid_synthetic and all(getattr(a, k) for k in ("approval", "deployment", "inventory", "gateway_readback", "invite", "receipt")),
            "explicit paid action and private evidence required")
    code = private_bytes(a.invite).decode("ascii").strip()
    require(TOKEN.fullmatch(code), "invalid synthetic invite")
    revision = source_revision()
    approval, deployment = private_bytes(a.approval), private_bytes(a.deployment)
    inventory, gateway_readback = private_bytes(a.inventory), private_bytes(a.gateway_readback)
    authorize(approval, deployment, inventory, gateway_readback,
              revision, digest(code.encode("ascii")))
    verify_current_main(revision)
    # Exclusive durable receipt records the attempted claim so a lost result
    # cannot be worked around by running the same file again.
    receipt_dir = a.receipt.parent
    require(receipt_dir.is_absolute() and receipt_dir.resolve() == receipt_dir
            and receipt_dir.stat().st_uid == os.getuid() and not receipt_dir.stat().st_mode & 0o077,
            "private receipt directory")
    fd = os.open(a.receipt, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    approved = json.loads(approval)
    inv = json.loads(inventory)
    paid_until = min(approved["expires"], inv["slots"][approved["syntheticSlotAlias"]]["expires"])
    client, report = HostedClient(paid_until), {"status": "held; do not retry blindly"}
    with os.fdopen(fd, "wb") as f:
        f.write(b'{"status":"started; do not blindly retry"}\n'); f.flush(); os.fsync(f.fileno())
        started = int(time.time())
        try:
            # Revalidate the time-sensitive evidence immediately before claim,
            # after writing the exclusive durable receipt and remote main check.
            authorize(approval, deployment, inventory, gateway_readback,
                      revision, digest(code.encode("ascii")), now=started)
            client.claim(code)
            with tempfile.TemporaryDirectory() as tmp:
                report = run_probe(client, Path(tmp)/"synthetic")
                report.update(qualification_context(approval, deployment, inventory, gateway_readback, revision))
        finally:
            if client.token:
                try:
                    reply = client.call("DELETE", "/v1/device")
                    require(reply == {"revoked": True}, "device revoke unconfirmed")
                    client.call("GET", "/v2/budget", status=401)
                    report["testPairRevoked"] = True
                except Exception:
                    report["testPairRevoked"] = False
                    report["status"] = "held; synthetic access cleanup needs operator"
            report["probeStartedAt"] = started
            report["probeFinishedAt"] = int(time.time())
            f.seek(0); f.truncate()
            f.write((json.dumps(report, indent=2)+"\n").encode())
            f.flush(); os.fsync(f.fileno())
    print(report["status"])
    require(report["status"] == "passed-transport-and-user-override"
            and report.get("testPairRevoked") is True, "qualification held")


if __name__ == "__main__":
    try:
        main()
    except Exception:
        # Do not include URL, credentials, responses, path or provider errors.
        sys.exit("Hosted synthetic probe held. Inspect private evidence; do not blindly retry.")
