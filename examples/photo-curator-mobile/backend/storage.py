"""Local storage and transactions. A single process owns each private state directory."""

from dataclasses import dataclass
from decimal import Decimal, ROUND_CEILING
import fcntl
from functools import partial
import hashlib
import json
import os
import queue
import secrets
import sqlite3
import stat
import threading
from contextlib import contextmanager

from .jobs import Job, fingerprint
from .review_support.transport import ModelUnavailable
from .protocol import Error, check_usage, decode_upload, fields, integer, require, validate_create

SCHEMA = """
PRAGMA foreign_keys = ON;
PRAGMA secure_delete = ON;
PRAGMA journal_mode = DELETE;
PRAGMA synchronous = FULL;
CREATE TABLE IF NOT EXISTS spend (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), micros INTEGER NOT NULL CHECK(micros>=0)
);
INSERT OR IGNORE INTO spend VALUES(1, 0);
CREATE TABLE IF NOT EXISTS metering_hold (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1)
);

CREATE TABLE IF NOT EXISTS devices (
    owner TEXT PRIMARY KEY, scope TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS jobs (
    owner TEXT REFERENCES devices ON DELETE CASCADE, id TEXT, snapshot TEXT NOT NULL,
    work TEXT NOT NULL, due REAL NOT NULL, PRIMARY KEY(owner, id)
);
CREATE TABLE IF NOT EXISTS media (
    owner TEXT, job TEXT, request TEXT, part INTEGER, payload BLOB NOT NULL,
    PRIMARY KEY(owner, job, request, part),
    FOREIGN KEY(owner, job) REFERENCES jobs ON DELETE CASCADE
);
"""


# Worst case under the documented standard rates, including long-context
# multipliers and treating every input as a 12h cache write. No tools.
# 1,050,000 x $0.50/M + 8,192 x $0.75/M = $0.531144, rounded up.
HOLD = 540_000
CENT = 10_000
TRIAL_LIMIT = 110
TRIAL_TURNS = 2


@dataclass(frozen=True)
class Sponsored:
    """Only a serialized gateway may admit work against the shared project."""
    authorization: str
    consent = "openai-luna-medium-sponsored-1"

    def __post_init__(self):
        if (type(self.authorization) is not str or len(self.authorization) != 64
                or not set(self.authorization) <= set("0123456789abcdef")):
            raise ValueError("Missing project authorization")


@dataclass(frozen=True)
class Limits:
    job: int
    total: int

    @property
    def consent(self):
        # Protocol capability bound to the displayed terms, not a credential.
        return f"openai-luna-medium-1/{self.job}/{self.total}/{HOLD // CENT}"

    def __post_init__(self):
        if not (type(self.job) is type(self.total) is int and
                HOLD // CENT <= self.job <= self.total <= 1_000_000):
            raise ValueError("Specify positive job and lifetime limits in USD cents")


def digest(token):
    return hashlib.sha256(token.encode("ascii")).hexdigest()


@contextmanager
def private_state(path):
    path.mkdir(exist_ok=True, mode=0o700, parents=True)
    if path.is_symlink() or path.stat().st_uid != os.geteuid() or path.stat().st_mode & 0o077:
        raise ValueError("private directory required")
    fd = os.open(path / "owner.lock", os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield
    finally:
        os.close(fd)


def check_accounting(db, authorization):
    tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    if ((authorization is not None) != ("sponsored_project" in tables)
            or not {"spend", "metering_hold"} <= tables
            or db.execute("SELECT singleton,typeof(micros),micros>=0 FROM spend").fetchall() != [(1, "integer", 1)]):
        raise ValueError("Invalid accounting state")
    if authorization is not None:
        rows = db.execute("SELECT * FROM sponsored_project").fetchall()
        if (len(rows) != 1 or len(rows[0]) != 3 or rows[0][:2] != (1, authorization)
                or type(rows[0][2]) is not str or len(rows[0][2]) != 64
                or not set(rows[0][2]) <= set("0123456789abcdef")
                or not {"managed_credentials", "hosted_dispatch"} <= tables):
            raise ValueError("Hosted project state mismatch")


def database(path, *, authorization=None):
    target = path / "curator.sqlite"
    existing = target.exists()
    if target.is_symlink():
        raise ValueError("Private ledger required")
    if not existing:
        os.close(os.open(target, os.O_RDWR | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600))
    info = target.lstat()
    if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid()
            or info.st_mode & 0o077 or info.st_nlink != 1):
        raise ValueError("Private ledger required")
    # Recover a hot journal under the owner lock. Use the same non-creating
    # connection to validate committed accounting before any schema seeding.
    db = sqlite3.connect(target.absolute().as_uri() + "?mode=rw", uri=True, check_same_thread=False)
    try:
        if existing:
            check_accounting(db, authorization)
        db.executescript(SCHEMA)
        return db
    except BaseException:
        db.close()
        raise


class Ledger:
    """Serialize state transitions, never a model call, under the database lock."""

    def __init__(self, path, origin, mode, provider, clock, reviewer, limits=None, credentials=None,
                 *, managed_trial=False):
        self.scope = origin + "/" + mode
        self.mode, self.provider = mode, provider
        self.clock, self.review = clock, reviewer
        self.limits = limits
        self.credentials = credentials
        self.lock = threading.Lock()
        if type(managed_trial) is not bool or (managed_trial and (
                mode != "live" or limits != Limits(TRIAL_LIMIT, TRIAL_LIMIT))):
            raise ValueError("Managed trial requires exact live trial limits")
        self.managed_trial = managed_trial
        self.sponsored = isinstance(limits, Sponsored)
        if self.sponsored and (mode != "live" or credentials is None or credentials.allow_byok
                               or credentials.default_funding != "trial"):
            raise ValueError("Managed hosted credentials required")
        target = path / "curator.sqlite"
        existing_db = target.exists()
        if credentials is None and (path / "credentials.vault").exists():
            raise ValueError("Credential-enabled state needs its configured vault")
        if credentials is not None and credentials.path.exists() and not target.is_file():
            raise ValueError("Credential state requires persistent spend ledger")
        self.db = database(path, authorization=limits.authorization if self.sponsored else None)
        if self.sponsored and not existing_db:
            with self.db:
                self.db.execute("CREATE TABLE sponsored_project (singleton INTEGER PRIMARY KEY CHECK(singleton=1), "
                                "authorization TEXT NOT NULL, checkpoint TEXT NOT NULL)")
                self.db.execute("INSERT INTO sponsored_project VALUES (1,?,?)", (limits.authorization,) * 2)
        if credentials is None and self.db.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='managed_credentials'").fetchone():
            self.db.close()
            raise ValueError("Credential-enabled state needs its configured vault")
        if credentials is not None:
            try:
                devices = self.db.execute("SELECT COUNT(*) FROM devices").fetchone()[0]
                if devices > 1:
                    raise ValueError("Credential-enabled host requires one paired device")
                with self.db:
                    self.db.execute("CREATE TABLE IF NOT EXISTS managed_credentials "
                                    "(singleton INTEGER PRIMARY KEY CHECK(singleton=1))")
                    marker = self.db.execute("SELECT 1 FROM managed_credentials").fetchone()
                    if bool(marker) != credentials.path.exists():
                        raise ValueError("Credential/spend state mismatch; operator recovery required")
                    if devices == 0 and credentials.funding == "byok":
                        credentials.revoke()
                    credentials.initialize()
                    self.db.execute("INSERT OR IGNORE INTO managed_credentials VALUES(1)")
            except BaseException:
                self.db.close()
                raise
        try:
            with self.db:
                admitted = self.db.execute(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='trial_admission'").fetchone()
                if admitted and not managed_trial:
                    raise ValueError("Managed trial state requires managed trial policy")
                if managed_trial:
                    if not admitted:
                        self.db.execute("CREATE TABLE trial_admission ("
                                        "singleton INTEGER PRIMARY KEY CHECK(singleton=1), "
                                        "admitted INTEGER NOT NULL CHECK(admitted IN (0,1)), "
                                        "turns INTEGER NOT NULL CHECK(turns BETWEEN 0 AND 2), "
                                        "CHECK(admitted=1 OR turns=0))")
                        # Prior zero observed spend cannot prove a free turn or
                        # review was never admitted (including after deletion).
                        # Preserve reads; fail closed until operator reconciliation.
                        self.db.execute("INSERT INTO trial_admission VALUES(1,?,?)",
                                        (int(existing_db), TRIAL_TURNS if existing_db else 0))
                        if existing_db:
                            self.db.execute("INSERT OR IGNORE INTO metering_hold VALUES(1)")
                    elif self.db.execute("SELECT COUNT(*) FROM trial_admission").fetchone()[0] != 1:
                        raise ValueError("Missing managed trial admission; operator recovery required")
        except BaseException:
            self.db.close()
            raise
        self.queue = queue.SimpleQueue()
        self.closing = False
        self.dispatching = False
        self.hosted_dispatch = False
        self.sweep(restart=True)
        self.worker = threading.Thread(target=self._work, daemon=True)
        self.worker.start()

    def close(self):
        with self.lock:
            self.closing = True
            self.queue.put(None)
        self.worker.join()
        self.db.close()

    def register(self):
        with self.lock, self.db:
            require(self.db.execute("SELECT COUNT(*) FROM devices").fetchone()[0] < (1 if self.credentials else 16), 429)
            token = secrets.token_urlsafe(32)
            self.db.execute("INSERT INTO devices VALUES (?,?)", (digest(token), self.scope))
            return dict(token=token, mode=self.mode, provider=self.provider)

    def authorize(self, owner):
        require(self.db.execute("SELECT 1 FROM devices WHERE owner=? AND scope=?",
                                (owner, self.scope)).fetchone(), 401)

    def check(self, owner):
        with self.lock:
            self.authorize(owner)

    def _metering_hold(self):
        return bool(self.db.execute("SELECT 1 FROM metering_hold").fetchone())

    def _raw_spent(self):
        return self.db.execute("SELECT micros FROM spend WHERE singleton=1").fetchone()[0]

    def _private_budget(self):
        if self.limits is None:
            raise ValueError("No live budget")
        raw = self._raw_spent()
        if self.sponsored:
            checkpoint, = self.db.execute("SELECT checkpoint FROM sponsored_project WHERE singleton=1").fetchone()
            return dict(authorization=self.limits.authorization, checkpoint=checkpoint, reservedOrSpentMicros=raw,
                        meteringHold=self._metering_hold())
        return dict(totalCents=self.limits.total, reservedOrSpentMicros=raw,
                    meteringHold=self._metering_hold(), overCap=raw > self.limits.total * CENT)

    def private_budget(self):
        """Internal only: report unclipped accounting, including anomalies."""
        with self.lock:
            return self._private_budget()

    def enable_hosted_dispatch(self):
        """Called by hosted Worker before serving; self-host behavior unchanged."""
        with self.lock, self.db:
            self.db.execute("CREATE TABLE IF NOT EXISTS hosted_dispatch "
                            "(singleton INTEGER PRIMARY KEY CHECK(singleton=1))")
            if self.db.execute("SELECT 1 FROM hosted_dispatch").fetchone():
                # Previous process exited without a known local settlement.
                # Keep the marker and require explicit operator reconciliation.
                self.db.execute("INSERT OR IGNORE INTO metering_hold VALUES(1)")
            self.hosted_dispatch = True

    def private_dispatch_state(self):
        """Atomically observe budget and unsettled queued/in-flight work."""
        with self.lock:
            # Cancel/delete removes the current job, not the already running
            # provider call. Keep the explicit in-process flag until settlement.
            busy = self.dispatching or (self.hosted_dispatch and bool(
                self.db.execute("SELECT 1 FROM hosted_dispatch").fetchone())) or any(
                    json.loads(row[0])["current"] is not None
                    for row in self.db.execute("SELECT work FROM jobs"))
            return self._private_budget() | {"inFlight": busy}

    def _remaining(self):
        if self._metering_hold():
            return 0
        return max(0, self.limits.total * CENT - self._raw_spent())

    def _trial_state(self):
        return self.db.execute("SELECT admitted,turns FROM trial_admission WHERE singleton=1").fetchone()

    def _funded(self, job):
        if self.sponsored:
            return self.hosted_dispatch and not self._metering_hold()
        if self.managed_trial and self._trial_state()[1] >= TRIAL_TURNS:
            return False
        return self.limits is None or min(self._remaining(), self.limits.job * CENT
                                          - job.work.get("micros", 0)) >= HOLD

    def _exhausted(self, key, job):
        if self._funded(job):
            return False
        if self.managed_trial and self._trial_state()[1] >= TRIAL_TURNS:
            return True
        if self.sponsored or self._metering_hold():
            return True
        # Another job's in-flight reservation may be refunded. Never erase this
        # review's plan until that debit is final. Exclude our own previous
        # snapshot while committing the result of the current turn.
        if self.limits.job * CENT - job.work.get("micros", 0) < HOLD:
            return True
        return not self.db.execute(
            """SELECT 1 FROM jobs WHERE (owner,id) != (?,?)
               AND json_extract(snapshot,'$.status') = 'reviewing' LIMIT 1""", key).fetchone()

    def _reserve(self, job):
        if self.limits is not None:
            require(self._funded(job), 429)
            if self.managed_trial:
                # Debit the lifetime turn together with the ordinary spend and
                # persisted job, before dispatch; no refund of turn on failure.
                require(self.db.execute("UPDATE trial_admission SET turns=turns+1 "
                                        "WHERE singleton=1 AND admitted=1 AND turns<?",
                                        (TRIAL_TURNS,)).rowcount == 1, 429)
            self.db.execute("UPDATE spend SET micros=micros+?", (HOLD,))
            job.work["micros"] = job.work.get("micros", 0) + HOLD

    def _settle(self, job, result, anomaly=False):
        # Late/invalidated attempts retain the reservation, but any known excess
        # and safety anomaly must still be persisted to the tenant ledger.
        if self.limits is None:
            return False
        charge = None
        if result is not None:
            try:
                usage = check_usage(dict(usage=result["usage"], decisions=[], requests=[]))
                charge = int((Decimal(str(usage["usd"])) * 1_000_000).to_integral_value(rounding=ROUND_CEILING))
                anomaly |= charge > HOLD or usage["input"] > 1_050_000 or usage["output"] > 8192
            except (Error, KeyError, ValueError, TypeError, OverflowError):
                # Explicit malformed metering is distinct from absent metering.
                anomaly = True
        if charge is not None:
            delta = charge - HOLD if job is not None else max(0, charge - HOLD)
            self.db.execute("UPDATE spend SET micros=micros+?", (delta,))
            if job is not None:
                job.work["micros"] += delta
        # An ambiguous sponsored turn is never retried or treated as settled.
        if self.sponsored and charge is None:
            anomaly = True
        if anomaly:
            self.db.execute("INSERT OR IGNORE INTO metering_hold VALUES(1)")
        return anomaly

    def _get(self, key):
        row = self.db.execute("SELECT snapshot, work FROM jobs WHERE owner=? AND id=?", key).fetchone()
        if row:
            job = Job(json.loads(row[0]), json.loads(row[1]))
            if job.view["status"] != "reviewing" and self._exhausted(key, job):
                job.view.update(retryAllowed=False, resumeAllowed=False, newWorkAllowed=False)
            return job
        return None

    def _save(self, key, job):
        if job.view["status"] != "reviewing" and self._exhausted(key, job):
            if job.view["status"] in ("waiting", "failed", "cancelled"):
                job.discard_media()
                job.work.update(plan=[], todo=[], instruction="", targets=None, strict=False, reassessment=None)
                job.status("partial", "AI paused. Verified picks are saved." if self.sponsored else
                           "Review budget exhausted. Check the host limits. Verified picks are saved.")
            job.view.update(newWorkAllowed=False, retryAllowed=False, resumeAllowed=False)
        job.sync(self.clock())
        self.db.execute(
            """INSERT INTO jobs VALUES (?,?,?,?,?)
               ON CONFLICT(owner,id) DO UPDATE SET
               snapshot=excluded.snapshot, work=excluded.work, due=excluded.due""",
            (*key, json.dumps(job.view), json.dumps(job.work), job.work["due"]))
        if not job.work["due"]:
            self.db.execute("DELETE FROM media WHERE owner=? AND job=?", key)
        return job.view

    def sweep(self, restart=False):
        with self.lock, self.db:
            now = self.clock()
            keys = self.db.execute(
                "SELECT owner,id FROM jobs WHERE ? OR (due>0 AND due<=?)",
                (restart, now)).fetchall()
            for key in keys:
                job = self._get(key)
                if job.work["due"] and job.work["due"] <= now:
                    job.interrupt("failed", "Temporary evidence expired. Retry to request it again.")
                elif restart and job.view["status"] == "reviewing":
                    # We cannot know whether a prior provider request was received.
                    if self.sponsored:
                        self.db.execute("INSERT OR IGNORE INTO metering_hold VALUES(1)")
                    job.fail()
                elif (restart and job.view["status"] in ("failed", "cancelled")
                      and not job.can_attempt()):
                    # Older snapshots could still offer recovery after the last attempt.
                    job.stop()
                else:
                    continue
                self._save(key, job)

    def _create(self, owner, body):
        validate_create(body)
        key = (owner, body["id"])
        job = self._get(key)
        if job:
            require(job.work["create"] == fingerprint(body), 409)
            return job.view
        count = self.db.execute("SELECT COUNT(*) FROM jobs WHERE owner=?", (owner,)).fetchone()[0]
        require(count < 16, 429)
        new = Job.new(body, self.mode, self.provider, self.clock())
        require(self._funded(new), 429)
        if self.managed_trial:
            # A successful create irreversibly consumes the trial slot, even
            # when the review is cancelled, deleted, or never dispatched.
            require(self.db.execute("UPDATE trial_admission SET admitted=1 "
                                    "WHERE singleton=1 AND admitted=0").rowcount == 1, 429)
        return self._save(key, new)

    def _params(self, key, job):
        parts = {}
        for req, data in self.db.execute(
                "SELECT request,payload FROM media WHERE owner=? AND job=? ORDER BY request,part",
                key):
            parts.setdefault(req, []).append(data)
        return job.params(parts)

    def _accept(self, key, job, body):
        require(type(body) is dict and "request" in body and "data" in body)
        req = next((r for r in job.view["requests"] if r["id"] == body["request"]), None)
        require(job.view["status"] == "waiting" and req, 409)
        require(req["kind"] != "audio" or job.view["audio"], 409)
        targets = req["timesMs"]
        if targets:
            fields(body, "request", "data", "timesMs")
            actual = body["timesMs"]
            require(type(actual) is list and len(actual) == len(targets))
            previous = -1
            for at, target in zip(actual, targets):
                integer(at, max(previous + 1, req["startMs"], target - 250), target)
                previous = at
        else:
            fields(body, "request", "data")
        parts = decode_upload(req, body["data"])
        length = sum(map(len, parts))
        total = self.db.execute("SELECT COALESCE(SUM(length(payload)),0) FROM media").fetchone()[0]
        require(total + length <= 256 * 1024 * 1024, 429)
        self.db.executemany("INSERT INTO media VALUES (?,?,?,?,?)",
                            ((*key, req["id"], i, data) for i, data in enumerate(parts)))
        job.accepted(req, length, self.clock(), body.get("timesMs"))

    def request(self, owner, operation, job_id, body, *, consent=None, dispatch=None):
        self.sweep()
        with self.lock, self.db:
            self.authorize(owner)
            if operation == "budget":
                require(self.limits is not None, 404)
                if self.sponsored:
                    return dict(policy=self.limits.consent, available=self._funded(None))
                remaining = self._remaining()
                if self.managed_trial:
                    admitted, turns = self._trial_state()
                    if turns >= TRIAL_TURNS or (admitted and not self.db.execute(
                            "SELECT 1 FROM jobs LIMIT 1").fetchone()):
                        # No further authorized work. Private operator budget
                        # still reports actual unclipped spend, not this value.
                        remaining = 0
                return dict(jobCents=self.limits.job, totalCents=self.limits.total,
                            remainingCents=remaining // CENT, holdCents=HOLD // CENT)
            if operation == "service":
                if self.credentials is not None:
                    return self.credentials.status()
                require(self.mode == "live", 404)
                return dict(funding="owner", ready=True, supportsBYOK=False, provider="OpenAI")
            if operation in ("set_key", "restore_funding", "delete_key"):
                require(self.credentials is not None, 404)
                if operation == "delete_key":
                    return self.credentials.revoke()
                require(not self.db.execute("SELECT 1 FROM jobs LIMIT 1").fetchone(), 409)
                fields(body, "key" if operation == "set_key" else "funding")
                if operation == "set_key":
                    return self.credentials.set_key(body["key"])
                return self.credentials.restore(body["funding"])
            if operation == "revoke":
                if self.credentials is not None:
                    self.credentials.revoke()
                self.db.execute("DELETE FROM devices WHERE owner=?", (owner,))
                return {"revoked": True}
            # Both halves are independently upgradable. Preserve old clients'
            # read and safety controls, but require the current terms on every
            # live transfer or work command, including already persisted jobs.
            action = body.get("action") if operation == "action" and isinstance(body, dict) else None
            safe = action in ("cancel", "finish", "lock", "unlock", "keep", "exclude", "replace") or (
                action == "audio" and body.get("enabled") is False)
            if self.mode == "live" and operation in ("create", "evidence", "action") and not safe:
                require(self.limits is not None and consent == self.limits.consent, 403)
                if self.sponsored:
                    # Advance even on a zero-cost operation. This transaction also
                    # commits its job and any reservation, or rolls all three back.
                    require(dispatch is not None, 403)
                    previous, checkpoint = dispatch
                    require(self.db.execute("UPDATE sponsored_project SET checkpoint=? "
                                            "WHERE singleton=1 AND checkpoint=?",
                                            (checkpoint, previous)).rowcount == 1, 503)
                if self.credentials is not None:
                    require(self.credentials.status()["ready"], 403)
            if operation == "create":
                return self._create(owner, body)
            key = (owner, job_id)
            job = self._get(key)
            require(job, 404)
            if operation == "export":
                return job.report()
            if operation == "get":
                # Read access is needed for Cancel and Turn off audio even
                # while another review temporarily holds the remaining credit.
                if job.view["status"] == "waiting" and self._exhausted(key, job):
                    return self._save(key, job)
                return job.view
            if operation == "delete":
                self.db.execute("DELETE FROM jobs WHERE owner=? AND id=?", key)
                return {"deleted": True}
            if operation == "evidence":
                require(self._funded(job), 429)
                self._accept(key, job, body)
            elif operation == "action":
                audio_ids = [r["id"] for r in job.work["plan"] if r["kind"] == "audio"]
                if action in ("retry", "resume", "compare", "available", "reassess"):
                    require(self._funded(job), 429)
                job.action(body)
                if not job.view["audio"]:
                    self.db.executemany("DELETE FROM media WHERE owner=? AND job=? AND request=?",
                                        ((*key, rid) for rid in audio_ids))
            else:
                raise Error(404)
            if job.view["status"] == "waiting" and not job.view["requests"]:
                if self.mode == "fixture":
                    job.finish(None, self._params(key, job))
                elif not job.work.get("targets") or job.supports_followup(self._params(key, job)):
                    require(not safe and self.limits is not None and consent == self.limits.consent, 403)
                    job.prepare()
                    if job.work["current"]:
                        self._reserve(job)
                        self.queue.put((key, job.work["current"]))
            return self._save(key, job)

    def _active(self, key, correlation):
        job = self._get(key)
        if job and job.work["current"] == correlation:
            return job
        return None

    @contextmanager
    def _permission(self, key, correlation, audio):
        # Serialize the actual wire upload with cancel/delete/revoke/expiry.
        # Never hold this lock across SDK startup, DNS, TLS or model inference.
        with self.lock:
            self.authorize(key[0])
            current = self._active(key, correlation)
            require(current and not self.closing and current.view["status"] == "reviewing"
                    and current.view["audio"] == audio and current.work["due"] > self.clock()
                    and not self._metering_hold(), 409)
            yield

    def _dispatch(self, key, correlation):
        self.sweep()
        with self.lock:
            job = self._active(key, correlation)
            if not job or self.closing:
                return
            if self._metering_hold():
                with self.db:
                    job.fail()
                    self._save(key, job)
                return
            params = self._params(key, job)
        unavailable = False
        anomaly = False
        result = None
        try:
            guard = partial(self._permission, key, correlation, job.view["audio"])
            result = self.review(**params, guard=guard)
        except ModelUnavailable:
            unavailable = True
        except Exception as exc:
            # A rejected answer may still have consumed a measured provider turn.
            # Route its usage through the same validator as a successful answer.
            usage = getattr(exc, "usage", None)
            anomaly = getattr(exc, "metering_hold", False) is True
            result = None if usage is None else dict(usage=usage, decisions=[], requests=[])
        del params
        self.sweep()
        with self.lock, self.db:
            # Re-read authoritative inputs. Cancellation, revocation, deletion,
            # consent changes and expiry invalidate an outstanding result.
            job = self._active(key, correlation)
            if not job:
                self._settle(None, result, anomaly)
                return
            if unavailable:
                if self.sponsored:
                    self._settle(job, None)
                job.work["current"] = None
                job.gap("OpenAI rejected GPT-6 Luna Medium or its settings. Check server access.")
            else:
                anomalous = self._settle(job, result, anomaly)
                if result is None or anomalous:
                    measured = False
                    if result is not None:
                        try:
                            usage = check_usage(dict(usage=result["usage"], decisions=[], requests=[]))
                            for k, v in usage.items():
                                job.view["usage"][k] += v
                            measured = True
                        except (Error, KeyError, ValueError, TypeError, OverflowError):
                            pass
                    job.fail(measured)
                else:
                    job.finish(result, self._params(key, job))
            self._save(key, job)

    def _work(self):
        while True:
            item = self.queue.get()
            if item is None or self.closing:
                return
            with self.lock, self.db:
                self.dispatching = True
                if self.hosted_dispatch:
                    if self._metering_hold():
                        self.dispatching = False
                        job = self._active(*item)
                        if job:
                            job.fail()
                            self._save(item[0], job)
                        continue
                    # Commit this marker before any process/network work. A
                    # crash cannot turn a pending provider attempt into an
                    # apparently settled private budget.
                    self.db.execute("INSERT INTO hosted_dispatch VALUES(1)")
            settled = False
            try:
                self._dispatch(*item)
                settled = True
            except Exception:
                # No exception details or request content in server logs.
                with self.lock, self.db:
                    if self.hosted_dispatch:
                        self.db.execute("INSERT OR IGNORE INTO metering_hold VALUES(1)")
                    job = self._active(*item)
                    if job:
                        job.fail()
                        self._save(item[0], job)
            finally:
                with self.lock, self.db:
                    if self.hosted_dispatch and settled:
                        # _dispatch returned only after its transaction
                        # committed actual usage or retained the reservation.
                        self.db.execute("DELETE FROM hosted_dispatch")
                    self.dispatching = False
