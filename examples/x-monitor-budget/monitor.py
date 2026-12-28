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
from engine import check_config, initial, locked, prepare, probe, settle, slot, take
from sources import Stop, require


def confirmed(receipt, pending, output):
    """Match one app-authored top-level message in the configured DM, never a thread."""
    dm, app = receipt["place"], receipt["app"]
    result = output["result"]
    require(result["target"]["ref"] == dm and app, "wrong_destination")
    matches = []
    for m in result["messages"]:
        ref = m["ref"].split(":")
        if not (m.get("app") is True and m.get("author") == app and
                ":".join(ref[:3]) == dm and len(ref) in {4, 5}):
            continue
        if len(ref) == 5 and ref[3] not in (ref[2], ref[4]):
            continue
        if not re.fullmatch(r"[0-9]{10}\.[0-9]+", ref[-1]):
            continue
        if any(m.get(field) not in (None, ref[-1]) for field in ("threadTs", "thread_ts")):
            continue
        if not pending["at"] <= float(ref[-1]) <= pending["at"] + 900:
            continue
        # Slack may wrap a plain link in angle brackets.
        text = re.sub(r"<(https://x\.com/\w+/status/\d+)>", r"\1", m["text"])
        if text.strip() == pending["message"]:
            matches.append(m["ref"])
    require(len(matches) == 1, "awaiting_receipt")


def readback(c, state, save, now):
    receipt = c["receipt"]
    require(receipt["app"] and re.fullmatch(r"slack:T[A-Z0-9]+:D[A-Z0-9]+", receipt["place"]),
            "bad_destination")
    pending = state["pending"]
    if not pending or not pending["claimed"]:
        return
    require(slot(now) > slot(pending["at"]) and slot(now) > pending.get("read_slot", 0),
            "awaiting_receipt")
    pending["read_slot"] = slot(now)
    save()
    command = [os.environ.get("ORCA_CLI_COMMAND") or "orca", "slack", "read",
               receipt["place"], "--limit", "6", "--json"]
    # No shell, console output, transcript storage or model input.
    env = {k: v for k, v in os.environ.items() if k != "OPENAI_API_KEY"}
    result = subprocess.run(command, timeout=10, env=env, check=True, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL)
    require(len(result.stdout) <= 512_000, "receipt_too_large")
    confirmed(receipt, pending, json.loads(result.stdout))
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
    sub.add_parser("demo")
    sub.add_parser("status")
    check = sub.add_parser("check")
    check.add_argument("--readback", action="store_true")
    check.add_argument("--precheck", action="store_true", help="exit code only")
    sub.add_parser("take")
    sub.add_parser("relay", help="read back, verify and claim inside a bot run")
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
            return demo()
        if args.cmd in {"probe", "init", "check", "relay"}:
            require(args.config, "missing_config")
            c = check_config(read(args.config))
        signal.signal(signal.SIGALRM, timeout)
        if args.cmd == "probe":
            signal.alarm(c["seconds"])
            print(compact(probe(c, now)))
            return 0
        require(args.state, "missing_state")
        with locked(args.state, create=args.cmd == "init") as (state, save):
            if args.cmd == "init":
                seed = read(args.acknowledged) if args.acknowledged else None
                state.update(initial(c, now, seed))
                save()
                print(compact({"status": "initialized", "seeded": seed is not None}))
            elif args.cmd in {"check", "relay"}:
                signal.alarm(c["seconds"])
                if args.cmd == "relay" or args.readback:
                    readback(c, state, save, now)
                require(c["allow_api"] and os.getenv("OPENAI_API_KEY"), "model_disabled")
                report = prepare(c, state, save, now)
                if args.cmd == "relay":
                    print(take(state, save, int(time.time())))
                elif not args.precheck:
                    print(compact(dict(report, key=state["pending"]["key"])))
            elif args.cmd == "take":
                print(take(state, save, now))
            elif args.cmd == "settle":
                settle(state, save, args.key, args.delivered)
                print(compact({"status": "delivered" if args.delivered else "failed"}))
            else:
                p = state["pending"]
                latest = max(state["days"], default=None)
                records = state["days"].get(latest, {})
                print(compact({"key": p["key"] if p else None, "claimed": bool(p and p["claimed"]),
                               "retry_at": state["retry_at"], "frozen": state["frozen"],
                               "latest": records.get(max(records, default=None, key=int))}))
        return 0
    except Exception as exc:
        reason = exc.reason if isinstance(exc, Stop) else "incomplete"
        if args.cmd != "relay" and not getattr(args, "precheck", False):
            print(compact({"status": reason, "deliver": False}), file=sys.stderr)
        return 2
    finally:
        signal.alarm(0)


if __name__ == "__main__":
    sys.exit(main())
