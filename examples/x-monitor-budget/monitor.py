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


def receipt_id(m, receipt, start, now, captured_at, expected):
    """Validate one row independently. The final Slack timestamp identifies the DM."""
    require(isinstance(m, dict) and type(m.get("at")) is int, "bad_message")
    if not (m.get("app") is True and m.get("author") == receipt["app"]):
        return None
    require(isinstance(m.get("ref"), str) and isinstance(m.get("text"), str), "bad_message")
    ref = m["ref"].split(":")
    require(len(ref) == 5 and ":".join(ref[:3]) == receipt["place"]
            and (not ref[3] or re.fullmatch(r"[0-9]{10}\.[0-9]{6}", ref[3]))
            and re.fullmatch(r"[0-9]{10}\.[0-9]{6}", ref[4]), "bad_message_ref")
    if ref[3] not in ("", ref[4]) or any(
            m.get(field) not in (None, "", ref[4]) for field in ("threadTs", "thread_ts")):
        return None
    at = m["at"]
    stamp = int(ref[4].replace(".", "")) // 1000
    require(abs(stamp - at) <= 1 and at <= now * 1000 + 999, "bad_message_time")
    if at < start:
        return None
    message = re.sub(r"<(https://x\.com/\w+/status/\d+)>", r"\1", m["text"])
    if message not in expected:
        require(not captured_at <= at <= captured_at + 60_000, "receipt_conflict")
        return None
    return ref[4]


def confirmed(receipt, pending, history, output, now, save=None):
    """Record positive evidence before deciding whether the whole read proves delivery."""
    text, captured_at, scheduled = captured(receipt, pending, history)
    start = slot(pending["at"]) * 900_000
    require(not pending.get("duplicate"), "duplicate_receipt")
    result = output.get("result") if isinstance(output, dict) else None
    rows = result.get("messages") if isinstance(result, dict) else None
    require(isinstance(rows, list), "missing_history")
    expected = (text, re.sub(r"\*\*([^*\n]+)\*\*", r"*\1*", text))
    known = dict(pending.get("receipt_ids", {}))
    conflict = pending.get("receipt_conflict", False)
    visible, error = set(), None
    for m in rows:
        try:
            stamp = receipt_id(m, receipt, start, now, captured_at, expected)
        except Stop as exc:
            error = exc.reason
            conflict |= error == "receipt_conflict"
            continue  # A bad neighbor cannot hide another valid copy.
        if stamp:
            if stamp in visible or known.setdefault(stamp, m["at"]) != m["at"]:
                error = "receipt_conflict"
            visible.add(stamp)

    # One timestamp per occurrence. Only independent quiet captures can
    # explain matching text in later slots. A repeated read keeps the same ID.
    slots = {}
    duplicate = False
    for at in known.values():
        when = start
        if pending["report"]["status"] == "unchanged" and at > captured_at + 60_000:
            when = at // 900_000 * 900_000
        if when in slots:
            duplicate = True
        slots[when] = at
    if save and (conflict or duplicate or known != pending.get("receipt_ids", {})):
        # Six rows is the entire read budget. A seventh distinct ID makes
        # complete evidence impossible. Retain the hold without growing state.
        pending["receipt_ids"] = dict(list(known.items())[:7])
        pending["receipt_conflict"] = conflict
        pending["duplicate"] = duplicate
        save()
    require(not duplicate, "duplicate_receipt")
    require(not conflict, "receipt_conflict")
    evidence_page(output, "messages", "at", start)
    target = result.get("target", {"ref": receipt["place"]})
    require(isinstance(target, dict) and target.get("ref") == receipt["place"]
            and receipt["app"], "wrong_destination")
    if error:
        raise Stop(error)
    require(visible == known.keys(), "receipt_page_incomplete")
    for when, at in slots.items():
        if when != start:
            final, then, _ = occurrence(receipt, history["result"]["runs"], when)
            require(final == text and then <= at <= then + 60_000, "receipt_conflict")
    require(start in slots and captured_at <= slots[start] <= captured_at + 60_000,
            "awaiting_receipt")
    return slots[start] - scheduled


CHANNEL_LIMIT = 30
CHANNEL_PAGES = 3
MARKER = re.compile(r"\[X-monitor slot=([0-9]+) key=([0-9a-f]{24})\]")


def channel_binding(receipt):
    """Only a single explicitly approved private channel; DMs retain old binding."""
    place = receipt.get("place")
    require(isinstance(place, str) and
            isinstance(receipt.get("app"), str) and receipt["app"] and
            isinstance(receipt.get("automation"), str) and
            re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,127}", receipt["automation"]),
            "bad_destination")
    if re.fullmatch(r"slack:T[A-Z0-9]+:D[A-Z0-9]+", place):
        require("approved_channel" not in receipt, "bad_destination")
        return False
    require(re.fullmatch(r"slack:T[A-Z0-9]+:C[A-Z0-9]+", place) and
            receipt.get("approved_channel") == place, "bad_destination")
    return True


def channel_row(m, receipt, now):
    require(isinstance(m, dict) and type(m.get("at")) is int and
            isinstance(m.get("ref"), str) and isinstance(m.get("text"), str) and
            (m.get("app") is None or type(m["app"]) is bool)
            and (m.get("author") is None or isinstance(m["author"], str)),
            "bad_message")
    ref = m["ref"].split(":")
    require(len(ref) == 5 and ":".join(ref[:3]) == receipt["place"] and
            (not ref[3] or re.fullmatch(r"[0-9]{10}\.[0-9]{6}", ref[3])) and
            re.fullmatch(r"[0-9]{10}\.[0-9]{6}", ref[4]), "bad_message_ref")
    stamp = int(ref[4].replace(".", "")) // 1000
    require(abs(stamp - m["at"]) <= 1 and m["at"] <= now * 1000 + 999,
            "bad_message_time")
    top = ref[3] in ("", ref[4]) and all(
        m.get(field) in (None, "", ref[4]) for field in ("threadTs", "thread_ts"))
    return ref[4], top


def channel_confirmed(receipt, pending, history, read_page, now, save):
    """Read bounded pages; persist positives before judging coverage or fetching next."""
    require(channel_binding(receipt), "bad_destination")
    text, captured_at, scheduled = captured(receipt, pending, history)
    start_slot = slot(pending["at"])
    start = start_slot * 900_000
    key = pending["key"]
    require(isinstance(key, str) and re.fullmatch(r"[0-9a-f]{24}", key),
            "bad_marker")
    marker = f"[X-monitor slot={start_slot} key={key}]"
    require(text.endswith("\n" + marker) and text.count("[X-monitor") == 1,
            "bad_marker")
    known = dict(pending.get("receipt_ids", {}))
    visible, seen = set(), set()
    before = previous = None
    covered = conflict = duplicate = False
    require(not pending.get("duplicate"), "duplicate_receipt")
    require(not pending.get("receipt_conflict"), "receipt_conflict")

    def remember():
        pending["receipt_ids"] = dict(list(known.items())[:2])
        pending["receipt_conflict"] = conflict
        pending["duplicate"] = duplicate
        save()

    expected = (text, re.sub(r"\*\*([^*\n]+)\*\*", r"*\1*", text))
    for _ in range(CHANNEL_PAGES):
        envelope = read_page(before)
        result = envelope.get("result") if isinstance(envelope, dict) else None
        rows = result.get("messages") if isinstance(result, dict) else None
        require(isinstance(rows, list), "missing_history")
        target = result.get("target")
        require(0 < len(rows) <= CHANNEL_LIMIT, "receipt_page_incomplete")
        page_refs, error = [], None
        for m in rows:
            try:
                stamp, top = channel_row(m, receipt, now)
                page_refs.append((stamp, m["ref"], m["at"]))
                if stamp in seen:
                    error = "receipt_page_incomplete"
                seen.add(stamp)
                if m["at"] < start:
                    continue
                message = re.sub(r"<(https://x\.com/\w+/status/\d+)>", r"\1", m["text"])
                if "[X-monitor" not in m["text"]:
                    if (m.get("app") is True and m.get("author") == receipt["app"] and
                            any(message == body.rsplit("\n", 1)[0] for body in expected)):
                        conflict = True  # Exact report body stripped of its binding.
                    continue
                match = MARKER.fullmatch(m["text"].splitlines()[-1])
                if match is None or m["text"].count("[X-monitor") != 1:
                    if m.get("app") is True and m.get("author") == receipt["app"] or key in m["text"]:
                        conflict = True
                    continue
                if match[1] != str(start_slot) and match[2] != key:
                    continue  # An independent report from another slot.
                if (match[0] != marker or message not in expected or not top or
                        m.get("app") is not True or m.get("author") != receipt["app"]):
                    conflict = True
                    continue
                if known.setdefault(stamp, m["at"]) != m["at"]:
                    conflict = True
                visible.add(stamp)
                if not captured_at <= m["at"] <= captured_at + 60_000:
                    conflict = True
            except Stop as exc:
                error = exc.reason
                # A malformed row cannot erase an otherwise attributable copy.
                if (isinstance(m, dict) and m.get("app") is True
                        and m.get("author") == receipt["app"] and
                        isinstance(m.get("text"), str) and key in m["text"]):
                    conflict = True
        duplicate = len(known) > 1
        if conflict or duplicate or known != pending.get("receipt_ids", {}):
            remember()
        require(not duplicate, "duplicate_receipt")
        require(not conflict, "receipt_conflict")
        # Retain independently attributable exact row IDs even when envelope
        # metadata is untrusted; never settle an incorrect destination page.
        require(isinstance(target, dict) and target.get("ref") == receipt["place"],
                "wrong_destination")
        require(envelope.get("ok", True) is True and not result.get("truncated")
                and not result.get("error"), "bad_history")
        if error:
            raise Stop(error)
        stamps = [x[0] for x in page_refs]
        require(stamps == sorted(stamps) and len(set(stamps)) == len(stamps)
                and (previous is None or stamps[-1] < previous), "receipt_page_incomplete")
        previous, before, oldest = page_refs[0]
        if oldest < start:
            covered = True
            break
    require(covered and visible == known.keys(), "receipt_page_incomplete")
    require(len(known) == 1, "awaiting_receipt")
    return next(iter(known.values())) - scheduled


def orca_json(args, limit=6):
    binary = os.getenv("ORCA_CLI_COMMAND") or (
        "orca-dev" if os.getenv("ORCA_DEV_REPO_ROOT") else "orca")
    cmd = [binary, *args, "--limit", str(limit), "--json"]
    env = {k: v for k, v in os.environ.items() if k not in {"OPENAI_API_KEY", "CODEX_API_KEY"}}
    result = subprocess.run(cmd, timeout=8, env=env, check=True, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL)
    require(len(result.stdout) <= 512_000, "receipt_too_large")
    return json.loads(result.stdout)


def readback(c, state, save, now):
    receipt = c["receipt"]
    channel = channel_binding(receipt)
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
    if channel:
        def page(before):
            args = ["slack", "read", receipt["place"]]
            if before is not None:
                args += ["--before", before]
            return orca_json(args, limit=CHANNEL_LIMIT)
        elapsed = channel_confirmed(receipt, pending, history, page, now, save)
    else:
        output = orca_json(["slack", "read", receipt["place"]])
        elapsed = confirmed(receipt, pending, history, output, now, save)
    settle(state, save, pending["key"], True, delivery_ms=elapsed)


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
            require(state.get("outcome_protocol") is None, "outcome_mode_changed")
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
                current = settings()
                if p:
                    require(p.get("binding") == destination(current), "destination_changed")
                if "receipt" in current:
                    require(not channel_binding(current["receipt"]), "channel_manual_settle_disabled")
                settle(state, save, args.key, args.delivered)
                print(compact({"status": "delivered" if args.delivered else "failed"}))
            else:
                p = state["pending"]
                latest = max(state["days"], default=None)
                records = state["days"].get(latest, {})
                print(compact({"key": p["key"] if p else None, "claimed": bool(p and p["claimed"]),
                               "duplicate": bool(p and p.get("duplicate")),
                               "receipt_hold": bool(p and (p.get("receipt_ids") or p.get("duplicate")
                                                           or p.get("receipt_conflict"))),
                               "receipt_conflict": bool(p and p.get("receipt_conflict")),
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
