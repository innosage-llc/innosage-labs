"""Exercise the last possible upload decision with a real private SDK and no provider."""
import os
import threading
import time
from unittest import TestCase
from unittest.mock import patch

from backend import reviewer
from backend.review_support import transport
from backend.sdk_smoke import stream
from backend.test_server import HTTPS, job


class SocketCheck(TestCase):
    def test_stop_between_connection_and_upload(self):
        with patch.object(transport.http.client, "HTTPSConnection") as factory, \
                transport._Gate({}, "offline") as gate:
            connection = factory.return_value
            connection.connect.side_effect = gate.expired.set
            with self.assertRaises(ValueError):
                transport._send({"store": False}, "offline", guard=gate.permission)
            connection.request.assert_not_called()
            connection.close.assert_called_once()


class Dispatch(HTTPS):
    def test_unavailable_model_explains_access_without_fallback(self):
        self.mode, self.review = "live", reviewer.review
        with patch.dict(os.environ, {"OPENAI_API_KEY": "offline"}, clear=True), \
                patch.object(transport, "_send", side_effect=transport.ModelUnavailable()) as call:
            self.restart()
            self.pair()
            state, _ = self.finish(self.create(job(count=1)))
        self.assertEqual(call.call_count, 1)
        self.assertEqual(state["status"], "partial")
        self.assertIn("GPT-6 Luna Medium", state["message"])
        self.assertEqual(state["decisions"], [])
        self.assertFalse(state["retryAllowed"])

    def check_withdrawal(self, action):
        staged, release = threading.Event(), threading.Event()
        submitted = []
        original = transport._payload

        def pause(spec, body):
            payload = original(spec, body)
            if action != "audio" or len(submitted) == 1:
                staged.set()
                if not release.wait(8):
                    raise RuntimeError("test timed out")
            return payload

        def stub(payload, key, **kwargs):
            submitted.append(len(payload["input"][0]["content"]) - 1)
            return stream(dict(decisions=[], requests=[dict(
                kind="audio", asset="a006", timesMs=[], startMs=0, endMs=500, crop=None)]))

        self.mode = "live"
        self.review = reviewer.review
        with patch.dict(os.environ, {"OPENAI_API_KEY": "offline"}, clear=True), \
                patch.object(transport, "_payload", pause), patch.object(transport, "_send", stub):
            self.restart()
            self.pair()
            body = job(audio=True)
            body["assets"] = body["assets"][5:6]
            request = self.create(body)["requests"][0]
            try:
                state = self.submit(request)
                if action == "audio":
                    until = time.monotonic() + 8
                    while state["status"] == "reviewing":
                        self.assertLess(time.monotonic(), until)
                        staged.wait(0.03)
                        state = self.call("GET", self.path)
                    self.submit(state["requests"][0])
                self.assertTrue(staged.wait(8))
                if action == "audio":
                    self.action("audio", enabled=False)
                elif action == "expire":
                    self.now += 2000
                    self.assertEqual(self.call("GET", self.path)["status"], "failed")
                elif action == "cancel":
                    self.action("cancel")
                else:
                    self.call("DELETE", self.path if action == "delete" else "/v1/device")
            finally:
                release.set()
                self.restart()  # drains the old worker
            self.assertEqual(submitted, [5] if action == "audio" else [])

    def test_no_dispatch_after_withdrawal(self):
        for action in ("cancel", "delete", "revoke", "expire", "audio"):
            with self.subTest(action=action):
                self.check_withdrawal(action)

    def test_completed_refusal_preserves_usage(self):
        self.mode, self.review = "live", reviewer.review
        rejected = stream(dict(requests=[], decisions=[])).replace(b'"output_text"', b'"refusal"')
        with patch.dict(os.environ, {"OPENAI_API_KEY": "offline"}, clear=True), \
                patch.object(transport, "_send", return_value=rejected):
            self.restart()
            self.pair()
            state, _ = self.finish(self.create(job(count=1)))
        self.assertEqual((state["status"], state["reviewed"]), ("failed", 0))
        self.assertEqual(state["usage"]["input"], 100)
        self.assertEqual(state["usage"]["output"], 20)
        self.assertAlmostEqual(state["usage"]["usd"], 0.0000164)
