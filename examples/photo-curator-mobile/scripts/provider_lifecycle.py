"""Private operator journal for ongoing, active-only relay renewal.

Not an installed scheduler, transport, DNS client or activation authority.
A qualified operator explicitly seeds a new journal from a verified manual
one-shot. Scheduled invocations consume it before observation/publication;
any failure or crash holds this generation until operator requalification.
"""
from contextlib import contextmanager
import fcntl
import os
from pathlib import Path
import re
import stat
import tempfile
import time

from backend import docker_native_deployment as native
from scripts import provider_renewal as renewal


CHECKPOINT_FIELDS = {"state", "inputSHA256", "confirmedAt", "renewBy", "expires",
                     "transferAcknowledged"}


def validate_checkpoint(value, now):
    if (not isinstance(value, dict) or set(value) != CHECKPOINT_FIELDS
            or value["state"] != "verified"
            or not isinstance(value["inputSHA256"], str)
            or not re.fullmatch(r"[a-f0-9]{64}", value["inputSHA256"])
            or any(type(value[k]) is not int for k in ("confirmedAt", "renewBy", "expires"))
            or type(value["transferAcknowledged"]) is not bool
            or not 0 < value["confirmedAt"] <= now < value["renewBy"] < value["expires"]):
        raise ValueError("verified, unexpired renewal checkpoint required")


def verify_active(plan, prepared, slot, binding, checkpoint, snapshot, now):
    validate_checkpoint(checkpoint, now)
    prior, receipt = renewal.active_input(plan, prepared, slot, binding, snapshot, now)
    if (prior is None or renewal.sha(prior) != checkpoint["inputSHA256"]
            or receipt["observedAt"] != checkpoint["confirmedAt"]
            or snapshot["target"]["expires"] != checkpoint["expires"]):
        raise ValueError("exact active renewal checkpoint not independently verified")
    raw = renewal.doh.strict_json(prior)["refresh"]
    _, expected_renew_by = renewal.doh.renewal_window(raw["target"]["verifiedAt"],
                                                      raw["target"]["expires"],
                                                      raw["generatedAt"])
    if checkpoint["renewBy"] != expected_renew_by:
        raise ValueError("checkpoint observation deadline differs from original input")


@contextmanager
def journal_lock(directory):
    info = directory.lstat()
    if (not stat.S_ISDIR(info.st_mode) or info.st_uid != os.geteuid()
            or stat.S_IMODE(info.st_mode) != 0o700):
        raise ValueError("exact owner-private journal directory required")
    fd = os.open(directory / ".lock", os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK,
                 0o600)
    with os.fdopen(fd, "rb+") as lock:
        st = os.fstat(lock.fileno())
        if (not stat.S_ISREG(st.st_mode) or st.st_uid != os.geteuid()
                or stat.S_IMODE(st.st_mode) != 0o600):
            raise ValueError("unsafe journal lock")
        fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def write_state(directory, state):
    fd, name = tempfile.mkstemp(dir=directory, prefix=".state-")
    try:
        with os.fdopen(fd, "wb") as stream:
            os.fchmod(stream.fileno(), 0o600)
            stream.write(native.encoded(state))
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(name, directory / "state.json")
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


def initialize(directory, plan, prepared, slot, binding, checkpoint, transport, *,
               wall=time.time):
    """Explicit operator-only seed; existing journal cannot be reset."""
    directory = Path(directory)
    renewal.checked_identity(plan, prepared, slot, binding)
    with journal_lock(directory):
        if os.path.lexists(directory / "state.json"):
            raise ValueError("journal already exists; preserve it")
        snapshot = transport.snapshot()
        verify_active(plan, prepared, slot, binding, checkpoint, snapshot, int(wall()))
        write_state(directory, {"version": 1, "bindingSHA256": native.digest(binding),
                                "status": "active", "checkpoint": checkpoint})


def renew_scheduled(directory, plan, prepared, slot, binding, observe, transport,
                    *, wall=time.time, monotonic=time.monotonic):
    """One scheduled cycle. Only the caller's qualified adapter can observe/write.

    A held state is never automatically cleared, even if the next observation
    would be valid. No automatic calls to initialize, restart or manual recovery.
    """
    directory = Path(directory)
    with journal_lock(directory):
        state = renewal.doh.strict_json(renewal.inbox_read(directory / "state.json"))
        if (not isinstance(state, dict) or set(state) !=
                {"version", "bindingSHA256", "status", "checkpoint"}
                or type(state["version"]) is not int or state["version"] != 1
                or state["status"] != "active"):
            raise ValueError("renewal held: explicit operator requalification required")
        # Persist a stop marker before checking the old state, starting a query,
        # or handing any input to the writer. A process crash cannot resume.
        write_state(directory, {**state, "status": "held"})
        renewal.checked_identity(plan, prepared, slot, binding)
        if state["bindingSHA256"] != native.digest(binding):
            raise ValueError("renewal generation changed")
        checkpoint = state["checkpoint"]
        snapshot = transport.snapshot()
        verified_wall, verified_mono = wall(), monotonic()
        verify_active(plan, prepared, slot, binding, checkpoint, snapshot, int(verified_wall))
        begin_wall, begin_mono = wall(), monotonic()
        # Verification and DNS dispatch are separate instants: a pause or
        # clock adjustment in between must not extend the old deadline.
        renew_by = checkpoint["renewBy"]
        if (begin_wall < verified_wall or begin_mono < verified_mono
                or abs((begin_wall - verified_wall) - (begin_mono - verified_mono)) > 1
                or begin_wall >= renew_by
                or begin_mono - verified_mono >= renew_by - verified_wall):
            raise ValueError("scheduled observation deadline or clock changed")
        observation = observe()
        end_wall, end_mono = wall(), monotonic()
        if (end_wall < begin_wall or end_mono < begin_mono
                or end_mono - begin_mono > renewal.doh.QUERY_SECONDS + 1
                or abs((end_wall - begin_wall) - (end_mono - begin_mono)) > 1
                or not isinstance(observation, dict)
                or type(observation.get("startedAt")) is not int
                or type(observation.get("completedAt")) is not int
                or not int(begin_wall) <= observation["startedAt"]
                <= observation["completedAt"] <= int(end_wall)
                or observation["startedAt"] >= renew_by):
            raise ValueError("scheduled observation timing or clock changed")
        result = renewal.renew_once(plan, prepared, slot, observation, binding, transport,
                                   wall=wall, monotonic=monotonic, active_checkpoint=checkpoint)
        # Do not mark active if the next observation deadline has already gone.
        validate_checkpoint(result, int(wall()))
        write_state(directory, {**state, "status": "active", "checkpoint": result})
        return result
