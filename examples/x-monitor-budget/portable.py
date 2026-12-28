"""Scheduler-neutral verified outcomes. The private outbox is not a Slack receipt."""
import argparse
from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
import re
import signal
import stat
import tempfile
import time

from decisions import compact
from engine import (canonical, check_config, commit_portable_outcome, day, fingerprint,
                    initial, locked, prepare, slot, validate_ready)
from native_review import Native, unique_object
from sources import FUTURE_POST_TOLERANCE_SECONDS, Stop, ident, posted, require

PROTOCOL = "portable-v1"
SCHEMA = "x-monitor-outcome/v1"
MAX_INPUT = 128 * 1024
MAX_OUTCOME = 128 * 1024
MAX_SNAPSHOT = 4 * 1024 * 1024


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def private_dir(path):
    require(path.is_absolute() and path.resolve() == path and path.is_dir()
            and not path.is_symlink(), "need_private_directory")
    st = path.stat()
    require(st.st_uid == os.getuid() and st.st_mode & 0o077 == 0,
            "need_private_directory")


def read_regular(path, limit, *, private=False, sync=False):
    """Never follow an input/receipt symlink or read unbounded data."""
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as f:
        st = os.fstat(f.fileno())
        require(stat.S_ISREG(st.st_mode), "bad_file")
        if private:
            require(st.st_uid == os.getuid() and st.st_mode & 0o077 == 0, "bad_private_file")
        data = f.read(limit + 1)
        require(len(data) <= limit, "file_limit")
        if sync:
            os.fsync(f.fileno())
        return data


def read_json(path, limit=MAX_INPUT, *, private=False):
    return json.loads(read_regular(path, limit, private=private),
                      object_pairs_hook=unique_object)


def portable_config(value):
    c = check_config(deepcopy(value))
    # No recipient/automation in a collection task, even if the legacy
    # config would otherwise be valid. One-kind schema, no comment selection.
    require("receipt" not in c and not c["allow_api"] and not c["allow_selection"]
            and c["native_review_model"] == "luna_high", "bad_portable_config")
    return c


def read_settings(path):
    return portable_config(read_json(path))


def baseline(c, now, raw, expected_sha):
    """Import only an explicitly approved snapshot of acknowledged legacy state."""
    require(isinstance(expected_sha, str) and re.fullmatch(r"[0-9a-f]{64}", expected_sha)
            and digest(raw) == expected_sha, "baseline_digest")
    s = json.loads(raw, object_pairs_hook=unique_object)
    required = {"version", "scope", "windows", "asked", "covered_until", "days",
                "pending", "last", "retry_at", "frozen"}
    require(isinstance(s, dict) and required <= set(s) and s["version"] == 1
            and "outcome_protocol" not in s and s["pending"] is None
            and s["scope"] == compact(c["accounts"]), "bad_baseline")
    # Do not convert a pending or merely prepared report into an acknowledgment.
    last = s["last"]
    require(isinstance(last, dict) and set(last) == {"at", "key"}
            and type(last["at"]) is int and 0 <= last["at"] <= now
            and isinstance(last["key"], str) and re.fullmatch(r"[0-9a-f]{24}", last["key"]),
            "baseline_not_acknowledged")
    require(s["days"].get(day(last["at"]), {}).get(str(slot(last["at"])), {}).get(
        "status") == "delivered", "baseline_not_acknowledged")
    handles = {a["handle"] for a in c["accounts"]}
    require(isinstance(s["windows"], dict) and set(s["windows"]) == handles,
            "baseline_scope")
    for handle, window in s["windows"].items():
        require(isinstance(window, dict) and isinstance(window.get("latest"), str)
                and type(window.get("at")) is int and 0 <= window["at"] <= last["at"]
                and isinstance(window.get("seen"), list) and window["latest"] in window["seen"],
                "bad_baseline_window")
        latest = window["latest"]
        for sid in window["seen"]:
            author, checked = ident(f"https://x.com/{handle}/status/{sid}")
            require(author == handle and checked == sid and int(sid) <= int(latest)
                    and posted(sid) <= window["at"] + FUTURE_POST_TOLERANCE_SECONDS,
                    "bad_baseline_window")
    require(isinstance(s["asked"], list) and all(canonical(x) == x for x in s["asked"])
            and isinstance(s["covered_until"], dict) and isinstance(s["days"], dict)
            and type(s["retry_at"]) is int and type(s["frozen"]) is bool
            and isinstance(s.get("deferred", {}), dict), "bad_baseline")
    # Preserve *all* old fields/counters/windows; only add a separate mode marker.
    return s


def initialize(c, folder, now=None, *, fresh=False, acknowledged=None,
               snapshot=None, snapshot_sha=None):
    c = portable_config(c)
    now = int(time.time()) if now is None else now
    require(sum((bool(fresh), acknowledged is not None, snapshot is not None)) == 1
            and (snapshot_sha is not None) == (snapshot is not None), "choose_baseline")
    require(folder.is_absolute() and folder.resolve() == folder
            and not folder.exists() and not folder.is_symlink(), "already_initialized")
    if snapshot is not None:
        state = baseline(c, now, read_regular(snapshot, MAX_SNAPSHOT, private=True), snapshot_sha)
        origin = {"kind": "acknowledged_legacy_snapshot", "sha256": snapshot_sha}
    elif acknowledged is not None:
        raw = read_regular(acknowledged, MAX_INPUT)
        state = initial(c, now, json.loads(raw, object_pairs_hook=unique_object))
        origin = {"kind": "explicit_acknowledged_seed", "sha256": digest(raw)}
    else:
        state = initial(c, now)
        origin = {"kind": "explicit_fresh_bootstrap"}
    origin["last_sha256"] = fingerprint(compact(state["last"]))
    state.update(outcome_protocol=PROTOCOL, last_outcome=None, outcome_origin=origin)
    folder.mkdir(mode=0o700)
    private_dir(folder)
    (folder / "outbox").mkdir(mode=0o700)
    fd = os.open(folder / "check.lock", os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    os.close(fd)
    with locked(folder, create=True) as (s, save):
        s.update(state)
        save()
    return {"status": "initialized", "protocol": PROTOCOL, "origin": origin["kind"],
            "external_delivery": "not_requested"}


class Deferred(Native):
    """No provider invocation. Verified matching evidence stays queued."""
    def available(self):
        return False


def _check_state_folder(folder):
    private_dir(folder)
    private_dir(folder / "outbox")
    # Existing legacy lock implementation is shared. Refuse unsafe inputs
    # before opening it, including owner-inaccessible or symlink targets.
    for name in ("state.json", "check.lock"):
        p = folder / name
        if p.exists() or p.is_symlink():
            st = p.lstat()
            require(stat.S_ISREG(st.st_mode) and st.st_uid == os.getuid()
                    and st.st_mode & 0o077 == 0 and st.st_size <= MAX_SNAPSHOT,
                    "bad_private_file")


def _receipt_path(folder, number):
    require(type(number) is int and number >= 0, "bad_slot")
    return folder / "outbox" / f"{number}.json"


def _sync_dir(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def _persist(folder, path, raw):
    """Publish exact bytes atomically, exclusively. Recover only identical bytes."""
    require(len(raw) <= MAX_OUTCOME, "outcome_limit")
    private_dir(folder)
    if not path.exists() and not path.is_symlink():
        fd, tmp = tempfile.mkstemp(prefix=".outcome-", dir=folder)
        try:
            with os.fdopen(fd, "wb") as f:
                f.write(raw)
                f.flush()
                os.fsync(f.fileno())
            try:
                # link is exclusive; rename could silently overwrite a receipt.
                os.link(tmp, path, follow_symlinks=False)
            except FileExistsError:
                pass
        finally:
            os.unlink(tmp)
    try:
        existing = read_regular(path, MAX_OUTCOME, private=True, sync=True)
    except (OSError, Stop):
        raise Stop("outcome_conflict") from None
    require(existing == raw, "outcome_conflict")
    _sync_dir(folder)


def _outcome(c, p):
    require(p["native"] is True and isinstance(p["evidence"], list)
            and p.get("review_adapter") in {"deferred_only", "structured_callback",
                                           "codex_subscription"}, "bad_pending_outcome")
    return {"schema": SCHEMA, "slot": slot(p["at"]), "key": p["key"], "as_of": p["at"],
            "config_sha256": fingerprint(compact(c)), "review_adapter": p["review_adapter"],
            "review_schema_profile": c["native_review_model"], "report": p["report"],
            "message": p["message"], "evidence": p["evidence"],
            "delivery": {"local_outbox": "committed", "external": "not_requested"}}


def _last_receipt(folder, s):
    receipt = s.get("last_outcome")
    if receipt is None:
        # A legacy import or explicit seed may have an acknowledged cursor
        # without a portable outcome. No attempt to recreate prior deliveries.
        origin = s.get("outcome_origin", {})
        require(origin.get("last_sha256") == fingerprint(compact(s["last"]))
                and (s["last"] is None or origin.get("kind") in {
                    "acknowledged_legacy_snapshot", "explicit_acknowledged_seed"}), "missing_outcome")
        return None
    require(isinstance(receipt, dict)
            and set(receipt) == {"key", "slot", "sha256", "config_sha256"}
            and s["last"] and receipt["key"] == s["last"]["key"]
            and receipt["slot"] == slot(s["last"]["at"]), "bad_outcome_receipt")
    path = _receipt_path(folder, receipt["slot"])
    try:
        raw = read_regular(path, MAX_OUTCOME, private=True)
    except (OSError, Stop):
        raise Stop("missing_or_invalid_outcome") from None
    require(digest(raw) == receipt["sha256"], "outcome_conflict")
    out = json.loads(raw, object_pairs_hook=unique_object)
    require(out["schema"] == SCHEMA and out["key"] == receipt["key"]
            and out["slot"] == receipt["slot"] and out["as_of"] == s["last"]["at"]
            and out["config_sha256"] == receipt["config_sha256"], "bad_outcome_receipt")
    return path


def run(c, folder, now=None, *, api=None, review_invoke=None,
        reviewer="deferred", verify_settings=None):
    """Collect once, optionally review with a trusted structured callback, commit locally.

    A trusted integration callback receives Native's bounded one-kind prompt bytes
    and returns (JSON text, (input, cached_input, output)). Native retains the
    pre-reservation, validation and metering checks; the caller owns provider
    identity and real invocation permission. Never pass untrusted remote code.
    """
    c = portable_config(c)
    now = int(time.time()) if now is None else now
    require(reviewer in {"deferred", "codex", "callback"}
            and (reviewer == "callback") == (review_invoke is not None)
            and (reviewer == "deferred" or c["allow_native_review"]),
            "bad_review_adapter")
    mode = {"deferred": "deferred_only", "codex": "codex_subscription",
            "callback": "structured_callback"}[reviewer]
    def factory(ledger):
        if reviewer == "deferred":
            return Deferred(ledger)
        return Native(ledger, review_invoke)
    _check_state_folder(folder)
    with locked(folder) as (s, save):
        require(s.get("outcome_protocol") == PROTOCOL and s["scope"] == compact(c["accounts"]),
                "outcome_scope_changed")
        last_path = _last_receipt(folder, s)
        if s["last"]:
            require(now >= s["last"]["at"], "clock_regression")
        # Ready pending data is itself durable. If a process died after
        # producing it, finish the original as-of outcome before any new fetch.
        if s["pending"]:
            p = s["pending"]
            validate_ready(c, s)
            require(now >= p["at"] and (not s["last"] or slot(p["at"]) > slot(s["last"]["at"])),
                    "clock_regression")
        elif s["last"] and slot(s["last"]["at"]) == slot(now):
            if last_path is None:
                return {"status": "baseline_already_acknowledged", "slot": slot(now),
                        "as_of": s["last"]["at"], "external_delivery": "not_requested"}
            require(s["last_outcome"]["config_sha256"] == fingerprint(compact(c)),
                    "outcome_config_changed")
            return {"status": "already_committed", "slot": slot(now),
                    "key": s["last_outcome"]["key"], "result": str(last_path),
                    "external_delivery": "not_requested"}
        else:
            prepare(c, s, save, now, api, native=True, portable=True,
                    reviewer_factory=factory, portable_adapter=mode)
            p = s["pending"]
        require(verify_settings is None or compact(portable_config(verify_settings())) == compact(c),
                "outcome_config_changed")
        out = _outcome(c, p)
        raw = compact(out).encode()
        path = _receipt_path(folder, out["slot"])
        _persist(folder / "outbox", path, raw)
        receipt = {"key": p["key"], "slot": out["slot"], "sha256": digest(raw),
                   "config_sha256": out["config_sha256"]}
        # No external destination or sender is involved in this cursor advance.
        commit_portable_outcome(c, s, save, p["key"], receipt)
        return {"status": "committed", "result": str(path), "receipt_sha256": receipt["sha256"],
                "outcome": out}


def demo():
    """Synthetic reset evidence; demonstrates cross-process-style reopen and dedup."""
    from sample import START, Fixture, config, post
    c = dict(config(), allow_api=False, allow_selection=False,
             allow_native_review=True, native_review_model="luna_high")
    api = Fixture()
    calls = []
    def review(payload):
        data = json.loads(payload.split(b"\n", 1)[1])
        assert set(data) == {"topic", "author"}
        calls.append(data["author"]["id"])
        return '{"kind":"rollout"}', (10187, 0, 27)
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp).resolve() / "portable"
        initialize(c, folder, START, fresh=True)
        first = run(c, folder, START, api=api)
        p = post("demo_alpha", "Quota reset is live", 800)
        api.posts["demo_alpha"].insert(0, p)
        api.replies = [post("reader_a", "Does this include teams?", 820)]
        second = run(c, folder, START + 900, api=api, reviewer="callback", review_invoke=review)
        n = len(api.reads)
        duplicate = run(c, folder, START + 901, api=api, reviewer="callback", review_invoke=review)
        assert len(api.reads) == n and len(calls) == 1
        assert second["outcome"]["report"]["events"][0]["kind"] == "rollout"
        return {"synthetic_only": True, "first": first["outcome"]["report"],
                "reset": second["outcome"], "repeat": duplicate["status"],
                "mock_review_calls": len(calls), "external_delivery": "not_requested"}


def _timeout(*_):
    raise Stop("timeout")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path)
    parser.add_argument("--state", type=Path)
    sub = parser.add_subparsers(dest="cmd", required=True)
    init = sub.add_parser("init")
    baseline_choice = init.add_mutually_exclusive_group(required=True)
    baseline_choice.add_argument("--fresh", action="store_true")
    baseline_choice.add_argument("--acknowledged", type=Path)
    baseline_choice.add_argument("--import-state", type=Path)
    init.add_argument("--sha256")
    execute = sub.add_parser("run")
    execute.add_argument("--reviewer", choices=("deferred", "codex"), default="deferred")
    sub.add_parser("demo")
    args = parser.parse_args()
    os.umask(0o077)
    try:
        if args.cmd == "demo":
            result = demo()
        else:
            require(args.config and args.state, "missing_config_or_state")
            c = read_settings(args.config)
            if args.cmd == "init":
                result = initialize(c, args.state, fresh=args.fresh, acknowledged=args.acknowledged,
                                    snapshot=args.import_state, snapshot_sha=args.sha256)
            else:
                signal.signal(signal.SIGALRM, _timeout)
                signal.alarm(c["seconds"])
                result = run(c, args.state, reviewer=args.reviewer,
                             verify_settings=lambda: read_settings(args.config))
        print(compact(result))
        return 0
    except Exception as exc:
        print(compact({"status": exc.reason if isinstance(exc, Stop) else "incomplete",
                       "external_delivery": "not_attempted"}))
        return 2
    finally:
        signal.alarm(0)


if __name__ == "__main__":
    raise SystemExit(main())
