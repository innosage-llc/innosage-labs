"""Synthetic-only acceptance tests. No access to a provider, personal library or credentials."""

import base64
import hashlib
import http.client
import json
import ssl
import tempfile
import threading
import time
import unittest
import uuid
from io import BytesIO
from pathlib import Path

from PIL import Image

from backend.server import Service
from backend.storage import Limits
from fixtures.weekend import manifest


def jpeg(size=32, **options):
    out = BytesIO()
    Image.new("RGB", (size, 24), "yellow").save(out, "JPEG", **options)
    return out.getvalue()


def job(case="small", count=None, audio=False):
    assets = [{k: v for k, v in row.items() if k not in ("file", "motion")}
              for row in manifest(case)[:count]]
    return {"id": str(uuid.uuid4()), "audio": audio, "assets": assets}


def upload(request, data=None):
    if data is None:
        if request["kind"] == "audio":
            data = [bytes(32 * (request["endMs"] - request["startMs"]))]
        else:
            data = [jpeg(600 if request["kind"] == "detail" else 32)] * (
                len(request["timesMs"]) or 1
            )
    body = {"request": request["id"], "data": [base64.b64encode(d).decode() for d in data]}
    if request["timesMs"]:
        body["timesMs"] = request["timesMs"]
    return body


class HTTPS(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.state = Path(tmp.name) / "state"
        self.port = 0
        self.now = time.time()
        self.mode = "fixture"
        self.review = None
        self.token = None
        self.start()
        self.addCleanup(self.stop)

    def start(self):
        self.service = Service(self.state, "127.0.0.1", self.port, self.mode,
                               clock=lambda: self.now, reviewer=self.review,
                               limits=Limits(1000, 5000) if self.mode == "live" else None)
        self.port = self.service.server_address[1]
        self.qr = self.service.pairing()
        self.thread = threading.Thread(target=self.service.serve_forever, args=(0.02,))
        self.thread.start()

    def stop(self):
        self.service.shutdown()
        self.thread.join(timeout=3)
        self.service.server_close()

    def restart(self):
        self.stop()
        self.start()

    def call(self, method, path, body=None, *, code=200, token=None, headers=None, legacy=False):
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        context.check_hostname = False
        context.verify_mode = ssl.CERT_NONE
        client = http.client.HTTPSConnection("127.0.0.1", self.port, context=context, timeout=4)
        try:
            client.connect()
            digest = hashlib.sha256(client.sock.getpeercert(True)).hexdigest()
            self.assertTrue(digest == self.qr["pin"], "Untrusted test endpoint")
            self.assertIn(client.sock.version(), ("TLSv1.2", "TLSv1.3"))
            fields = {"Content-Type": "application/json"}
            if self.mode == "live" and not legacy and method == "POST" and path.startswith("/v1/jobs"):
                path = path.replace("/v1/", "/v2/", 1)
                fields["X-Curator-Consent"] = self.service.ledger.limits.consent
            if token or self.token:
                fields["Authorization"] = "Bearer " + (token or self.token)
            if body is not None and not isinstance(body, bytes):
                body = json.dumps(body).encode()
            client.request(method, path, body=body, headers=fields | (headers or {}))
            response = client.getresponse()
            result = json.loads(response.read())
            self.assertEqual(response.status, code, result.get("error", "unexpected success"))
            self.assertEqual(response.getheader("Cache-Control"), "no-store")
            if code >= 400:
                self.assertEqual(set(result), {"error"})
            return result
        finally:
            client.close()

    def pair(self):
        self.challenge = {k: self.qr[k] for k in ("origin", "challenge")}
        result = self.call("POST", "/v1/pair", self.challenge)
        self.assertEqual(result["mode"], self.mode)
        self.assertEqual(result["provider"], self.qr["provider"])
        self.token = result["token"]

    def create(self, body):
        self.path = "/v1/jobs/" + body["id"]
        return self.call("POST", "/v1/jobs", body)

    def action(self, name, code=200, **fields):
        if name == "retry" and "revision" not in fields:
            fields["revision"] = self.call("GET", self.path)["revision"]
        return self.call("POST", self.path + "/action", {"action": name, **fields}, code=code)

    def submit(self, request, data=None, code=200):
        return self.call("POST", self.path + "/evidence", upload(request, data), code=code)

    def finish(self, state):
        seen = []
        for _ in range(500):
            if state["status"] == "reviewing":
                time.sleep(0.01)
                state = self.call("GET", self.path)
            elif state["status"] == "waiting":
                req = state["requests"][0]
                seen.append(req)
                state = self.submit(req)
            else:
                return state, seen
        self.fail("Run did not terminate")


class Pairing(HTTPS):
    def test_single_use_even_when_concurrent(self):
        from concurrent.futures import ThreadPoolExecutor

        challenge = {k: self.qr[k] for k in ("origin", "challenge")}
        def attempt(_):
            try:
                self.call("POST", "/v1/pair", challenge)
                return True
            except AssertionError as exc:
                self.assertIn("401 != 200", str(exc))
                return False

        with ThreadPoolExecutor(4) as pool:
            self.assertEqual(sum(pool.map(attempt, range(4))), 1)

    def test_wrong_host_mode_and_duplicate_server(self):
        self.call("POST", "/v1/pair", {k: self.qr[k] for k in ("origin", "challenge")},
                  headers={"Host": "invalid.example"}, code=400)
        self.pair()
        self.create(job())
        with self.assertRaises(BlockingIOError):
            Service(self.state, "127.0.0.1", 0)
        with self.assertRaises(ValueError):
            Service(self.state, "0.0.0.0", 0)
        self.mode = "live"
        self.review = lambda **_: self.fail("fixture token must not authorize a live run")
        self.restart()
        self.call("GET", self.path, code=401)
        self.mode = "fixture"
        self.restart()
        self.assertEqual(self.call("GET", self.path)["status"], "waiting")

    def test_restart_replaces_only_own_stale_qr(self):
        target = self.state / "pair.json"
        previous = self.service.pairing(target)
        self.service.qr_file = None  # Simulate an interrupted process leaving only its file.
        self.restart()
        replacement = self.service.pairing(target)
        self.assertFalse(previous["challenge"] == replacement["challenge"])
        self.call("POST", "/v1/pair", {k: previous[k] for k in ("origin", "challenge")}, code=401)
        self.assertEqual(target.stat().st_mode & 0o777, 0o600)
        self.now = replacement["expires"]
        self.service.service_actions()
        self.assertFalse(target.exists())
        target.write_text("unrelated", encoding="utf-8")
        with self.assertRaises(ValueError):
            self.service.pairing(target)
        self.assertEqual(target.read_text(), "unrelated")

    def test_health_scope_replay_restart_revocation(self):
        self.assertEqual(self.call("GET", "/health"),
                         {"status": "ok", "mode": "fixture", "provider": "Offline replay"})
        self.call("POST", "/v1/jobs", job(), code=401)
        self.assertEqual(set(self.qr), {"v", "origin", "pin", "challenge", "expires",
                                        "mode", "provider"})
        self.assertEqual(self.qr["v"], 1)
        self.assertEqual(self.qr["origin"], f"https://127.0.0.1:{self.port}")
        self.call("POST", "/v1/pair", {"origin": "https://127.0.0.1:1",
                                       "challenge": self.qr["challenge"]}, code=401)
        self.pair()
        self.call("POST", "/v1/pair", self.challenge, code=401)
        body = job()
        first = self.create(body)
        self.assertEqual(self.create(body), first)
        self.call("POST", "/v1/jobs", body | {"audio": True}, code=409)
        pin, original = self.qr["pin"], self.token
        self.restart()
        self.assertTrue(pin == self.qr["pin"])
        self.assertEqual(self.call("GET", self.path), first)
        self.pair()
        self.call("GET", self.path, code=404)
        self.call("DELETE", self.path, code=404)
        self.call("GET", self.path + "/export", code=404)
        self.assertNotEqual(self.create(body)["requests"], first["requests"])
        self.submit(first["requests"][0], code=409)
        self.call("DELETE", "/v1/device")
        self.restart()
        self.call("GET", self.path, code=401)
        self.assertEqual(self.call("GET", self.path, token=original), first)

    def test_expired_pairing(self):
        self.now = self.qr["expires"]
        self.call("POST", "/v1/pair", {k: self.qr[k] for k in ("origin", "challenge")}, code=410)

    def test_private_state_no_reusable_plaintext(self):
        self.pair()
        self.create(job())
        self.assertEqual(self.state.stat().st_mode & 0o077, 0)
        for item in self.state.iterdir():
            self.assertEqual(item.stat().st_mode & 0o077, 0)
            if item.is_file():
                contents = item.read_bytes()
                self.assertFalse(self.token.encode() in contents)
                self.assertFalse(self.qr["challenge"].encode() in contents)


class Replay(HTTPS):
    def test_manual_keep_and_exclude_are_revision_bound_and_retain_locks(self):
        self.pair()
        state, _ = self.finish(self.create(job()))
        self.action("keep", asset="a002", revision=0, code=409)
        kept = self.action("keep", asset="a002", revision=state["revision"])
        self.assertTrue(kept["decisions"][1]["pick"] and kept["decisions"][1]["locked"])
        self.action("exclude", asset="a002", revision=kept["revision"], code=409)
        updated = self.action("exclude", asset="a010", revision=kept["revision"])
        clip = updated["decisions"][9]
        self.assertEqual((clip["pick"], clip["locked"], clip["startMs"], clip["endMs"]),
                         (False, True, 0, 0))
        final, _ = self.finish(self.action("reassess", instruction="Quiet"))
        self.assertEqual(final["decisions"][9], clip)
        self.assertEqual(final["decisions"][1], kept["decisions"][1])

    def test_upload_requires_real_observation_times_and_exports_them(self):
        self.pair()
        body = job()
        body["assets"] = [body["assets"][5]]
        first = self.create(body)["requests"][0]
        payload = upload(first)
        url = self.path + "/evidence"
        self.call("POST", url, {k: v for k, v in payload.items() if k != "timesMs"}, code=400)
        for invalid in ([0, 0, 0, 0, 0], [0, 500], [0, 500, 1000, 1500, 2200],
                        [0, 1, 2, 3, 4], [False, 500, 1000, 1500, 2000]):
            self.call("POST", url, dict(payload, timesMs=invalid), code=400)
        observed = [0, 500, 1000, 1500, 2000]
        result = self.call("POST", url, dict(payload, timesMs=observed))
        self.assertEqual(result["status"], "complete")
        self.assertTrue(result["newWorkAllowed"])
        self.assertFalse(result["resumeAllowed"] or result["retryAllowed"])
        report = self.call("GET", self.path + "/export")
        self.assertEqual(report["evidenceMap"][first["id"]]["timesMs"], observed)

    def test_small_missing_recovery_corrections_and_export(self):
        self.pair()
        body = job("missing", audio=True)
        state = self.create(body)
        first = state["requests"][0]
        state = self.submit(first)
        self.submit(first, code=409)
        self.restart()
        self.assertEqual(self.call("GET", self.path), state)
        end, seen = self.finish(state)
        self.assertEqual(end["status"], "partial")
        self.assertEqual(end["reviewed"], 11)
        self.assertEqual(end["usage"]["input"], 0)
        self.assertEqual(end["usage"]["usd"], 0)
        self.assertEqual(end["originals"], 0)
        self.assertGreater(end["audioBytes"], 0)
        self.assertEqual({r["kind"] for r in [first] + seen},
                         {"preview", "frames", "clip", "detail", "audio"})
        decisions = {d["asset"]: d for d in end["decisions"]}
        for asset, d in decisions.items():
            self.assertTrue(d["reason"] and d["evidence"])
            self.assertEqual(set(d["evidence"]), {r["id"] for r in [first] + seen
                                                   if r["asset"] == asset})
        self.assertTrue(decisions["a006"]["pick"] and decisions["a011"]["pick"])
        self.assertTrue(decisions["a001"]["pick"])
        self.assertEqual(decisions["a002"]["quality"], ["blur"])
        self.assertEqual(decisions["a003"]["quality"], ["expression"])
        self.assertEqual({k for k, v in decisions.items() if v["pick"]},
                         {"a001", "a004", "a005", "a006", "a007", "a008", "a009", "a010", "a011"})
        self.assertGreater(decisions["a010"]["endMs"], decisions["a010"]["startMs"])
        done, _ = self.finish(self.action("available", asset="a012"))
        self.assertEqual(done["status"], "complete")
        self.assertEqual(done["reviewed"], 12)
        picked = next(d["asset"] for d in done["decisions"] if d["pick"])
        other = next(d["asset"] for d in done["decisions"] if not d["pick"])
        self.action("lock", asset=picked)
        self.action("replace", asset=picked, other=other, code=409)
        self.action("unlock", asset=picked)
        replaced = self.action("replace", asset=picked, other=other)
        self.restart()
        self.assertEqual(self.call("GET", self.path), replaced)
        again, _ = self.finish(self.action("reassess", instruction="Prioritize motion"))
        picks = {d["asset"] for d in again["decisions"] if d["pick"]}
        self.assertIn(other, picks)
        self.assertNotIn(picked, picks)
        report = self.call("GET", self.path + "/export")
        self.assertEqual(report["decisions"], again["decisions"])
        self.assertEqual(set(report), set(again) | {"evidenceMap"})
        self.assertEqual(set(report["evidenceMap"]),
                         {r for d in again["decisions"] for r in d["evidence"]})
        for choice in again["decisions"]:
            for ref in choice["evidence"]:
                request = report["evidenceMap"][ref]
                self.assertEqual(request["asset"], choice["asset"])
                self.assertEqual(request["id"], ref)
                self.assertEqual(set(request), {"id", "kind", "asset", "timesMs", "startMs", "endMs"})
        self.assertNotIn("data", report)
        self.call("DELETE", self.path)
        self.call("GET", self.path, code=404)

    def test_scale_audio_off(self):
        self.pair()
        state, seen = self.finish(self.create(job("scale")))
        self.assertEqual(state["reviewed"], 110)
        self.assertEqual(state["status"], "complete")
        self.assertNotIn("audio", {r["kind"] for r in seen})
        self.assertEqual(state["audioBytes"], 0)
        for d in state["decisions"]:
            if d["endMs"]:
                times = {t for r in seen if r["asset"] == d["asset"] for t in r["timesMs"]
                         if d["startMs"] <= t < d["endMs"]}
                self.assertGreaterEqual(len(times), 3)
            self.assertNotIn("greeting from", d["reason"])
        kinds = {a["id"]: a["kind"] for a in state["assets"]}
        self.assertEqual(sum(d["pick"] for d in state["decisions"]
                             if kinds[d["asset"]] != "video"), 9)

    def test_bounded_fixture_history(self):
        self.pair()
        end, _ = self.finish(self.create(job(count=1)))
        for index in range(6):
            end, _ = self.finish(self.action("reassess", instruction=f"Variation {index}"))
            self.assertEqual(end["status"], "complete")
        report = self.call("GET", self.path + "/export")
        self.assertEqual(len(report["evidenceMap"]), 1)
        with self.service.ledger.lock:
            work, = self.service.ledger.db.execute("SELECT work FROM jobs").fetchone()
        self.assertEqual(len(json.loads(work)["history"]), 1)

    def test_manual_edits_do_not_inflate_elapsed_time(self):
        self.pair()
        start = self.create(job(count=1))
        self.now += 2
        end, _ = self.finish(start)
        self.assertEqual(end["usage"]["elapsedMs"], 2000)
        self.now += 600
        changed = self.action("lock", asset="a001")
        self.assertEqual(end["usage"], changed["usage"])

    def test_ordinary_manifest_never_replays_sample_claims(self):
        self.pair()
        body = job(audio=True)
        body["assets"][0]["minute"] = 500
        state, seen = self.finish(self.create(body))
        self.assertTrue(all(d["event"] == "Weekend" for d in state["decisions"]))
        self.assertNotIn("audio", {r["kind"] for r in seen})

    def test_unknown_duration_recovery_is_scoped(self):
        self.pair()
        body = job(count=6)
        for item in body["assets"][-2:]:
            item.update(available=False, durationMs=0)
        body["assets"][1]["available"] = False
        end, _ = self.finish(self.create(body))
        self.assertEqual((end["status"], end["reviewed"]), ("partial", 3))
        self.action("available", asset="a002", durationMs=1500, code=400)
        self.action("available", asset="a005", code=400)
        for duration in (0, -1, 1.5, True, 2**40):
            self.action("available", asset="a005", durationMs=duration, code=400)
        self.finish(self.action("available", asset="a002"))
        first, requests = self.finish(self.action("available", asset="a005", durationMs=2000))
        self.assertEqual({r["kind"] for r in requests}, {"preview", "frames"})
        self.assertEqual(first["assets"][4]["durationMs"], 2000)
        self.action("available", asset="a005", durationMs=3000, code=409)
        done, _ = self.finish(self.action("available", asset="a006", durationMs=2200))
        self.assertEqual(done["status"], "complete")
        self.restart()
        self.assertEqual(self.call("GET", self.path), done)
        known = job(count=5)
        known["assets"][-1]["available"] = False
        self.finish(self.create(known))
        self.action("available", asset="a005", durationMs=2000, code=400)
        self.finish(self.action("available", asset="a005"))

    def test_media_and_schema_boundaries(self):
        self.pair()
        body = job()
        for extra in ({"audio": 1}, {"gps": 1}, {"id": "../bad"}, {"assets": []},
                      {"assets": body["assets"] * 13}, {"assets": body["assets"] * 2}):
            self.call("POST", "/v1/jobs", body | extra, code=400)
        for extra in ({"id": "../bad"}, {"file": "never"}, {"durationMs": -1},
                      {"day": 31}, {"available": 1}, {"minute": 1440}, {"kind": "raw"}):
            self.call("POST", "/v1/jobs", body | {"assets": [body["assets"][0] | extra]},
                      code=400)
        self.call("POST", "/v1/jobs", b'{"id": "x","id": "y"}', code=400)
        self.call("POST", "/v1/jobs", b"{}", headers={"Content-Length": str(5242881)}, code=413)
        state = self.create(body)
        req = state["requests"][0]
        for data in ([b"invalid"], [jpeg(513)], [jpeg(), jpeg()], [jpeg() + b"original"],
                     [jpeg(exif=b"Exif\x00\x00metadata")], [jpeg(comment=b"hidden")],
                     [jpeg(icc_profile=b"forbidden")], [jpeg()[:-2]], [jpeg() + jpeg()],
                     [b"\xff\xd8\xff\xe0\x00\xff"], [bytes(512*1024 + 1)]):
            self.submit(req, data, code=422)
        self.assertEqual(self.call("GET", self.path), state)
        self.action("audio", enabled="yes", code=400)
        self.action("reassess", instruction="a" * 501, code=400)
        self.action("cancel", file="unexpected", code=400)
        self.call("GET", self.path + "?token=test", code=400)
        self.call("GET", "/v1/codex", code=404)

    def test_cancel_expire_resume_and_remove_media(self):
        self.pair()
        state = self.create(job())
        wait = self.submit(state["requests"][0])
        stale = wait["requests"][0]
        cancelled = self.action("cancel")
        self.assertEqual(cancelled["status"], "cancelled")
        self.assertEqual(cancelled["requests"], [])
        self.assertFalse(any(jpeg() in f.read_bytes() for f in self.state.iterdir() if f.is_file()))
        self.submit(stale, code=409)
        resumed = self.action("resume")
        self.submit(resumed["requests"][0])
        self.now += 3601
        self.restart()
        expired = self.call("GET", self.path)
        self.assertEqual(expired["status"], "failed")
        self.assertFalse(any(jpeg() in f.read_bytes() for f in self.state.iterdir() if f.is_file()))
        done, _ = self.finish(self.action("retry"))
        self.assertEqual(done["status"], "complete")
        self.assertFalse(any(jpeg() in f.read_bytes() for f in self.state.iterdir() if f.is_file()))
