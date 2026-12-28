"""One persisted review. Only the public v1 snapshot crosses the phone boundary."""

import hashlib
import json
import secrets

from . import comparison
from .protocol import USAGE, Error, check_review, check_usage, require, validate_action
from .replay import replay, sample_order
from .review_support import transport

BATCH = 8
EVIDENCE_TTL = 30 * 60
MAX_ATTEMPTS = 64
MAX_TRIES = 3
MAX_FOLLOWUPS = 2
DONE = ("complete", "partial")


def fingerprint(value):
    encoded = json.dumps(value, separators=(",", ":"), sort_keys=True).encode()
    return hashlib.sha256(encoded).hexdigest()


def initial_requests(asset):
    if asset["kind"] != "video":
        yield dict(asset=asset["id"], kind="preview", startMs=0, endMs=0, timesMs=[])
    if asset["kind"] != "photo":
        last = asset["durationMs"] - 1
        # Leave room for JPEG envelopes and base64 in a single POST.
        times = sorted({i * last // 4 for i in range(5)})
        yield dict(asset=asset["id"], kind="frames", startMs=0, endMs=0, timesMs=times)


def eligible(asset):
    return asset["available"] and (asset["kind"] == "photo" or asset["durationMs"] >= 3)


class Job:
    def __init__(self, snapshot, work):
        self.view = snapshot
        self.work = work
        self.assets = {a["id"]: a for a in snapshot["assets"]}
        self.decisions = {d["asset"]: d for d in snapshot["decisions"]}
        # Derive permissions even for snapshots saved before these fields existed.
        self.update_actions()

    @classmethod
    def new(cls, body, mode, provider, now):
        snapshot = dict(**body, status="waiting", mode=mode, provider=provider, revision=0,
                        reviewed=0, requests=[], decisions=[], bytes=0, audioBytes=0, originals=0,
                        usage=USAGE.copy(), message="")
        work = dict(create=fingerprint(body), attempts=0, tries=0, rounds=0, due=0, plan=[],
                    todo=[a["id"] for a in body["assets"] if eligible(a)], instruction="",
                    current=None, history=[], uncertain=False, needsRetry=False, started=now,
                    reassessment=None)
        job = cls(snapshot, work)
        job.next_batch()
        return job

    @property
    def batch(self):
        return self.work["todo"][:BATCH]

    @property
    def has_job_budget(self):
        return self.work["attempts"] < MAX_ATTEMPTS

    def can_attempt(self):
        return self.has_job_budget and self.work["tries"] < MAX_TRIES

    def update_actions(self):
        status = self.view["status"]
        cancelled = status == "cancelled"
        retry = status == "failed" or (cancelled and self.work["needsRetry"])
        self.view.update(
            retryAllowed=retry and self.can_attempt(),
            resumeAllowed=cancelled and not retry and self.can_attempt(),
            newWorkAllowed=status in DONE and self.has_job_budget,
        )

    def status(self, status, message):
        if status in DONE and not self.has_job_budget:
            message += " Job attempt limit reached."
        if self.work["uncertain"]:
            message += " A prior attempt may have been billed outside these totals."
        self.view.update(status=status, message=message)
        self.update_actions()

    def issue(self, requests):
        if not self.can_attempt():
            self.stop()
            return
        for req in requests:
            issued = dict(req, id=secrets.token_hex(16))
            self.work["plan"].append(issued)
            self.view["requests"].append(issued)
        self.status("waiting", "Waiting for requested evidence from the phone.")

    def next_batch(self, *, strict=False):
        self.work.update(rounds=0, tries=0, plan=[], observations={}, due=0, current=None,
                         needsRetry=False, strict=strict, targets=None)
        if not self.batch:
            self.work["instruction"] = ""
            if any(k not in self.decisions and eligible(a) for k, a in self.assets.items()):
                self.status("partial", "Some available items remain unreviewed.")
            elif len(self.decisions) < len(self.assets):
                self.status("partial", "Some items are unavailable or too short for three frames.")
            elif self.view["mode"] == "fixture":
                self.status("complete", "Offline replay complete. Scripted choices only.")
            else:
                self.status("complete", "All available items reviewed.")
            return
        self.work["batchId"] = secrets.token_hex(16)
        self.issue(r for key in self.batch for r in initial_requests(self.assets[key]))

    def sync(self, now):
        ordered = [self.decisions[k] for k in self.assets if k in self.decisions]
        self.view.update(decisions=ordered, reviewed=len(ordered), revision=self.view["revision"] + 1)
        if self.view["mode"] == "fixture":
            start = self.work["started"]
            if start is not None:
                self.view["usage"]["elapsedMs"] += max(0, round((now - start) * 1000))
            self.work["started"] = now if self.view["status"] == "waiting" else None

    def accepted(self, request, length, now, times):
        self.view["requests"].remove(request)
        if times is not None:
            # A target can fall between frames. Reissuing the rounded presentation
            # time after media expiry could select the previous frame.
            self.work.setdefault("observations", {})[request["id"]] = times
        self.view["bytes"] += length
        if request["kind"] == "audio":
            self.view["audioBytes"] += length
        if not self.work["due"]:
            self.work["due"] = now + EVIDENCE_TTL

    def report(self):
        refs = {ref for decision in self.decisions.values() for ref in decision["evidence"]}
        evidence = {r["id"]: r for batch in self.work["history"] for r in batch["evidence"]
                    if r["id"] in refs}
        require(evidence.keys() == refs, 503)
        return dict(self.view, evidenceMap=evidence)

    def observed_plan(self):
        measured = self.work.get("observations", {})
        for request in self.work["plan"]:
            if request["timesMs"]:
                require(request["id"] in measured, 409)
                yield dict(request, timesMs=measured[request["id"]])
            else:
                yield request

    def remember(self):
        # Reassessments replace the affected records. Every retained batch has
        # at least one active decision, so the history cannot outgrow the manifest.
        replaced = set(self.batch)
        for prior in self.work["history"]:
            prior["assets"] = [k for k in prior["assets"] if k not in replaced]
            prior["evidence"] = [r for r in prior["evidence"] if r["asset"] not in replaced]
        self.work["history"] = [b for b in self.work["history"] if b["assets"]]
        self.work["history"].append(dict(batch=self.work["batchId"], assets=self.batch,
                                         evidence=list(self.observed_plan())))

    def params(self, parts):
        photos = sum(d["pick"] for k, d in self.decisions.items()
                     if k not in self.batch and self.assets[k]["kind"] != "video")
        audio = self.view["audio"]
        evidence = []
        for r in self.observed_plan():
            require(r["kind"] != "audio" or audio, 409)
            data = parts.get(r["id"])
            require(data and len(data) == (len(r["timesMs"]) or 1), 409)
            evidence.append(dict(r, data=data))
        return dict(assets=[dict(self.assets[k], audioEnabled=audio) for k in self.batch],
                    evidence=evidence, previous=self.view["decisions"],
                    instruction=self.work["instruction"], remaining=9 - photos,
                    **({"targets": self.work["targets"]} if self.work.get("targets") else {}))

    @property
    def comparing(self):
        return bool(self.work.get("strict") or self.work.get("targets"))

    def gap(self, reason="The comparison needs clearer evidence."):
        self.discard_media()
        self.work.update(instruction="", todo=[], plan=[], targets=None, strict=False,
                         reassessment=None, needsRetry=False)
        if self.decisions:
            reason += " No changes from this batch. Verified batches and locks retained."
        if self.has_job_budget:
            reason += " Compare again or choose manually." if self.decisions else " Start a new review."
        self.status("partial", reason)

    def supports_followup(self, params):
        try:
            comparison.check_images(self.work["targets"], params["evidence"])
        except (Error, KeyError, ValueError, TypeError, OSError, OverflowError):
            self.gap()
            return False
        return True

    def prepare(self):
        """Commit the debit and a fresh correlation ID before invoking a paid reviewer."""
        if not self.can_attempt():
            self.stop()
            return
        if self.view["mode"] == "live":
            # One aggregate can span an upgrade. Only label it when every
            # reserved turn has the same recorded model and reasoning effort.
            if not self.work["attempts"]:
                self.view.update(model=transport.MODEL, effort=transport.EFFORT)
            elif (self.view.get("model"), self.view.get("effort")) != (transport.MODEL, transport.EFFORT):
                self.view.pop("model", None)
                self.view.pop("effort", None)
        self.work["attempts"] += 1
        self.work["tries"] += 1
        self.work["current"] = secrets.token_hex(16)
        self.status("reviewing", "Reviewing authorized evidence.")

    def fail(self, measured=False):
        self.work.update(uncertain=self.work["uncertain"] or not measured,
                         needsRetry=True, current=None)
        if self.comparing:
            self.gap()
            return
        if self.can_attempt():
            self.status("failed", "Review interrupted or unverified. Retry explicitly to continue.")
        else:
            self.stop()

    def finish(self, result, params):
        if self.view["mode"] == "fixture":
            result = replay(order=sample_order(self.view["assets"]), **params)
        else:
            self.work["current"] = None
        measured = False
        try:
            usage = check_usage(result)
            for k, v in usage.items():
                self.view["usage"][k] += v
            measured = True
            check_review(result, params["assets"], params["evidence"], params["remaining"])
            if result["requests"]:
                require(self.work["rounds"] < MAX_FOLLOWUPS)
        except (Error, KeyError, ValueError, TypeError, OverflowError):
            if self.view["mode"] == "fixture":
                raise
            self.fail(measured)
            return
        if self.view["mode"] == "live":
            try:
                targets = comparison.validate(result, params, strict=self.work.get("strict"),
                                               committed=self.work.get("targets"))
                if targets:
                    require(self.work["rounds"] == 0 and self.has_job_budget)
                    self.work["targets"] = targets
            except (Error, KeyError, ValueError, TypeError, OSError, OverflowError):
                self.gap()
                return
        self.work.update(tries=0, needsRetry=False)
        if result["requests"]:
            self.work["rounds"] += 1
            self.issue(result["requests"])
            return
        for d in result["decisions"]:
            self.decisions[d["asset"]] = d
        self.remember()
        del self.work["todo"][:BATCH]
        self.next_batch()

    def discard_media(self):
        if self.work["current"]:
            self.work.update(uncertain=True, needsRetry=True)
        self.work.update(due=0, current=None, observations={})
        self.view["requests"] = []

    def stop(self):
        """Retire this step without discarding accepted batches or its retry debit."""
        if self.comparing:
            self.gap("Comparison stopped before verification.")
            return
        self.discard_media()
        message = "Reassessment stopped." if self.work["instruction"] else "Review stopped."
        if self.work["tries"] >= MAX_TRIES and self.has_job_budget:
            message += " Step attempt limit reached."
        if self.decisions:
            message += " Retained verified choices."
        self.work.update(instruction="", todo=[], plan=[], needsRetry=False)
        self.status("complete" if len(self.decisions) == len(self.assets) else "partial", message)

    def interrupt(self, status, message):
        if self.comparing:
            self.stop()
            return
        if not self.can_attempt() or (status == "cancelled" and self.work["instruction"]):
            self.stop()
            return
        self.discard_media()
        self.status(status, message)

    def resume(self):
        if not self.work["due"]:
            plan = self.work["plan"]
            self.work["plan"] = []
            self.issue(plan)
        else:
            self.status("waiting", "Retry authorized.")
        self.work["needsRetry"] = False

    def action(self, body):
        name = validate_action(body)
        status = self.view["status"]
        if name == "cancel":
            require(status in ("waiting", "reviewing", "failed"), 409)
            message = "Cancelled. Temporary media removed."
            if self.work["current"] or self.work["needsRetry"]:
                message += " Use explicit retry to continue."
            self.interrupt("cancelled", message)
        elif name == "finish":
            require(status == "cancelled" and self.decisions and body["revision"] == self.view["revision"], 409)
            self.stop()
        elif name in ("resume", "retry"):
            if name == "retry":
                require(body["revision"] == self.view["revision"], 409)
            require(self.can_attempt(), 429)
            require(self.view["retryAllowed" if name == "retry" else "resumeAllowed"], 409)
            self.resume()
        elif name == "audio":
            enabled = body["enabled"]
            require(enabled != self.view["audio"], 409)
            require(not enabled or status != "reviewing", 409)
            self.view["audio"] = enabled
            self.work["reassessment"] = None
            if not enabled:
                for requests in (self.work["plan"], self.view["requests"]):
                    requests[:] = [r for r in requests if r["kind"] != "audio"]
                # Removing a final audio request must not implicitly complete
                # the batch and dispatch a new turn, even with credit available.
                if status == "reviewing" or (status == "waiting" and not self.view["requests"]):
                    self.interrupt("failed", "Audio disabled. Retry without audio.")
        else:
            require(status in DONE, 409)
            # A distinct new request starts its own step in next_batch. Only the
            # job-wide cap carries over after the previous step is retired.
            if name in ("available", "reassess", "compare"):
                require(self.view["newWorkAllowed"], 429)
            if name == "available":
                key = body["asset"]
                require(key in self.assets and not self.assets[key]["available"], 409)
                asset = self.assets[key]
                unknown = asset["kind"] != "photo" and asset["durationMs"] == 0
                require(unknown == ("durationMs" in body))
                if unknown:
                    asset["durationMs"] = body["durationMs"]
                asset["available"] = True
                self.work.update(todo=[key] if eligible(asset) else [], reassessment=None)
                self.next_batch()
            elif name in ("reassess", "compare"):
                instruction = body["instruction"].strip()
                todo = [k for k in self.assets if k in self.decisions and not self.decisions[k]["locked"]]
                strict = name == "compare"
                if strict:
                    require(self.view["mode"] == "live" and self.view["revision"] == body["revision"], 409)
                    require(all(k in todo and self.assets[k]["kind"] == "photo" for k in body["assets"]), 409)
                    todo = [k for k in todo if k in body["assets"]]
                    require(self.work["attempts"] + 2 <= MAX_ATTEMPTS, 429)
                    require(sum(d["pick"] for k, d in self.decisions.items()
                                if k not in todo and self.assets[k]["kind"] != "video") < 9, 409)
                key = fingerprint([instruction, todo] if strict else instruction)
                require(key != self.work["reassessment"], 409)
                require(todo, 409)
                self.work.update(todo=todo, instruction=instruction, reassessment=key)
                self.next_batch(strict=strict)
            else:
                self.correction(name, body)

    def correction(self, name, body):
        current = self.decisions.get(body["asset"])
        require(current is not None, 409)
        if name in ("keep", "exclude"):
            keep = name == "keep"
            require(self.view["revision"] == body["revision"] and not current["locked"]
                    and current["pick"] != keep, 409)
            if keep and self.assets[body["asset"]]["kind"] != "video":
                require(sum(d["pick"] for k, d in self.decisions.items()
                            if self.assets[k]["kind"] != "video") < 9, 409)
            current.update(pick=keep, locked=True, startMs=0, endMs=0)
        elif name == "replace":
            other = self.decisions.get(body["other"])
            require(current["pick"] and not current["locked"] and other is not None
                    and not other["pick"] and not other["locked"], 409)
            require((self.assets[current["asset"]]["kind"] == "video") ==
                    (self.assets[other["asset"]]["kind"] == "video"), 409)
            current.update(pick=False, locked=True, startMs=0, endMs=0)
            other.update(pick=True, locked=True)
        else:
            require(current["locked"] != (name == "lock"), 409)
            current["locked"] = name == "lock"
        self.work["reassessment"] = None
