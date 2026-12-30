"""Per-installation gateway; loopback behind a separately approved HTTPS proxy."""
import argparse
import base64
import hmac
from contextlib import closing
from dataclasses import dataclass
import hashlib
import http.client
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import socketserver
import sqlite3
import ssl
import stat
import sys
import threading
import time

from .app_attest import AppAttest, client_hash, key_id
from .hosted_worker import LIMIT, secret_file
from .protocol import MAX_BODY, Error, decode_body, fields, require, validate_action
from .server import Handler, HOSTS
from .storage import CENT, HOLD, Sponsored, private_state

TOKEN = re.compile(r"[A-Za-z0-9_-]{43}")
DIGEST = re.compile(r"[0-9a-f]{64}")
HOSTED_AUTHORITY = "photo-curator-staging.innosage.co:8443"
SLOTS = ("a", "b", "c")
MAX_REPLY = 2 * 1024 * 1024
METHODS = {
    "/v1/budget": {"GET"}, "/v2/budget": {"GET"},
    "/v1/device": {"DELETE"}, "/v3/service": {"GET"},
    "/v1/jobs": {"POST"}, "/v2/jobs": {"POST"},
}
CONSENT = f"openai-luna-medium-1/{LIMIT}/{LIMIT}/54"


def digest(value):
    return hashlib.sha256(value.encode("ascii")).hexdigest()


def allowed(method, path):
    if path in METHODS:
        return method in METHODS[path]
    match = re.fullmatch(r"/v[12]/jobs/[0-9a-fA-F-]{36}(?:/(action|evidence|export))?", path)
    return bool(match and method in {None: {"GET", "DELETE"}, "action": {"POST"},
                                    "evidence": {"POST"}, "export": {"GET"}}[match[1]])


def paid_route(method, path, body):
    """The worker's exact action validator decides which actions cannot dispatch.

    Unknown/new work commands are never automatically classified as nonpaid.
    Creation cannot immediately send, but admission to a new review is guarded.
    """
    if method != "POST":
        return False
    if path in ("/v1/jobs", "/v2/jobs") or path.endswith("/evidence"):
        return True
    if path.endswith("/action"):
        name = validate_action(body)
        return not (name in ("cancel", "finish", "lock", "unlock", "keep", "exclude", "replace")
                    or name == "audio" and body["enabled"] is False)
    # A newly added POST route is guarded until its semantics are reviewed.
    return True


class WorkerRejected(Error):
    """Explicit worker HTTP rejection before work admission."""


@dataclass(frozen=True)
class Target:
    host: str
    port: int
    pin: str
    certificate: Path
    bootstrap_file: Path

    def __post_init__(self):
        ip = ipaddress.IPv4Address(self.host)
        if str(ip) != self.host or not any(ip in net for net in HOSTS):
            raise ValueError("not a private worker address")
        if type(self.port) is not int or not 0 < self.port <= 65535 or not DIGEST.fullmatch(self.pin):
            raise ValueError("invalid private route")
        # Certificate is public, but the approved file must be exactly a leaf.
        if not self.certificate.is_file() or self.certificate.is_symlink():
            raise ValueError("invalid trust anchor")
        pem = self.certificate.read_text()
        if pem.count("-----BEGIN CERTIFICATE-----") != 1 or "PRIVATE KEY" in pem:
            raise ValueError("public leaf only")
        der = ssl.PEM_cert_to_DER_cert(pem)
        if hashlib.sha256(der).hexdigest() != self.pin:
            raise ValueError("pin mismatch")

    def binding(self):
        secret = self.bootstrap()
        return digest(f"{self.host}:{self.port}/{self.pin}/{digest(secret)}")

    def bootstrap(self):
        token = secret_file(self.bootstrap_file).decode("ascii").strip()
        if not TOKEN.fullmatch(token):
            raise ValueError("invalid bootstrap")
        return token

    def call(self, method, path, token, body=None, consent=None, settings=False, *, dispatch=None):
        trust = ssl.create_default_context(cafile=str(self.certificate))
        trust.minimum_version = ssl.TLSVersion.TLSv1_2
        timeout = 2 if path == "/internal/dispatch-state" else 10
        link = http.client.HTTPSConnection(self.host, self.port, context=trust, timeout=timeout)
        try:
            link.connect()
            require(hashlib.sha256(link.sock.getpeercert(True)).hexdigest() == self.pin, 503)
            headers = {"Authorization": "Bearer " + token}
            if consent is not None:
                headers["X-Curator-Consent"] = consent
            if dispatch is not None:
                headers["X-Curator-Dispatch"] = dispatch
            if settings:
                headers["X-Curator-Settings"] = "1"
            payload = None
            if body is not None:
                payload = json.dumps(body, separators=(",", ":"), allow_nan=False).encode()
                require(len(payload) <= MAX_BODY, 413)
                headers["Content-Type"] = "application/json"
            link.request(method, path, body=payload, headers=headers)
            response = link.getresponse()
            if response.status != 200:
                code = response.status
                if code in (400,401,403,404,409,410,413,422,429):
                    raise WorkerRejected(code)
                raise Error(503)
            require(response.headers.get_content_type() == "application/json", 503)
            data = response.read(MAX_REPLY + 1)
            require(len(data) <= MAX_REPLY, 503)
            return decode_body(data)
        finally:
            link.close()


def validate_project(project):
    fields(project, "authorization", "policy", "projectCents", "notBefore", "expiresAt", "appAttest")
    Sponsored(project["authorization"])
    require(project["policy"] == Sponsored.consent and type(project["projectCents"]) is int
            and HOLD // CENT <= project["projectCents"] <= 1_000_000
            and type(project["notBefore"]) is type(project["expiresAt"]) is int
            and 0 < project["expiresAt"] - project["notBefore"] <= 86400, 503)


class Registry:
    def __init__(self, state, targets, invites=None, *, clock=time.time, project=None, initialize=False):
        if set(targets) != set(SLOTS) or len({(t.host,t.port) for t in targets.values()}) != 3:
            raise ValueError("exactly three distinct workers required")
        if len({t.pin for t in targets.values()}) != 3 or len({digest(t.bootstrap()) for t in targets.values()}) != 3:
            raise ValueError("distinct worker trust required")
        self.state, self.targets, self.clock = state, targets, clock
        if project is not None:
            validate_project(project)
        self.project = dict(project) if project is not None else None
        self.attest = AppAttest(project["appAttest"]) if project else None
        self.challenges = {}
        self.registration_lock = threading.Lock()
        if (project and invites is not None) or (initialize and not project):
            raise ValueError("separate synthetic and installation access")
        create = initialize or invites is not None
        self.consent = Sponsored.consent if self.project else CONSENT
        self.lock = threading.Lock()
        self.dispatch_lock = threading.Lock()
        self.ownership = private_state(state)
        self.ownership.__enter__()
        try:
            file = state / "routes.sqlite"
            if create == file.exists() or file.is_symlink():
                raise ValueError("explicit first initialization; never recreate route state")
            fd = os.open(file, os.O_RDWR | os.O_NOFOLLOW | (os.O_CREAT | os.O_EXCL if create else 0), 0o600)
            try:
                info = os.fstat(fd)
                if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode & 0o077 or info.st_nlink != 1:
                    raise ValueError("private route state required")
            finally:
                os.close(fd)
            self.db = sqlite3.connect(file, check_same_thread=False)
            self.db.executescript("PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON;")
            if create:
                if not self.project and set(invites) != set(SLOTS):
                    raise ValueError("exact three preapproved invites required")
                with self.db:
                    self.db.execute("CREATE TABLE funding_policy (binding TEXT NOT NULL)")
                    self.db.execute("INSERT INTO funding_policy VALUES (?)", (self._policy_binding(),))
                    self.db.execute("""CREATE TABLE slots (slot TEXT PRIMARY KEY, binding TEXT NOT NULL,
                        invitation TEXT UNIQUE, expires INTEGER NOT NULL, consumed INTEGER NOT NULL,
                        token TEXT UNIQUE)""")
                    for slot in SLOTS:
                        if self.project:
                            self.db.execute("INSERT INTO slots VALUES(?,?,NULL,?,0,NULL)",
                                            (slot, targets[slot].binding(), project["expiresAt"]))
                            continue
                        item = invites[slot]
                        fields(item, "digest", "expires")
                        require(type(item["digest"]) is str and DIGEST.fullmatch(item["digest"]))
                        require(type(item["expires"]) is int and clock() < item["expires"] <= clock() + 86400)
                        self.db.execute("INSERT INTO slots VALUES(?,?,?,?,0,NULL)",
                                        (slot, targets[slot].binding(), item["digest"], item["expires"]))
                    if self.project:
                        self.db.execute("""CREATE TABLE installations (
                            key TEXT PRIMARY KEY, slot TEXT NOT NULL UNIQUE, point BLOB NOT NULL UNIQUE,
                            counter INTEGER NOT NULL CHECK(counter >= 0),
                            revoked INTEGER NOT NULL CHECK(revoked IN (0,1,2)))""")
                        self.db.execute("""CREATE TABLE project_accounting (
                            slot TEXT PRIMARY KEY, checkpoint TEXT NOT NULL, micros INTEGER NOT NULL,
                            awaiting INTEGER NOT NULL, held INTEGER NOT NULL)""")
                        self.db.executemany("INSERT INTO project_accounting VALUES(?,?,0,0,0)",
                                            [(slot, project["authorization"]) for slot in SLOTS])
            if create or not self.project:
                with self.db:
                    self.db.execute("CREATE TABLE IF NOT EXISTS dispatch_pending "
                                    "(singleton INTEGER PRIMARY KEY CHECK(singleton=1), "
                                    "slot TEXT NOT NULL, path TEXT NOT NULL, job TEXT, started INTEGER NOT NULL)")
            if self.project:
                self._checkpoints()
                self.db.execute("SELECT slot FROM dispatch_pending")
            if self.db.execute("SELECT binding FROM funding_policy").fetchall() != [(self._policy_binding(),)]:
                raise ValueError("Immutable funding policy changed")
            rows = self.db.execute("SELECT slot,binding FROM slots").fetchall()
            if dict(rows) != {slot: t.binding() for slot,t in targets.items()}:
                raise ValueError("immutable slot bindings changed")
            if self.project:
                for slot, consumed, key, point, counter, revoked in self.db.execute(
                        "SELECT slot,consumed,key,point,counter,revoked FROM slots LEFT JOIN installations USING(slot)"):
                    require((consumed == 0 and key is None) or
                            (consumed == 1 and key_id(point) == key and type(counter) is int and counter >= 0
                             and revoked in (0, 1, 2)), 503)
        except BaseException:
            if hasattr(self,"db"):
                self.db.close()
            self.ownership.__exit__(None,None,None)
            raise

    def _policy_binding(self):
        return digest(json.dumps(self.project or "synthetic-v2", sort_keys=True))

    def close(self):
        self.db.close()
        self.ownership.__exit__(None,None,None)

    def claim(self, code):
        require(not self.project, 401)
        require(type(code) is str and TOKEN.fullmatch(code), 401)
        with self.lock, self.db:
            row = self.db.execute("SELECT slot,expires,consumed FROM slots WHERE invitation=?", (digest(code),)).fetchone()
            require(row and not row[2], 401)
            require(self.clock() < row[1], 410)
            slot = row[0]
            self.db.execute("UPDATE slots SET consumed=1 WHERE slot=?", (slot,))
        target = self.targets[slot]
        value = target.call("POST","/internal/claim",target.bootstrap(),{})
        fields(value, "token","mode","provider")
        require(value["mode"] == "live" and value["provider"] == "OpenAI" and
                type(value["token"]) is str and TOKEN.fullmatch(value["token"]), 503)
        with self.lock, self.db:
            self.db.execute("UPDATE slots SET token=? WHERE slot=? AND consumed=1 AND token IS NULL",
                            (digest(value["token"]),slot))
        return value

    def challenge(self, key):
        require(self.attest and type(key) is str and TOKEN.fullmatch(key), 401)
        with self.lock:
            now = time.monotonic()
            self.challenges = {k: v for k, v in self.challenges.items() if v[1] > now}
            require(len(self.challenges) < 512, 429)
            registered = self.db.execute("SELECT 1 FROM installations WHERE key=?", (key,)).fetchone()
            challenge = secrets.token_urlsafe(32)
            self.challenges[challenge] = (key, now + 90)
            return dict(challenge=challenge, registered=bool(registered))

    def _consume(self, key, challenge):
        require(self.attest and type(key) is str and TOKEN.fullmatch(key)
                and type(challenge) is str and TOKEN.fullmatch(challenge), 401)
        with self.lock:
            pending = self.challenges.pop(challenge, None)
        require(pending and pending[0] == key and pending[1] > time.monotonic(), 401)

    def reconcile(self, key, challenge):
        # Serialize against registration all the way through its SQLite commit.
        # A confirmed negative must also invalidate a late HTTP submission.
        require(self.attest and type(key) is str and TOKEN.fullmatch(key)
                and type(challenge) is str and TOKEN.fullmatch(challenge), 401)
        with self.registration_lock, self.lock:
            pending = self.challenges.get(challenge)
            if pending:
                require(pending[0] == key, 401)
                del self.challenges[challenge]
            row = self.db.execute("SELECT 1 FROM installations WHERE key=?", (key,)).fetchone()
            return {"registered": bool(row)}  # Includes revoked installations. Never rotate those keys.

    def register(self, key, challenge, attestation):
        with self.registration_lock:
            return self._register(key, challenge, attestation)

    def _register(self, key, challenge, attestation):
        self._consume(key, challenge)
        point = self.attest.attest(key, attestation, client_hash("register", key, challenge))
        # Reserve a worker once, before any external write. A lost reply is
        # recoverable by the same key via a new challenge and signed request.
        with self.lock, self.db:
            require(self.project["notBefore"] <= self.clock() < self.project["expiresAt"], 410)
            require(key_id(point) == key and
                    not self.db.execute("SELECT 1 FROM installations WHERE key=?", (key,)).fetchone(), 401)
            row = self.db.execute("SELECT slot FROM slots WHERE consumed=0 ORDER BY slot LIMIT 1").fetchone()
            require(row, 429)
            self.db.execute("INSERT INTO installations VALUES(?,?,?,0,0)", (key, row[0], point))
            self.db.execute("UPDATE slots SET consumed=1 WHERE slot=?", row)
        return {"registered": True}

    def authenticate(self, key, challenge, assertion, method, path, body_digest, consent):
        self._consume(key, challenge)
        require(DIGEST.fullmatch(body_digest), 401)
        revoking = method == "DELETE" and path == "/v1/device"
        with self.lock:
            row = self.db.execute("SELECT point,slot,token FROM installations JOIN slots USING(slot) "
                                  "WHERE key=? AND (revoked=0 OR ?)", (key, revoking)).fetchone()
        require(row and key_id(row[0]) == key, 401)
        point, slot, recorded = row
        counter = self.attest.assertion(point, assertion, client_hash(
            "request", key, challenge, method, path, body_digest, consent))
        with self.lock, self.db:
            require(self.db.execute("UPDATE installations SET counter=? WHERE key=? AND counter<? "
                                    "AND (revoked=0 OR ?)", (counter, key, counter, revoking)).rowcount == 1, 401)
        # The phone's alias never authorizes a worker. Derive its separate,
        # private credential only after verifying this exact request.
        target = self.targets[slot]
        bootstrap = target.bootstrap()
        token = self._worker_token(bootstrap, key)
        if revoking:
            return target, token  # Never activate an installation merely to remove it.
        if recorded is None:
            result = target.call("POST", "/internal/activate", bootstrap, {"owner": digest(token)})
            require(result == {"active": True}, 503)
            with self.lock, self.db:
                self.db.execute("UPDATE slots SET token=? WHERE slot=? AND token IS NULL", (digest(token), slot))
        else:
            require(recorded == digest(token), 401)
        return target, token

    @staticmethod
    def _worker_token(bootstrap, key):
        mac = hmac.digest(bootstrap.encode(), ("photo-curator-worker-v1/" + key).encode(), "sha256")
        return base64.urlsafe_b64encode(mac).decode().rstrip("=")

    def revoke(self, slot):
        # Block new signed work durably even if the worker cannot confirm
        # deletion. Keep both the slot and its original metering consumed.
        require(self.project and slot in self.targets, 401)
        with self.lock, self.db:
            row = self.db.execute("SELECT key,revoked FROM installations WHERE slot=?", (slot,)).fetchone()
            require(row, 404)
            if row[1] == 2:
                return {"revoked": True}
            self.db.execute("UPDATE installations SET revoked=1 WHERE slot=?", (slot,))
        target = self.targets[slot]
        bootstrap = target.bootstrap()
        token = self._worker_token(bootstrap, row[0])
        response = target.call("POST", "/internal/revoke", bootstrap, {"owner": digest(token)})
        require(response == {"revoked": True}, 503)
        with self.lock, self.db:
            self.db.execute("UPDATE installations SET revoked=2 WHERE slot=?", (slot,))
        return response

    def target(self, token):
        with self.lock:
            row = self.db.execute("SELECT slot FROM slots WHERE token=?", (digest(token),)).fetchone()
        require(row,401)
        return self.targets[row[0]]

    def _checkpoints(self):
        rows = self.db.execute("SELECT slot,checkpoint,micros,awaiting,held FROM project_accounting ORDER BY slot").fetchall()
        require(tuple(row[0] for row in rows) == SLOTS and all(
            type(head) is str and DIGEST.fullmatch(head) and type(amount) is int and amount >= 0
            and waiting in (0, 1) and held in (0, 1) for _, head, amount, waiting, held in rows), 503)
        return rows

    def _project_budget(self, parts):
        # The gateway owns the project ledger. A worker may settle only the
        # single outstanding dispatch at its exact checkpoint. An older worker,
        # even one with a valid key and zero-cost history, cannot undo a debit.
        for item in parts.values():
            fields(item, "authorization", "checkpoint", "reservedOrSpentMicros", "meteringHold", "inFlight")
            require(item["authorization"] == self.project["authorization"]
                    and type(item["checkpoint"]) is str and DIGEST.fullmatch(item["checkpoint"])
                    and type(item["reservedOrSpentMicros"]) is int and item["reservedOrSpentMicros"] >= 0
                    and type(item["meteringHold"]) is bool and type(item["inFlight"]) is bool, 503)
        with self.lock, self.db:
            pending = self.db.execute("SELECT slot FROM dispatch_pending").fetchone()
            for slot, head, settled, waiting, held in self._checkpoints():
                item = parts[slot]
                previous = (settled, waiting, held)
                raw, busy = item["reservedOrSpentMicros"], item["inFlight"]
                unknown = pending == (slot,)
                stale = (head != item.pop("checkpoint") or raw < settled
                         or (not waiting and (raw != settled or busy)))
                if held or unknown or stale or item["meteringHold"] or raw > settled + HOLD:
                    # Keep the reservation on an unknown admission. Never
                    # automatically clear a mismatch, even on another restart.
                    settled = max(raw, settled + (HOLD if (waiting or unknown) and not held else 0))
                    held, waiting = 1, 0
                elif waiting and not busy:
                    settled, waiting = raw, 0
                if (settled, waiting, held) != previous:
                    self.db.execute("UPDATE project_accounting SET micros=?,awaiting=?,held=? WHERE slot=?",
                                    (settled, waiting, held, slot))
                item.update(reservedOrSpentMicros=settled + HOLD * waiting, meteringHold=bool(held))
        total = sum(p["reservedOrSpentMicros"] for p in parts.values())
        ceiling = self.project["projectCents"]
        over = total > ceiling * CENT
        return {"totalCents": ceiling, "reservedOrSpentMicros": total, "overCap": over,
                "meteringHold": over or any(p["meteringHold"] for p in parts.values()), "workers": parts}

    def _budgets(self, dispatch=False):
        path = "/internal/dispatch-state" if dispatch or self.project else "/internal/budget"
        parts = {slot: self.targets[slot].call("GET", path, self.targets[slot].bootstrap())
                 for slot in SLOTS}
        if self.project:
            return self._project_budget(parts)
        for item in parts.values():
            fields(item, "totalCents", "reservedOrSpentMicros", "meteringHold", "overCap",
                   *(("inFlight",) if dispatch else ()))
            require(type(item["totalCents"]) is int and item["totalCents"] == LIMIT
                    and type(item["reservedOrSpentMicros"]) is int and item["reservedOrSpentMicros"] >= 0
                    and type(item["meteringHold"]) is bool and type(item["overCap"]) is bool
                    and item["overCap"] == (item["reservedOrSpentMicros"] > LIMIT * 10000)
                    and (not dispatch or type(item["inFlight"]) is bool), 503)
        total = sum(p["reservedOrSpentMicros"] for p in parts.values())
        # The isolated proof has one app cap. The two cold spares add no capacity.
        over = total > LIMIT * CENT or any(p["overCap"] for p in parts.values())
        return {"totalCents": LIMIT, "reservedOrSpentMicros": total, "overCap": over,
                "meteringHold": over or any(p["meteringHold"] for p in parts.values()), "workers": parts}

    def budget(self):
        with self.dispatch_lock:
            return self._budgets()

    def dispatch_status(self):
        """Stopped-gateway operator audit only; never clear an ambiguous latch."""
        with self.dispatch_lock:
            with self.lock:
                pending = self.db.execute("SELECT slot,path,job,started FROM dispatch_pending").fetchone()
            receipt = dict(zip(("slot", "path", "job", "started"), pending)) if pending else None
            report = {"pendingDispatch": bool(pending), "pendingReceipt": receipt}
            try:
                return self._budgets(dispatch=True) | report | {"workerStateKnown": True}
            except Exception:
                return report | {"workerStateKnown": False}

    def _project_ready(self, report):
        return (self.project["notBefore"] <= self.clock() < self.project["expiresAt"]
                and not report["meteringHold"] and not any(p["inFlight"] for p in report["workers"].values())
                and report["reservedOrSpentMicros"] + HOLD <= report["totalCents"] * CENT)

    def terms(self, target, token):
        # Validate the device independently at its worker before reporting availability.
        data = target.call("GET", "/v2/budget", token)
        fields(data, "policy", "available")
        require(data["policy"] == self.consent and type(data["available"]) is bool, 503)
        with self.lock:
            pending = self.db.execute("SELECT 1 FROM dispatch_pending").fetchone()
        return dict(policy=self.consent, available=data["available"] and not pending
                    and self._project_ready(self.budget()))

    def dispatch(self, target, method, path, token, body, consent, settings):
        # No worker may start another paid turn before the preceding turn is
        # settled, even if a cancellation has already removed the active job.
        # Pending is durable BEFORE network IO; unknown admission never retries.
        if not self.dispatch_lock.acquire(blocking=False):
            raise Error(503)
        try:
            with self.lock:
                require(not self.db.execute("SELECT 1 FROM dispatch_pending").fetchone(), 503)
            started = time.monotonic()
            try:
                report = self._budgets(dispatch=True)
            except Exception:
                raise Error(503) from None
            require(time.monotonic() - started < 6 and not report["meteringHold"] and not any(
                    worker["inFlight"] for worker in report["workers"].values()), 503)
            if self.project:
                require(consent == self.consent, 403)
                require(self._project_ready(report), 429)
            else:
                require(report["reservedOrSpentMicros"] + HOLD <= LIMIT * CENT, 429)
            slot, = [name for name, worker in self.targets.items() if worker is target]
            # Store an opaque job identifier and route only (no token, body,
            # prompt, image or key) for explicit operator reconciliation.
            match = re.fullmatch(r"/v[12]/jobs/([0-9a-fA-F-]{36})(?:/(?:action|evidence))?", path)
            job = match[1] if match else body.get("id")
            job = job if type(job) is str and re.fullmatch(r"[0-9a-fA-F-]{36}", job) else None
            options = {}
            with self.lock, self.db:
                if self.project:
                    require(self.db.execute("SELECT 1 FROM installations WHERE slot=? AND revoked=0",
                                            (slot,)).fetchone(), 401)
                    head, = self.db.execute("SELECT checkpoint FROM project_accounting WHERE slot=?", (slot,)).fetchone()
                    next_head = secrets.token_hex(32)
                    options["dispatch"] = head + ":" + next_head
                self.db.execute("INSERT INTO dispatch_pending VALUES(1,?,?,?,?)",
                                (slot, path, job, int(self.clock())))
            try:
                result = target.call(method, path, token, body, consent, settings, **options)
            except WorkerRejected:
                # Auth/validation/limit rejection did not commit an admission.
                with self.lock, self.db:
                    self.db.execute("DELETE FROM dispatch_pending")
                raise
            except Exception:
                # Request may have committed; preserve the latch across restart.
                raise Error(503) from None
            with self.lock, self.db:
                if self.project:
                    require(self.db.execute("UPDATE project_accounting SET checkpoint=?,awaiting=1 "
                                            "WHERE slot=? AND checkpoint=? AND awaiting=0 AND held=0",
                                            (next_head, slot, head)).rowcount == 1, 503)
                self.db.execute("DELETE FROM dispatch_pending")
            return result
        finally:
            self.dispatch_lock.release()


def inventory(state, authority, targets, project=None):
    """Consistent read-only route issuance receipt, not current worker authentication."""
    require(authority == HOSTED_AUTHORITY and set(targets) == set(SLOTS))
    file = state / "routes.sqlite"
    for path, mode in ((state, stat.S_ISDIR), (file, stat.S_ISREG)):
        information = path.lstat()
        require(mode(information.st_mode) and information.st_uid == os.geteuid()
                and information.st_mode & 0o077 == 0)
    require(state.resolve() == state.absolute() and file.stat().st_nlink == 1)
    expected = {slot: targets[slot].binding() for slot in SLOTS}
    with closing(sqlite3.connect(file.as_uri() + "?mode=ro", uri=True)) as db:
        db.execute("PRAGMA query_only=ON")
        db.execute("BEGIN")
        if project:
            require(db.execute("SELECT binding FROM funding_policy").fetchall() ==
                    [(digest(json.dumps(project, sort_keys=True)),)], 503)
        rows = db.execute("SELECT slot,binding,invitation,expires,consumed,token IS NOT NULL FROM slots ORDER BY slot").fetchall()
        require(len(rows) == 3 and {r[0]:r[1] for r in rows} == expected)
        slots = {}
        for slot, _, invitation, expires, consumed, registered in rows:
            require((invitation is None if project else type(invitation) is str and DIGEST.fullmatch(invitation))
                    and type(expires) is int and consumed in (0, 1) and registered in (0, 1)
                    and (not registered or consumed))
            slots[slot] = {"consumed": bool(consumed), "expires": expires, "hasRecordedRouteToken": bool(registered)}
            if project:
                require(expires == project["expiresAt"] and consumed == db.execute(
                    "SELECT count(*) FROM installations WHERE slot=?", (slot,)).fetchone()[0])
            else:
                slots[slot]["inviteSHA256"] = invitation
    binding = digest(json.dumps({"authority":authority,"workers":expected}, sort_keys=True,
                                separators=(",", ":")))
    result = {"authority":authority, "workerBindingSHA256":binding, "slots":slots, "observedAt":int(time.time())}
    if project:
        result["appAttest"] = project["appAttest"]
    return result


class GatewayHandler(Handler):
    def _body(self, expected_digest=None):
        limit = {"/v3/invite/claim": 512, "/v3/device/challenge": 512,
                 "/v3/device/reconcile": 512, "/v3/device/register": 33792}.get(self.path)
        if limit is not None and self.command == "POST":
            lengths = self.headers.get_all("Content-Length", [])
            require(len(lengths) == 1 and re.fullmatch(r"[0-9]{1,12}", lengths[0]))
            require(int(lengths[0]) <= limit, 413)
        return super()._body(expected_digest)

    def _route(self):
        require(self.headers.get_all("Host", []) == [self.server.authority])
        require(not any(key in self.headers for key in
                        ("Transfer-Encoding","Content-Encoding","Expect","Origin")))
        require(len(self.path) <= 200 and re.fullmatch(r"/[A-Za-z0-9/_-]+",self.path)
                and "//" not in self.requestline)
        registry = self.server.registry
        if self.command == "POST" and self.path in ("/v3/device/challenge", "/v3/device/register", "/v3/device/reconcile"):
            require(registry.attest and not self.headers.get_all("Authorization", []), 401)
            body = self._body()
            if self.path == "/v3/device/challenge":
                fields(body, "key")
                return registry.challenge(body["key"])
            if self.path == "/v3/device/reconcile":
                fields(body, "key", "challenge")
                return registry.reconcile(**body)
            fields(body, "key", "challenge", "attestation")
            return registry.register(**body)
        if self.command == "POST" and self.path == "/v3/invite/claim":
            require(not registry.project, 401)
            require(not self.headers.get_all("Authorization",[]))
            body = self._body()
            fields(body,"code")
            return self.server.registry.claim(body["code"])
        require(allowed(self.command,self.path),404)
        auth = self.headers.get_all("Authorization",[])
        require(len(auth)==1 and auth[0].startswith("Bearer ") and TOKEN.fullmatch(auth[0][7:]),401)
        token = auth[0][7:]
        proofs = self.headers.get_all("X-Curator-Consent",[])
        audits = self.headers.get_all("X-Curator-Settings",[])
        require(proofs in ([],[self.server.registry.consent]) and audits in ([],["1"]),403)
        expected_digest = None
        if registry.attest:
            def single(name):
                values = self.headers.get_all("X-Curator-" + name, [])
                require(len(values) == 1, 401)
                return values[0]
            require(audits == ["1"], 401)
            expected_digest = single("Body")
            target, token = registry.authenticate(token, single("Challenge"), single("Assertion"),
                                                   self.command, self.path, expected_digest,
                                                   proofs[0] if proofs else "")
            if self.command != "POST":
                require(expected_digest == digest(""), 401)
        else:
            target = registry.target(token)
        body = self._body(expected_digest)
        consent = proofs[0] if proofs else None
        settings = audits == ["1"]
        if registry.attest and self.path == "/v1/device":
            return registry.revoke(next(slot for slot, worker in registry.targets.items() if worker is target))
        if self.server.registry.project and self.path in ("/v1/budget", "/v2/budget"):
            return self.server.registry.terms(target, token)
        if paid_route(self.command, self.path, body):
            return self.server.registry.dispatch(target, self.command, self.path, token, body, consent, settings)
        return target.call(self.command, self.path, token, body, consent, settings)


class Gateway(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = False

    def __init__(self, registry, port, authority):
        if authority != HOSTED_AUTHORITY or type(port) is not int or not 0 <= port <= 65535:
            raise ValueError("fixed HTTPS proxy authority required")
        self.registry,self.authority = registry, authority
        self.connections = threading.BoundedSemaphore(12)
        super().__init__(("127.0.0.1",port),GatewayHandler)

    def handle_error(self, request, client_address):
        # Request bodies, credentials and exception details never reach logs.
        pass

    def process_request(self, request, client_address):
        if not self.connections.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request,client_address)
        except BaseException:
            self.connections.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            request.settimeout(10)
            super().process_request_thread(request,client_address)
        finally:
            self.connections.release()


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("initialize","serve","budget","inventory","dispatch-status","revoke-installation"))
    parser.add_argument("--config",type=Path,required=True)
    parser.add_argument("--invites",type=Path)
    parser.add_argument("--slot", choices=SLOTS)
    args=parser.parse_args()
    if (args.command == "revoke-installation") != bool(args.slot):
        parser.error("Only revoke-installation requires a worker slot")
    os.umask(0o077)
    cfg=json.loads(secret_file(args.config))
    fields(cfg,"state","authority","port","workers", *(("projectFile",) if "projectFile" in cfg else ()))
    project = None
    if "projectFile" in cfg:
        project = json.loads(secret_file(Path(cfg["projectFile"])))
        validate_project(project)
    require(cfg["authority"] == HOSTED_AUTHORITY, 400)
    targets={}
    for slot,item in cfg["workers"].items():
        fields(item,"host","port","pin","certificate","bootstrapFile")
        targets[slot]=Target(item["host"],item["port"],item["pin"],Path(item["certificate"]),Path(item["bootstrapFile"]))
    if (args.command=="initialize" and project is None) != (args.invites is not None):
        raise ValueError("first initialization requires exact invite digest file")
    invites=json.loads(secret_file(args.invites)) if args.invites else None
    if args.command == "inventory":
        print(json.dumps(inventory(Path(cfg["state"]), cfg["authority"], targets, project), sort_keys=True))
        return
    with closing(Registry(Path(cfg["state"]),targets,invites,project=project,
                          initialize=bool(project and args.command == "initialize"))) as registry:
        if args.command=="serve":
            if not cfg["port"]:
                raise ValueError("fixed loopback port required")
            with Gateway(registry,cfg["port"],cfg["authority"]) as gateway:
                gateway.serve_forever()
        elif args.command=="revoke-installation":
            print(json.dumps(registry.revoke(args.slot)))
        elif args.command=="budget":
            print(json.dumps(registry.budget()))
        elif args.command=="dispatch-status":
            print(json.dumps(registry.dispatch_status()))


if __name__=="__main__":
    try:
        main()
    except Exception:
        sys.exit("Hosted gateway unavailable. Inspect the approved private deployment.")
