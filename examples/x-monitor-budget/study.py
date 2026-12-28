"""Compare identical synthetic source pages or aggregate redacted counters."""
import argparse
import csv
from datetime import datetime
import json
import math
from pathlib import Path
import sys

from decisions import Adapter, BJ, compact
from engine import Ledger, initial, prepare, settle, slot, take
from native_review import Native
from sample import START, Fixture, Mock, config, demo_review, estimate, post
from sources import Stop, require

LEGACY_HEADER = ["slot", "input", "cached", "output", "astra", "latency_ms", "delivery_failures",
                 "missed_signals"]
HEADER = LEGACY_HEADER + ["false_alerts", "duplicate_deliveries"]
BASELINE = [(643075, 566095, 3602, 113916), (464489, 392001, 1979, 60392),
            (602645, 529462, 2727, 95591)]


def usage(values):
    i, cached, out = values
    require(0 <= cached <= i and out >= 0, "bad_usage")
    return {"input": i, "cached": cached, "uncached": i - cached, "output": out, "total": i + out}


def comparison(change):
    api, c, mock = Fixture(), config(), Mock()
    state = initial(c, START)
    for h in api.posts:
        api.posts[h] += [post(h, f"Demo update {i}", -i * 1200) for i in range(1, 20)]
        ids = [p.id for p in api.posts[h]]
        state["windows"][h] = {"at": START, "latest": ids[0], "seen": ids}
    if change:
        api.posts["demo_alpha"].insert(0, post("demo_alpha", "Quota reset is live", 2200))
    # Counterfactual only. Never send the large representation anywhere.
    raw = [api.timeline(h, None) for h in api.posts]
    raw += [compact(api.embed(rows[0])) for rows in api.posts.values()]
    if change:
        raw += [api.viewer(api.posts["demo_alpha"][0])]
        raw += [compact(api.fx(r)) + compact(api.embed(r)) for r in api.replies]
    now = START + 2700
    ledger = Ledger(c, state, lambda: None, now)
    prepare(c, state, ledger.save, now, api, Adapter(ledger, mock))
    before = "\n".join(raw)
    after = [d["instructions"] + d["input"] for d in mock.packets]
    return (len(before.encode()), sum(len(s.encode()) for s in after),
            estimate(before), sum(map(estimate, after)), ledger.row["spent"]["astra"])


def compare():
    print("实测历史汇总 · 三次最大推理强度运行（非一天）")
    for label, (i, cached, out, ms) in zip(("有发现", "安静一", "安静二"), BASELINE):
        print(label, compact(usage((i, cached, out))), f"{ms/1000:.3f}s")
    print("两次安静运行首次请求各输入 57,136，缓存命中均为 0。")
    print("合成页同源对照 · 输入字节实数，令牌约按每 4 字节 1 个估算，未调用模型")
    print("情景     整页字节  筛后字节  整页估算  筛后估算  模拟升级次数")
    for label, change in [("安静", False), ("新信号", True)]:
        print(label, *[f"{n:9,d}" for n in comparison(change)])
    print("仅比较脚本可见载荷，不含宿主、工具、封装或推理开销。")


def replay(daily_input=None, native=False, review_model="astra_low"):
    """Finite offline experiment. No host turn or real delivery."""
    c, api = config(), Fixture()
    require(review_model in ("astra_low","luna_high") and (native or review_model == "astra_low"), "bad_review_profile")
    if daily_input is not None:
        require(daily_input >= 0)
        c["per_day"]["input"] = daily_input
    state = initial(c, START)
    delivered = escalations = luna_attempts = inputs = outputs = stopped = 0
    if native:
        c.update(allow_native_review=True, allow_api=False, native_review_model=review_model)
    signals, reviewed, flagged = set(), set(), set()
    warnings = 0
    for i in range(96):
        now = START + i * 900
        if i == 3 or (native and i in (27, 51, 75)):
            author = "demo_alpha"
            t = i * 900 - 500
            signal = post(author, "Quota reset is live", t)
            signals.add(signal.link)
            api.posts[author].insert(0, signal)
            api.replies = [post(r.author, r.text, t + 30 + j) for j, r in enumerate(api.replies)]
        ledger = Ledger(c, state, lambda: None, now)
        try:
            mock_review = demo_review if review_model == "astra_low" else lambda payload: ('{"kind":"rollout"}', (10187,0,27))
            adapter = Native(ledger, mock_review) if native else Adapter(ledger, Mock())
            report = prepare(c, state, ledger.save, now, api, adapter, native=native)
            take(state, ledger.save, now, c)
            settle(state, ledger.save, state["pending"]["key"], True)
            delivered += 1
            warnings += int(report["status"] == "deferred")
            for e in report["events"]:
                flagged.add(e["url"])
                if e["kind"] == "rollout":
                    reviewed.add(e["url"])
        except Stop as exc:
            if exc.reason != "budget_exhausted":
                raise
            stopped += 1
        escalations += ledger.row["spent"]["astra"]
        if ledger.row.get("native_review_model") == "luna_high":
            luna_attempts += ledger.row["spent"]["calls"]
        inputs += ledger.row["usage"][0]
        outputs += ledger.row["usage"][2]
    return {"simulation": True, "metering": "synthetic_fixture_only", "cycles": 96, "estimated_input": inputs,
            "estimated_output": outputs, "astra_attempts": escalations, "luna_high_attempts": luna_attempts,
            "review_model": review_model if native else "api_mock",
            "delivered": delivered, "budget_exhausted": stopped,
            "mode": "native" if native else "api", "signals": len(signals),
            "reviewed": len(reviewed), "warning_slots": warnings,
            "queued": len(state.get("deferred", {})), "missed_signals": len(signals - flagged)}


def template():
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(HEADER)
    writer.writerows([[i] + [""] * (len(HEADER) - 1) for i in range(96)])


def aggregate(rows, records=None):
    by_slot = {}
    for row in rows:
        require(set(row) in (set(HEADER),set(LEGACY_HEADER)), "columns")
        row = {k: row.get(k) for k in HEADER}
        slot_id = int(row["slot"])
        require(0 <= slot_id < 96 and slot_id not in by_slot, "duplicate_or_bad_slot")
        values = {k: int(v) if v else None for k, v in row.items()}
        require(all(v is None or v >= 0 for v in values.values()), "negative")
        if values["cached"] is not None and values["input"] is not None:
            require(values["cached"] <= values["input"], "bad_cache")
        by_slot[slot_id] = values

    def metric(k):
        return [r[k] for r in by_slot.values() if r[k] is not None]

    def total(k):
        nums = metric(k)
        return {"observed": len(nums), "sum": sum(nums) if nums else None}

    latency = sorted(metric("latency_ms"))
    measured = [r for r in by_slot.values() if all(r[k] is not None for k in HEADER[1:4])]
    host = [sum(r[k] for r in measured) for k in HEADER[1:4]]
    report = {"slots_expected": 96, "variant": "model-only" if records is None else "combined",
              "host_slots_metered": len(measured), "host_observed": usage(host) if measured else None,
              "host_astra": total("astra"), "delivery_failures": total("delivery_failures"),
              "missed_signals": total("missed_signals"), "false_alerts": total("false_alerts"),
              "duplicate_deliveries": total("duplicate_deliveries"), "latency_slots": len(latency),
              "latency_mean_ms": round(sum(latency) / len(latency)) if latency else None,
              "latency_p95_ms": latency[math.ceil(.95 * len(latency))-1] if latency else None}
    script, complete = [0] * 3, len(measured) == 96
    if records is not None:
        rs = list(records.values())
        script = [sum(r["usage"][i] for r in rs) for i in range(3)]
        unmetered = sum(r["spent"]["calls"] - r["metered"] for r in rs)
        complete &= len(rs) == 96 and unmetered == 0
        receipts = [r["delivery_ms"] for r in rs if "delivery_ms" in r]
        report.update(script_observed=usage(script), script_slots=len(rs),
                      scheduled_receipts=len(receipts),
                      receipt_mean_ms=round(sum(receipts)/len(receipts)) if receipts else None,
                      script_review_stops=sum(bool(r.get("review_blocked")) for r in rs),
                      script_warning_slots=sum(bool(r.get("deferred")) for r in rs),
                      script_unmetered_attempts=unmetered,
                      script_astra_attempts=sum(r["spent"]["astra"] for r in rs),
                      script_luna_high_attempts=sum(r["spent"]["calls"] for r in rs
                                                    if r.get("native_review_model")=="luna_high"
                                                    and r.get("portable_review_adapter") in
                                                    (None, "codex_subscription")),
                      script_structured_callback_attempts=sum(r["spent"]["calls"] for r in rs
                                                    if r.get("portable_review_adapter")=="structured_callback"),
                      script_local_outcomes=sum(r["status"] == "outcome_committed" for r in rs),
                      script_delivered=sum(r["status"] == "delivered" for r in rs),
                      script_delivery_failures=sum(r["failures"] for r in rs),
                      script_gaps=sum(bool(r.get("gap")) for r in rs))
    report["full_day_usage"] = usage([a + b for a, b in zip(host, script)]) if complete else None
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("compare")
    sub.add_parser("template")
    sim = sub.add_parser("replay")
    sim.add_argument("--daily-input", type=int)
    sim.add_argument("--native", action="store_true", help="four signals, mocked Codex usage")
    sim.add_argument("--review-model", choices=("astra_low","luna_high"), default="astra_low",
                     help="synthetic native reviewer profile; no provider call")
    r = sub.add_parser("report")
    r.add_argument("--host", type=Path, required=True)
    r.add_argument("--day", required=True)
    r.add_argument("--state", type=Path, help="add adapter counters for combined run")
    args = parser.parse_args()
    if args.cmd == "compare":
        return compare()
    if args.cmd == "replay":
        return print(compact(replay(args.daily_input, args.native, args.review_model)))
    if args.cmd == "template":
        return template()
    start = slot(int(datetime.strptime(args.day, "%Y-%m-%d").replace(tzinfo=BJ).timestamp()))
    records = None
    if args.state:
        records = json.loads((args.state / "state.json").read_text())["days"][args.day]
        require(all(start <= int(k) < start + 96 for k in records), "wrong_day")
    with args.host.open(encoding="utf8", newline="") as f:
        print(json.dumps(aggregate(csv.DictReader(f), records), indent=2))


if __name__ == "__main__":
    try:
        main()
    except (Stop, ValueError, TypeError, OSError, KeyError, csv.Error):
        sys.exit("Invalid day, counters or state. Use a private 96-slot template.")
