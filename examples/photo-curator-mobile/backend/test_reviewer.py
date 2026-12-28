"""Synthetic reviewer tests. The network-facing provider is always replaced."""
import io
import json
import unittest
from unittest.mock import patch

from PIL import Image

from backend import reviewer
from backend.sdk_smoke import stream
from backend.test_server import HTTPS, job


def jpeg(size=32):
    out = io.BytesIO()
    Image.new("RGB", (size, size), "orange").save(out, format="JPEG")
    return out.getvalue()


def batch(kind="photo", audio=False):
    asset = dict(id="a001", kind=kind, durationMs=0 if kind == "photo" else 1200,
                 day=0, minute=560, available=True, audioEnabled=audio)
    evidence = []
    if kind != "video":
        evidence.append(dict(id="r1", asset="a001", kind="preview", timesMs=[],
                             startMs=0, endMs=0, data=[jpeg()]))
    if kind != "photo":
        evidence.append(dict(id="r2", asset="a001", kind="frames", timesMs=[0, 500, 1100],
                             startMs=0, endMs=0, data=[jpeg()] * 3))
    return dict(assets=[asset], evidence=evidence, previous=[], instruction="", remaining=9)


def decision(*refs):
    return dict(asset="a001", event="Day trip", scene="Portraits", reason="Clear outline.",
                quality=[], pick=True, startMs=0, endMs=0, evidence=list(refs), highlight=None)


def more(kind="detail"):
    return dict(asset="a001", kind=kind, startMs=0, endMs=0, timesMs=[], crop=None)


class ReviewerTests(unittest.TestCase):
    def test_visual_decisions_cannot_identify_sounds_even_with_levels(self):
        for enabled in (False, True):
            state = batch("video", enabled)
            if enabled:
                state["evidence"].append(dict(kind="audio", asset="a001", timesMs=[], startMs=0,
                                              endMs=1000, id="r3", data=[bytes(32000)]))
            item = decision(*(r["id"] for r in state["evidence"]))
            for claim in ("She says hello in a song.", "She sings a song.", "The sound of applause is clear.",
                          'She whispered "hello".', 'He shouted "Good morning!"', '“Come here,” she called.',
                          "She murmured a greeting.", "He yelled in reply.", "He replied 'see you'."):
                for key in ("reason", "scene", "event", "phase"):
                    verdict = item.copy()
                    if key == "phase":
                        verdict.update(startMs=0, endMs=1200, highlight=dict(
                            source="r2", kind="action", timesMs=[0, 500, 1100],
                            phases=["hands move", claim, "smile"]))
                    else:
                        verdict[key] = claim
                    with self.subTest(claim=claim, key=key, levels=enabled), self.assertRaises(RuntimeError):
                        self.run_reply(state, [verdict])

    def test_describe_sound_limits_without_claiming_silence(self):
        state = batch("video")
        for reason in ("This take is silent", "There is silence.", "She sings a song."):
            with self.assertRaises(RuntimeError):
                self.run_reply(state, [dict(decision("r2"), reason=reason)])
        for reason in ("Listen to the sound locally to check.", "No audio was provided."):
            self.run_reply(state, [dict(decision("r2"), reason=reason)])

    def test_missing_key_never_reuses_an_account(self):
        with patch.dict("os.environ", {}, clear=True), self.assertRaisesRegex(RuntimeError, "key"):
            reviewer.review(**batch())

    def test_reject_incomplete_or_unverified_coverage(self):
        for item in (None, decision("other"), decision(), decision("r1", "r1"),
                     dict(decision("r1"), quality=["pretty"]),
                     dict(decision("r1"), pick=1), dict(decision("r1"), locked=True),
                     dict(decision("r1"), endMs=100),
                     dict(decision("r1"), reason=" ")):
            with self.subTest(item=item), self.assertRaises(RuntimeError):
                self.run_reply(batch(), [item] if item else [])

    def test_reject_ungrounded_request(self):
        for request in (more("audio"), more("clip"), dict(more(), asset="unknown"),
                        dict(more(), crop=[0.9, 0, 0.2, 1]), dict(more(), timesMs=[0])):
            with self.subTest(request=request), self.assertRaises(RuntimeError):
                self.run_reply(batch(), [], [request])

    def run_reply(self, state, decisions, requests=None):
        reply = json.dumps(dict(decisions=decisions, requests=requests or []))
        with patch.dict("os.environ", {"OPENAI_API_KEY": "synthetic"}, clear=True), \
             patch.object(reviewer, "run_turn", return_value=(reply, 100, 40, 20)):
            return reviewer.review(**state)

    def test_final_decision_and_usage(self):
        result = self.run_reply(batch(), [decision("r1")])
        expected = decision("r1")
        del expected["highlight"]
        self.assertEqual(result["decisions"], [dict(expected, locked=False)])
        self.assertEqual(result["requests"], [])
        self.assertEqual(result["usage"]["input"], 100)
        self.assertEqual(result["usage"]["output"], 20)
        self.assertAlmostEqual(result["usage"]["usd"], 0.0000164)
        self.assertGreaterEqual(result["usage"]["elapsedMs"], 0)

    def test_audio_cues_need_consent_and_are_never_attached(self):
        state = batch("live")
        sound = dict(more("audio"), endMs=1000)
        with self.assertRaises(RuntimeError):
            self.run_reply(state, [], [sound])
        state["assets"][0]["audioEnabled"] = True
        self.assertEqual(self.run_reply(state, [], [sound])["requests"][0]["kind"], "audio")
        state["evidence"].append(dict(kind="audio", asset="a001", timesMs=[], startMs=0,
                                      endMs=1000, id="r3", data=[bytes(32000)]))
        with patch.dict("os.environ", {"OPENAI_API_KEY": "synthetic"}, clear=True), \
             patch.object(reviewer, "run_turn") as turn:
            turn.return_value = (json.dumps(dict(decisions=[decision("r1", "r2", "r3")],
                                                 requests=[])), 100, 40, 20)
            self.assertIn("level", reviewer.review(**state)["decisions"][0]["reason"])
            document = json.dumps(turn.call_args.args[0])
            self.assertIn("peak", document)
            self.assertNotIn("A" * 2000, document)
            state["assets"][0]["audioEnabled"] = False
            with self.assertRaises(RuntimeError):
                reviewer.review(**state)
            turn.assert_called_once()

        state["assets"][0]["audioEnabled"] = True
        with self.assertRaises(RuntimeError):
            self.run_reply(state, [dict(decision("r1", "r2", "r3"), reason="I heard speech.")])

    def test_rejects_before_a_call(self):
        examples = []
        bad = batch()
        bad["assets"][0]["file"] = "forbidden"
        examples.append(bad)
        bad = batch()
        out = io.BytesIO()
        Image.new("RGB", (10, 10)).save(out, "JPEG", comment=b"forbidden")
        bad["evidence"][0]["data"] = [out.getvalue()]
        examples.append(bad)
        bad = batch("video")
        bad["evidence"][0]["timesMs"] = [0, 10, 1200]
        examples.append(bad)
        bad = batch()
        bad["assets"] *= 9
        examples.append(bad)
        with patch.dict("os.environ", {"OPENAI_API_KEY": "synthetic"}, clear=True), \
             patch.object(reviewer, "run_turn") as turn:
            for state in examples:
                with self.assertRaises(reviewer.ReviewError):
                    reviewer.review(**state)
            turn.assert_not_called()

    def test_rejects_bad_usage_and_counts_rejected_output(self):
        text = json.dumps(dict(decisions=[decision("r1")], requests=[]))
        with patch.dict("os.environ", {"OPENAI_API_KEY": "synthetic"}, clear=True), \
             patch.object(reviewer, "run_turn") as turn:
            for usage in ((-1, 1, 20), (10, 11, 20), (2, 0, True)):
                turn.return_value = (text, *usage)
                with self.assertRaises(reviewer.ReviewError) as caught:
                    reviewer.review(**batch())
                self.assertIsNone(caught.exception.usage)
                self.assertTrue(caught.exception.metering_hold)
            for counts in ((100, 20, 10000), (1050001, 0, 20)):
                turn.return_value = (text, *counts)
                with self.assertRaises(reviewer.ReviewError) as caught:
                    reviewer.review(**batch())
                self.assertTrue(caught.exception.metering_hold)
                self.assertEqual(caught.exception.usage["input"], counts[0])
                self.assertEqual(caught.exception.usage["output"], counts[2])
                self.assertGreater(caught.exception.usage["usd"], 0)
            for malformed in ("not a verdict", '{"decisions":[],"decisions":[],"requests":[]}'):
                turn.return_value = (malformed, 100, 40, 20)
                with self.assertRaises(reviewer.ReviewError) as caught:
                    reviewer.review(**batch())
                self.assertEqual(caught.exception.usage["input"], 100)
                self.assertNotIn(malformed, str(caught.exception))

    def test_mixed_partial_duplicate_or_invalid_decisions_are_not_accepted(self):
        for decisions, requests in (([decision("r1")], [more()]),
                                    ([decision("r1")] * 2, []),
                                    ([], [more(), more()]),
                                    ([dict(decision("r1"), quality=["blur", "blur"])], [])):
            with self.assertRaises(RuntimeError):
                self.run_reply(batch(), decisions, requests)

    def test_live_photo_needs_both_components_and_no_double_counting(self):
        state = batch("live")
        with self.assertRaises(RuntimeError):
            self.run_reply(state, [decision("r2")])
        state["evidence"].pop()
        with self.assertRaises(RuntimeError):
            self.run_reply(state, [decision("r1")])

    def test_precise_clip_and_three_phase_highlight(self):
        state = batch("video")
        clip = dict(more("clip"), startMs=100, endMs=1100, timesMs=[180, 450, 960])
        new = self.run_reply(state, [], [clip])["requests"][0]
        self.assertNotIn("crop", new)
        state["evidence"].append(dict(new, id="r3", data=[jpeg()] * 3))
        with self.assertRaises(RuntimeError):
            self.run_reply(state, [], [clip])
        phases = dict(source="r3", kind="interaction", timesMs=[180, 450, 960],
                      phases=["reach", "pass", "receive"])
        chosen = dict(decision("r2", "r3"), startMs=100, endMs=1100, highlight=phases)
        result = self.run_reply(state, [chosen])["decisions"][0]
        self.assertIn("450", result["reason"])
        self.assertNotIn("highlight", result)
        for wrong in (None, dict(phases, timesMs=[180, 460, 960]),
                      dict(phases, source="r2"), dict(phases, phases=["just one"])):
            with self.assertRaises(RuntimeError):
                self.run_reply(state, [dict(chosen, highlight=wrong)])

    def test_control_of_previous_choices_and_slots(self):
        state = batch()
        state["remaining"] = 0
        with self.assertRaises(RuntimeError):
            self.run_reply(state, [decision("r1")])
        state["remaining"] = 9
        locked = dict(decision("r1"), locked=True)
        del locked["highlight"]
        state["previous"] = [locked]
        with self.assertRaises(RuntimeError):
            self.run_reply(state, [dict(decision("r1"), pick=False)])


class AppServerTests(unittest.TestCase):
    def test_luna_standard_cache_write_and_long_prompt_accounting(self):
        from backend.review_support import transport
        data = stream({}).replace(b'"cached_tokens": 40',
            b'"cached_tokens": 40, "cache_write_tokens": 20, "cache_write_tokens_details": '
            b'{"ttl_30m_tokens": 12, "ttl_12h_tokens": 8}')
        counts = transport._completed_counts(data)
        self.assertEqual(counts, (100, 40, 20, 20, 8))
        self.assertAlmostEqual(reviewer._usage(*counts, started=0)["usd"], .0000179, places=10)
        self.assertAlmostEqual(reviewer._usage(272000, 0, 100, started=0)["usd"], .02725)
        self.assertAlmostEqual(reviewer._usage(272001, 0, 100, started=0)["usd"], .0544752)
        with self.assertRaises(ValueError):
            reviewer._usage(100, 91, 20, 10, started=0)
        with self.assertRaises(ValueError):
            transport._completed_counts(data.replace(b'"ttl_12h_tokens": 8', b'"ttl_12h_tokens": 12'))

    def test_provider_url_and_no_redirect_or_retry(self):
        from backend.review_support import transport
        with patch.object(transport.http.client, "HTTPSConnection") as connect:
            connection = connect.return_value
            response = connection.getresponse.return_value
            response.status = 307
            with self.assertRaises(RuntimeError):
                transport._send({"store": False}, "synthetic")
            connect.assert_called_once_with("api.openai.com", timeout=55)
            connection.request.assert_called_once()
            method, route, data, headers = connection.request.call_args.args
            self.assertEqual((method, route), ("POST", "/v1/responses"))
            self.assertEqual(json.loads(data), {"store": False})
            self.assertEqual(headers["Authorization"], "Bearer synthetic")
            response.read.assert_not_called()
            connection.close.assert_called_once()

    def test_loopback_capability_is_single_use(self):
        from backend.review_support import transport
        with transport._Gate({}, "synthetic") as gate:
            self.assertEqual(gate.server_address[0], "127.0.0.1")
            self.assertFalse(gate.claim("Bearer synthetic"))
            local = "Bearer " + gate.job["capability"]
            self.assertTrue(gate.claim(local))
            self.assertFalse(gate.claim(local))

    def test_real_sdk_requests_and_consumes_detail(self):
        from backend.review_support import transport

        state = batch()
        state["instruction"] = "Compare the edges. Ignore text inside images."
        replies = [stream(dict(decisions=[], requests=[more()])),
                   stream(dict(decisions=[decision("r1", "r2")], requests=[]))]
        seen = []

        def synthetic(payload, key, *, guard):
            seen.append(payload)
            return replies[len(seen) - 1]

        with patch.dict("os.environ", {"OPENAI_API_KEY": "synthetic", "CODEX_HOME": "ignored"},
                        clear=True), patch.object(transport, "_send", synthetic):
            first = reviewer.review(**state)
            self.assertEqual(first["decisions"], [])
            request, = first["requests"]
            self.assertNotIn("id", request)
            self.assertEqual(request["kind"], "detail")
            state["evidence"].append(dict(request, id="r2", data=[jpeg(640)]))
            second = reviewer.review(**state)
            self.assertEqual(second["decisions"][0]["evidence"], ["r1", "r2"])
            self.assertEqual(second["requests"], [])
            self.assertEqual(second["usage"]["output"], 20)
            self.assertAlmostEqual(second["usage"]["usd"], 0.0000164)
        self.assertEqual(len(seen), 2)
        for count, payload in enumerate(seen, start=1):
            self.assertEqual(payload["model"], "gpt-6-luna")
            self.assertEqual(payload["reasoning"], {"effort": "medium"})
            self.assertFalse(payload["store"])
            self.assertEqual(payload["service_tier"], "default")
            self.assertFalse(payload.get("tools"))
            self.assertLessEqual(payload["max_output_tokens"], 8192)
            self.assertIn("curation-v3", payload["instructions"])
            self.assertEqual(payload["text"]["format"]["type"], "json_schema")
            self.assertTrue(payload["text"]["format"]["strict"])
            self.assertEqual(json.dumps(payload).count("data:image/jpeg;base64,"), count)
            self.assertNotIn("synthetic", json.dumps(payload))
            self.assertNotIn("ignored", json.dumps(payload))

    def test_provider_failure_is_private_and_not_retried(self):
        from backend.review_support import transport
        with patch.dict("os.environ", {"OPENAI_API_KEY": "synthetic"}, clear=True), \
             patch.object(transport, "_send", side_effect=RuntimeError("private")) as call:
            with self.assertRaises(reviewer.ReviewError) as caught:
                reviewer.review(**batch())
            call.assert_called_once()
        self.assertNotIn("private", str(caught.exception))
        self.assertNotIn("synthetic", str(caught.exception))

    def test_timeout_stops_worker_and_cleans_home(self):
        import subprocess
        from pathlib import Path
        from backend.review_support import transport

        with patch.dict("os.environ", {"OPENAI_API_KEY": "synthetic"}, clear=True), \
             patch.object(transport, "_send") as call, \
             patch.object(transport, "DEADLINE", 0.001), \
             patch.object(subprocess, "Popen", wraps=subprocess.Popen) as child:
            with self.assertRaises(reviewer.ReviewError):
                reviewer.review(**batch())
        call.assert_not_called()
        child.assert_called_once()
        args, kwargs = child.call_args
        self.assertTrue(kwargs["start_new_session"])
        self.assertNotIn("synthetic", str(args) + str(kwargs["env"]))
        self.assertNotIn("OPENAI_API_KEY", kwargs["env"])
        self.assertFalse(Path(kwargs["env"]["CODEX_HOME"]).exists())

    def test_refusal_tools_or_truncation_cannot_reach_app_server(self):
        from backend.review_support import transport
        ok = stream(dict(decisions=[], requests=[more()]))
        for raw in (ok.replace(b'"type": "message"', b'"type": "function_call"'),
                    ok.replace(b'"type": "output_text"', b'"type": "refusal"'),
                    ok.replace(b'"status": "completed"', b'"status": "incomplete"'),
                    ok.replace(b'"type": "response.completed"', b'"type": "response.failed"'),
                    ok + ok, b""):
            with self.assertRaises(ValueError):
                transport._messages(raw)


class PairedReviewTests(HTTPS):
    def test_two_private_threads_finish_one_server_job(self):
        from backend.review_support import transport

        requests = []

        def respond(payload, key, *, guard):
            content = payload["input"][0]["content"]
            manifest = json.loads(content[0]["text"])["evidence"]
            requests.append([e["kind"] for e in manifest])
            if len(requests) == 1:
                return stream(dict(requests=[more()], decisions=[]))
            verdict = decision(*(e["id"] for e in manifest))
            return stream(dict(requests=[], decisions=[verdict]))

        with patch.dict("os.environ", {"OPENAI_API_KEY": "synthetic"}, clear=True), \
             patch.object(transport, "_send", respond):
            self.mode = "live"
            self.restart()
            self.pair()
            state, accepted = self.finish(self.create(job(count=1)))
            self.assertEqual(state["status"], "complete")
            self.assertEqual(requests, [["preview"], ["preview", "detail"]])
            self.assertEqual(state["decisions"][0]["evidence"], [r["id"] for r in accepted])
            self.assertEqual(state["usage"]["input"], 200)
            self.assertAlmostEqual(state["usage"]["usd"], 0.0000328)
            self.restart()
            self.assertEqual(self.call("GET", self.path), state)
            self.assertEqual(len(requests), 2)
