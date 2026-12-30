"""One hosted worker per installation. Never exposed to the external proxy."""
import argparse
import hashlib
import hmac
import ipaddress
import json
import os
from pathlib import Path
import re
import stat
import sys
import threading
import time

from cryptography.fernet import Fernet, InvalidToken

from .protocol import Error, fields, require
from .server import HOSTS, Handler, Service
from .storage import Limits, Sponsored
from .credentials import valid_key
from .review_support.transport import MODEL, EFFORT

LIMIT = 110


def secret_file(path):
    """Dedicated, externally provisioned secret. No ambient credential fallback."""
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as source:
        info = os.fstat(source.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode & 0o077:
            raise ValueError("private config required")
        result = source.read(8193)
    if not 0 < len(result) <= 8192:
        raise ValueError("invalid config length")
    return result


def bootstrap_digest(path):
    data = secret_file(path).decode("ascii").strip()
    if not re.fullmatch(r"[A-Za-z0-9_-]{43}", data):
        raise ValueError("invalid private bootstrap")
    return hashlib.sha256(data.encode()).hexdigest()


def trial_credential(path, *, cohort, slot, binding, clock=time.time):
    """Read a dedicated per-slot offline-approved lease; legacy raw keys never enable hosted AI."""
    if cohort != "synthetic" or slot != "a":
        return None
    try:
        def unique(pairs):
            values = dict(pairs)
            if len(values) != len(pairs):
                raise ValueError("duplicate field")
            return values
        lease = json.loads(secret_file(Path(path)), object_pairs_hook=unique)
        fixed = dict(schema="managed-probe-v2", cohort=cohort, slot=slot,
                     workerBinding=binding, provider="OpenAI", model=MODEL, effort=EFFORT,
                     maxCents=LIMIT, maxReviews=1, maxTurns=2)
        times = ("notBefore", "expiresAt")
        if (type(lease) is not dict or set(lease) != set(fixed) | set(times) | {"projectKey"}
                or any(type(lease[k]) is not type(v) or lease[k] != v for k, v in fixed.items())
                or any(type(lease[k]) is not int for k in times)
                or not (0 < lease["expiresAt"] - lease["notBefore"] <= 86400
                        and lease["notBefore"] <= clock() < lease["expiresAt"])
                or not valid_key(lease["projectKey"])):
            return None
        return lease["projectKey"]
    except (OSError, ValueError, UnicodeError, RecursionError):
        return None


def project_credential(path, vault, slot, binding, *, clock=time.time):
    """The mounted envelope is sealed for one worker. Never read an ambient key."""
    try:
        lease = json.loads(Fernet(vault).decrypt(secret_file(path)))
        fields(lease, "policy", "authorization", "slot", "workerBinding", "projectKey",
               "notBefore", "expiresAt")
        policy = Sponsored(lease["authorization"])
        start, end = lease["notBefore"], lease["expiresAt"]
        if (lease["policy"] != policy.consent or slot not in ("a", "b", "c")
                or lease["slot"] != slot or lease["workerBinding"] != binding
                or type(start) is not int or type(end) is not int or not 0 < end - start <= 86400
                or not valid_key(lease["projectKey"]) or not lease["projectKey"].startswith("sk-proj-")):
            raise ValueError
    except (OSError, Error, ValueError, TypeError, InvalidToken, RecursionError):
        raise ValueError("Invalid managed project envelope") from None

    def key():
        if start <= clock() < end:
            # Removal or replacement invalidates a running worker until restart.
            if json.loads(Fernet(vault).decrypt(secret_file(path))) == lease:
                return lease["projectKey"]
        return None

    return policy, key


class WorkerHandler(Handler):
    def _route(self):
        if self.path.startswith("/internal/"):
            require(self.headers.get_all("Host", []) == [self.server.authority])
            require(not any(key in self.headers for key in
                            ("Transfer-Encoding", "Content-Encoding", "Expect", "Origin")))
            auth = self.headers.get_all("Authorization", [])
            require(len(auth) == 1 and re.fullmatch(r"Bearer [A-Za-z0-9_-]{43}", auth[0]), 401)
            require(hmac.compare_digest(hashlib.sha256(auth[0][7:].encode()).hexdigest(),
                                        self.server.bootstrap), 401)
            if self.command == "POST" and self.path in ("/internal/activate", "/internal/revoke"):
                body = self._body()
                fields(body, "owner")
                if self.path == "/internal/revoke":
                    return self.server.revoke(body["owner"])
                return self.server.activate(body["owner"])
            if self.command == "POST" and self.path == "/internal/claim":
                fields(self._body())
                return self.server.claim()
            if self.command == "GET" and self.path == "/internal/budget":
                self._body()
                return self.server.ledger.private_budget()
            if self.command == "GET" and self.path == "/internal/dispatch-state":
                self._body()
                return self.server.ledger.private_dispatch_state()
            raise Error(404)
        # Hosted users cannot issue or redeem a self-host QR, even if a
        # worker address is accidentally discoverable.
        if self.path in ("/v1/pair", "/v3/credentials", "/v3/funding"):
            raise Error(404)
        return super()._route()


class Worker(Service):
    def __init__(self, state, host, port, gateway_ip, bootstrap, *, credentials=None, reviewer=None,
                 claim_enabled=True, project=None, **kwargs):
        if not re.fullmatch(r"[0-9a-f]{64}", bootstrap):
            raise ValueError("invalid bootstrap digest")
        self.gateway_ip = ipaddress.IPv4Address(gateway_ip)
        if not any(self.gateway_ip in network for network in HOSTS):
            raise ValueError("private gateway address required")
        if type(claim_enabled) is not bool:
            raise ValueError("explicit hosted claim policy required")
        self.claim_enabled = claim_enabled
        self.bootstrap = bootstrap
        self.claim_lock = threading.Lock()
        # Reviewer injection is a test-only interface; CLI always uses the
        # dedicated credential manager.
        if credentials is not None and (credentials.allow_byok or credentials.default_funding != "trial"):
            raise ValueError("Hosted credentials must be operator-managed only")
        options = {"credentials": credentials} if credentials is not None else {"reviewer": reviewer}
        if credentials is None and reviewer is None:
            raise ValueError("managed credentials required")
        if project is not None and (not isinstance(project, Sponsored) or credentials is None):
            raise ValueError("Sponsored workers require a project")
        super().__init__(state, host, port, "live", limits=project or Limits(LIMIT, LIMIT),
                         managed_trial=credentials is not None and project is None, **options, **kwargs)
        self.RequestHandlerClass = WorkerHandler
        try:
            self.ledger.enable_hosted_dispatch()
            with self.ledger.lock, self.ledger.db:
                self.ledger.db.execute("CREATE TABLE IF NOT EXISTS hosted_claim (slot INTEGER PRIMARY KEY CHECK(slot=1))")
                self.ledger.db.execute("CREATE TABLE IF NOT EXISTS hosted_claim_policy (slot INTEGER PRIMARY KEY CHECK(slot=1), enabled INTEGER NOT NULL CHECK(enabled IN (0,1)))")
                row = self.ledger.db.execute("SELECT enabled FROM hosted_claim_policy WHERE slot=1").fetchone()
                if row is None:
                    if not claim_enabled and (self.ledger.db.execute("SELECT 1 FROM hosted_claim").fetchone()
                                              or self.ledger.db.execute("SELECT 1 FROM devices").fetchone()):
                        raise ValueError("cannot repurpose existing claimed worker as spare")
                    self.ledger.db.execute("INSERT INTO hosted_claim_policy VALUES (1,?)", (int(claim_enabled),))
                elif row[0] != int(claim_enabled):
                    raise ValueError("immutable hosted claim policy changed")
        except BaseException:
            self.server_close()
            raise

    def verify_request(self, request, client_address):
        return ipaddress.ip_address(client_address[0]) == self.gateway_ip

    def activate(self, owner):
        require(self.claim_enabled and self.ledger.sponsored and type(owner) is str
                and re.fullmatch(r"[a-f0-9]{64}", owner), 401)
        with self.claim_lock, self.ledger.lock, self.ledger.db:
            db = self.ledger.db
            if db.execute("SELECT 1 FROM hosted_claim").fetchone():
                # An interrupted activation can resume, a revoked device cannot.
                self.ledger.authorize(owner)
            else:
                require(not db.execute("SELECT 1 FROM devices").fetchone(), 409)
                db.execute("INSERT INTO hosted_claim VALUES (1)")
                db.execute("INSERT INTO devices VALUES (?,?)", (owner, self.ledger.scope))
        return {"active": True}

    def revoke(self, owner):
        require(self.ledger.sponsored and type(owner) is str and re.fullmatch(r"[a-f0-9]{64}", owner), 401)
        with self.claim_lock:
            with self.ledger.lock, self.ledger.db:
                db = self.ledger.db
                # Persist a tombstone even before first activation. A lost
                # acknowledgement can be retried without creating a device.
                db.execute("INSERT OR IGNORE INTO hosted_claim VALUES (1)")
                if not db.execute("SELECT 1 FROM devices").fetchone():
                    return {"revoked": True}
                self.ledger.authorize(owner)
            return self.ledger.request(owner, "revoke", None, None)

    def claim(self):
        require(not self.ledger.sponsored, 401)
        # Spare synthetic partitions must exist for a full cohort inventory,
        # but can never authorize a device, funding change or provider turn.
        require(self.claim_enabled, 503)
        # Irrevocably consume the slot before issuing a device token. A crash
        # after consumption is a manual recovery blocker, never a second device.
        with self.claim_lock:
            with self.ledger.lock, self.ledger.db:
                require(not self.ledger.db.execute("SELECT 1 FROM hosted_claim").fetchone(), 409)
                require(not self.ledger.db.execute("SELECT 1 FROM devices").fetchone(), 409)
                self.ledger.db.execute("INSERT INTO hosted_claim VALUES (1)")
            return self.ledger.register()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, required=True)
    args = parser.parse_args()
    os.umask(0o077)
    os.environ.pop("OPENAI_API_KEY", None)
    cfg = json.loads(secret_file(args.config))
    fields(cfg, "state", "host", "port", "gatewayIP", "bootstrapFile", "vaultKeyFile", "trialKeyFile",
           "cohort", "slot")
    cohort, slot = cfg["cohort"], cfg["slot"]
    if cohort not in ("synthetic", "testers") or slot not in ("a", "b", "c"):
        raise ValueError("unexpected hosted slot")
    binding = bootstrap_digest(Path(cfg["bootstrapFile"]))
    state = Path(cfg["state"])
    if state.resolve() != state or not state.is_dir() or state.stat().st_mode & 0o077:
        raise ValueError("private preprovisioned state required")
    from .credentials import CredentialManager
    # An explicit mount for THIS slot; no shared or ambient keys.
    trial = cfg["trialKeyFile"]
    if trial is not None and (type(trial) is not str or not trial):
        raise ValueError("explicit provider path or null synthetic spare required")
    if (trial is None) != (cohort == "synthetic" and slot != "a"):
        raise ValueError("funded role mismatch")
    vault = secret_file(Path(cfg["vaultKeyFile"])).strip()
    project = operator_key = None
    if cohort == "testers":
        project, operator_key = project_credential(trial, vault, slot, binding)
    elif trial is not None:
        operator_key = lambda: trial_credential(trial, cohort=cohort, slot=slot, binding=binding)
    manager = CredentialManager(state, vault,
                                default_funding="trial", operator_key=operator_key, allow_byok=False)
    with Worker(state, cfg["host"], cfg["port"], cfg["gatewayIP"],
                binding, credentials=manager, project=project,
                claim_enabled=trial is not None) as worker:
        worker.run_until_stopped()


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit("Hosted worker unavailable. Inspect the approved private deployment.")
