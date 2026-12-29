"""One scheduler-independent operator renewal across an independently bound transport.

The caller owns prequalified app-specific transport, not a scheduler, generic
Docker client or permission to start services. A transport must verify the
same live app, controller and writer instances (including start identity,
namespace, owned control volume and independently observed prepare challenge)
before each publication/readback. The controller retains final policy authority.

No live networking, credentials, Docker socket access or provider calls here.
"""
import fcntl
import hashlib
import inspect
import json
import os
from pathlib import Path
import re
import stat
import tempfile
import time

from backend import docker_native_deployment as native, netpolicy_controller as ctl
from scripts import provider_dns as doh

CONFIRM_SECONDS = 3
BINDING_FIELDS = {"cohort", "slot", "planSHA256", "prepareSHA256", "namespace",
                  "relayInstance", "controllerInstance", "writerInstance", "inputVolume"}
SNAPSHOT_FIELDS = {"binding", "prepared", "table", "target", "input", "receipt", "observedAt"}
MAX_INPUT_BYTES = 8192


class RenewalUnconfirmed(RuntimeError):
    """Publication may have committed. Never replay; inspect and requalify."""
    def __init__(self, input_hash):
        super().__init__("renewal unconfirmed; no automatic retry or lease extension")
        self.input_sha256 = input_hash


def sha(data):
    return hashlib.sha256(data).hexdigest() if data is not None else None


def checked_identity(plan, prepare, slot, binding):
    native.validate(plan)
    label = "relay-" + slot
    if (not isinstance(binding, dict) or set(binding) != BINDING_FIELDS
            or label not in plan["namespacePolicies"]
            or not label.startswith("relay-")
            or binding["cohort"] != plan["baseline"]["environment"] or binding["slot"] != slot
            or binding["planSHA256"] != native.digest(plan)
            or binding["prepareSHA256"] != native.digest(prepare)
            or prepare != native.prepare_request(plan, label, binding["namespace"],
                                                  prepare["challenges"], prepare["observedAt"])):
        raise ValueError("unbound relay renewal")
    instances = [binding[k] for k in ("relayInstance", "controllerInstance", "writerInstance")]
    if (any(not isinstance(x, str) or not re.fullmatch(r"[a-f0-9]{64}@[0-9TZ:.+-]{20,48}", x)
            for x in instances) or len({x.split("@")[0] for x in instances}) != 3
            or not isinstance(binding["inputVolume"], str)
            or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,254}", binding["inputVolume"])):
        raise ValueError("exact independent container generations and input volume required")


def snapshot_element(plan, prepare, slot, binding, snapshot, now):
    if (not isinstance(snapshot, dict) or set(snapshot) != SNAPSHOT_FIELDS
            or snapshot["binding"] != binding or snapshot["prepared"] != prepare
            or type(snapshot["observedAt"]) is not int or not 0 <= now - snapshot["observedAt"] <= 3
            or snapshot["input"] is not None and (
                not isinstance(snapshot["input"], bytes)
                or not 0 < len(snapshot["input"]) <= MAX_INPUT_BYTES)):
        raise ValueError("stale or changed independently observed binding")
    return ctl.verify_readback(snapshot["table"], plan["namespacePolicies"]["relay-" + slot])


def active_input(plan, prepare, slot, binding, snapshot, now):
    """A previous accepted receipt alone never proves a currently active lease."""
    element = snapshot_element(plan, prepare, slot, binding, snapshot, now)
    old_input, receipt = snapshot["input"], snapshot["receipt"]
    if not element:
        # Empty kernel set alone cannot authorize overwriting a pending
        # or ambiguous input. A current matched hold (or a previously
        # confirmed lease which really expired) bounds the previous attempt.
        if old_input is None:
            if receipt is not None or snapshot["target"] is not None:
                raise ValueError("bootstrap requires an empty prior inbox/receipt/target")
            return None, None
        if (not isinstance(receipt, dict) or receipt.get("inputSHA256") != sha(old_input)
                or receipt.get("mode") != native.MODE
                or type(receipt.get("observedAt")) is not int
                or not prepare["observedAt"] <= receipt["observedAt"] <= now):
            raise ValueError("prior input publication unresolved")
        if set(receipt) == {"inputSHA256", "mode", "state", "observedAt"} and receipt["state"] == "held":
            return None, None
        # A successful but unexpectedly disappeared rule is not proof of
        # normal expiry. Do not silently re-authorize it after a policy loss.
        if doh.prior_preference(plan, prepare, slot, old_input, receipt, now) is not None:
            raise ValueError("previously authorized provider element disappeared unexpectedly")
        old_target = doh.strict_json(old_input)["refresh"]["target"]
        if snapshot["target"] != old_target or now < old_target["expires"]:
            raise ValueError("old lease expiration not independently established")
        return None, None
    if not old_input or not receipt:
        raise ValueError("unbound live provider rule")
    address = doh.prior_preference(plan, prepare, slot, old_input, receipt, now)
    raw = doh.strict_json(old_input)["refresh"]
    target = raw["target"]
    if (not address or snapshot["target"] != target or element["val"] != address
            or element["timeout"] != raw["timeoutSeconds"] or element["expires"] <= 0
            or not now < snapshot["observedAt"] + element["expires"] <= target["expires"]):
        raise ValueError("live provider state differs from verified prior receipt")
    return old_input, receipt


def verify_commit(plan, prepare, slot, binding, value, raw, snapshot, now):
    previous, receipt = active_input(plan, prepare, slot, binding, snapshot, now)
    if previous != raw or receipt is None or snapshot["target"] != value["refresh"]["target"]:
        raise ValueError("requested refresh not independently confirmed")
    # active_input validated exact byte fingerprint, controller apply time,
    # current table and target, and expiry. No mutation or extra address.
    return receipt["observedAt"]


def renew_once(plan, prepared, slot, observation, expected_binding, transport,
               *, wall=time.time, monotonic=time.monotonic, active_checkpoint=None):
    """Prepare, publish once, and verify an actual controller receipt.

    Transport contract: snapshot() gives the exact current binding, accepted
    prepare, live nft table, target, original input bytes/receipt and observation
    time; publish() atomically CASes that approved inbox before applyBefore;
    confirm(hash, deadline_monotonic) polls for the exact new receipt and returns
    a fresh full snapshot. No caller-supplied address, command or Docker access
    is accepted. An ambiguous transfer allows readback only, never another write.
    """
    checked_identity(plan, prepared, slot, expected_binding)
    begin_wall, begin_mono = wall(), monotonic()
    first = transport.snapshot()
    now = int(wall())
    prior, receipt = active_input(plan, prepared, slot, expected_binding, first, now)
    if active_checkpoint is not None:
        # Scheduled renewal is never also a bootstrap/recovery. The exact
        # previously confirmed bytes must still authorize live traffic.
        live = ctl.verify_readback(first["table"], plan["namespacePolicies"]["relay-" + slot])
        if (prior is None or not live
                or sha(prior) != active_checkpoint["inputSHA256"]
                or receipt["observedAt"] != active_checkpoint["confirmedAt"]
                or first["target"]["expires"] != active_checkpoint["expires"]):
            raise ValueError("scheduled renewal lost its exact active lease")
        prior_deadline = min(active_checkpoint["expires"],
                             first["observedAt"] + live["expires"])
    # Start the short apply window after the slow identity and prior readbacks.
    now_wall, now_mono = wall(), monotonic()
    if (now_wall < begin_wall or now_mono < begin_mono
            or abs((now_wall - begin_wall) - (now_mono - begin_mono)) > 1):
        raise ValueError("clock changed during preflight")
    now = int(now_wall)
    value, renew_by = doh.build_observed_refresh(plan, prepared, slot, observation, now, prior, receipt)
    if prior is not None:
        prior_verified_at = doh.strict_json(prior)["refresh"]["target"]["verifiedAt"]
        if value["refresh"]["target"]["verifiedAt"] <= prior_verified_at:
            raise ValueError("renewal requires a newly observed answer")
    raw = native.encoded(value)
    if len(raw) > MAX_INPUT_BYTES or raw == first["input"]:
        raise ValueError("duplicate or oversized renewal; obtain fresh observation")
    digest = sha(raw)
    expires = value["refresh"]["target"]["expires"]
    deadline = value["refresh"]["applyBefore"]
    if active_checkpoint is not None and deadline >= prior_deadline:
        raise ValueError("scheduled renewal cannot outlive its prior lease before apply")
    # Bounded confirmation grace is independent of the controller's unchanged
    # two-second apply deadline; it never changes the kernel/target expiry.
    confirm_wall = min(deadline + CONFIRM_SECONDS, renew_by, expires)
    confirm_mono = now_mono + (confirm_wall - now_wall)
    if wall() >= deadline or monotonic() >= now_mono + (deadline - now_wall):
        raise ValueError("apply deadline passed before publication")
    transfer_ack = True
    try:
        transport.publish(raw, sha(first["input"]), expected_binding["prepareSHA256"], deadline)
    except Exception:
        # The atomic replace may have succeeded before the writer lost its
        # acknowledgement. Read back exactly this input once; never reapply.
        transfer_ack = False
    try:
        if wall() >= confirm_wall or monotonic() >= confirm_mono:
            raise ValueError("confirmation deadline passed")
        final = transport.confirm(digest, confirm_mono)
        end_wall, end_mono = wall(), monotonic()
        if (end_wall >= confirm_wall or end_mono >= confirm_mono
                or end_wall < now_wall or end_mono < now_mono
                or abs((end_wall - now_wall) - (end_mono - now_mono)) > 1):
            raise ValueError("confirmation deadline or clock changed")
        confirmed = verify_commit(plan, prepared, slot, expected_binding, value, raw, final, int(end_wall))
    except Exception:
        # An earlier accepted lease and even the just-published lease can
        # remain active only until their kernel/target bounds. No claim of
        # immediate revocation or success without independently exact proof.
        raise RenewalUnconfirmed(digest) from None
    return {"state": "verified", "inputSHA256": digest, "confirmedAt": confirmed,
            "renewBy": renew_by, "expires": expires, "transferAcknowledged": transfer_ack}


def inbox_read(path, limit=8192, missing=False):
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except FileNotFoundError:
        if missing:
            return None
        raise
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(stream.fileno())
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid()
                or info.st_mode & 0o077 or info.st_size > limit):
            raise ValueError("unsafe operator input")
        data = stream.read(limit + 1)
    if not 0 < len(data) <= limit:
        raise ValueError("unsafe operator input")
    return data


def atomic_publish(directory, data, prior_hash, prepare_hash, apply_before):
    """Only an owner-private, independently bound control-input volume.

    The exclusive lock and input/prepare compare-and-swap prevent two
    coordinators racing a lease or resurrecting the previous generation.
    A process interrupted before replace leaves the earlier input intact.
    """
    if (not isinstance(data, bytes) or not 0 < len(data) <= 8192
            or prior_hash is not None and (
                not isinstance(prior_hash, str) or not re.fullmatch(r"[a-f0-9]{64}", prior_hash))
            or not isinstance(prepare_hash, str) or not re.fullmatch(r"[a-f0-9]{64}", prepare_hash)
            or type(apply_before) is not int):
        raise ValueError("invalid bounded renewal transfer")
    value = json.loads(data)
    if (data != (json.dumps(value, sort_keys=True, indent=2) + "\n").encode()
            or value["refresh"]["applyBefore"] != apply_before
            or value["prepareSHA256"] != prepare_hash):
        raise ValueError("noncanonical or wrong-generation transfer")
    info = directory.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.geteuid() or stat.S_IMODE(info.st_mode) != 0o700:
        raise ValueError("exact owner-private inbox required")
    lock_fd = os.open(directory / ".renewal-lock", os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
    with os.fdopen(lock_fd, "rb+") as lock:
        li = os.fstat(lock.fileno())
        if not stat.S_ISREG(li.st_mode) or li.st_uid != os.geteuid() or stat.S_IMODE(li.st_mode) != 0o600:
            raise ValueError("unsafe renewal lock")
        fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)

        def check_current():
            if time.time() >= apply_before:
                raise ValueError("renewal apply window expired")
            if hashlib.sha256(inbox_read(directory / "prepare.json")).hexdigest() != prepare_hash:
                raise ValueError("prepare changed")
            current = inbox_read(directory / "refresh.json", missing=True)
            current_hash = hashlib.sha256(current).hexdigest() if current is not None else None
            if current_hash != prior_hash or current == data:
                raise ValueError("input changed or renewal already submitted")

        check_current()
        fd, name = tempfile.mkstemp(dir=directory, prefix=".renewal-")
        try:
            with os.fdopen(fd, "wb") as stream:
                os.fchmod(stream.fileno(), 0o600)
                stream.write(data)
                stream.flush()
                os.fsync(stream.fileno())
            check_current()
            os.replace(name, directory / "refresh.json")
            dfd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(dfd)
            finally:
                os.close(dfd)
        finally:
            try:
                os.unlink(name)
            except FileNotFoundError:
                pass


def writer_source():
    """Fixed source for the separately verified network-none inbox writer.

    Only /inbox (the exact private control input volume) is writable by this
    operator process. The normal relay/controller never runs the writer code.
    """
    return ("import fcntl,hashlib,json,os,re,stat,tempfile,time,sys\n"
            "from pathlib import Path\n"
            + inspect.getsource(inbox_read) + "\n" + inspect.getsource(atomic_publish)
            + "\ntry:\n"
              "    prev,prepare,deadline=sys.argv[1:]\n"
              "    atomic_publish(Path('/inbox'),sys.stdin.buffer.read(8193),None if prev=='-' else prev,prepare,int(deadline))\n"
              "except (ValueError,OSError,KeyError,TypeError):\n"
              "    raise SystemExit(2)\n"
              "print('RENEWAL_INPUT_PUBLISHED',flush=True)\n")
