"""One serialized check. A verified window becomes durable only on receipt."""
from contextlib import contextmanager
from datetime import datetime
import fcntl
import hashlib
import json
import os
import re
import secrets
import tempfile
import time

from decisions import Adapter, BJ, LABELS, compact, event, shortlist, story
from native_review import Native, PROFILES
from sources import HANDLE, Post, Public, Stop, candidates, embedded_text, ident, posted, require, window

LIMITS = {"requests", "input", "output", "calls", "astra"}
MAX = {"first_minutes": 1440, "overlap_minutes": 1440, "pages": 6,
       "coverage_minutes": 10080, "new_posts": 24, "seconds": 180, "replies": 6}


def canonical(link):
    handle, sid = ident(link)
    return f"https://x.com/{handle}/status/{sid}"


def channel_receipt(c):
    receipt = c.get("receipt", {})
    return (isinstance(receipt, dict) and isinstance(receipt.get("place"), str)
            and re.fullmatch(r"slack:T[A-Z0-9]+:C[A-Z0-9]+", receipt["place"])
            and receipt.get("approved_channel") == receipt["place"])


def check_config(c):
    for name, cap in MAX.items():
        require(type(c[name]) is int and 1 <= c[name] <= cap, "bad_config")
    require(c["first_minutes"] >= c["overlap_minutes"], "short_bootstrap")
    for name, keys in (("per_day", LIMITS), ("per_check", LIMITS),
                       ("max_output", {"luna", "astra"})):
        require(set(c[name]) == keys and all(type(v) is int and 0 <= v <= 10**7
                                             for v in c[name].values()), "bad_limits")
    require(c["per_check"]["requests"] <= 100 and c["per_check"]["calls"] <= 16 and
            all(16 <= n <= 2048 for n in c["max_output"].values()), "bad_limits")
    require(type(c["allow_api"]) is bool and type(c["allow_selection"]) is bool, "bad_config")
    c.setdefault("allow_native_review", False)
    c.setdefault("native_review_model", "astra_low")
    require(isinstance(c["native_review_model"], str) and c["native_review_model"] in PROFILES, "bad_review_profile")
    reserve = c.setdefault("native_reserve", {"input": 16000, "output": 1024})
    require(type(c["allow_native_review"]) is bool and set(reserve) == {"input", "output"}
            and type(reserve["input"]) is int and 12000 <= reserve["input"] <= 100000
            and type(reserve["output"]) is int and 512 <= reserve["output"] <= 4096, "bad_limits")
    accounts = c["accounts"]
    if "receipt" in c:
        receipt = c["receipt"]
        require(isinstance(receipt, dict) and isinstance(receipt.get("place"), str)
                and isinstance(receipt.get("app"), str) and bool(receipt["app"])
                and isinstance(receipt.get("automation"), str)
                and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,127}", receipt["automation"]),
                "bad_destination")
        # A C-channel is never inferred from a destination alone. Bind exactly
        # one explicit approved channel; legacy DM settings stay intact.
        if ("approved_channel" in receipt or not re.fullmatch(
                r"slack:T[A-Z0-9]+:D[A-Z0-9]+", receipt["place"])):
            require(channel_receipt(c) and set(receipt) == {"automation","place","app","approved_channel"}
                    and len(accounts) == 2 and c["native_review_model"] == "luna_high"
                    and not c["allow_api"] and not c["allow_selection"], "bad_channel_binding")
    require(1 <= len(accounts) <= 4 and
            len({a["handle"] for a in accounts}) == len(accounts), "bad_config")
    for a in accounts:
        require(re.fullmatch(HANDLE, a["handle"]) and a["handle"].islower() and
                re.fullmatch(r"[\w -]{1,32}", a["topic"]) and
                isinstance(a["terms"], list) and 1 <= len(a["terms"]) <= 32 and
                all(isinstance(t, str) and 1 <= len(t.strip()) <= 48 for t in a["terms"]),
                "bad_account")
    c["handled"] = [canonical(link) for link in c["handled"]]
    groups = {}
    for k, v in c["story_groups"].items():
        original = canonical(v)
        require(groups.setdefault(canonical(k), original) == original, "story_conflict")
    c["story_groups"] = {k: story(groups, k) for k in groups}
    require(all(type(t) is int for t in c["recent_topics"].values()), "bad_coverage")
    return c


def initial(c, now, seed=None):
    state = {"version": 1, "windows": {}, "asked": [], "covered_until": {}, "days": {}, "pending": None,
             "last": None, "retry_at": 0, "frozen": False,
             "scope": compact(c["accounts"])}
    if seed is not None:
        require(set(seed["latest"]) == {a["handle"] for a in c["accounts"]}, "seed_scope")
        for h, link in seed["latest"].items():
            author, sid = ident(link)
            require(author == h and posted(sid) <= seed["at"] <= now, "seed_date")
            seen = {sid}
            for prior in seed.get("seen", {}).get(h, []):
                who, earlier = ident(prior)
                require(who == h and int(earlier) <= int(sid), "seed_scope")
                seen.add(earlier)
            state["windows"][h] = {"latest": sid, "at": seed["at"], "seen": sorted(seen)}
        state["last"] = {"at": seed["at"], "key": None}
        state["asked"] = [canonical(url) for url in seed["handled"]]
    return state


@contextmanager
def locked(folder, create=False):
    """Use a dedicated private directory outside any checkout."""
    if create:
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    require(folder.is_dir() and not folder.is_symlink() and not folder.stat().st_mode & 0o077,
            "need_private_directory")
    path = folder / "state.json"
    with (folder / "check.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        require(not path.is_symlink() and path.exists() != create,
                "already_initialized" if create else "missing_state")
        data = {} if create else json.loads(path.read_text(encoding="utf8"))
        if not create:
            require(data["version"] == 1 and data["days"] is not None, "bad_state")

        def save():
            with tempfile.NamedTemporaryFile(dir=folder, delete=False, mode="w",
                                             encoding="utf8") as tmp:
                tmp.write(compact(data))
                tmp.flush()
                os.fsync(tmp.fileno())
            os.replace(tmp.name, path)
            fd = os.open(folder, os.O_RDONLY)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)

        yield data, save


def slot(now):
    return now // 900


def day(now):
    return datetime.fromtimestamp(now, BJ).date().isoformat()


def row(state, now):
    return state["days"].setdefault(day(now), {}).setdefault(str(slot(now)), {
        "spent": dict.fromkeys(LIMITS, 0), "usage": [0, 0, 0], "metered": 0,
        "attempts": 0, "failures": 0, "ms": 0, "status": "checking"})


class Ledger:
    def __init__(self, cfg, state, save, now, live=False):
        self.active_slot = slot(now) if live else None
        self.cfg, self.state, self.save = cfg, state, save
        self.row = row(state, now)
        self.rows = state["days"][day(now)]

    def can_spend(self, **cost):
        if self.active_slot is not None:
            require(slot(int(time.time())) == self.active_slot, "slot_expired")
        for k, v in cost.items():
            if (self.row["spent"][k] + v > self.cfg["per_check"][k] or
                    sum(r["spent"][k] for r in self.rows.values()) + v > self.cfg["per_day"][k]):
                raise Stop("budget_exhausted")

    def spend(self, **cost):
        self.can_spend(**cost)
        for k, v in cost.items():
            self.row["spent"][k] += v
        self.save()

    def meter(self, *usage):
        self.row["usage"] = [a + b for a, b in zip(self.row["usage"], usage)]
        self.row["metered"] += 1
        self.save()

    def freeze(self):
        self.state["frozen"] = True
        self.save()


def scan(api, c, state, now, progress):
    windows, fresh = {}, []
    for account in c["accounts"]:
        h = account["handle"]
        windows[h], posts = window(api, account, state["windows"].get(h), now, c, progress)
        fresh.extend((account, p) for p in posts)
    matches = [(a, p) for a, p in fresh if any(t.casefold() in p.text.casefold()
                                              for t in a["terms"])]
    return windows, matches, {"authors": len(windows), "new": len(fresh), "matches": len(matches)}


def probe(c, now):
    requests = 0

    def tick():
        nonlocal requests
        requests += 1
        require(requests <= c["per_check"]["requests"], "budget_exhausted")

    api = Public(tick)
    _, matches, packet = scan(api, c, initial(c, now), now, {})
    replies = [len(candidates(api, p, c["replies"], now)[1]) for _, p in matches]
    return dict(packet, verified_replies=sum(replies), requests=requests, status="probe_only")


def fingerprint(text):
    return hashlib.sha256(text.encode()).hexdigest()


def destination(c):
    return fingerprint(compact(c["receipt"])) if "receipt" in c else None


def context(c, state):
    # Never release unclaimed questions prepared under earlier evidence rules.
    return fingerprint(compact(["scoped-replies-v1", c, state["asked"], state["covered_until"]]))


def validate_ready(c, state):
    p = state["pending"]
    require(p and not p["claimed"], "nothing_ready")
    require(c and p.get("binding") == destination(c), "destination_changed")
    require(state["scope"] == compact(c.get("accounts")), "scope_changed")
    require(p.get("context") == context(c, state), "revalidation_required")


def resume_review(api, c, link, record):
    """Re-fetch a deferred original. Persist only its verified link and digest."""
    h, sid = ident(link)
    stub = Post(h, sid, "", record["media"])
    text = embedded_text(api, stub)
    require(fingerprint(text) == record["digest"], "deferred_conflict")
    return next(a for a in c["accounts"] if a["handle"] == h), Post(h, sid, text, stub.media)


def classify(c, state, now, ledger, progress, api, model, *, portable=False):
    windows, matches, packet = scan(api, c, state, now, progress)
    asked, events, fresh = set(state["asked"]), [], []
    evidence = []

    def retain(account, post, kind, checked, direct):
        if not portable:
            return
        oversized = len(post.text.encode()) > 1300
        evidence.append({"topic": account["topic"], "url": post.link,
                         "author": account["handle"], "posted_at": posted(post.id),
                         "text": None if oversized else post.text,
                         "text_sha256": fingerprint(post.text), "oversize": oversized,
                         "kind": kind, "checked": checked, "direct": direct})
    covered = dict(state["covered_until"])
    groups = c["story_groups"]
    suppressed = {story(groups, link) for link in asked.union(c["handled"])}

    def handled(link):
        return story(groups, link) in suppressed

    for account, post in matches:
        if handled(post.link):
            events.append({"kind": "handled", "url": post.link, "covered": True,
                           "topic": account["topic"]})
        else:
            fresh.append((account, post))
    native = isinstance(model, Native)
    queue = {k: v for k, v in state.get("deferred", {}).items() if not handled(k)}
    if native:
        # The existing outer turn handles routine formatting. No nested Luna call.
        work = list(fresh)
        if model.available():
            for link, record in sorted(queue.items(), key=lambda it: it[1]["at"]):
                if not record["oversize"]:
                    work.insert(0, resume_review(api, c, link, record))
                    break
    else:
        require(not queue, "native_review_pending")
        work = shortlist(model, dict(packet, matches=len(fresh)), fresh)
    for account, post in work:
        if handled(post.link):
            events.append({"kind": "handled", "url": post.link, "covered": True,
                           "topic": account["topic"]})
            continue
        if native and (not model.available() or len(post.text.encode()) > 1300):
            # Primary evidence and reply checks still have to pass. A later
            # review cannot turn an incomplete scan into a quiet success.
            checked, replies = candidates(api, post, c["replies"], now)
            retain(account, post, "deferred", checked, len(replies))
            queue[post.link] = {"digest": fingerprint(post.text), "media": post.media,
                                "oversize": len(post.text.encode()) > 1300, "at": now}
            require(len(queue) <= 32, "backlog_full")
            events.append({"kind": "deferred", "url": post.link, "topic": account["topic"]})
            continue
        if not native:
            ledger.can_spend(calls=1, astra=1, input=1, output=c["max_output"]["astra"])
        data, group = event(api, model, c, suppressed, covered, account, post, now)
        retain(account, post, data["kind"], data["checked"], data["direct"])
        queue.pop(post.link, None)
        events.append(data)
        if group:
            suppressed.add(group)
            asked.update((group, post.link))
            covered[account["topic"]] = now + c["coverage_minutes"] * 60
    relevant = [e for e in events if e["kind"] != "unrelated"]
    start = not state["windows"]
    if relevant:
        kinds = {e["kind"] for e in relevant}
        status = "ambiguous" if "ambiguous" in kinds else "update"
        if kinds == {"handled"}:
            status = "handled"
        summary = "、".join(e["topic"] + " " + LABELS[e["kind"]] for e in relevant)
    elif native and state.get("deferred") and not queue:
        status, summary = "handled", "此前待复核事项已处理"
    elif packet["new"]:
        status, summary = "unrelated", f'新增 {packet["new"]} 条，无相关更新'
    else:
        status, summary = "unchanged", "无新动态"
    if queue:
        status = "deferred"
        summary = (summary + " · " if relevant else "本轮核验完成 · ") + f"待办共 {len(queue)} 条"
        if not relevant:
            summary = f"本轮核验完成 · 仍有 {len(queue)} 条待复核"
    if start:
        summary = f'首次核查（近 {c["first_minutes"]} 分钟及各最新帖）· ' + summary
    stamp = datetime.fromtimestamp(now, BJ).strftime("%m-%d %H:%M")
    lines = [f"北京时间 {stamp} · {summary}"]
    links = [f"https://x.com/{a['handle']}/status/{windows[a['handle']]['latest']}"
             for a in c["accounts"]]
    lines.extend(f"{a['topic']} {link}" for a, link in zip(c["accounts"], links))
    key = secrets.token_hex(12)
    for e in relevant:
        if "question" in e:
            lines.append(e["question"])
        elif channel_receipt(c) or portable:
            _, sid = ident(e["url"])
            authored = datetime.fromtimestamp(posted(sid), BJ).strftime("%m-%d %H:%M")
            lines.append(f'{e["topic"]} · {LABELS[e["kind"]]} · {authored} {e["url"]}')
        elif e["url"] not in links:
            lines.append(LABELS[e["kind"]] + " " + e["url"])
    if channel_receipt(c):
        # Exact occurrence identity for channel readback; never a credential.
        lines.append(f"[X-monitor slot={slot(now)} key={key}]")
    message = "\n".join(lines)
    require(len(message) < 2200, "report_limit")
    report = dict(packet, status=status, first=start, latest=links, events=relevant, deferred=len(queue))
    result = {"at": now, "key": key, "claimed": False,
              "message": message, "report": report, "windows": windows,
              "asked": sorted(asked), "covered_until": covered, "deferred": queue}
    if portable:
        result["evidence"] = evidence
    return result


def prepare(c, state, save, now, api=None, model=None, native=False, *,
            portable=False, reviewer_factory=None, portable_adapter=None):
    require(state.get("outcome_protocol") == ("portable-v1" if portable else None),
            "outcome_mode_changed")
    require((not portable and reviewer_factory is None and portable_adapter is None) or
            (portable and native and callable(reviewer_factory) and model is None
             and portable_adapter in {"deferred_only", "structured_callback", "codex_subscription"}),
            "bad_review_adapter")
    require(state["scope"] == compact(c["accounts"]), "scope_changed")
    require(native or not state["frozen"], "meter_frozen")
    pending, last = state["pending"], state["last"]
    if last:
        require(slot(last["at"]) < slot(now), "already_delivered")
    if pending:
        require(not pending["claimed"], "awaiting_receipt")
        require(now >= pending["at"], "clock_regression")
        if slot(pending["at"]) == slot(now) and 0 <= now - pending["at"] < 300:
            require(pending.get("native", False) == native, "mode_changed")
            require(not portable or pending.get("review_adapter") == portable_adapter,
                    "mode_changed")
            validate_ready(c, state)
            return pending["report"]
        row(state, pending["at"])["status"] = "expired"
        state["pending"] = None
    for date in sorted(state["days"])[:-7]:
        del state["days"][date]
    ledger = Ledger(c, state, save, now, live=api is None)
    observed = state.setdefault("observed", {})
    progress = {"changed": any(observed.values()), "observed": observed,
                "first_at": state.setdefault("first_at", now)}
    record = ledger.row
    started = time.monotonic()
    try:
        require(now >= state["retry_at"], "cooldown")
        require(record["attempts"] < 2, "attempt_limit")
        if portable:
            require(record.get("portable_review_adapter", portable_adapter) == portable_adapter,
                    "review_adapter_changed")
            record["portable_review_adapter"] = portable_adapter
        record["attempts"] += 1
        record["status"] = "checking"
        save()
        live = api is None
        prepared_for = context(c, state)
        reviewer = reviewer_factory(ledger) if portable else (
            model or (Native(ledger) if native else Adapter(ledger)))
        require(not portable or isinstance(reviewer, Native), "bad_review_adapter")
        pending = classify(c, state, now, ledger, progress,
                           api or Public(lambda: ledger.spend(requests=1)),
                           reviewer, portable=portable)
        require(context(c, state) == prepared_for, "revalidation_required")
        require(not live or slot(now) == slot(int(time.time())), "slot_expired")
    except Exception as exc:
        err = exc if isinstance(exc, Stop) else Stop("incomplete")
        state["retry_at"] = max(state["retry_at"], err.retry_at)
        record.update(status=err.reason, gap=True, changed=progress["changed"])
        raise err from None
    else:
        pending.update(native=native, binding=destination(c), context=prepared_for)
        if portable:
            pending["review_adapter"] = portable_adapter
        state["pending"] = pending
        record.update(status="ready", deferred=len(pending["deferred"]),
                      signals=sum(e["kind"] not in {"handled", "deferred"}
                                  for e in pending["report"]["events"]))
        return pending["report"]
    finally:
        record["ms"] += round((time.monotonic() - started) * 1000)
        save()


def take(state, save, now, c=None):
    require(state.get("outcome_protocol") is None, "outcome_mode_changed")
    validate_ready(c, state)
    pending = state["pending"]
    require(0 <= now - pending["at"] < 300 and slot(pending["at"]) == slot(now),
            "expired")
    pending["claimed"] = True
    pending["claimed_at"] = now
    row(state, now)["status"] = "awaiting_receipt"
    save()  # Never re-emit if the caller dies between here and delivery.
    return pending["message"]


def _advance(state, p):
    covered = dict(state["covered_until"])
    for topic, until in p["covered_until"].items():
        covered[topic] = max(covered.get(topic, 0), until)
    state.update(last={"at": p["at"], "key": p["key"]}, windows=p["windows"],
                 asked=sorted(set(state["asked"]).union(p["asked"])), covered_until=covered,
                 deferred=p.get("deferred", {}), observed={})


def commit_portable_outcome(c, state, save, key, receipt):
    """Internal local-outbox commit; caller must have verified durable bytes."""
    require(state.get("outcome_protocol") == "portable-v1", "outcome_mode_changed")
    validate_ready(c, state)
    p = state["pending"]
    require(p["key"] == key and not p.get("receipt_ids") and not p.get("duplicate")
            and not p.get("receipt_conflict") and "evidence" in p,
            "wrong_receipt")
    require(isinstance(receipt, dict) and set(receipt) ==
            {"key", "slot", "sha256", "config_sha256"} and receipt["key"] == key
            and type(receipt["slot"]) is int and receipt["slot"] == slot(p["at"])
            and re.fullmatch(r"[0-9a-f]{64}", receipt["sha256"])
            and receipt["config_sha256"] == fingerprint(compact(c)), "wrong_receipt")
    _advance(state, p)
    state["last_outcome"] = receipt
    row(state, p["at"])["status"] = "outcome_committed"
    state["pending"] = None
    save()


def settle(state, save, key, delivered, *, delivery_ms=None):
    require(state.get("outcome_protocol") is None, "outcome_mode_changed")
    if delivered and key and state["last"] and state["last"]["key"] == key:
        return
    p = state["pending"]
    require(p and p["key"] == key and p["claimed"], "wrong_receipt")
    require(not p.get("duplicate"), "duplicate_receipt")
    require(not p.get("receipt_conflict"), "receipt_conflict")
    # A partially observed delivery requires a full automatic reconciliation.
    require(not p.get("receipt_ids") or (delivered and delivery_ms is not None), "receipt_unresolved")
    record = row(state, p["at"])
    if delivered:
        if delivery_ms is not None:
            record["delivery_ms"] = delivery_ms
        _advance(state, p)
        record["status"] = "delivered"
    else:
        record["failures"] += 1
        record["status"] = "delivery_failed"
        record["gap"] = bool(p["report"]["new"]) or record.get("gap", False)
    state["pending"] = None
    save()
