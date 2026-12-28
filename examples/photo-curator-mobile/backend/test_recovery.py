"""Injected reviewers exercise the live state machine without starting Codex."""

import json
import os
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from backend.test_server import HTTPS, job, upload
from backend.reviewer import ReviewError

USAGE = {"input": 50, "output": 20, "usd": 0.01, "elapsedMs": 12}


def final(assets, evidence, remaining, **_):
    decisions = []
    for a in assets:
        pick = remaining > 0
        remaining -= int(pick and a["kind"] != "video")
        refs = [r["id"] for r in evidence if r["asset"] == a["id"]]
        decisions.append(dict(asset=a["id"], event="Park", scene="Lake", reason="Reflection",
                              evidence=refs, startMs=0, endMs=0, quality=[], pick=pick, locked=False))
    return {"decisions": decisions, "requests": [], "usage": USAGE.copy(),
            "comparison": {"basis": "overview", "targets": []}}


def more(kind="detail", **changes):
    req = dict(kind=kind, asset="a001", timesMs=[], startMs=0, endMs=0)
    return {"decisions": [], "requests": [req | changes], "usage": USAGE.copy()}


class Recovery(HTTPS):
    def wait_for_input(self, snapshot):
        for _ in range(500):
            if snapshot["status"] != "reviewing":
                return snapshot
            time.sleep(.01)
            snapshot = self.call("GET", self.path)
        self.fail("No snapshot after review")

    def test_finish_after_declining_an_unsatisfiable_clip(self):
        def needs_clip(**params):
            if params["previous"]:
                return more("clip", asset="a010", startMs=2500, endMs=6500, timesMs=[2500, 4400, 6000])
            result = final(**params)
            result["decisions"][1]["pick"] = False
            return result

        self.use(needs_clip)
        snapshot = self.create(job())
        for _ in range(20):
            req = snapshot["requests"][0]
            if req["kind"] == "clip":
                break
            snapshot = self.wait_for_input(self.submit(req))
        self.assertEqual((req["kind"], snapshot["reviewed"]), ("clip", 8))
        # The requested 2500 ms instant in this 5 fps take shows the frame at
        # 2400 ms. Decline the excerpt instead of claiming a false observation.
        self.call("POST", self.path + "/evidence", dict(upload(req), timesMs=[2400, 4400, 6000]), code=400)
        cancelled = self.action("cancel")
        self.action("finish", revision=cancelled["revision"] - 1, code=409)
        done = self.action("finish", revision=cancelled["revision"])
        self.assertEqual((done["status"], done["requests"], done["reviewed"]), ("partial", [], 8))
        self.assertEqual(done["decisions"], snapshot["decisions"])
        self.assert_actions(done, new=True)
        self.action("resume", code=409)
        self.action("lock", asset="a003")
        edited = self.action("replace", asset="a001", other="a002")
        self.restart()
        report = self.call("GET", self.path + "/export")
        self.assertEqual(report["decisions"], edited["decisions"])
        self.assertEqual(set(report["evidenceMap"]), {r for d in done["decisions"] for r in d["evidence"]})
        self.assertEqual(self.service.ledger.db.execute("SELECT count(*) FROM media").fetchone()[0], 0)

    def test_reissue_uses_targets_and_review_uses_presentation_times(self):
        targets = [1050, 1450, 1850]
        measured = [1033, 1433, 1833]
        seen = []

        def request_clip(**params):
            if not any(r["kind"] == "clip" for r in params["evidence"]):
                report = more("clip", asset="a006", startMs=1010, endMs=2000, timesMs=targets)
                report["requests"].append(more()["requests"][0])
                return report
            seen.append(next(r["timesMs"] for r in params["evidence"] if r["kind"] == "clip"))
            return final(**params)

        self.use(request_clip)
        for expire in (False, True):
            with self.subTest(expire=expire):
                body = job()
                body["assets"] = [body["assets"][i] for i in (0, 5)]
                image, frames = self.create(body)["requests"]
                self.submit(image)
                original = [0, 533, 1066, 1633, 2166]
                url = self.path + "/evidence"
                state = self.wait_for_input(self.call("POST", url, dict(upload(frames), timesMs=original)))
                clip = state["requests"][0]
                self.call("POST", url, dict(upload(clip), timesMs=measured))
                if expire:
                    self.now += 1801
                    new = self.action("retry")
                else:
                    stopped = self.action("cancel")
                    self.action("finish", revision=stopped["revision"], code=409)
                    new = self.action("resume")
                image2, frames2, clip2, detail = new["requests"]
                self.assertEqual(clip2["timesMs"], targets)
                self.assertEqual(frames2["timesMs"], frames["timesMs"])
                self.submit(image2)
                self.call("POST", url, dict(upload(frames2), timesMs=original))
                self.call("POST", url, dict(upload(clip2), timesMs=measured))
                done = self.wait_for_input(self.submit(detail))
                self.assertEqual(done["status"], "complete")
                self.assertEqual(seen[-1], measured)
                self.assertEqual(self.call("GET", self.path + "/export")["evidenceMap"][clip2["id"]]["timesMs"], measured)

    def assert_actions(self, snapshot, *, retry=False, resume=False, new=False):
        for flag, expected in (("retryAllowed", retry), ("resumeAllowed", resume),
                               ("newWorkAllowed", new)):
            self.assertIs(snapshot.get(flag), expected, flag)

    def test_action_flags_follow_cancel_retry_and_restart(self):
        self.use(lambda **_: None)
        body = job(count=1)
        self.assert_actions(self.create(body))
        self.assert_actions(self.action("cancel"), resume=True)
        self.action("retry", code=409)
        waiting = self.action("resume")
        self.assert_actions(waiting)
        reviewing = self.submit(waiting["requests"][0])
        self.assert_actions(reviewing)
        failed, _ = self.finish(reviewing)
        self.assert_actions(failed, retry=True)
        self.action("lock", asset="a001", code=409)
        cancelled = self.action("cancel")
        self.assert_actions(cancelled, retry=True)
        self.review = final
        self.restart()
        self.assertEqual(self.create(body), cancelled)
        self.assertEqual(self.call("GET", self.path), cancelled)
        self.assert_actions(self.call("GET", self.path + "/export"), retry=True)
        self.action("resume", code=409)
        self.action("retry", revision=failed["revision"], code=409)
        done, _ = self.finish(self.action("retry"))
        self.assert_actions(done, new=True)

    def test_exhausted_second_batch_keeps_verified_choices_editable(self):
        def second_batch_fails(**params):
            if params["previous"]:
                raise ReviewError("Rejected", USAGE)
            result = final(**params)
            result["decisions"][1]["pick"] = False
            return result

        self.use(second_batch_fails)
        failed, _ = self.finish(self.create(job()))
        self.assertEqual(failed["reviewed"], 8)
        self.action("lock", asset="a001", code=409)
        again, _ = self.finish(self.action("retry"))
        exhausted, _ = self.finish(self.action("retry"))
        self.assertEqual(exhausted["status"], "partial")
        self.assertEqual(exhausted["decisions"], failed["decisions"])
        self.assertEqual(exhausted["usage"]["input"], 200)
        self.assertIn("limit", exhausted["message"])
        self.assertNotIn("retry", exhausted["message"].lower())
        self.assert_actions(exhausted, new=True)
        self.action("retry", revision=again["revision"], code=409)
        self.action("retry", code=429)
        self.action("resume", code=429)
        self.action("cancel", code=409)
        self.action("available", asset="a009", code=409)
        self.action("lock", asset="a009", code=409)
        self.action("lock", asset="a003")
        self.action("unlock", asset="a003")
        edited = self.action("replace", asset="a001", other="a002")
        self.restart()
        self.assertEqual(self.call("GET", self.path), edited)
        exported = self.call("GET", self.path + "/export")
        self.assert_actions(exported, new=True)
        self.assertEqual(exported["decisions"], edited["decisions"])
        self.assertEqual([(d["pick"], d["locked"]) for d in edited["decisions"][:2]],
                         [(False, True), (True, True)])
        self.assertEqual(set(exported["evidenceMap"]),
                         {ref for d in failed["decisions"] for ref in d["evidence"]})

    def test_restart_recovers_exhausted_jobs_saved_without_action_flags(self):
        self.use(lambda **_: None)
        self.finish(self.create(job(count=1)))
        cancelled = self.action("cancel")
        # Older servers persisted exhausted failures and cancellations as resumable jobs.
        ledger = self.service.ledger
        with ledger.lock, ledger.db:
            work, = ledger.db.execute("SELECT work FROM jobs").fetchone()
            old_work = dict(json.loads(work), tries=3, attempts=3)
            for flag in ("retryAllowed", "resumeAllowed", "newWorkAllowed"):
                cancelled.pop(flag)
            ledger.db.execute("UPDATE jobs SET snapshot=?,work=?",
                              (json.dumps(cancelled), json.dumps(old_work)))
        self.restart()
        recovered = self.call("GET", self.path)
        self.assertEqual(recovered["status"], "partial")
        self.assertIn("limit", recovered["message"])
        self.assertIn("billed", recovered["message"])
        self.assert_actions(recovered, new=True)
        self.action("retry", revision=cancelled["revision"], code=409)
        self.action("retry", code=429)
        self.restart()
        self.assertEqual(self.call("GET", self.path), recovered)

    @patch("backend.jobs.MAX_ATTEMPTS", 2)
    def test_cancel_on_last_attempt_preserves_edits_and_rejects_late_result(self):
        started, release = threading.Event(), threading.Event()

        def review(instruction, **params):
            if instruction:
                started.set()
                release.wait(3)
            return final(**params)

        self.use(review)
        body = job(count=3)
        body["assets"][-1]["available"] = False
        self.finish(self.create(body))
        locked = self.action("lock", asset="a001")
        try:
            step = self.action("reassess", instruction="Motion")
            self.submit(step["requests"][0])
            self.assertTrue(started.wait(2))
            restored = self.action("cancel")
            self.assertEqual(restored["status"], "partial")
            self.assertEqual(restored["decisions"], locked["decisions"])
            self.assertIn("Job attempt limit", restored["message"])
            self.assertIn("billed", restored["message"])
            self.assert_actions(restored)
            edited = self.action("unlock", asset="a001")
        finally:
            release.set()
        self.restart()
        self.action("available", asset="a003", code=429)
        self.action("reassess", instruction="Landscapes", code=429)
        self.assertEqual(self.call("GET", self.path), edited)
        self.assert_actions(self.call("GET", self.path + "/export"))

    def test_request_smaller_images_before_reserving_a_paid_attempt(self):
        from io import BytesIO
        from PIL import Image
        from backend import protocol
        from backend.jobs import BATCH
        from backend.review_support.evidence import MAX_BYTES
        import random

        buffer = BytesIO()
        image = Image.frombytes("RGB", (512, 512), random.Random(379).randbytes(512 * 512 * 3))
        image.save(buffer, format="JPEG", quality=95)
        large = buffer.getvalue()
        self.assertTrue(192 * 1024 < len(large) <= protocol.MAX_IMAGE)
        self.use(final)
        body = job()
        body["assets"] = body["assets"][5:6]
        state = self.create(body)
        request = state["requests"][0]
        self.submit(request, [large] * len(request["timesMs"]), code=413)
        self.assertEqual(self.call("GET", self.path), state)
        completed, _ = self.finish(state)
        self.assertEqual(completed["usage"]["input"], 50)
        # Worst case per Live Photo: cover, five frames, nine clip samples,
        # one detail and six seconds of PCM. Even this fits a full batch.
        self.assertLessEqual(BATCH * (15 * protocol.MAX_SAMPLE + protocol.MAX_IMAGE + 6 * 32000),
                             MAX_BYTES)

    def test_retry_consumes_failed_revision_once(self):
        def failed(**_):
            raise ReviewError("Rejected", USAGE)

        self.use(failed)
        state, _ = self.finish(self.create(job(count=1)))
        failed_at = state["revision"]
        url = self.path + "/action"
        self.call("POST", url, {"action": "retry"}, code=400)
        approved = {"action": "retry", "revision": failed_at}
        failed_again, _ = self.finish(self.call("POST", url, approved))
        self.assertEqual(failed_again["usage"]["input"], 100)
        self.call("POST", url, approved, code=409)
        self.assertEqual(self.call("GET", self.path), failed_again)

    @patch("backend.jobs.MAX_ATTEMPTS", 5)
    def test_exhausted_reassessment_allows_only_independent_new_work(self):
        def reject_portraits(instruction, **params):
            if instruction == "Portraits":
                raise ReviewError("Rejected", USAGE)
            return final(**params)

        self.use(reject_portraits)
        for missing in (False, True):
            with self.subTest(missing=missing):
                body = job(count=3)
                body["assets"][-1]["available"] = not missing
                original, _ = self.finish(self.create(body))
                locked = self.action("lock", asset="a001")
                self.finish(self.action("reassess", instruction="Portraits"))
                self.finish(self.action("retry"))
                restored, _ = self.finish(self.action("retry"))
                self.assertEqual(restored["status"], original["status"])
                self.assertEqual(restored["decisions"], locked["decisions"])
                self.assertIn("limit", restored["message"])
                self.assert_actions(restored, new=True)
                self.restart()
                self.assertEqual(self.call("GET", self.path), restored)
                self.action("reassess", instruction=" Portraits ", code=409)
                self.action("retry", code=429)
                if missing:
                    next_step = self.action("available", asset="a003")
                else:
                    next_step = self.action("reassess", instruction="Motion")
                self.assert_actions(next_step)
                done, _ = self.finish(next_step)
                self.assertEqual(done["status"], "complete")
                self.assertEqual(done["decisions"][0], locked["decisions"][0])
                self.assertEqual(done["usage"]["input"], 250)
                self.assertIn("Job attempt limit", done["message"])
                self.assert_actions(done)
                self.action("reassess", instruction="Landscapes", code=429)
                self.assertFalse(self.action("unlock", asset="a001")["decisions"][0]["locked"])

    def use(self, reviewer):
        self.mode, self.review = "live", reviewer
        self.restart()
        self.pair()

    def test_legacy_response_shape_and_opt_in_settings(self):
        self.use(final)
        initial = self.create(job(count=1))
        ack = self.submit(initial["requests"][0])
        complete, _ = self.finish(ack)
        self.assertEqual(complete["status"], "complete")
        self.assertEqual(set(ack), set(initial))
        self.assertEqual(set(complete), set(initial))
        self.restart()
        for suffix in ("", "/export"):
            legacy = self.call("GET", self.path + suffix)
            self.assertEqual(set(legacy), set(initial) | ({"evidenceMap"} if suffix else set()))
            settings = self.call("GET", self.path + suffix, headers={"X-Curator-Settings": "1"})
            self.assertEqual(settings, dict(legacy, model="gpt-6-luna", effort="medium"))

    def test_measured_usage_on_failure_and_recovery(self):
        def rejected(**_):
            raise ReviewError("unverified", USAGE.copy())

        self.use(rejected)
        failed, _ = self.finish(self.create(job(count=1)))
        self.assertEqual(failed["usage"], USAGE)
        self.assertEqual(failed["status"], "failed")
        self.assertNotIn("outside these totals", failed["message"])
        self.review = final
        self.restart()
        self.assertEqual(self.call("GET", self.path), failed)
        self.now += 3601
        expired = self.call("GET", self.path)
        self.assertEqual(expired["status"], "failed")
        self.assertEqual(expired["usage"], USAGE)
        self.action("resume", code=409)
        self.assertEqual(self.action("retry")["status"], "waiting")
        done, _ = self.finish(self.call("GET", self.path))
        self.assertEqual(done["usage"], {k: v * 2 for k, v in USAGE.items()})

    def test_killed_after_dispatch_never_auto_replays(self):
        calls = []

        def record(**args):
            calls.append(1)
            return final(**args)

        self.use(record)
        first = self.create(job(count=1))["requests"][0]
        root = self.state.parent
        self.stop()
        try:
            command = [sys.executable, "-B", "-c",
                       "from backend.test_recovery import crash_target; crash_target()",
                       str(root), str(self.port)]
            with subprocess.Popen(command, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                  env={"TMPDIR": str(root), "PATH": os.defpath}) as child:
                try:
                    self.await_file(root / "ready")
                    self.assertEqual(self.submit(first)["status"], "reviewing")
                    self.await_file(root / "in-flight")
                finally:
                    child.kill()
                    child.wait(timeout=3)
        finally:
            self.start()
        failed = self.call("GET", self.path)
        self.assertEqual(failed["status"], "failed")
        self.assertIn("billed", failed["message"])
        self.action("resume", code=409)
        self.assertFalse(calls)
        done, _ = self.finish(self.action("retry"))
        self.assertEqual(done["status"], "complete")
        self.assertEqual(len(calls), 1)

    def await_file(self, path):
        deadline = time.monotonic() + 5
        while not path.exists() and time.monotonic() < deadline:
            time.sleep(0.02)
        self.assertTrue(path.exists())

    def test_failure_explicit_retry_and_compacted_history(self):
        calls = []

        def review(**params):
            calls.append(params)
            if len(calls) == 1:
                return more()
            if len(calls) == 3:
                raise RuntimeError("do not echo this")
            return final(**params)

        self.use(review)
        body = job()
        failed, seen = self.finish(self.create(body))
        self.assertEqual(failed["status"], "failed")
        self.assertEqual(failed["reviewed"], 8)
        self.assertNotIn("do not echo", failed["message"])
        self.assertEqual([len(c["assets"]) for c in calls], [8, 8, 3])
        self.assertEqual(len(calls[2]["previous"]), 8)
        self.assertEqual(len([r for r in seen if r["kind"] == "detail"]), 1)
        self.assertTrue(all(a["audioEnabled"] is False for c in calls for a in c["assets"]))
        self.assertTrue(all("audioEnabled" not in a for a in failed["assets"]))
        self.assertEqual(failed["usage"]["input"], 100)
        self.restart()
        self.assertEqual(self.create(body), failed)
        self.action("resume", code=409)
        self.assertEqual(len(calls), 3)
        completed, _ = self.finish(self.action("retry"))
        self.assertEqual(completed["status"], "complete")
        self.assertEqual(len(calls), 4)
        self.assertEqual(calls[2]["evidence"], calls[3]["evidence"])
        self.assertEqual(completed["decisions"][:8], failed["decisions"])
        self.assertEqual(completed["usage"]["input"], 150)

    def test_reject_unsupported_or_incomplete_provider_results(self):
        for change in (more("audio", startMs=0, endMs=100), more("clip"), more(asset="a002"),
                       more(crop=[0, 0, 2, 1]), more(kind="preview"), more(timesMs=[0]),
                       more(id="untrusted"), {"decisions": [], "requests": [], "usage": USAGE}):
            self.use(lambda **kw: change)
            end, _ = self.finish(self.create(job(count=1)))
            self.assertEqual((end["status"], end["reviewed"]), ("failed", 0))
            self.call("DELETE", "/v1/device")
        for change in ({"evidence": ["fake"]}, {"pick": 1}, {"locked": True},
                       {"reason": ""}, {"quality": ["fake"]}, {"endMs": 1000}):
            def invalid(**args):
                result = final(**args)
                result["decisions"][0].update(change)
                return result

            self.use(invalid)
            end, _ = self.finish(self.create(job(count=1)))
            self.assertEqual((end["status"], end["reviewed"]), ("failed", 0))
            self.call("DELETE", "/v1/device")

    def test_insufficient_highlight_and_fabricated_audio(self):
        for change in ({"startMs": 0, "endMs": 1}, {"reason": "I heard speech."}):
            def invalid(**args):
                result = final(**args)
                result["decisions"][0].update(change)
                return result

            self.use(invalid)
            body = job()
            body["assets"] = body["assets"][5:6]
            end, _ = self.finish(self.create(body))
            self.assertEqual((end["status"], end["reviewed"]), ("failed", 0))
            self.call("DELETE", "/v1/device")

    def test_restart_mid_attempt_and_ignore_stale_response(self):
        started, release = threading.Event(), threading.Event()
        calls = []

        def interrupted(**args):
            calls.append(args)
            started.set()
            release.wait(3)
            return final(**args)

        self.use(interrupted)
        try:
            state = self.create(job(count=1))
            response = self.submit(state["requests"][0])
            self.assertEqual(response["status"], "reviewing")
            self.assertTrue(started.wait(2))
            self.assertEqual(self.call("GET", self.path)["status"], "reviewing")
            self.action("cancel")
            self.action("resume", code=409)
        finally:
            release.set()
        self.restart()
        self.assertEqual(self.call("GET", self.path)["status"], "cancelled")
        self.assertEqual(len(calls), 1)
        end, _ = self.finish(self.action("retry"))
        self.assertEqual(end["status"], "complete")
        self.assertEqual(len(calls), 2)

    def test_budget_exhaustion_requests_no_further_media(self):
        self.use(lambda **_: more())
        with patch("backend.jobs.MAX_ATTEMPTS", 1):
            failed, sent = self.finish(self.create(job(count=1)))
            self.assertEqual(failed["status"], "partial")
            self.assert_actions(failed)
            self.assertEqual([r["kind"] for r in sent], ["preview"])
            self.assertEqual(failed["requests"], [])
            self.action("retry", code=429)
            with self.service.ledger.lock:
                self.assertEqual(self.service.ledger.db.execute(
                    "SELECT COUNT(*) FROM media").fetchone()[0], 0)

    def test_persisted_attempt_cap_and_duplicate_evidence(self):
        calls = []

        def broken(**_):
            calls.append(1)
            raise RuntimeError("unavailable")

        self.use(broken)
        request = self.create(job(count=1))["requests"][0]
        with ThreadPoolExecutor(2) as pool:
            results = [pool.submit(self.submit, request) for _ in range(2)]
        self.assertEqual(sum(f.exception() is None for f in results), 1)
        self.assertEqual(self.finish(self.call("GET", self.path))[0]["status"], "failed")
        for status in ("failed", "partial"):
            self.restart()
            self.assertEqual(self.finish(self.action("retry"))[0]["status"], status)
        self.restart()
        self.action("retry", code=429)
        self.assertEqual(len(calls), 3)

    def test_audio_revocation_drops_pending_request(self):
        self.pair()
        state = self.create(job(audio=True))
        while not any(r["kind"] == "audio" for r in state["requests"]):
            state = self.submit(state["requests"][0])
        sound = next(r for r in state["requests"] if r["kind"] == "audio")
        self.submit(sound, [b"short"], code=422)
        disabled = self.action("audio", enabled=False)
        self.submit(sound, code=409)
        done, _ = self.finish(disabled)
        self.assertEqual(done["status"], "complete")
        self.assertEqual(done["audioBytes"], 0)

    def test_consent_change_destroys_audio_before_reviewer(self):
        seen = []

        def review(**args):
            seen.append([(r["kind"], r["asset"]) for r in args["evidence"]])
            if len(seen) == 1:
                result = more("audio", asset="a006", startMs=0, endMs=1000)
                result["requests"].extend(more()["requests"])
                return result
            return final(**args)

        self.use(review)
        body = job(count=6, audio=True)
        state = self.create(body)
        while state["status"] == "reviewing" or state["requests"][0]["kind"] != "audio":
            if state["status"] == "reviewing":
                time.sleep(0.01)
                state = self.call("GET", self.path)
            else:
                state = self.submit(state["requests"][0])
        self.submit(state["requests"][0], [b"AB" * 16000])
        disabled = self.action("audio", enabled=False)
        self.assertFalse(any(b"AB" * 200 in p.read_bytes() for p in self.state.iterdir()
                             if p.is_file()))
        end, _ = self.finish(disabled)
        self.assertEqual(end["status"], "complete")
        self.assertEqual(end["audioBytes"], 32000)
        self.assertFalse(any(kind == "audio" for batch in seen for kind, _ in batch))

    def test_delete_during_live_attempt_does_not_resurrect_job(self):
        started, release = threading.Event(), threading.Event()

        def blocked(**args):
            started.set()
            release.wait(3)
            return final(**args)

        self.use(blocked)
        body = job(count=1)
        try:
            self.submit(self.create(body)["requests"][0])
            self.assertTrue(started.wait(2))
            self.call("DELETE", self.path)
            replacement = self.create(body)
        finally:
            release.set()
        self.restart()
        self.assertEqual(self.call("GET", self.path), replacement)

    def test_block_links_and_sensitive_verdict_text(self):
        for reason in ("https://invalid.example/resource", "Authorization: Bearer private"):
            def invalid(**args):
                result = final(**args)
                result["decisions"][0]["reason"] = reason
                return result

            self.use(invalid)
            end, _ = self.finish(self.create(job(count=1)))
            self.assertEqual((end["status"], end["reviewed"]), ("failed", 0))
            self.call("DELETE", "/v1/device")


def crash_target():
    """Standalone, disposable child used only to prove real crash semantics."""
    from backend.server import Service
    root = Path(sys.argv[1])

    def block(**_):
        (root / "in-flight").touch()
        time.sleep(20)

    from backend.storage import Limits
    with Service(root / "state", "127.0.0.1", int(sys.argv[2]), "live", reviewer=block,
                 limits=Limits(1000, 5000)) as service:
        (root / "ready").touch()
        service.serve_forever()
