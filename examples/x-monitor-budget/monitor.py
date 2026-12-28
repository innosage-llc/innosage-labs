"""Run once and exit. No scheduling or sending."""
import argparse
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import time

from decisions import compact
from engine import (check_config, destination, fingerprint, initial, locked, prepare, probe,
                    row, settle, slot, take, validate_ready)
from sources import Stop, require


def evidence_page(envelope, field, time_field, start):
    """Six newest rows are sufficient only if they cover the occurrence."""
    require(isinstance(envelope, dict) and envelope.get("ok", True) is True, "bad_history")
    result = envelope.get("result")
    require(isinstance(result, dict) and not result.get("truncated") and not result.get("error"),
            "bad_history")
    rows = result.get(field)
    require(isinstance(rows, list) and 0 < len(rows) <= 6 and all(
        isinstance(r, dict) and type(r.get(time_field)) is int for r in rows), "missing_history")
    if len(rows) == 6 or any(result.get(k) for k in ("hasMore", "nextCursor", "nextBefore", "before")):
        require(min(r[time_field] for r in rows) < start, "receipt_page_incomplete")
    return rows


def occurrence(receipt, runs, start):
    found = [r for r in runs if r.get("automationId") == receipt["automation"]
             and start <= r["scheduledFor"] < start + 900_000]
    require(len(found) == 1, "ambiguous_occurrence")
    run = found[0]
    snapshot = run.get("outputSnapshot")
    count = run.get("occurrenceCount", 1)
    require(run.get("status") == "completed" and run.get("trigger") == "scheduled"
            and not run.get("error") and not run.get("rerun")
            and type(count) is int and count == 1 and isinstance(snapshot, dict)
            and snapshot.get("truncated") is False, "missing_final")
    at = snapshot.get("capturedAt")
    require(type(at) is int and run["scheduledFor"] <= at < start + 900_000, "stale_capture")
    return snapshot.get("content"), at, run["scheduledFor"]


def captured(receipt, pending, history):
    """Bind a claim to exactly one completed scheduled occurrence and its final text."""
    require(pending.get("claimed") and pending.get("binding") == fingerprint(compact(receipt)),
            "destination_changed")
    start = slot(pending["at"]) * 900_000
    runs = evidence_page(history, "runs", "scheduledFor", start)
    text, at, scheduled = occurrence(receipt, runs, start)
    claim = pending["claimed_at"] * 1000
    require(scheduled <= claim + 999 and claim <= at <= claim + 120_000, "stale_capture")
    require(text == pending["message"] and text != "NO_REPLY", "final_mismatch")
    links = pending["report"]["latest"] + [e["url"] for e in pending["report"]["events"]]
    require(all(link in text for link in links), "missing_link")
    return text, at, scheduled


def confirmed(receipt, pending, history, output, now):
    """The 60-second window qualifies a receipt. It cannot hide a visible duplicate."""
    text, captured_at, scheduled = captured(receipt, pending, history)
    start = slot(pending["at"]) * 900_000
    dm, app = receipt["place"], receipt["app"]
    messages = evidence_page(output, "messages", "at", start)
    target = output["result"].get("target", {"ref": dm})
    require(isinstance(target, dict) and target.get("ref") == dm and app, "wrong_destination")
    # Only the observed Markdown conversion and plain Slack link wrapping.
    slack_text = re.sub(r"\*\*([^*\n]+)\*\*", r"*\1*", text)
    matches = []
    for m in messages:
        if not (m.get("app") is True and m.get("author") == app):
            continue
        at = m["at"]
        require(isinstance(m.get("ref"), str) and isinstance(m.get("text"), str), "bad_message")
        ref = m["ref"].split(":")
        require(len(ref) == 5 and ":".join(ref[:3]) == dm
                and (not ref[3] or re.fullmatch(r"[0-9]{10}\.[0-9]{6}", ref[3]))
                and re.fullmatch(r"[0-9]{10}\.[0-9]{6}", ref[4]), "bad_message_ref")
        if ref[3] not in ("", ref[4]) or any(
                m.get(field) not in (None, "", ref[4]) for field in ("threadTs", "thread_ts")):
            continue
        stamp = int(ref[4].replace(".", "")) // 1000
        require(abs(stamp - at) <= 1 and at <= now * 1000 + 999, "bad_message_time")
        if at < start:
            continue
        message = re.sub(r"<(https://x\.com/\w+/status/\d+)>", r"\1", m["text"])
        timely = captured_at <= at <= captured_at + 60_000
        if message not in (text, slack_text):
            require(not timely, "receipt_conflict")
            continue
        # Identical quiet text belongs to a later slot only with independent
        # scheduled final-output evidence. Never infer that from the clock.
        other = at // 900_000 * 900_000
        if not timely and other > start and pending["report"]["status"] == "unchanged":
            final, then, _ = occurrence(receipt, history["result"]["runs"], other)
            require(final == text and then <= at <= then + 60_000, "receipt_conflict")
            continue
        matches.append(at)
    require(len(matches) <= 1, "duplicate_receipt")
    require(matches and captured_at <= matches[0] <= captured_at + 60_000, "awaiting_receipt")
    return matches[0] - scheduled


def orca_json(args):
    binary = os.getenv("ORCA_CLI_COMMAND") or (
        "orca-dev" if os.getenv("ORCA_DEV_REPO_ROOT") else "orca")
    cmd = [binary, *args, "--limit", "6", "--json"]
    env = {k: v for k, v in os.environ.items() if k not in {"OPENAI_API_KEY", "CODEX_API_KEY"}}
    result = subprocess.run(cmd, timeout=8, env=env, check=True, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL)
    require(len(result.stdout) <= 512_000, "receipt_too_large")
    return json.loads(result.stdout)


def readback(c, state, save, now):
    receipt = c["receipt"]
    require(receipt["app"] and re.fullmatch(r"slack:T[A-Z0-9]+:D[A-Z0-9]+", receipt["place"])
            and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,127}", receipt["automation"]),
            "bad_destination")
    pending = state["pending"]
    if not pending or not pending["claimed"]:
        return
    require(not pending.get("duplicate"), "duplicate_receipt")
    require(slot(now) > slot(pending["at"]) and slot(now) > pending.get("read_slot", 0),
            "awaiting_receipt")
    require(pending.get("binding") == fingerprint(compact(receipt)), "destination_changed")
    pending["read_slot"] = slot(now)
    save()
    history = orca_json(["automations", "runs", "--id", receipt["automation"]])
    captured(receipt, pending, history)  # Never read the DM for a missing or failed run.
    output = orca_json(["slack", "read", receipt["place"]])
    try:
        elapsed = confirmed(receipt, pending, history, output, now)
    except Stop as exc:
        if exc.reason == "duplicate_receipt":
            pending["duplicate"] = True  # A later shorter page cannot erase a known duplicate.
            save()
        raise
    row(state, pending["at"])["delivery_ms"] = elapsed
    settle(state, save, pending["key"], True)


def timeout(*_):
    raise Stop("timeout")


def read(path):
    return json.loads(path.read_text(encoding="utf8"))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path)
    parser.add_argument("--state", type=Path)
    sub = parser.add_subparsers(dest="cmd", required=True)
    init = sub.add_parser("init")
    init.add_argument("--acknowledged", type=Path, help="explicit previously delivered window")
    sub.add_parser("probe")
    sub.add_parser("demo").add_argument("--native", action="store_true")
    sub.add_parser("status")
    check = sub.add_parser("check")
    check.add_argument("--native", action="store_true", help="subscription mode for supervised checks")
    check.add_argument("--readback", action="store_true")
    check.add_argument("--precheck", action="store_true", help="exit code only")
    sub.add_parser("take")
    sub.add_parser("native", help="one scheduled call using only the existing subscription")
    sub.add_parser("relay", help="optional API mode with readback and claim")
    ack = sub.add_parser("settle")
    ack.add_argument("key")
    group = ack.add_mutually_exclusive_group(required=True)
    group.add_argument("--delivered", action="store_true")
    group.add_argument("--confirmed-failed", action="store_true")
    args = parser.parse_args()
    os.umask(0o077)
    now = int(time.time())
    try:
        if args.cmd == "demo":
            from sample import demo
            return demo(args.native)
        def settings():
            require(args.config, "missing_config")
            return check_config(read(args.config))

        signal.signal(signal.SIGALRM, timeout)
        if args.cmd == "probe":
            c = settings()
            signal.alarm(c["seconds"])
            print(compact(probe(c, now)))
            return 0
        require(args.state, "missing_state")
        with locked(args.state, create=args.cmd == "init") as (state, save):
            if args.cmd == "init":
                c = settings()
                seed = read(args.acknowledged) if args.acknowledged else None
                state.update(initial(c, now, seed))
                save()
                print(compact({"status": "initialized", "seeded": seed is not None}))
            elif args.cmd in {"check", "relay", "native"}:
                c = settings()
                signal.alarm(c["seconds"])
                if args.cmd in {"relay", "native"} or args.readback:
                    try:
                        readback(c, state, save, now)
                    except Exception:
                        if state["pending"] and slot(state["pending"]["at"]) < slot(now):
                            row(state, now).update(status="receipt_unresolved", gap=True)
                            save()
                        raise
                native = args.cmd == "native" or getattr(args, "native", False)
                require(native or (c["allow_api"] and os.getenv("OPENAI_API_KEY")), "model_disabled")
                report = prepare(c, state, save, now, native=native)
                # The source and review work may have outlived the settings it started with.
                current = settings()
                validate_ready(current, state)
                if args.cmd in {"relay", "native"}:
                    print(take(state, save, int(time.time()), current))
                elif not args.precheck:
                    print(compact(dict(report, key=state["pending"]["key"])))
            elif args.cmd == "take":
                print(take(state, save, now, settings()))
            elif args.cmd == "settle":
                p = state["pending"]
                if p:
                    require(p.get("binding") == destination(settings()), "destination_changed")
                settle(state, save, args.key, args.delivered)
                print(compact({"status": "delivered" if args.delivered else "failed"}))
            else:
                p = state["pending"]
                latest = max(state["days"], default=None)
                records = state["days"].get(latest, {})
                print(compact({"key": p["key"] if p else None, "claimed": bool(p and p["claimed"]),
                               "duplicate": bool(p and p.get("duplicate")),
                               "retry_at": state["retry_at"], "frozen": state["frozen"],
                               "deferred": list(state.get("deferred", {})),
                               "latest": records.get(max(records, default=None, key=int))}))
        return 0
    except Exception as exc:
        reason = exc.reason if isinstance(exc, Stop) else "incomplete"
        if args.cmd == "native":
            print("NO_REPLY")
        elif args.cmd != "relay" and not getattr(args, "precheck", False):
            print(compact({"status": reason, "deliver": False}), file=sys.stderr)
        return 2
    finally:
        signal.alarm(0)


if __name__ == "__main__":
    sys.exit(main())
